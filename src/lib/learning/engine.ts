import type {
  CalibratableGateId,
  DiscoveryCandidate,
  EntityReputationRecord,
  ExplicitFeedbackReason,
  FeedbackEventRecord,
  ImplicitSignalKind,
  LearnedProfileModel,
  LearnedThresholds,
  LearningRankingAdjustment,
  MediaProfile,
  PairwisePrefRecord,
  QualityReport,
  RejectGateId,
} from "../types";
import {
  clearAllLearningStores,
  clearPairwisePrefs,
  deleteEntityReputation,
  getStorageResetEpoch,
  loadEntityReputations,
  loadFeedbackEvents,
  loadLearnedModel,
  loadPairwisePrefs,
  saveEntityReputation,
  saveFeedbackEvent,
  saveLearnedModel,
  savePairwisePrefs,
  updateFeedbackEventReason,
} from "../storage";
import {
  ALL_MEDIA_PROFILES,
  ANALYZER_VERSION,
  TASTE_FEATURE_DIM,
  TASTE_FEATURE_LABELS,
  TECH_FEATURE_DIM,
  buildFallbackSnapshot,
  buildKnnPrototypeVector,
  buildTasteFeatureVector,
  buildTechFeatureVector,
  extractFeedbackSnapshot,
  resolveMediaProfile,
} from "./features";
import {
  DEFAULT_PROFILE_THRESHOLDS,
  HALF_LIFE_MS,
  replayProfileThresholds,
} from "./thresholds";
import {
  computeRbfKnnScore,
  fitBayesianLogisticIRLS,
  predictProbitCalibrated,
  type WeightedBinarySample,
} from "./logistic";
import {
  applyEntityEventDelta,
  computeDecayFactor,
  computeEntityRisk,
  computeEventEntityDelta,
  extractEntityKeysFromCandidate,
  extractEntityKeysFromEvent,
  isNonZeroEntityDelta,
  type EntityKind,
} from "./reputation";

// ---------------------------------------------------------------------------
// Public Summary Types
// ---------------------------------------------------------------------------

export interface TasteTendencyItem {
  featureKey: string;
  label: string;
  delta: number;
}

export interface ProfileThresholdSummary {
  profile: MediaProfile;
  thresholds: LearnedThresholds;
  defaults: LearnedThresholds;
  learnedThresholds: LearnedThresholds;
  defaultThresholds: LearnedThresholds;
  gateEffectiveN: Record<CalibratableGateId, number>;
  techEffectiveN: number;
  tasteEffectiveN: number;
  techN: number;
  tasteN: number;
  topTasteTendencies: TasteTendencyItem[];
  eventCount: number;
}

export interface TasteInsightItem {
  key: string;
  name: string;
  label: string;
  weight: number;
  direction: "positive" | "negative";
}

export interface EntitySummaryItem {
  entityKey: string;
  kind: EntityKind;
  displayName: string;
  meanRisk: number;
  lb90: number;
  shouldCaution: boolean;
  shouldAutoFilter: boolean;
  aiSlopWeight: number;
  cleanWeight: number;
  eventCount: number;
  userPinnedTrust?: "muted" | "trusted";
}

export interface LearningSummary {
  paused: boolean;
  totalFeedback: number;
  totalPairwise: number;
  explicitCount: number;
  implicitCount: number;
  pairwiseCount: number;
  profiles: Record<MediaProfile, ProfileThresholdSummary>;
  topTasteLikes: TasteInsightItem[];
  topTasteDislikes: TasteInsightItem[];
  entities: EntitySummaryItem[];
  flaggedEntities: EntitySummaryItem[];
  allEntities: EntitySummaryItem[];
  lastUpdatedAt: number | null;
}

// ---------------------------------------------------------------------------
// Constants & Priors
// ---------------------------------------------------------------------------

const TECH_PARAM_DIM = TECH_FEATURE_DIM + 1; // 16 features + 1 trailing bias
const TASTE_PARAM_DIM = TASTE_FEATURE_DIM + 1; // 12 features + 1 trailing bias

const TECH_PRIOR_WEIGHTS: number[] = new Array<number>(TECH_PARAM_DIM).fill(0);
const TECH_PRIOR_PRECISION: number[] = new Array<number>(TECH_PARAM_DIM)
  .fill(2.5)
  .map((v, i) => (i === TECH_PARAM_DIM - 1 ? 1.5 : v));

const TASTE_PRIOR_WEIGHTS: number[] = new Array<number>(TASTE_PARAM_DIM).fill(0);
const TASTE_PRIOR_PRECISION: number[] = new Array<number>(TASTE_PARAM_DIM)
  .fill(2.0)
  .map((v, i) => (i === TASTE_PARAM_DIM - 1 ? 1.5 : v));

const MAX_EXEMPLARS_PER_POLARITY = 120;
const MAX_PAIRWISE_LOSERS_PER_ACTION = 8;
const MAX_SESSION_PROMPTS = 2;
const IMPLICIT_DEDUPE_WINDOW_MS = 60_000;

const IMMUTABLE_FORENSIC_GATES = new Set<RejectGateId>([
  "forensics_ai",
  "forensics_upscaler",
]);

// ---------------------------------------------------------------------------
// Lazy In-Memory Engine Cache
// ---------------------------------------------------------------------------

let hydrated = false;
let hydratedEpoch = -1;
let hydrationPromise: Promise<void> | null = null;

let learningPaused = false;
let cachedEvents: FeedbackEventRecord[] = [];
let cachedPairwise: PairwisePrefRecord[] = [];
let cachedEntities = new Map<string, EntityReputationRecord>();
let cachedModels = new Map<MediaProfile | "global_taste", LearnedProfileModel>();

let gateResetSinceMs = new Map<MediaProfile, Partial<Record<CalibratableGateId, number>>>();
let tasteResetAtMs = 0;

let sessionPromptsShown = 0;
let sessionPromptedUids = new Set<string>();
let recentImplicitStamp = new Map<string, number>();

let idCounter = 0;
let lastMonotonicNow = 0;

function nextMonotonicNow(): number {
  const now = Date.now();
  lastMonotonicNow = now > lastMonotonicNow ? now : lastMonotonicNow + 1;
  return lastMonotonicNow;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function makeEventId(prefix: string, uid: string, nowMs: number): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const rand = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `${prefix}:${nowMs}:${idCounter}:${rand}:${uid.slice(0, 24)}`;
}

function makeDefaultModel(profileKey: MediaProfile | "global_taste"): LearnedProfileModel {
  const baseProfile: MediaProfile = profileKey === "global_taste" ? "photo" : profileKey;
  const defaults = DEFAULT_PROFILE_THRESHOLDS[baseProfile];
  return {
    profileKey,
    updatedAt: 0,
    techEffectiveN: 0,
    tasteEffectiveN: 0,
    thresholds: {
      ...defaults,
      gateEffectiveN: {
        sharpnessMin: 0,
        blockinessMax: 0,
        aiSlopMax: 0,
        kbPerMpMin: 0,
      },
    },
    techModel: {
      weights: [...TECH_PRIOR_WEIGHTS],
      precisionDiag: [...TECH_PRIOR_PRECISION],
    },
    tasteModel: {
      weights: [...TASTE_PRIOR_WEIGHTS],
      precisionDiag: [...TASTE_PRIOR_PRECISION],
      exemplarsPos: [],
      exemplarsNeg: [],
    },
  };
}

function resetInMemoryEngineState(resetPause: boolean): void {
  hydrated = false;
  hydrationPromise = null;
  cachedEvents = [];
  cachedPairwise = [];
  cachedEntities = new Map();
  cachedModels = new Map();
  gateResetSinceMs = new Map();
  tasteResetAtMs = 0;
  sessionPromptsShown = 0;
  sessionPromptedUids = new Set();
  recentImplicitStamp = new Map();
  if (resetPause) {
    learningPaused = false;
  }
}

async function ensureHydrated(): Promise<void> {
  const currentEpoch = getStorageResetEpoch();
  if (hydrated && hydratedEpoch === currentEpoch) {
    return;
  }

  if (hydratedEpoch !== currentEpoch && hydratedEpoch !== -1) {
    resetInMemoryEngineState(true);
  }

  if (hydrationPromise) {
    return hydrationPromise;
  }

  hydrationPromise = (async () => {
    const epochAtStart = getStorageResetEpoch();
    const [events, pairwise, entities, globalModel, photoM, animeM, artM, digitalM] =
      await Promise.all([
        loadFeedbackEvents(),
        loadPairwisePrefs(),
        loadEntityReputations(),
        loadLearnedModel("global_taste"),
        loadLearnedModel("photo"),
        loadLearnedModel("anime"),
        loadLearnedModel("art"),
        loadLearnedModel("digital"),
      ]);

    cachedEvents = events;
    cachedPairwise = pairwise;
    cachedEntities = new Map(entities.map((e) => [e.entityKey, e]));

    cachedModels = new Map<MediaProfile | "global_taste", LearnedProfileModel>();
    cachedModels.set("global_taste", globalModel ?? makeDefaultModel("global_taste"));
    cachedModels.set("photo", photoM ?? makeDefaultModel("photo"));
    cachedModels.set("anime", animeM ?? makeDefaultModel("anime"));
    cachedModels.set("art", artM ?? makeDefaultModel("art"));
    cachedModels.set("digital", digitalM ?? makeDefaultModel("digital"));

    // If raw logs exist without persisted models, lazily reconstruct models
    if (
      (cachedEvents.length > 0 || cachedPairwise.length > 0) &&
      !globalModel &&
      !photoM &&
      !animeM &&
      !artM &&
      !digitalM
    ) {
      await refitAllModels(Date.now());
    }

    hydrated = true;
    hydratedEpoch = epochAtStart;
    hydrationPromise = null;
  })();

  return hydrationPromise;
}

// ---------------------------------------------------------------------------
// Model Fitting (Strictly Separated Axes x Profiles)
// ---------------------------------------------------------------------------

function collectTechSamples(
  profile: MediaProfile,
  events: FeedbackEventRecord[],
  nowMs: number,
): WeightedBinarySample[] {
  const samples: WeightedBinarySample[] = [];
  for (const ev of events) {
    if (ev.mediaProfile !== profile || !ev.features) continue;

    let y: 1 | -1 | null = null;
    let baseWeight = 0;

    if (ev.signalKind === "explicit") {
      switch (ev.reason) {
        case "ai_slop":
          y = -1;
          baseWeight = 1.5;
          break;
        case "blurry_upscaled":
        case "compression_artifacts":
          y = -1;
          baseWeight = 1.3;
          break;
        case "great_wallpaper":
          y = 1;
          baseWeight = 1.2;
          break;
        case "not_my_taste":
        case "off_topic":
        case "cluttered_wallpaper":
        default:
          // Strictly excluded from technical model!
          continue;
      }
    } else {
      switch (ev.signalKind) {
        case "download":
          y = 1;
          baseWeight = 1.0;
          break;
        case "save_pin":
          y = 1;
          baseWeight = 0.85;
          break;
        case "keep_anyway":
          if (ev.rejectedByGate && IMMUTABLE_FORENSIC_GATES.has(ev.rejectedByGate)) {
            continue;
          }
          y = 1;
          baseWeight = 0.9;
          break;
        case "zoom_1to1_confirm":
          y = 1;
          baseWeight = 0.7;
          break;
        case "zoom_1to1_bounce":
          y = -1;
          baseWeight = 0.35;
          break;
        default:
          continue;
      }
    }

    if (y === null || baseWeight <= 0) continue;
    const decay = Math.pow(0.5, Math.max(0, nowMs - ev.createdAt) / HALF_LIFE_MS);
    const weight = baseWeight * decay;
    if (weight <= 1e-4) continue;

    // Pass 0 for entityRiskLogit during training to prevent target leakage from
    // entity reputation back into pixel-level technical weights.
    const x = buildTechFeatureVector(ev.features, profile, 0);
    samples.push({ x, y, weight });
  }
  return samples;
}

interface CollectedTasteData {
  samples: WeightedBinarySample[];
  exemplarsPos: Array<{ u: number[]; w: number; t: number; uid: string }>;
  exemplarsNeg: Array<{ u: number[]; w: number; t: number; uid: string }>;
}

function collectTasteData(
  profileFilter: MediaProfile | null,
  events: FeedbackEventRecord[],
  pairwise: PairwisePrefRecord[],
  nowMs: number,
): CollectedTasteData {
  const samples: WeightedBinarySample[] = [];
  const exemplarsPos: Array<{ u: number[]; w: number; t: number; uid: string }> = [];
  const exemplarsNeg: Array<{ u: number[]; w: number; t: number; uid: string }> = [];

  for (const ev of events) {
    if (ev.createdAt <= tasteResetAtMs) continue;
    if (profileFilter !== null && ev.mediaProfile !== profileFilter) continue;
    if (!ev.features) continue;

    let y: 1 | -1 | null = null;
    let baseWeight = 0;
    let addExemplar = false;

    if (ev.signalKind === "explicit") {
      switch (ev.reason) {
        case "great_wallpaper":
          y = 1;
          baseWeight = 1.4;
          addExemplar = true;
          break;
        case "not_my_taste":
          y = -1;
          baseWeight = 1.3;
          addExemplar = true;
          break;
        case "cluttered_wallpaper":
          y = -1;
          baseWeight = 1.1;
          addExemplar = true;
          break;
        case "ai_slop":
        case "blurry_upscaled":
        case "compression_artifacts":
        case "off_topic":
        default:
          // Technical defects & off-topic mismatches do not represent aesthetic taste
          continue;
      }
    } else {
      switch (ev.signalKind) {
        case "download":
          y = 1;
          baseWeight = 1.2;
          addExemplar = true;
          break;
        case "save_pin":
          y = 1;
          baseWeight = 1.0;
          addExemplar = true;
          break;
        case "open_darkroom":
          y = 1;
          baseWeight = 0.45;
          break;
        case "zoom_1to1_confirm":
          y = 1;
          baseWeight = 0.4;
          break;
        case "unpin":
          y = -1;
          baseWeight = 0.5;
          addExemplar = true;
          break;
        default:
          continue;
      }
    }

    if (y === null || baseWeight <= 0) continue;
    const decay = Math.pow(0.5, Math.max(0, nowMs - ev.createdAt) / HALF_LIFE_MS);
    const weight = baseWeight * decay;
    if (weight <= 1e-4) continue;

    const x = buildTasteFeatureVector(ev.features, ev.mediaProfile);
    // Pointwise samples have length 12; fitBayesianLogisticIRLS appends trailing 1.0 bias
    samples.push({ x, y, weight });

    if (addExemplar) {
      const u = buildKnnPrototypeVector(ev.features);
      const ex = { u, w: baseWeight, t: ev.createdAt, uid: ev.uid };
      if (y === 1) {
        exemplarsPos.push(ex);
      } else {
        exemplarsNeg.push(ex);
      }
    }
  }

  for (const pw of pairwise) {
    if (pw.createdAt <= tasteResetAtMs) continue;
    if (profileFilter !== null && pw.mediaProfile !== profileFilter) continue;
    if (!Array.isArray(pw.diffTasteVec) || pw.diffTasteVec.length !== TASTE_FEATURE_DIM) continue;
    const decay = Math.pow(0.5, Math.max(0, nowMs - pw.createdAt) / HALF_LIFE_MS);
    const weight = pw.weight * decay;
    if (weight <= 1e-4) continue;

    // Pairwise Bradley-Terry difference vector: trailing 0.0 cancels intercept bias cleanly
    samples.push({
      x: [...pw.diffTasteVec, 0.0],
      y: 1,
      weight,
    });
  }

  const trimExemplars = (arr: Array<{ u: number[]; w: number; t: number; uid: string }>) => {
    if (arr.length <= MAX_EXEMPLARS_PER_POLARITY) return arr;
    return [...arr]
      .sort((a, b) => b.t - a.t)
      .slice(0, MAX_EXEMPLARS_PER_POLARITY);
  };

  return {
    samples,
    exemplarsPos: trimExemplars(exemplarsPos),
    exemplarsNeg: trimExemplars(exemplarsNeg),
  };
}

async function refitGlobalTasteModel(nowMs: number): Promise<LearnedProfileModel> {
  const tasteData = collectTasteData(null, cachedEvents, cachedPairwise, nowMs);
  const tasteFit = fitBayesianLogisticIRLS(
    tasteData.samples,
    TASTE_PRIOR_WEIGHTS,
    TASTE_PRIOR_PRECISION,
  );

  const model: LearnedProfileModel = {
    profileKey: "global_taste",
    updatedAt: nowMs,
    techEffectiveN: 0,
    tasteEffectiveN: tasteFit.effectiveN,
    thresholds: {
      ...DEFAULT_PROFILE_THRESHOLDS.photo,
      gateEffectiveN: {
        sharpnessMin: 0,
        blockinessMax: 0,
        aiSlopMax: 0,
        kbPerMpMin: 0,
      },
    },
    techModel: {
      weights: [...TECH_PRIOR_WEIGHTS],
      precisionDiag: [...TECH_PRIOR_PRECISION],
    },
    tasteModel: {
      weights: tasteFit.weights,
      precisionDiag: tasteFit.precisionDiag,
      exemplarsPos: tasteData.exemplarsPos,
      exemplarsNeg: tasteData.exemplarsNeg,
    },
  };

  cachedModels.set("global_taste", model);
  await saveLearnedModel(model);
  return model;
}

async function refitProfileModel(
  profile: MediaProfile,
  nowMs: number,
  globalTaste?: LearnedProfileModel,
): Promise<LearnedProfileModel> {
  const globalModel =
    globalTaste ?? cachedModels.get("global_taste") ?? makeDefaultModel("global_taste");

  const replayed = replayProfileThresholds(
    profile,
    cachedEvents,
    nowMs,
    undefined,
    gateResetSinceMs.get(profile),
  );

  const techSamples = collectTechSamples(profile, cachedEvents, nowMs);
  const techFit = fitBayesianLogisticIRLS(
    techSamples,
    TECH_PRIOR_WEIGHTS,
    TECH_PRIOR_PRECISION,
  );

  // Hierarchical shrinkage: profile taste shrinks toward global_taste posterior
  const tastePriorW =
    globalModel.tasteEffectiveN > 0
      ? globalModel.tasteModel.weights
      : TASTE_PRIOR_WEIGHTS;
  const tastePriorQ =
    globalModel.tasteEffectiveN > 0
      ? globalModel.tasteModel.precisionDiag.map((q) => Math.max(2.0, q))
      : TASTE_PRIOR_PRECISION;

  const tasteData = collectTasteData(profile, cachedEvents, cachedPairwise, nowMs);
  const tasteFit = fitBayesianLogisticIRLS(tasteData.samples, tastePriorW, tastePriorQ);

  const model: LearnedProfileModel = {
    profileKey: profile,
    updatedAt: nowMs,
    techEffectiveN: techFit.effectiveN,
    tasteEffectiveN: tasteFit.effectiveN,
    thresholds: replayed,
    techModel: {
      weights: techFit.weights,
      precisionDiag: techFit.precisionDiag,
    },
    tasteModel: {
      weights: tasteFit.weights,
      precisionDiag: tasteFit.precisionDiag,
      exemplarsPos: tasteData.exemplarsPos,
      exemplarsNeg: tasteData.exemplarsNeg,
    },
  };

  cachedModels.set(profile, model);
  await saveLearnedModel(model);
  return model;
}

async function refitAllModels(nowMs: number): Promise<void> {
  const globalModel = await refitGlobalTasteModel(nowMs);
  for (const profile of ALL_MEDIA_PROFILES) {
    await refitProfileModel(profile, nowMs, globalModel);
  }
}

// ---------------------------------------------------------------------------
// Feedback Recording APIs
// ---------------------------------------------------------------------------

function buildFeedbackRecord(opts: {
  candidate: DiscoveryCandidate;
  report?: QualityReport;
  signalKind: "explicit" | ImplicitSignalKind;
  reason?: ExplicitFeedbackReason;
  zoom1to1Ms?: number;
  nowMs: number;
  currentThresholds: LearnedThresholds;
}): FeedbackEventRecord {
  const { candidate, report, signalKind, reason, zoom1to1Ms, nowMs, currentThresholds } = opts;
  const profile = resolveMediaProfile(report, candidate);
  const features = report
    ? extractFeedbackSnapshot(report, candidate)
    : buildFallbackSnapshot(candidate);

  const verdict = report?.verdict ?? (report?.rejected ? "rejected" : "verified");
  const humanQualityScore = report?.humanQualityScore ?? report?.totalScore ?? 50;

  return {
    id: makeEventId(signalKind === "explicit" ? "exp" : signalKind, candidate.uid, nowMs),
    schemaVersion: 1,
    analyzerVersion: ANALYZER_VERSION,
    createdAt: nowMs,
    uid: candidate.uid,
    dhash: (report?.dhash ?? "").trim().toLowerCase(),
    provider: candidate.provider,
    mediaProfile: profile,
    signalKind,
    ...(reason ? { reason } : {}),
    ...(report?.rejectedByGate ? { rejectedByGate: report.rejectedByGate } : {}),
    ...(zoom1to1Ms !== undefined && Number.isFinite(zoom1to1Ms) ? { zoom1to1Ms } : {}),
    features,
    provenanceEntities: {
      ...(candidate.provenance?.uploader ? { uploader: candidate.provenance.uploader } : {}),
      ...(candidate.provenance?.sourceDomain
        ? { sourceDomain: candidate.provenance.sourceDomain }
        : {}),
      ...(candidate.provenance?.tags?.length
        ? { tags: candidate.provenance.tags.slice(0, 12) }
        : {}),
    },
    systemSnapshot: {
      verdict,
      humanQualityScore,
      sharpnessMinAtTime: currentThresholds.sharpnessMin,
      blockinessMaxAtTime: currentThresholds.blockinessMax,
      aiSlopMaxAtTime: currentThresholds.aiSlopMax,
    },
  };
}

async function applyEntitiesForNewEvent(ev: FeedbackEventRecord, nowMs: number): Promise<void> {
  const descriptors = extractEntityKeysFromEvent(ev);
  for (const desc of descriptors) {
    const delta = computeEventEntityDelta(ev, desc.kind);
    if (!isNonZeroEntityDelta(delta)) continue;
    const existing = cachedEntities.get(desc.entityKey);
    const updated = applyEntityEventDelta(existing, desc, delta, {
      nowMs,
      scale: 1,
      countDelta: 1,
    });
    cachedEntities.set(desc.entityKey, updated);
    await saveEntityReputation(updated);
  }
}

export async function recordExplicitFeedback(opts: {
  candidate: DiscoveryCandidate;
  report?: QualityReport;
  reason: ExplicitFeedbackReason;
  zoom1to1Ms?: number;
  query?: string;
}): Promise<FeedbackEventRecord> {
  await ensureHydrated();
  const nowMs = nextMonotonicNow();
  const profile = resolveMediaProfile(opts.report, opts.candidate);
  const currentThresholds =
    cachedModels.get(profile)?.thresholds ?? DEFAULT_PROFILE_THRESHOLDS[profile];

  // Note: `opts.query` is intentionally NOT stored in FeedbackEventRecord (zero-PII).
  const rec = buildFeedbackRecord({
    candidate: opts.candidate,
    report: opts.report,
    signalKind: "explicit",
    reason: opts.reason,
    zoom1to1Ms: opts.zoom1to1Ms,
    nowMs,
    currentThresholds,
  });

  if (learningPaused) {
    return rec;
  }

  cachedEvents.push(rec);
  if (cachedEvents.length > 2000) {
    cachedEvents = cachedEvents.slice(cachedEvents.length - 2000);
  }
  await saveFeedbackEvent(rec);
  await applyEntitiesForNewEvent(rec, nowMs);

  const globalModel = await refitGlobalTasteModel(nowMs);
  await refitProfileModel(profile, nowMs, globalModel);

  return rec;
}

export async function recordImplicitFeedback(opts: {
  candidate: DiscoveryCandidate;
  report?: QualityReport;
  signalKind: ImplicitSignalKind;
  zoom1to1Ms?: number;
}): Promise<FeedbackEventRecord | null> {
  await ensureHydrated();
  if (learningPaused) {
    return null;
  }
  if (!opts.report) {
    return null;
  }

  const nowMs = nextMonotonicNow();

  if (
    opts.signalKind === "zoom_1to1_confirm" &&
    opts.zoom1to1Ms !== undefined &&
    opts.zoom1to1Ms < 1500
  ) {
    return null;
  }

  // Deduplicate rapid repeated implicit signals on the same item
  const dedupeKey = `${opts.signalKind}:${opts.candidate.uid}`;
  const prevMs = recentImplicitStamp.get(dedupeKey);
  if (prevMs !== undefined && nowMs - prevMs < IMPLICIT_DEDUPE_WINDOW_MS) {
    return null;
  }
  recentImplicitStamp.set(dedupeKey, nowMs);
  if (recentImplicitStamp.size > 500) {
    const cutoff = nowMs - IMPLICIT_DEDUPE_WINDOW_MS;
    for (const [k, t] of recentImplicitStamp) {
      if (t < cutoff) recentImplicitStamp.delete(k);
    }
  }

  const profile = resolveMediaProfile(opts.report, opts.candidate);
  const currentThresholds =
    cachedModels.get(profile)?.thresholds ?? DEFAULT_PROFILE_THRESHOLDS[profile];

  const rec = buildFeedbackRecord({
    candidate: opts.candidate,
    report: opts.report,
    signalKind: opts.signalKind,
    zoom1to1Ms: opts.zoom1to1Ms,
    nowMs,
    currentThresholds,
  });

  cachedEvents.push(rec);
  if (cachedEvents.length > 2000) {
    cachedEvents = cachedEvents.slice(cachedEvents.length - 2000);
  }
  await saveFeedbackEvent(rec);
  await applyEntitiesForNewEvent(rec, nowMs);

  const globalModel = await refitGlobalTasteModel(nowMs);
  await refitProfileModel(profile, nowMs, globalModel);

  return rec;
}

/**
 * Exactly upgrade an existing feedback event's explicit reason (e.g. hiding as
 * `not_my_taste` and then clicking "AI Slop" in the confirmation toast).
 * Reverses the prior entity delta, applies the new delta, and refits models cleanly.
 */
export async function upgradeFeedbackReason(
  eventId: string,
  reason: ExplicitFeedbackReason,
): Promise<void> {
  await ensureHydrated();
  const idx = cachedEvents.findIndex((e) => e.id === eventId);
  if (idx === -1) return;

  const oldEvent = cachedEvents[idx];
  if (oldEvent.signalKind === "explicit" && oldEvent.reason === reason) {
    return;
  }

  const nowMs = nextMonotonicNow();
  const updated = await updateFeedbackEventReason(eventId, reason);
  if (!updated) return;

  cachedEvents[idx] = updated;

  // Exact entity reputation reversal + re-application
  const descriptors = extractEntityKeysFromEvent(oldEvent);
  const decay = computeDecayFactor(oldEvent.createdAt, nowMs);

  for (const desc of descriptors) {
    const oldDelta = computeEventEntityDelta(oldEvent, desc.kind);
    const newDelta = computeEventEntityDelta(updated, desc.kind);
    const hadOld = isNonZeroEntityDelta(oldDelta);
    const hasNew = isNonZeroEntityDelta(newDelta);
    if (!hadOld && !hasNew) continue;

    let rec = cachedEntities.get(desc.entityKey);
    if (hadOld && rec) {
      rec = applyEntityEventDelta(rec, desc, oldDelta, {
        nowMs,
        scale: -decay,
        countDelta: -1,
      });
    }
    if (hasNew) {
      rec = applyEntityEventDelta(rec, desc, newDelta, {
        nowMs,
        scale: decay,
        countDelta: 1,
      });
    }
    if (rec) {
      cachedEntities.set(desc.entityKey, rec);
      await saveEntityReputation(rec);
    }
  }

  const globalModel = await refitGlobalTasteModel(nowMs);
  await refitProfileModel(updated.mediaProfile, nowMs, globalModel);
}

/**
 * Record implicit Bradley-Terry pairwise preferences when a user picks (downloads/pins)
 * one wallpaper over other viewed non-rejected wallpapers in the same session.
 */
export async function recordSessionPairwise(opts: {
  sessionId: string;
  mediaProfile: MediaProfile;
  winner: { uid: string; report: QualityReport; candidate: DiscoveryCandidate };
  losers: Array<{
    uid: string;
    report: QualityReport;
    candidate: DiscoveryCandidate;
    fromLightbox?: boolean;
  }>;
}): Promise<void> {
  await ensureHydrated();
  if (learningPaused) return;
  if (!opts.losers || opts.losers.length === 0) return;

  const validLosers = opts.losers
    .filter((l) => l && l.uid !== opts.winner.uid && !l.report.rejected)
    .slice(0, MAX_PAIRWISE_LOSERS_PER_ACTION);
  if (validLosers.length === 0) return;

  const nowMs = nextMonotonicNow();
  const winSnap = extractFeedbackSnapshot(opts.winner.report, opts.winner.candidate);
  const winVec = buildTasteFeatureVector(winSnap, opts.mediaProfile);
  const normScale = 1.0 / Math.sqrt(validLosers.length);

  const records: PairwisePrefRecord[] = [];
  for (let i = 0; i < validLosers.length; i++) {
    const loser = validLosers[i];
    const loseSnap = extractFeedbackSnapshot(loser.report, loser.candidate);
    const loseVec = buildTasteFeatureVector(loseSnap, opts.mediaProfile);
    const diffTasteVec = winVec.map((v, k) => round4(v - loseVec[k]));

    // Skip near-identical pairs with zero taste contrast
    let normSq = 0;
    for (let k = 0; k < diffTasteVec.length; k++) {
      normSq += diffTasteVec[k] * diffTasteVec[k];
    }
    if (normSq < 1e-6) continue;

    const baseW = loser.fromLightbox ? 0.65 : 0.35;
    records.push({
      id: `pw:${opts.sessionId}:${opts.winner.uid}:${loser.uid}:${nowMs}:${i}`,
      createdAt: nowMs,
      mediaProfile: opts.mediaProfile,
      sessionId: opts.sessionId,
      winnerUid: opts.winner.uid,
      loserUid: loser.uid,
      weight: round4(baseW * normScale),
      diffTasteVec,
    });
  }

  if (records.length === 0) return;

  cachedPairwise.push(...records);
  if (cachedPairwise.length > 1500) {
    cachedPairwise = cachedPairwise.slice(cachedPairwise.length - 1500);
  }
  await savePairwisePrefs(records);

  const globalModel = await refitGlobalTasteModel(nowMs);
  await refitProfileModel(opts.mediaProfile, nowMs, globalModel);
}

// ---------------------------------------------------------------------------
// Inference & Calibration Query APIs
// ---------------------------------------------------------------------------

export async function getLearnedThresholdsForProfile(
  profile: MediaProfile,
): Promise<LearnedThresholds> {
  await ensureHydrated();
  if (learningPaused || cachedEvents.length === 0) {
    return { ...DEFAULT_PROFILE_THRESHOLDS[profile] };
  }
  const model = cachedModels.get(profile);
  if (!model) {
    return { ...DEFAULT_PROFILE_THRESHOLDS[profile] };
  }
  return {
    sharpnessMin: model.thresholds.sharpnessMin,
    blockinessMax: model.thresholds.blockinessMax,
    aiSlopMax: model.thresholds.aiSlopMax,
    kbPerMpMin: model.thresholds.kbPerMpMin,
  };
}

export async function evaluateCandidateWithLearning(
  candidate: DiscoveryCandidate,
  report: QualityReport,
): Promise<LearningRankingAdjustment> {
  await ensureHydrated();

  const baseScore = report.humanQualityScore ?? report.totalScore ?? 50;
  const profile = resolveMediaProfile(report, candidate);
  const nowMs = Date.now();

  if (learningPaused) {
    return {
      calibratedTechScore: baseScore,
      tasteDelta: 0,
      finalRankScore: baseScore,
      entityRisk: 0,
      entityAutoReject: false,
      activeUncertainty: 0,
    };
  }

  const totalFeedback = cachedEvents.length + cachedPairwise.length;
  const hasAnyPinnedEntity = Array.from(cachedEntities.values()).some(
    (e) => e.userPinnedTrust === "muted",
  );

  // Strict cold-start invariant: when totalFeedback === 0 and no manual entity mute
  if (totalFeedback === 0 && !hasAnyPinnedEntity) {
    const snap = extractFeedbackSnapshot(report, candidate);
    const defaults = DEFAULT_PROFILE_THRESHOLDS[profile];
    const { activeUncertainty, activePromptQuestion } = computeActiveLearningPrompt({
      candidate,
      report,
      snap,
      thresholds: defaults,
      techEntropy: 1.0,
      entityAutoReject: false,
    });
    return {
      calibratedTechScore: baseScore,
      tasteDelta: 0,
      finalRankScore: baseScore,
      entityRisk: 0,
      entityAutoReject: false,
      activeUncertainty,
      ...(activePromptQuestion ? { activePromptQuestion } : {}),
    };
  }

  const profileModel = cachedModels.get(profile) ?? makeDefaultModel(profile);
  const globalTasteModel = cachedModels.get("global_taste") ?? makeDefaultModel("global_taste");
  const snap = extractFeedbackSnapshot(report, candidate);

  // --- Axis 3: Entity Provenance Reputation ---
  const entityDescs = extractEntityKeysFromCandidate(candidate);
  let uploaderExplicitlyTrusted = false;
  let maxFlaggedMeanRisk = 0;
  let anyCaution = false;
  let anyAutoFilter = false;
  let cautionEntityDesc: { kind: EntityKind; displayName: string; auto: boolean } | null = null;

  for (const desc of entityDescs) {
    const rec = cachedEntities.get(desc.entityKey);
    if (!rec) continue;
    if (desc.kind === "uploader" && rec.userPinnedTrust === "trusted") {
      uploaderExplicitlyTrusted = true;
      continue;
    }
    const risk = computeEntityRisk(rec, nowMs);
    if (risk.shouldAutoFilter) {
      anyAutoFilter = true;
      anyCaution = true;
      if (risk.meanRisk > maxFlaggedMeanRisk) {
        maxFlaggedMeanRisk = risk.meanRisk;
        cautionEntityDesc = { kind: desc.kind, displayName: desc.displayName, auto: true };
      }
    } else if (risk.shouldCaution) {
      anyCaution = true;
      if (risk.meanRisk > maxFlaggedMeanRisk) {
        maxFlaggedMeanRisk = risk.meanRisk;
        if (!cautionEntityDesc || !cautionEntityDesc.auto) {
          cautionEntityDesc = { kind: desc.kind, displayName: desc.displayName, auto: false };
        }
      }
    }
  }

  // If uploader is explicitly trusted by the user, clear uploader-driven risk
  if (uploaderExplicitlyTrusted && !anyAutoFilter) {
    maxFlaggedMeanRisk = 0;
    anyCaution = false;
    cautionEntityDesc = null;
  } else if (uploaderExplicitlyTrusted) {
    // Check if auto-filter came ONLY from uploader or also a muted domain/tag
    let nonUploaderAuto = false;
    let nonUploaderCaution = false;
    let nonUploaderRisk = 0;
    let nonUploaderDesc: { kind: EntityKind; displayName: string; auto: boolean } | null = null;
    for (const desc of entityDescs) {
      if (desc.kind === "uploader") continue;
      const rec = cachedEntities.get(desc.entityKey);
      if (!rec) continue;
      const risk = computeEntityRisk(rec, nowMs);
      if (risk.shouldAutoFilter) {
        nonUploaderAuto = true;
        nonUploaderCaution = true;
        if (risk.meanRisk > nonUploaderRisk) {
          nonUploaderRisk = risk.meanRisk;
          nonUploaderDesc = { kind: desc.kind, displayName: desc.displayName, auto: true };
        }
      } else if (risk.shouldCaution) {
        nonUploaderCaution = true;
        if (risk.meanRisk > nonUploaderRisk) {
          nonUploaderRisk = risk.meanRisk;
          if (!nonUploaderDesc || !nonUploaderDesc.auto) {
            nonUploaderDesc = { kind: desc.kind, displayName: desc.displayName, auto: false };
          }
        }
      }
    }
    anyAutoFilter = nonUploaderAuto;
    anyCaution = nonUploaderCaution;
    maxFlaggedMeanRisk = nonUploaderRisk;
    cautionEntityDesc = nonUploaderDesc;
  }

  const entityAutoReject = totalFeedback > 0 || hasAnyPinnedEntity ? anyAutoFilter : false;
  const entityRisk = anyCaution || entityAutoReject ? round3(maxFlaggedMeanRisk) : 0;
  const entityCautionNote = cautionEntityDesc
    ? cautionEntityDesc.auto
      ? `Auto-filtered: ${cautionEntityDesc.kind} "${cautionEntityDesc.displayName}" frequently flagged`
      : `Caution: ${cautionEntityDesc.kind} "${cautionEntityDesc.displayName}" has multiple AI flags`
    : undefined;

  const entityRiskLogit =
    entityRisk > 0
      ? clamp(Math.log(clamp(entityRisk, 0.05, 0.95) / (1 - clamp(entityRisk, 0.05, 0.95))), -3, 3)
      : 0;

  // --- Axis 1: Technical Calibration ---
  const techVec = buildTechFeatureVector(snap, profile, entityRiskLogit);
  const techPred = predictProbitCalibrated(
    techVec,
    profileModel.techModel.weights,
    profileModel.techModel.precisionDiag,
  );

  let calibratedTechScore = baseScore;
  if (profileModel.techEffectiveN > 0 || anyCaution) {
    const techAlpha =
      profileModel.techEffectiveN > 0
        ? profileModel.techEffectiveN / (profileModel.techEffectiveN + 8.0)
        : 0;
    const techDelta = clamp((techPred.prob - 0.5) * 20.0 * techAlpha, -15.0, 15.0);
    const cautionPenalty = anyCaution && !entityAutoReject ? 6.0 * entityRisk : 0.0;
    calibratedTechScore = round1(clamp(baseScore + techDelta - cautionPenalty, 0, 100));
  }

  // --- Axis 2: Personal Taste & Multimodal RBF kNN ---
  const effectiveTasteN = Math.max(
    profileModel.tasteEffectiveN,
    globalTasteModel.tasteEffectiveN,
  );
  let tasteDelta = 0;

  if (effectiveTasteN > 0) {
    const tasteVec = buildTasteFeatureVector(snap, profile);
    const activeTasteModel =
      profileModel.tasteEffectiveN > 0 ? profileModel.tasteModel : globalTasteModel.tasteModel;

    const linearPred = predictProbitCalibrated(
      tasteVec,
      activeTasteModel.weights,
      activeTasteModel.precisionDiag,
    );
    const linearScore = (linearPred.prob - 0.5) * 2.0; // (-1, 1)

    // Decay exemplars lazily to nowMs
    const decayExemplars = (arr: Array<{ u: number[]; w: number; t: number; uid: string }>) =>
      arr
        .map((e) => ({ u: e.u, w: e.w * computeDecayFactor(e.t, nowMs) }))
        .filter((e) => e.w > 1e-4);

    const u = buildKnnPrototypeVector(snap);
    const profPos = decayExemplars(profileModel.tasteModel.exemplarsPos);
    const profNeg = decayExemplars(profileModel.tasteModel.exemplarsNeg);
    const globPos = decayExemplars(globalTasteModel.tasteModel.exemplarsPos);
    const globNeg = decayExemplars(globalTasteModel.tasteModel.exemplarsNeg);

    const profCount = profPos.length + profNeg.length;
    const globCount = globPos.length + globNeg.length;

    let knnScore = 0;
    if (profCount > 0 || globCount > 0) {
      const profKnn = profCount > 0 ? computeRbfKnnScore(u, profPos, profNeg) : 0;
      const globKnn = globCount > 0 ? computeRbfKnnScore(u, globPos, globNeg) : 0;
      const profShare = profCount / (profCount + 4.0);
      knnScore = profShare * profKnn + (1.0 - profShare) * globKnn;
    }

    const knnBlend = globCount > 0 || profCount > 0 ? 0.55 : 0.0;
    const linearBlend = 1.0 - knnBlend;
    const tasteConfidence = effectiveTasteN / (effectiveTasteN + 2.5);
    const combinedTaste = linearBlend * linearScore + knnBlend * knnScore;

    tasteDelta = round2(clamp(combinedTaste * 15.0 * tasteConfidence, -12.0, 12.0));
  }

  const finalRankScore =
    tasteDelta === 0 && calibratedTechScore === baseScore
      ? baseScore
      : round1(clamp(calibratedTechScore + tasteDelta, 0, 100));

  // --- Active Learning Uncertainty & Prompt ---
  const { activeUncertainty, activePromptQuestion } = computeActiveLearningPrompt({
    candidate,
    report,
    snap,
    thresholds: profileModel.thresholds,
    techEntropy: techPred.entropy,
    entityAutoReject,
  });

  return {
    calibratedTechScore,
    tasteDelta,
    finalRankScore,
    entityRisk,
    entityAutoReject,
    ...(entityCautionNote ? { entityCautionNote } : {}),
    activeUncertainty,
    ...(activePromptQuestion ? { activePromptQuestion } : {}),
  };
}

function computeActiveLearningPrompt(opts: {
  candidate: DiscoveryCandidate;
  report: QualityReport;
  snap: ReturnType<typeof extractFeedbackSnapshot>;
  thresholds: LearnedThresholds;
  techEntropy: number;
  entityAutoReject: boolean;
}): {
  activeUncertainty: number;
  activePromptQuestion?: LearningRankingAdjustment["activePromptQuestion"];
} {
  const { candidate, report, snap, thresholds, techEntropy, entityAutoReject } = opts;
  if (report.rejected || entityAutoReject) {
    return { activeUncertainty: 0 };
  }

  const sharpBorder = clamp(1.0 - Math.abs(snap.sharpness - thresholds.sharpnessMin) / 0.12, 0, 1);
  const aiBorder =
    !snap.hasCameraExif && !snap.isPreAi
      ? clamp(1.0 - Math.abs(snap.aiSlopScore - thresholds.aiSlopMax) / 14.0, 0, 1)
      : 0;

  const borderScore = Math.max(sharpBorder, aiBorder);
  const activeUncertainty = round3(clamp(borderScore * (0.5 + 0.5 * techEntropy), 0, 1));

  if (
    activeUncertainty < 0.65 ||
    sessionPromptsShown >= MAX_SESSION_PROMPTS ||
    sessionPromptedUids.has(candidate.uid)
  ) {
    return { activeUncertainty };
  }

  sessionPromptsShown++;
  sessionPromptedUids.add(candidate.uid);

  if (aiBorder >= sharpBorder && aiBorder > 0) {
    return {
      activeUncertainty,
      activePromptQuestion: {
        kind: "ai_authenticity",
        prompt: "Does this look genuinely human-made or AI-generated?",
        positiveLabel: "Looks genuine",
        negativeLabel: "Looks AI-generated",
        negativeReason: "ai_slop",
      },
    };
  }

  return {
    activeUncertainty,
    activePromptQuestion: {
      kind: "sharpness",
      prompt: "Is this crisp enough at native 1:1 resolution?",
      positiveLabel: "Looks crisp",
      negativeLabel: "Blurry / upscaled",
      negativeReason: "blurry_upscaled",
    },
  };
}

// ---------------------------------------------------------------------------
// Inspection, Controls, Reset & Trust APIs
// ---------------------------------------------------------------------------

export async function getLearningSummary(): Promise<LearningSummary> {
  await ensureHydrated();
  const nowMs = Date.now();

  let explicitCount = 0;
  let implicitCount = 0;
  const profileCounts: Record<MediaProfile, number> = {
    photo: 0,
    anime: 0,
    art: 0,
    digital: 0,
  };
  let lastUpdatedAt: number | null = null;

  for (const ev of cachedEvents) {
    if (ev.signalKind === "explicit") explicitCount++;
    else implicitCount++;
    profileCounts[ev.mediaProfile] = (profileCounts[ev.mediaProfile] ?? 0) + 1;
    if (lastUpdatedAt === null || ev.createdAt > lastUpdatedAt) {
      lastUpdatedAt = ev.createdAt;
    }
  }
  for (const pw of cachedPairwise) {
    if (lastUpdatedAt === null || pw.createdAt > lastUpdatedAt) {
      lastUpdatedAt = pw.createdAt;
    }
  }

  const globalTaste = cachedModels.get("global_taste") ?? makeDefaultModel("global_taste");

  const buildTendencies = (weights: number[], effectiveN: number): TasteTendencyItem[] => {
    if (effectiveN <= 0) return [];
    const items: TasteTendencyItem[] = [];
    for (let i = 0; i < TASTE_FEATURE_DIM; i++) {
      const w = weights[i] ?? 0;
      const meta = TASTE_FEATURE_LABELS[i];
      if (!meta || Math.abs(w) < 0.08) continue;
      const delta = round2(clamp(w * 3.0, -12, 12));
      items.push({
        featureKey: meta.key,
        label: w >= 0 ? meta.positiveLabel : meta.negativeLabel,
        delta,
      });
    }
    items.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    return items.slice(0, 6);
  };

  const profiles = {} as Record<MediaProfile, ProfileThresholdSummary>;
  for (const p of ALL_MEDIA_PROFILES) {
    const model = cachedModels.get(p) ?? makeDefaultModel(p);
    const defaults = DEFAULT_PROFILE_THRESHOLDS[p];
    const learnedThresholds: LearnedThresholds = learningPaused
      ? { ...defaults }
      : {
          sharpnessMin: model.thresholds.sharpnessMin,
          blockinessMax: model.thresholds.blockinessMax,
          aiSlopMax: model.thresholds.aiSlopMax,
          kbPerMpMin: model.thresholds.kbPerMpMin,
        };
    const activeTasteWeights =
      model.tasteEffectiveN > 0 ? model.tasteModel.weights : globalTaste.tasteModel.weights;
    const activeTasteN =
      model.tasteEffectiveN > 0 ? model.tasteEffectiveN : globalTaste.tasteEffectiveN;

    profiles[p] = {
      profile: p,
      thresholds: { ...learnedThresholds },
      defaults: { ...defaults },
      learnedThresholds,
      defaultThresholds: { ...defaults },
      gateEffectiveN: { ...model.thresholds.gateEffectiveN },
      techEffectiveN: model.techEffectiveN,
      tasteEffectiveN: model.tasteEffectiveN,
      techN: model.techEffectiveN,
      tasteN: model.tasteEffectiveN,
      topTasteTendencies: buildTendencies(activeTasteWeights, activeTasteN),
      eventCount: profileCounts[p],
    };
  }

  const topTasteLikes: TasteInsightItem[] = [];
  const topTasteDislikes: TasteInsightItem[] = [];

  if (globalTaste.tasteEffectiveN > 0) {
    const weights = globalTaste.tasteModel.weights;
    for (let i = 0; i < TASTE_FEATURE_DIM; i++) {
      const w = weights[i] ?? 0;
      const meta = TASTE_FEATURE_LABELS[i];
      if (!meta || Math.abs(w) < 0.08) continue;
      if (w > 0) {
        topTasteLikes.push({
          key: meta.key,
          name: meta.name,
          label: meta.positiveLabel,
          weight: round3(w),
          direction: "positive",
        });
      } else {
        topTasteDislikes.push({
          key: meta.key,
          name: meta.name,
          label: meta.negativeLabel,
          weight: round3(w),
          direction: "negative",
        });
      }
    }
    topTasteLikes.sort((a, b) => b.weight - a.weight);
    topTasteDislikes.sort((a, b) => a.weight - b.weight);
  }

  const allEntities: EntitySummaryItem[] = [];
  for (const rec of cachedEntities.values()) {
    const risk = computeEntityRisk(rec, nowMs);
    allEntities.push({
      entityKey: rec.entityKey,
      kind: rec.kind,
      displayName: rec.displayName,
      meanRisk: risk.meanRisk,
      lb90: risk.lb90,
      shouldCaution: risk.shouldCaution,
      shouldAutoFilter: risk.shouldAutoFilter,
      aiSlopWeight: round2(rec.aiSlopWeight),
      cleanWeight: round2(rec.cleanWeight),
      eventCount: rec.eventCount,
      ...(rec.userPinnedTrust ? { userPinnedTrust: rec.userPinnedTrust } : {}),
    });
  }
  allEntities.sort((a, b) => b.meanRisk - a.meanRisk || b.eventCount - a.eventCount);

  const flaggedEntities = allEntities.filter(
    (e) => e.shouldCaution || e.shouldAutoFilter || e.userPinnedTrust === "muted",
  );

  return {
    paused: learningPaused,
    totalFeedback: cachedEvents.length,
    totalPairwise: cachedPairwise.length,
    explicitCount,
    implicitCount,
    pairwiseCount: cachedPairwise.length,
    profiles,
    topTasteLikes: topTasteLikes.slice(0, 4),
    topTasteDislikes: topTasteDislikes.slice(0, 4),
    entities: allEntities,
    flaggedEntities,
    allEntities,
    lastUpdatedAt,
  };
}

export function setLearningPaused(paused: boolean): void {
  learningPaused = Boolean(paused);
}

export function isLearningPaused(): boolean {
  return learningPaused;
}

export async function resetProfileGate(
  profile: MediaProfile,
  gate: CalibratableGateId,
): Promise<void> {
  await ensureHydrated();
  const nowMs = nextMonotonicNow();
  const existing = gateResetSinceMs.get(profile) ?? {};
  existing[gate] = nowMs;
  gateResetSinceMs.set(profile, existing);

  const model = cachedModels.get(profile) ?? makeDefaultModel(profile);
  const replayed = replayProfileThresholds(
    profile,
    cachedEvents,
    nowMs,
    new Set<CalibratableGateId>([gate]),
    existing,
  );

  const updated: LearnedProfileModel = {
    ...model,
    updatedAt: nowMs,
    thresholds: replayed,
  };
  cachedModels.set(profile, updated);
  await saveLearnedModel(updated);
}

export async function resetTasteModels(): Promise<void> {
  await ensureHydrated();
  const nowMs = nextMonotonicNow();
  tasteResetAtMs = nowMs;
  cachedPairwise = [];
  await clearPairwisePrefs();

  const globalModel = await refitGlobalTasteModel(nowMs);
  for (const profile of ALL_MEDIA_PROFILES) {
    const existing = cachedModels.get(profile) ?? makeDefaultModel(profile);
    const updated: LearnedProfileModel = {
      ...existing,
      updatedAt: nowMs,
      tasteEffectiveN: 0,
      tasteModel: {
        weights: [...globalModel.tasteModel.weights],
        precisionDiag: [...globalModel.tasteModel.precisionDiag],
        exemplarsPos: [],
        exemplarsNeg: [],
      },
    };
    cachedModels.set(profile, updated);
    await saveLearnedModel(updated);
  }
}

function parseEntityKeyMeta(entityKey: string): { kind: EntityKind; displayName: string } {
  const parts = entityKey.split(":");
  if (parts[0] === "uploader") {
    return {
      kind: "uploader",
      displayName: parts.slice(2).join(":") || parts[1] || entityKey,
    };
  }
  if (parts[0] === "domain") {
    return {
      kind: "domain",
      displayName: parts.slice(1).join(":") || entityKey,
    };
  }
  return {
    kind: "tag",
    displayName: parts.slice(1).join(":") || entityKey,
  };
}

export async function setEntityTrust(
  entityKey: string,
  trust: "muted" | "trusted" | undefined,
): Promise<void> {
  await ensureHydrated();
  if (!entityKey) return;
  const nowMs = Date.now();
  const existing = cachedEntities.get(entityKey);
  const meta = existing
    ? { kind: existing.kind, displayName: existing.displayName }
    : parseEntityKeyMeta(entityKey);

  const updated: EntityReputationRecord = existing
    ? {
        ...existing,
        updatedAt: nowMs,
      }
    : {
        entityKey,
        kind: meta.kind,
        displayName: meta.displayName,
        aiSlopWeight: 0,
        lowTechWeight: 0,
        cleanWeight: 0,
        tastePosWeight: 0,
        tasteNegWeight: 0,
        eventCount: 0,
        lastDecayedAt: nowMs,
        updatedAt: nowMs,
      };

  if (trust) {
    updated.userPinnedTrust = trust;
  } else {
    delete updated.userPinnedTrust;
  }

  cachedEntities.set(entityKey, updated);
  await saveEntityReputation(updated);
}

export async function forgetEntity(entityKey: string): Promise<void> {
  await ensureHydrated();
  if (!entityKey) return;
  cachedEntities.delete(entityKey);
  await deleteEntityReputation(entityKey);
}

export async function wipeAllLearning(): Promise<void> {
  await clearAllLearningStores();
  resetInMemoryEngineState(false);
  hydrated = true;
  hydratedEpoch = getStorageResetEpoch();
  cachedModels.set("global_taste", makeDefaultModel("global_taste"));
  for (const profile of ALL_MEDIA_PROFILES) {
    cachedModels.set(profile, makeDefaultModel(profile));
  }
}
