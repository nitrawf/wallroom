import type {
  AiSubScores,
  DiscoveryCandidate,
  FeedbackFeatureSnapshot,
  MediaProfile,
  QualityReport,
} from "../types";

export const ANALYZER_VERSION = "wallroom-analyzer-2.0";

export const TECH_FEATURE_DIM = 16;
export const TASTE_FEATURE_DIM = 12;
export const KNN_PROTOTYPE_DIM = 6;

export const ALL_MEDIA_PROFILES: readonly MediaProfile[] = [
  "photo",
  "anime",
  "art",
  "digital",
] as const;

export const TECH_FEATURE_NAMES: readonly string[] = [
  "sharpness",
  "blockinessRatio",
  "logKbPerMp",
  "isLossy",
  "aiHyperSat",
  "aiNeonPush",
  "aiPlastic",
  "aiHdrGlare",
  "oledBandingPct",
  "activeTileRatio",
  "logUniqueColorBins",
  "hasCameraExif",
  "isPreAi",
  "isHumanJuried",
  "logMegapixels",
  "entityRiskLogit",
] as const;

export interface TasteFeatureLabel {
  key: string;
  name: string;
  positiveLabel: string;
  negativeLabel: string;
}

export const TASTE_FEATURE_LABELS: readonly TasteFeatureLabel[] = [
  {
    key: "meanLuma",
    name: "Brightness",
    positiveLabel: "Brighter scenes",
    negativeLabel: "Darker scenes",
  },
  {
    key: "darkRatio",
    name: "Shadow Depth",
    positiveLabel: "Moody / dark shadows",
    negativeLabel: "High-key airy lighting",
  },
  {
    key: "pureBlackPct",
    name: "OLED True Black",
    positiveLabel: "OLED pure black expanses",
    negativeLabel: "Lifted non-black tones",
  },
  {
    key: "meanChroma",
    name: "Color Saturation",
    positiveLabel: "Vivid saturated colors",
    negativeLabel: "Muted / restrained palettes",
  },
  {
    key: "lightGlarePct",
    name: "Luminous Highlights",
    positiveLabel: "Crisp bright highlights",
    negativeLabel: "Low-glare gentle luminance",
  },
  {
    key: "negativeSpaceScore",
    name: "Negative Space",
    positiveLabel: "Open breathing room for icons",
    negativeLabel: "Edge-to-edge rich texture",
  },
  {
    key: "barLegibility",
    name: "Top-Bar Legibility",
    positiveLabel: "Clean readable top-bar strip",
    negativeLabel: "Complex high-contrast top edges",
  },
  {
    key: "widgetQuietScore",
    name: "Widget Quietness",
    positiveLabel: "Calm uncluttered widget zones",
    negativeLabel: "Detailed focal areas under widgets",
  },
  {
    key: "activeTileRatio",
    name: "Visual Density",
    positiveLabel: "Full-frame visual richness",
    negativeLabel: "Sparse calm composition",
  },
  {
    key: "logUniqueColorBins",
    name: "Color Variety",
    positiveLabel: "Multi-hue chromatic depth",
    negativeLabel: "Monochrome / tight color harmony",
  },
  {
    key: "isMinimalist",
    name: "Minimalism",
    positiveLabel: "Minimalist compositions",
    negativeLabel: "Intricate maximalist scenes",
  },
  {
    key: "warmCoolBias",
    name: "Color Temperature",
    positiveLabel: "Warm golden / amber tones",
    negativeLabel: "Cool slate / cyan tones",
  },
] as const;

type StandardizerPair = readonly [mu: number, sigma: number];

/**
 * Fixed per-profile standardization constants (mu, sigma) for the 16 technical
 * features. Fixed constants avoid unstable sample variance at small N.
 */
const TECH_STANDARDIZERS: Record<MediaProfile, readonly StandardizerPair[]> = {
  photo: [
    [0.72, 0.22], // sharpness
    [1.06, 0.12], // blockinessRatio
    [4.80, 1.00], // logKbPerMp
    [0.70, 0.45], // isLossy
    [8.0, 11.0], // aiHyperSat
    [4.5, 9.0], // aiNeonPush
    [3.5, 7.5], // aiPlastic
    [2.5, 6.0], // aiHdrGlare
    [4.0, 10.0], // oledBandingPct
    [0.68, 0.22], // activeTileRatio
    [4.75, 0.95], // logUniqueColorBins
    [0.35, 0.48], // hasCameraExif
    [0.30, 0.46], // isPreAi
    [0.30, 0.46], // isHumanJuried
    [2.20, 0.55], // logMegapixels
    [0.0, 1.0], // entityRiskLogit
  ],
  anime: [
    [0.54, 0.20], // sharpness
    [1.05, 0.11], // blockinessRatio
    [4.45, 1.05], // logKbPerMp
    [0.50, 0.50], // isLossy
    [14.0, 13.0], // aiHyperSat
    [8.0, 11.0], // aiNeonPush
    [5.0, 8.5], // aiPlastic
    [3.0, 6.5], // aiHdrGlare
    [3.5, 9.0], // oledBandingPct
    [0.64, 0.22], // activeTileRatio
    [4.40, 0.95], // logUniqueColorBins
    [0.05, 0.30], // hasCameraExif
    [0.20, 0.40], // isPreAi
    [0.25, 0.43], // isHumanJuried
    [2.10, 0.55], // logMegapixels
    [0.0, 1.0], // entityRiskLogit
  ],
  art: [
    [0.48, 0.20], // sharpness
    [1.06, 0.11], // blockinessRatio
    [4.65, 1.00], // logKbPerMp
    [0.60, 0.49], // isLossy
    [10.0, 12.0], // aiHyperSat
    [5.5, 9.5], // aiNeonPush
    [4.0, 8.0], // aiPlastic
    [2.5, 6.0], // aiHdrGlare
    [4.0, 9.5], // oledBandingPct
    [0.70, 0.22], // activeTileRatio
    [4.70, 0.95], // logUniqueColorBins
    [0.10, 0.32], // hasCameraExif
    [0.45, 0.50], // isPreAi
    [0.45, 0.50], // isHumanJuried
    [2.15, 0.55], // logMegapixels
    [0.0, 1.0], // entityRiskLogit
  ],
  digital: [
    [0.52, 0.22], // sharpness
    [1.04, 0.10], // blockinessRatio
    [4.30, 1.25], // logKbPerMp
    [0.45, 0.50], // isLossy
    [13.0, 13.0], // aiHyperSat
    [8.5, 11.0], // aiNeonPush
    [5.0, 8.5], // aiPlastic
    [3.0, 6.5], // aiHdrGlare
    [5.0, 11.0], // oledBandingPct
    [0.58, 0.25], // activeTileRatio
    [4.30, 1.05], // logUniqueColorBins
    [0.05, 0.30], // hasCameraExif
    [0.15, 0.36], // isPreAi
    [0.20, 0.40], // isHumanJuried
    [2.15, 0.55], // logMegapixels
    [0.0, 1.0], // entityRiskLogit
  ],
};

/**
 * Fixed per-profile standardization constants (mu, sigma) for the 12 personal
 * taste features.
 */
const TASTE_STANDARDIZERS: Record<MediaProfile, readonly StandardizerPair[]> = {
  photo: [
    [0.44, 0.24], // meanLuma
    [0.45, 0.30], // darkRatio
    [8.0, 18.0], // pureBlackPct
    [0.065, 0.045], // meanChroma
    [5.0, 12.0], // lightGlarePct
    [60.0, 22.0], // negativeSpaceScore
    [72.0, 20.0], // barLegibility
    [70.0, 20.0], // widgetQuietScore
    [0.66, 0.22], // activeTileRatio
    [4.70, 0.95], // logUniqueColorBins
    [0.25, 0.45], // isMinimalist
    [0.0, 0.08], // warmCoolBias
  ],
  anime: [
    [0.50, 0.24], // meanLuma
    [0.36, 0.28], // darkRatio
    [5.0, 14.0], // pureBlackPct
    [0.090, 0.050], // meanChroma
    [6.5, 13.0], // lightGlarePct
    [58.0, 22.0], // negativeSpaceScore
    [70.0, 20.0], // barLegibility
    [68.0, 20.0], // widgetQuietScore
    [0.64, 0.22], // activeTileRatio
    [4.45, 0.95], // logUniqueColorBins
    [0.22, 0.43], // isMinimalist
    [0.0, 0.08], // warmCoolBias
  ],
  art: [
    [0.46, 0.23], // meanLuma
    [0.42, 0.29], // darkRatio
    [6.0, 15.0], // pureBlackPct
    [0.075, 0.045], // meanChroma
    [4.5, 11.0], // lightGlarePct
    [56.0, 22.0], // negativeSpaceScore
    [70.0, 20.0], // barLegibility
    [68.0, 20.0], // widgetQuietScore
    [0.70, 0.22], // activeTileRatio
    [4.70, 0.95], // logUniqueColorBins
    [0.20, 0.42], // isMinimalist
    [0.0, 0.08], // warmCoolBias
  ],
  digital: [
    [0.40, 0.26], // meanLuma
    [0.50, 0.32], // darkRatio
    [12.0, 22.0], // pureBlackPct
    [0.085, 0.055], // meanChroma
    [5.5, 12.0], // lightGlarePct
    [64.0, 23.0], // negativeSpaceScore
    [74.0, 20.0], // barLegibility
    [72.0, 20.0], // widgetQuietScore
    [0.56, 0.25], // activeTileRatio
    [4.30, 1.05], // logUniqueColorBins
    [0.32, 0.47], // isMinimalist
    [0.0, 0.08], // warmCoolBias
  ],
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function standardize(value: number, pair: StandardizerPair): number {
  const [mu, sigma] = pair;
  const s = sigma > 1e-6 ? sigma : 1.0;
  return clamp((value - mu) / s, -3.0, 3.0);
}

function inferLossy(candidate?: DiscoveryCandidate, kbPerMp?: number): boolean {
  const probe = `${candidate?.filename ?? ""} ${candidate?.url ?? ""}`.toLowerCase();
  if (/\.(jpe?g|webp)(\?|$|\s)/i.test(probe)) {
    return true;
  }
  if (/\.(png|bmp|tiff?)(\?|$|\s)/i.test(probe)) {
    return false;
  }
  if (kbPerMp !== undefined && kbPerMp > 0) {
    return kbPerMp < 420;
  }
  return true;
}

function normalizeAiSubScores(report: QualityReport): AiSubScores {
  if (report.aiSubScores) {
    return {
      hyperSat: finite(report.aiSubScores.hyperSat, 0),
      neonPush: finite(report.aiSubScores.neonPush, 0),
      plastic: finite(report.aiSubScores.plastic, 0),
      hdrGlare: finite(report.aiSubScores.hdrGlare, 0),
    };
  }
  const total = Math.max(0, finite(report.aiSlopScore, 0));
  if (total <= 0) {
    return { hyperSat: 0, neonPush: 0, plastic: 0, hdrGlare: 0 };
  }
  return {
    hyperSat: Math.round(total * 0.44 * 10) / 10,
    neonPush: Math.round(total * 0.28 * 10) / 10,
    plastic: Math.round(total * 0.18 * 10) / 10,
    hdrGlare: Math.round(total * 0.10 * 10) / 10,
  };
}

/**
 * Resolve the effective MediaProfile for a candidate/report pair.
 */
export function resolveMediaProfile(
  report?: QualityReport,
  candidate?: DiscoveryCandidate,
): MediaProfile {
  if (report?.mediaProfile) {
    return report.mediaProfile;
  }
  if (candidate?.provenance?.detectedProfile) {
    return candidate.provenance.detectedProfile;
  }
  const cat = candidate?.provenance?.providerCategory;
  if (cat === "anime") return "anime";
  if (cat === "fine-art") return "art";
  if (candidate?.provider === "konachan") return "anime";
  if (candidate?.provider === "cleveland") return "art";
  return "photo";
}

/**
 * Extract a compact, zero-PII numeric snapshot from a QualityReport + optional candidate.
 */
export function extractFeedbackSnapshot(
  report: QualityReport,
  candidate?: DiscoveryCandidate,
): FeedbackFeatureSnapshot {
  const width = Math.max(0, Math.round(finite(report.width, candidate?.width ?? 0)));
  const height = Math.max(0, Math.round(finite(report.height, candidate?.height ?? 0)));
  const fileSize = Math.max(0, finite(report.fileSize, candidate?.fileSize ?? 0));
  const megapixels = Math.max(1.0, (width * height) / 1_000_000.0);
  const kbPerMp =
    report.kbPerMp !== undefined && Number.isFinite(report.kbPerMp)
      ? Math.max(0, report.kbPerMp)
      : fileSize > 0
        ? Math.round((fileSize / 1024.0 / megapixels) * 10) / 10
        : 0;

  const createdYear = candidate?.provenance?.createdYear;
  const isPreAi = Boolean(
    report.forensics?.isPreAiExif ||
      candidate?.provenance?.isPreAiEra ||
      (createdYear !== undefined && createdYear >= 1995 && createdYear <= 2021),
  );

  return {
    width,
    height,
    kbPerMp,
    isLossy: inferLossy(candidate, kbPerMp),
    sharpness: finite(report.sharpness, 0),
    blockinessRatio: finite(report.blockinessRatio, 1.0),
    edgeRingingScore: finite(report.edgeRingingScore, 0),
    bandingIndex: finite(report.bandingIndex, 0),
    logoSlabScore: finite(report.logoSlabScore, 0),
    aiSlopScore: finite(report.aiSlopScore, 0),
    aiSubScores: normalizeAiSubScores(report),
    oledBandingPct: finite(report.oledBandingPct, 0),
    lightGlarePct: finite(report.lightGlarePct, 0),
    activeTileRatio: finite(report.activeTileRatio, 0),
    uniqueColorBins: Math.max(0, Math.round(finite(report.uniqueColorBins, 0))),
    negativeSpaceScore: finite(report.negativeSpaceScore, 50),
    barLegibility: finite(report.barLegibility, 50),
    widgetQuietScore: finite(report.widgetQuietScore, 50),
    meanLuma: finite(report.meanLuma, 0.5),
    darkRatio: finite(report.darkRatio, 0),
    pureBlackPct: finite(report.pureBlackPct, 0),
    meanChroma: finite(report.meanChroma, 0),
    warmCoolBias: finite(report.warmCoolBias, 0),
    hasCameraExif: Boolean(report.forensics?.camera || candidate?.provenance?.camera),
    isPreAi,
    isHumanJuried: Boolean(candidate?.provenance?.isHumanJuried),
    hasUniformLetterbox: Boolean(report.hasUniformLetterbox),
  };
}

/**
 * Fallback feature snapshot used only when explicit feedback arrives before a
 * candidate's full QualityReport was computed.
 */
export function buildFallbackSnapshot(candidate?: DiscoveryCandidate): FeedbackFeatureSnapshot {
  const width = Math.max(0, Math.round(candidate?.width ?? 0));
  const height = Math.max(0, Math.round(candidate?.height ?? 0));
  const fileSize = Math.max(0, candidate?.fileSize ?? 0);
  const mp = Math.max(1.0, (width * height) / 1_000_000.0);
  const kbPerMp = fileSize > 0 ? Math.round((fileSize / 1024.0 / mp) * 10) / 10 : 0;
  const createdYear = candidate?.provenance?.createdYear;
  const isPreAi = Boolean(
    candidate?.provenance?.isPreAiEra ||
      (createdYear !== undefined && createdYear >= 1995 && createdYear <= 2021),
  );

  return {
    width,
    height,
    kbPerMp,
    isLossy: inferLossy(candidate, kbPerMp),
    sharpness: 0.7,
    blockinessRatio: 1.0,
    edgeRingingScore: 0,
    bandingIndex: 0,
    logoSlabScore: 0,
    aiSlopScore: 0,
    aiSubScores: { hyperSat: 0, neonPush: 0, plastic: 0, hdrGlare: 0 },
    oledBandingPct: 0,
    lightGlarePct: 0,
    activeTileRatio: 0.65,
    uniqueColorBins: 80,
    negativeSpaceScore: 60,
    barLegibility: 70,
    widgetQuietScore: 70,
    meanLuma: 0.45,
    darkRatio: 0.45,
    pureBlackPct: 0,
    meanChroma: 0.06,
    warmCoolBias: 0,
    hasCameraExif: Boolean(candidate?.provenance?.camera),
    isPreAi,
    isHumanJuried: Boolean(candidate?.provenance?.isHumanJuried),
    hasUniformLetterbox: false,
  };
}

/**
 * Build the 16-dimensional standardized technical quality feature vector
 * strictly clamped to [-3, 3] per feature.
 */
export function buildTechFeatureVector(
  snap: FeedbackFeatureSnapshot,
  profile: MediaProfile,
  entityRiskLogit: number,
): number[] {
  const std = TECH_STANDARDIZERS[profile] ?? TECH_STANDARDIZERS.photo;
  const mp = Math.max(0, (finite(snap.width, 0) * finite(snap.height, 0)) / 1_000_000.0);
  const raw: number[] = [
    finite(snap.sharpness, 0),
    finite(snap.blockinessRatio, 1.0),
    Math.log1p(Math.max(0, finite(snap.kbPerMp, 0))),
    snap.isLossy ? 1 : 0,
    finite(snap.aiSubScores?.hyperSat, 0),
    finite(snap.aiSubScores?.neonPush, 0),
    finite(snap.aiSubScores?.plastic, 0),
    finite(snap.aiSubScores?.hdrGlare, 0),
    finite(snap.oledBandingPct, 0),
    finite(snap.activeTileRatio, 0),
    Math.log1p(Math.max(0, finite(snap.uniqueColorBins, 0))),
    snap.hasCameraExif ? 1 : 0,
    snap.isPreAi ? 1 : 0,
    snap.isHumanJuried ? 1 : 0,
    Math.log1p(mp),
    finite(entityRiskLogit, 0),
  ];

  const out = new Array<number>(TECH_FEATURE_DIM);
  for (let i = 0; i < TECH_FEATURE_DIM; i++) {
    out[i] = standardize(raw[i], std[i]);
  }
  return out;
}

/**
 * Build the 12-dimensional standardized personal taste feature vector
 * strictly clamped to [-3, 3] per feature.
 */
export function buildTasteFeatureVector(
  snap: FeedbackFeatureSnapshot,
  profile: MediaProfile,
): number[] {
  const std = TASTE_STANDARDIZERS[profile] ?? TASTE_STANDARDIZERS.photo;
  const isMinimalist =
    finite(snap.activeTileRatio, 0.5) < 0.52 && finite(snap.negativeSpaceScore, 50) >= 62 ? 1 : 0;

  const raw: number[] = [
    finite(snap.meanLuma, 0.5),
    finite(snap.darkRatio, 0),
    finite(snap.pureBlackPct, 0),
    finite(snap.meanChroma, 0),
    finite(snap.lightGlarePct, 0),
    finite(snap.negativeSpaceScore, 50),
    finite(snap.barLegibility, 50),
    finite(snap.widgetQuietScore, 50),
    finite(snap.activeTileRatio, 0.5),
    Math.log1p(Math.max(0, finite(snap.uniqueColorBins, 0))),
    isMinimalist,
    finite(snap.warmCoolBias, 0),
  ];

  const out = new Array<number>(TASTE_FEATURE_DIM);
  for (let i = 0; i < TASTE_FEATURE_DIM; i++) {
    out[i] = standardize(raw[i], std[i]);
  }
  return out;
}

/**
 * Build the 6D multimodal prototype vector for RBF kNN personal taste similarity.
 * Layout: [meanLuma, meanChroma * 4, darkRatio, negativeSpaceScore / 100, activeTileRatio, warmCoolBias * 4]
 */
export function buildKnnPrototypeVector(snap: FeedbackFeatureSnapshot): number[] {
  return [
    clamp(finite(snap.meanLuma, 0.5), 0, 1),
    clamp(finite(snap.meanChroma, 0) * 4.0, 0, 2),
    clamp(finite(snap.darkRatio, 0), 0, 1),
    clamp(finite(snap.negativeSpaceScore, 50) / 100.0, 0, 1),
    clamp(finite(snap.activeTileRatio, 0.5), 0, 1),
    clamp(finite(snap.warmCoolBias, 0) * 4.0, -2, 2),
  ];
}
