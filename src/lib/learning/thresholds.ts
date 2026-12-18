import type {
  CalibratableGateId,
  FeedbackEventRecord,
  LearnedThresholds,
  MediaProfile,
  RejectGateId,
} from "../types";

export const DEFAULT_PROFILE_THRESHOLDS: Record<MediaProfile, LearnedThresholds> = {
  photo: {
    sharpnessMin: 0.54,
    blockinessMax: 1.32,
    aiSlopMax: 72,
    kbPerMpMin: 45,
  },
  anime: {
    sharpnessMin: 0.38,
    blockinessMax: 1.28,
    aiSlopMax: 84,
    kbPerMpMin: 26,
  },
  art: {
    sharpnessMin: 0.30,
    blockinessMax: 1.28,
    aiSlopMax: 82,
    kbPerMpMin: 35,
  },
  digital: {
    sharpnessMin: 0.35,
    blockinessMax: 1.25,
    aiSlopMax: 82,
    kbPerMpMin: 0,
  },
};

export const THRESHOLD_BOUNDS: Record<
  MediaProfile,
  Record<CalibratableGateId, readonly [min: number, max: number]>
> = {
  photo: {
    sharpnessMin: [0.44, 0.72],
    blockinessMax: [1.18, 1.44],
    aiSlopMax: [54, 86],
    kbPerMpMin: [30, 75],
  },
  anime: {
    sharpnessMin: [0.30, 0.62],
    blockinessMax: [1.16, 1.42],
    aiSlopMax: [66, 94],
    kbPerMpMin: [16, 55],
  },
  art: {
    sharpnessMin: [0.22, 0.56],
    blockinessMax: [1.16, 1.44],
    aiSlopMax: [64, 92],
    kbPerMpMin: [22, 65],
  },
  digital: {
    sharpnessMin: [0.26, 0.58],
    blockinessMax: [1.15, 1.40],
    aiSlopMax: [64, 92],
    kbPerMpMin: [0, 45],
  },
};

export const HALF_LIFE_DAYS = 180;
export const HALF_LIFE_MS = HALF_LIFE_DAYS * 86_400_000;

const COST_FN = 1.25; // Missed defect (slipped past gate) -> tighten
const COST_FP = 0.90; // False reject (user kept anyway) -> loosen
const PRIOR_PSEUDOCOUNT_N0 = 8.0;
const PER_EVENT_MAX_STEP_FRAC = 0.20;

const IMMUTABLE_FORENSIC_GATES = new Set<RejectGateId>([
  "forensics_ai",
  "forensics_upscaler",
]);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundTo(v: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(v * factor) / factor;
}

function decayFactor(createdAt: number, nowMs: number): number {
  const ageMs = Math.max(0, nowMs - (Number.isFinite(createdAt) ? createdAt : nowMs));
  return Math.pow(0.5, ageMs / HALF_LIFE_MS);
}

export interface ReplayedThresholdsResult extends LearnedThresholds {
  gateEffectiveN: Record<CalibratableGateId, number>;
}

/**
 * Deterministically replay profile thresholds from the local feedback event log.
 *
 * Hard invariants:
 * - Strictly ONLY consumes events matching `profile` with technical truth signals
 *   (`ai_slop`, `blurry_upscaled`, `compression_artifacts`, `keep_anyway`).
 * - Strictly IGNORES `not_my_taste`, `off_topic`, `cluttered_wallpaper`, and all
 *   aesthetic / discovery signals.
 * - Never loosens immutable forensic gates (`forensics_ai`, `forensics_upscaler`).
 * - Applies attribution guardrails, 180d temporal decay, asymmetric cost
 *   (c_FN=1.25, c_FP=0.90), shrinkage n_0=8, per-event step cap 0.20*(max-min),
 *   and strict clamping within THRESHOLD_BOUNDS[profile].
 */
export function replayProfileThresholds(
  profile: MediaProfile,
  events: FeedbackEventRecord[],
  nowMs: number = Date.now(),
  resetGates?: Set<CalibratableGateId>,
  gateResetSinceMs?: Partial<Record<CalibratableGateId, number>>,
): ReplayedThresholdsResult {
  const defaults = DEFAULT_PROFILE_THRESHOLDS[profile];
  const bounds = THRESHOLD_BOUNDS[profile];

  const state: LearnedThresholds = {
    sharpnessMin: defaults.sharpnessMin,
    blockinessMax: defaults.blockinessMax,
    aiSlopMax: defaults.aiSlopMax,
    kbPerMpMin: defaults.kbPerMpMin,
  };

  const gateEffectiveN: Record<CalibratableGateId, number> = {
    sharpnessMin: 0,
    blockinessMax: 0,
    aiSlopMax: 0,
    kbPerMpMin: 0,
  };

  if (!Array.isArray(events) || events.length === 0) {
    return { ...state, gateEffectiveN };
  }

  const relevant = events
    .filter((ev) => {
      if (!ev || ev.mediaProfile !== profile) return false;
      if (ev.signalKind === "keep_anyway") {
        if (ev.rejectedByGate && IMMUTABLE_FORENSIC_GATES.has(ev.rejectedByGate)) {
          return false;
        }
        return (
          ev.rejectedByGate === "sharpness" ||
          ev.rejectedByGate === "blockiness" ||
          ev.rejectedByGate === "ai_slop" ||
          ev.rejectedByGate === "jpeg_density"
        );
      }
      return (
        ev.reason === "ai_slop" ||
        ev.reason === "blurry_upscaled" ||
        ev.reason === "compression_artifacts"
      );
    })
    .sort((a, b) => {
      const dt = (a.createdAt ?? 0) - (b.createdAt ?? 0);
      return dt !== 0 ? dt : a.id.localeCompare(b.id);
    });

  const applyStep = (
    gate: CalibratableGateId,
    target: number,
    cost: number,
    decay: number,
    evCreatedAt: number,
  ) => {
    if (resetGates?.has(gate)) return;
    const sinceMs = gateResetSinceMs?.[gate];
    if (sinceMs !== undefined && evCreatedAt <= sinceMs) return;

    const [lo, hi] = bounds[gate];
    const range = hi - lo;
    if (range <= 0) return;

    const curr = state[gate];
    const effW = decay * cost;
    const stepFrac = effW / (PRIOR_PSEUDOCOUNT_N0 + gateEffectiveN[gate] + effW);
    const maxStep = PER_EVENT_MAX_STEP_FRAC * range;
    const rawDelta = stepFrac * (clamp(target, lo, hi) - curr);
    const boundedDelta = clamp(rawDelta, -maxStep, maxStep);

    state[gate] = clamp(curr + boundedDelta, lo, hi);
    gateEffectiveN[gate] += decay;
  };

  for (const ev of relevant) {
    const f = ev.features;
    if (!f) continue;
    const decay = decayFactor(ev.createdAt, nowMs);
    if (decay <= 1e-6) continue;

    if (ev.signalKind === "keep_anyway") {
      // False-positive loosening: strictly only for the specific calibratable gate
      if (ev.rejectedByGate === "sharpness") {
        const target = Math.min(state.sharpnessMin, f.sharpness - 0.03);
        applyStep("sharpnessMin", target, COST_FP, decay, ev.createdAt);
      } else if (ev.rejectedByGate === "blockiness") {
        const target = Math.max(state.blockinessMax, f.blockinessRatio + 0.02);
        applyStep("blockinessMax", target, COST_FP, decay, ev.createdAt);
      } else if (ev.rejectedByGate === "ai_slop") {
        const target = Math.max(state.aiSlopMax, f.aiSlopScore + 4.0);
        applyStep("aiSlopMax", target, COST_FP, decay, ev.createdAt);
      } else if (ev.rejectedByGate === "jpeg_density") {
        const target = Math.min(state.kbPerMpMin, f.kbPerMp - 4.0);
        applyStep("kbPerMpMin", target, COST_FP, decay, ev.createdAt);
      }
      continue;
    }

    // False-negative tightening on explicit technical truth flags
    if (ev.reason === "ai_slop") {
      // Attribution guardrail: only tighten aiSlopMax if aiSlopScore >= 25
      if (f.aiSlopScore >= 25) {
        const target = Math.min(state.aiSlopMax, f.aiSlopScore - 4.0);
        applyStep("aiSlopMax", target, COST_FN, decay, ev.createdAt);
      }
    } else if (ev.reason === "blurry_upscaled") {
      // Attribution guardrail: only tighten sharpnessMin if sharpness <= 0.85
      if (f.sharpness <= 0.85) {
        const target = Math.max(state.sharpnessMin, f.sharpness + 0.04);
        applyStep("sharpnessMin", target, COST_FN, decay, ev.createdAt);
      }
    } else if (ev.reason === "compression_artifacts") {
      // Attribution guardrails for blockiness and JPEG density
      if (f.blockinessRatio >= 1.08) {
        const target = Math.min(state.blockinessMax, f.blockinessRatio - 0.02);
        applyStep("blockinessMax", target, COST_FN, decay, ev.createdAt);
      }
      if (f.isLossy && f.kbPerMp > 0 && f.kbPerMp <= 160) {
        const target = Math.max(state.kbPerMpMin, f.kbPerMp + 5.0);
        applyStep("kbPerMpMin", target, COST_FN, decay, ev.createdAt);
      }
    }
  }

  // Final strict clamp & clean precision formatting
  const finalize = (gate: CalibratableGateId, decimals: number): number => {
    if (resetGates?.has(gate) || gateEffectiveN[gate] === 0) {
      return defaults[gate];
    }
    const [lo, hi] = bounds[gate];
    return clamp(roundTo(state[gate], decimals), lo, hi);
  };

  return {
    sharpnessMin: finalize("sharpnessMin", 3),
    blockinessMax: finalize("blockinessMax", 3),
    aiSlopMax: finalize("aiSlopMax", 1),
    kbPerMpMin: finalize("kbPerMpMin", 1),
    gateEffectiveN: {
      sharpnessMin: roundTo(gateEffectiveN.sharpnessMin, 2),
      blockinessMax: roundTo(gateEffectiveN.blockinessMax, 2),
      aiSlopMax: roundTo(gateEffectiveN.aiSlopMax, 2),
      kbPerMpMin: roundTo(gateEffectiveN.kbPerMpMin, 2),
    },
  };
}
