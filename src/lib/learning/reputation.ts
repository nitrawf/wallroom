import type {
  DiscoveryCandidate,
  EntityReputationRecord,
  FeedbackEventRecord,
} from "../types";
import { HALF_LIFE_MS } from "./thresholds";

export type EntityKind = "uploader" | "tag" | "domain";

export interface EntityKeyDescriptor {
  entityKey: string;
  kind: EntityKind;
  displayName: string;
}

export interface EntityRiskAssessment {
  meanRisk: number;
  lb90: number;
  shouldCaution: boolean;
  shouldAutoFilter: boolean;
}

export interface EntityEventDelta {
  aiSlop: number;
  lowTech: number;
  clean: number;
  tastePos: number;
  tasteNeg: number;
}

export const ENTITY_BETA_PRIORS: Record<EntityKind, { a0: number; b0: number }> = {
  uploader: { a0: 0.6, b0: 5.4 },
  domain: { a0: 0.8, b0: 7.2 },
  tag: { a0: 0.5, b0: 9.5 },
};

const GENERIC_TAGS = new Set([
  "4k",
  "5k",
  "8k",
  "2k",
  "hd",
  "uhd",
  "fhd",
  "qhd",
  "wallpaper",
  "wallpapers",
  "desktop",
  "background",
  "backgrounds",
  "16:9",
  "16:10",
  "21:9",
  "3840x2160",
  "2560x1440",
  "5120x2880",
  "3440x1440",
  "1920x1080",
  "high resolution",
  "highres",
]);

// ---------------------------------------------------------------------------
// Exact Beta Distribution Lower Quantile via Regularized Incomplete Beta
// ---------------------------------------------------------------------------

const LANCZOS_COEFFS = [
  76.18009172947146,
  -86.50532032941677,
  24.01409824083091,
  -1.231739572450155,
  0.001208650973866179,
  -0.000005395239384953,
];

function logGamma(z: number): number {
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < LANCZOS_COEFFS.length; j++) {
    y += 1.0;
    ser += LANCZOS_COEFFS[j] / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/**
 * Lentz's continued fraction for the regularized incomplete beta function.
 */
function betacf(a: number, b: number, x: number): number {
  const MAX_ITER = 200;
  const EPS = 3e-10;
  const FPMIN = 1e-30;

  const qab = a + b;
  const qap = a + 1.0;
  const qam = a - 1.0;

  let c = 1.0;
  let d = 1.0 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1.0 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1.0 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1.0 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1.0 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1.0 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1.0 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1.0 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1.0) < EPS) {
      break;
    }
  }
  return h;
}

/**
 * Regularized incomplete beta function I_x(a, b) = CDF of Beta(a, b) at x.
 */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (!(a > 0) || !(b > 0)) return 0;

  const logBt =
    logGamma(a + b) -
    logGamma(a) -
    logGamma(b) +
    a * Math.log(x) +
    b * Math.log(1.0 - x);
  const bt = Math.exp(logBt);

  if (x < (a + 1.0) / (a + b + 2.0)) {
    return Math.min(1, Math.max(0, (bt * betacf(a, b, x)) / a));
  }
  return Math.min(1, Math.max(0, 1.0 - (bt * betacf(b, a, 1.0 - x)) / b));
}

/**
 * Exact p-quantile of Beta(a, b) via monotone bisection on betaCdf.
 */
export function betaQuantile(p: number, a: number, b: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  if (!(a > 0) || !(b > 0)) return 0;

  let lo = 0.0;
  let hi = 1.0;
  for (let i = 0; i < 28; i++) {
    const mid = 0.5 * (lo + hi);
    if (betaCdf(mid, a, b) < p) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

// ---------------------------------------------------------------------------
// Time Decay & Risk Computation
// ---------------------------------------------------------------------------

export function computeDecayFactor(fromMs: number, toMs: number): number {
  const ageMs = Math.max(0, toMs - (Number.isFinite(fromMs) ? fromMs : toMs));
  return Math.pow(0.5, ageMs / HALF_LIFE_MS);
}

/**
 * Return a copy of an EntityReputationRecord lazily decayed to `nowMs` with 180d half-life.
 */
export function decayReputationRecord(
  rec: EntityReputationRecord,
  nowMs: number = Date.now(),
): EntityReputationRecord {
  const last = Number.isFinite(rec.lastDecayedAt) ? rec.lastDecayedAt : nowMs;
  const factor = computeDecayFactor(last, nowMs);
  if (factor >= 0.999999) {
    return { ...rec };
  }
  return {
    ...rec,
    aiSlopWeight: rec.aiSlopWeight * factor,
    lowTechWeight: rec.lowTechWeight * factor,
    cleanWeight: rec.cleanWeight * factor,
    tastePosWeight: rec.tastePosWeight * factor,
    tasteNegWeight: rec.tasteNegWeight * factor,
    lastDecayedAt: nowMs,
  };
}

/**
 * Compute Empirical Bayes Beta-Binomial entity risk and action flags.
 *
 * - `userPinnedTrust === "trusted"` -> zero risk, never cautioned/filtered.
 * - `userPinnedTrust === "muted"` -> full risk, always auto-filtered.
 * - Otherwise uses lazy 180d exponential decay + Beta(a0 + bad, b0 + clean):
 *   `shouldCaution = lb90 >= 0.25 && aiSlopWeight >= 2.5`
 *   `shouldAutoFilter = lb90 >= 0.50 && aiSlopWeight >= 5.0`
 */
export function computeEntityRisk(
  rec: EntityReputationRecord,
  nowMs: number = Date.now(),
): EntityRiskAssessment {
  if (rec.userPinnedTrust === "trusted") {
    return {
      meanRisk: 0,
      lb90: 0,
      shouldCaution: false,
      shouldAutoFilter: false,
    };
  }
  if (rec.userPinnedTrust === "muted") {
    return {
      meanRisk: 1,
      lb90: 1,
      shouldCaution: true,
      shouldAutoFilter: true,
    };
  }

  const decayed = decayReputationRecord(rec, nowMs);
  const prior = ENTITY_BETA_PRIORS[decayed.kind] ?? ENTITY_BETA_PRIORS.uploader;
  const aiSlopWeight = Math.max(0, decayed.aiSlopWeight);
  const lowTechWeight = Math.max(0, decayed.lowTechWeight);
  const cleanWeight = Math.max(0, decayed.cleanWeight);

  const alpha = prior.a0 + aiSlopWeight + 0.25 * lowTechWeight;
  const beta = prior.b0 + cleanWeight;
  const meanRisk = alpha / (alpha + beta);
  const lb90 = betaQuantile(0.10, alpha, beta);

  const shouldCaution = lb90 >= 0.25 && aiSlopWeight >= 2.5;
  const shouldAutoFilter = lb90 >= 0.50 && aiSlopWeight >= 5.0;

  return {
    meanRisk: Math.round(meanRisk * 10000) / 10000,
    lb90: Math.round(lb90 * 10000) / 10000,
    shouldCaution,
    shouldAutoFilter,
  };
}

// ---------------------------------------------------------------------------
// Entity Key Extraction & Event Delta Helpers
// ---------------------------------------------------------------------------

function normalizeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(withScheme).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./, "")
      .split(/[/?#]/)[0]
      .trim();
  }
}

function extractEntityKeysFromProvenance(
  provider: string,
  prov?: { uploader?: string; sourceDomain?: string; tags?: string[] },
): EntityKeyDescriptor[] {
  if (!prov) return [];
  const out: EntityKeyDescriptor[] = [];
  const seen = new Set<string>();

  if (typeof prov.uploader === "string" && prov.uploader.trim().length > 0) {
    const displayName = prov.uploader.trim();
    const norm = displayName.toLowerCase();
    const entityKey = `uploader:${provider}:${norm}`;
    if (!seen.has(entityKey)) {
      seen.add(entityKey);
      out.push({ entityKey, kind: "uploader", displayName });
    }
  }

  if (typeof prov.sourceDomain === "string" && prov.sourceDomain.trim().length > 0) {
    const domain = normalizeDomain(prov.sourceDomain);
    if (domain && !domain.includes("localhost") && domain.includes(".")) {
      const entityKey = `domain:${domain}`;
      if (!seen.has(entityKey)) {
        seen.add(entityKey);
        out.push({ entityKey, kind: "domain", displayName: domain });
      }
    }
  }

  if (Array.isArray(prov.tags)) {
    let addedTags = 0;
    for (const rawTag of prov.tags) {
      if (addedTags >= 12) break;
      if (typeof rawTag !== "string") continue;
      const clean = rawTag.trim();
      const norm = clean.toLowerCase();
      if (!norm || norm.length < 2 || GENERIC_TAGS.has(norm)) continue;
      const entityKey = `tag:${norm}`;
      if (!seen.has(entityKey)) {
        seen.add(entityKey);
        out.push({ entityKey, kind: "tag", displayName: clean });
        addedTags++;
      }
    }
  }

  return out;
}

export function extractEntityKeysFromCandidate(
  candidate: DiscoveryCandidate,
): EntityKeyDescriptor[] {
  return extractEntityKeysFromProvenance(candidate.provider, candidate.provenance);
}

export function extractEntityKeysFromEvent(ev: FeedbackEventRecord): EntityKeyDescriptor[] {
  return extractEntityKeysFromProvenance(ev.provider, ev.provenanceEntities);
}

/**
 * Compute per-entity reputation deltas for a feedback event.
 * Subjective taste flags (`not_my_taste`, `cluttered_wallpaper`) and `off_topic`
 * NEVER add AI slop or low-tech penalties.
 */
export function computeEventEntityDelta(
  ev: Pick<FeedbackEventRecord, "signalKind" | "reason">,
  kind: EntityKind,
): EntityEventDelta {
  if (ev.signalKind === "explicit") {
    switch (ev.reason) {
      case "ai_slop":
        return {
          aiSlop: kind === "uploader" ? 1.8 : kind === "domain" ? 1.5 : 1.0,
          lowTech: 0,
          clean: 0,
          tastePos: 0,
          tasteNeg: 0,
        };
      case "blurry_upscaled":
      case "compression_artifacts":
        return {
          aiSlop: 0,
          lowTech: kind === "uploader" ? 1.2 : 1.0,
          clean: 0,
          tastePos: 0,
          tasteNeg: 0,
        };
      case "great_wallpaper":
        return { aiSlop: 0, lowTech: 0, clean: 1.0, tastePos: 1.0, tasteNeg: 0 };
      case "not_my_taste":
      case "cluttered_wallpaper":
        return { aiSlop: 0, lowTech: 0, clean: 0, tastePos: 0, tasteNeg: 1.0 };
      case "off_topic":
      default:
        return { aiSlop: 0, lowTech: 0, clean: 0, tastePos: 0, tasteNeg: 0 };
    }
  }

  switch (ev.signalKind) {
    case "download":
      return { aiSlop: 0, lowTech: 0, clean: 1.0, tastePos: 1.0, tasteNeg: 0 };
    case "save_pin":
      return { aiSlop: 0, lowTech: 0, clean: 0.85, tastePos: 0.85, tasteNeg: 0 };
    case "keep_anyway":
      return { aiSlop: 0, lowTech: 0, clean: 0.75, tastePos: 0.3, tasteNeg: 0 };
    case "zoom_1to1_confirm":
      return { aiSlop: 0, lowTech: 0, clean: 0.6, tastePos: 0.25, tasteNeg: 0 };
    case "open_darkroom":
      return { aiSlop: 0, lowTech: 0, clean: 0.2, tastePos: 0.35, tasteNeg: 0 };
    case "zoom_1to1_bounce":
      return { aiSlop: 0, lowTech: 0.25, clean: 0, tastePos: 0, tasteNeg: 0 };
    case "unpin":
      return { aiSlop: 0, lowTech: 0, clean: 0, tastePos: 0, tasteNeg: 0.4 };
    default:
      return { aiSlop: 0, lowTech: 0, clean: 0, tastePos: 0, tasteNeg: 0 };
  }
}

export function isNonZeroEntityDelta(delta: EntityEventDelta): boolean {
  return (
    delta.aiSlop !== 0 ||
    delta.lowTech !== 0 ||
    delta.clean !== 0 ||
    delta.tastePos !== 0 ||
    delta.tasteNeg !== 0
  );
}

/**
 * Apply (or subtract, when `scale < 0`) an event delta onto an EntityReputationRecord
 * after lazily decaying existing weights to `nowMs`.
 */
export function applyEntityEventDelta(
  existing: EntityReputationRecord | undefined,
  desc: EntityKeyDescriptor,
  delta: EntityEventDelta,
  opts: { nowMs: number; scale?: number; countDelta?: number },
): EntityReputationRecord {
  const { nowMs, scale = 1, countDelta = 1 } = opts;
  const base: EntityReputationRecord = existing
    ? decayReputationRecord(existing, nowMs)
    : {
        entityKey: desc.entityKey,
        kind: desc.kind,
        displayName: desc.displayName,
        aiSlopWeight: 0,
        lowTechWeight: 0,
        cleanWeight: 0,
        tastePosWeight: 0,
        tasteNegWeight: 0,
        eventCount: 0,
        lastDecayedAt: nowMs,
        updatedAt: nowMs,
      };

  return {
    ...base,
    displayName: desc.displayName || base.displayName,
    aiSlopWeight: Math.max(0, base.aiSlopWeight + delta.aiSlop * scale),
    lowTechWeight: Math.max(0, base.lowTechWeight + delta.lowTech * scale),
    cleanWeight: Math.max(0, base.cleanWeight + delta.clean * scale),
    tastePosWeight: Math.max(0, base.tastePosWeight + delta.tastePos * scale),
    tasteNegWeight: Math.max(0, base.tasteNegWeight + delta.tasteNeg * scale),
    eventCount: Math.max(0, base.eventCount + countDelta),
    lastDecayedAt: nowMs,
    updatedAt: nowMs,
  };
}
