export type Polarity = "dark" | "light";
export type ToneFilter = "any" | "dark" | "oled" | "light";
export type ResolutionTier = "4k" | "2k";
export type MediaProfile = "photo" | "anime" | "art" | "digital";
export type MediaProfileFilter = "auto" | MediaProfile;
export type BarPosition = "top" | "bottom" | "left" | "right" | "none";
export type AspectRatioId = "16:9" | "16:10" | "21:9" | "9:19.5";
export type NormRect = [number, number, number, number]; // [x, y, w, h] in [0, 1]

export interface WidgetZone {
  id: string;
  label: string;
  kind: "clock" | "calendar" | "lyrics" | "sysmon" | "media" | "custom";
  rect: NormRect;
}

export interface ChromeBar {
  position: Exclude<BarPosition, "none">;
  rect: NormRect;
  label: string;
}

export interface LayoutPreset {
  id: string;
  name: string;
  shortName: string;
  os: "linux" | "macos" | "windows" | "mobile" | "minimal";
  aspectRatio: AspectRatioId;
  bar: ChromeBar | null;
  dock: ChromeBar | null;
  widgets: WidgetZone[];
}

export interface ThemePaletteSpec {
  id: string;
  name: string;
  group: "developer" | "editorial" | "oled" | "custom";
  tagline: string;
  mood: string;
  polarity: Polarity;
  oledBlack: boolean;
  minDarkRatio: number;
  lumaRange: [number, number];
  chromaRange: [number, number];
  palette: string[]; // 5..9 hex anchors (#rrggbb)
  gradeStrength: number;
  protectHighlights: number;
  preserveLuminance: number;
  wallhavenQueries: Array<[string, string]>; // [query, hexWithoutHashOrEmpty]
  wikimediaCategories: string[];
  nasaQuery?: string;
  optionalQuery: string;
}

export type HarmonyRule =
  | "warm-cool"
  | "split-complementary"
  | "complementary"
  | "analogous"
  | "monochrome-dot";

export type SurfaceArchetype =
  | "oled-void"
  | "matte-dark"
  | "warm-espresso"
  | "cool-slate"
  | "warm-paper"
  | "gallery-white";

export type GradePresetId = "off" | "whisper" | "balanced" | "full" | "custom";

export interface HarmonizeSettings {
  preset: GradePresetId;
  strength: number; // 0..1
  preserveLuminance: number; // 0..1
  protectHighlights: number; // 0..1
  oledBlack: boolean;
  dither: boolean;
  chromaScale: number; // 0.7..1.3
}

export type HeatmapMode = "none" | "oled-banding" | "glare" | "both";

export type RejectGateId =
  | "forensics_ai"
  | "forensics_upscaler"
  | "resolution"
  | "flat_slab"
  | "logo_slab"
  | "jpeg_density"
  | "blockiness"
  | "edge_ringing"
  | "banding"
  | "sharpness"
  | "upscaled_fft"
  | "tone"
  | "ai_slop"
  | "museum_border"
  | "entity_reputation"
  | "ml_ai"
  | "crowd_consensus"
  | "duplicate"
  | "blocklist";

export type CalibratableGateId =
  | "sharpnessMin"
  | "blockinessMax"
  | "aiSlopMax"
  | "kbPerMpMin";

export interface LearnedThresholds {
  sharpnessMin: number;
  blockinessMax: number;
  aiSlopMax: number;
  kbPerMpMin: number;
}

export interface ForensicsReport {
  aiDetected: boolean;
  aiReasons: string[];
  upscalerDetected: boolean;
  upscalerReasons: string[];
  stealthAiDetected?: boolean;
  c2paDetected?: boolean;
  camera?: string;
  creatorTool?: string;
  software?: string;
  dateTaken?: string;
  isPreAiExif?: boolean;
}

export interface ProvenanceInfo {
  camera?: string;
  createdYear?: number;
  isPreAiEra?: boolean;
  isHumanJuried?: boolean;
  tagsVerified?: boolean;
  tags?: string[];
  fileSizeBytes?: number;
  uploader?: string;
  sourceDomain?: string;
  providerCategory?: "general" | "anime" | "people" | "fine-art" | "space";
  wikimediaCategories?: string[];
  detectedProfile?: MediaProfile;
}

export interface AiSubScores {
  hyperSat: number;
  neonPush: number;
  plastic: number;
  hdrGlare: number;
}

export interface MlClassificationResult {
  aiProbability: number; // 0..1
  realProbability: number; // 0..1
  modelId: string;
  device: "webgpu" | "wasm";
  inferenceMs: number;
  analyzedAt: number;
}

export interface MlEmbeddingRecord {
  uid: string;
  modelId: string;
  vector: number[]; // L2-normalized DINOv2-small 384-dim embedding (empty if classification-only)
  mlAi?: MlClassificationResult;
  updatedAt: number;
}

export type CrowdVoteKind =
  | "ai_slop"
  | "blurry_upscaled"
  | "compression_artifacts"
  | "clean";

export interface CrowdSignalSummary {
  key: string;
  aiVotes: number;
  lowTechVotes: number;
  cleanVotes: number;
  totalVotes: number;
  distinctSessions: number;
  distinctSubnets: number;
  distinctDays: number;
  wilsonAiLb95: number;
  wilsonDefectLb95: number;
  crowdAutoCaution: boolean;
  crowdAutoFilter: boolean;
  label?: string;
}

export interface QualityReport {
  width: number;
  height: number;
  fileSize: number;
  dhash: string;
  totalScore: number;
  qualityScore: number;
  conformityScore: number;
  gradedConformity: number;
  barLegibility: number;
  widgetQuietScore: number;
  sharpness: number;
  activeTileRatio: number;
  uniqueColorBins: number;
  meanLuma: number;
  darkRatio: number;
  pureBlackPct: number;
  meanChroma: number;
  oledBandingPct: number;
  lightGlarePct: number;
  mediaProfile?: MediaProfile;
  profileConfidence?: number;
  kbPerMp?: number;
  hasUniformLetterbox?: boolean;
  aiSubScores?: AiSubScores;
  blockinessRatio?: number;
  upscaledBlockPeriod?: number;
  resamplingSpikeSnr?: number;
  noiseFloorLap?: number;
  edgeRingingScore?: number;
  bandingIndex?: number;
  logoSlabScore?: number;
  aiSlopScore?: number;
  negativeSpaceScore?: number;
  warmCoolBias?: number;
  humanQualityScore?: number;
  forensics?: ForensicsReport;
  mlAi?: MlClassificationResult;
  verdict?: "verified" | "caution" | "rejected";
  verdictReasons?: string[];
  rejectedByGate?: RejectGateId;
  rejected: boolean;
  rejectReason: string;
  badges: string[];
  hygieneNotes: string[];
  dominantHex: string[];
}

export type ProviderId =
  | "wallhaven"
  | "wikimedia"
  | "nasa"
  | "pexels"
  | "unsplash"
  | "cleveland"
  | "konachan"
  | "esa"
  | "blenderartists"
  | "pixabay"
  | "flickr";

export interface DiscoveryCandidate {
  uid: string;
  title: string;
  filename: string;
  url: string;
  thumbUrl: string;
  provider: ProviderId;
  resolutionHint: string;
  width?: number;
  height?: number;
  fileSize?: number;
  preScore: number;
  colors?: string[];
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  authorUrl?: string;
  sourceUrl?: string;
  artistSourceUrl?: string;
  downloadLocation?: string;
  thumbDhash?: string;
  thumbCenterDhash?: string;
  provenance?: ProvenanceInfo;
}

export type DiscoverIntent = "curated" | "search";

export interface DiscoverQueryPayload {
  intent?: DiscoverIntent;
  palette?: string[];
  polarity?: Polarity;
  tone?: ToneFilter;
  mediaProfile?: MediaProfileFilter;
  allowSketchy?: boolean;
  likeWallhavenId?: string;
  colorHex?: string;
  lumaRange?: [number, number];
  sources?: ProviderId[];
  query?: string;
  wallhavenQueries?: Array<[string, string]>;
  wikimediaCategories?: string[];
  nasaQuery?: string;
  optionalQuery?: string;
  aspectRatio?: AspectRatioId;
  minResolution?: ResolutionTier;
  page?: number;
  strictAiFilter?: boolean;
  limit?: number;
  excludeUids?: string[];
}

export interface DiscoverFilteredStats {
  aiBlocked: number;
  lowResOrDensity: number;
  nonWallpaper: number;
  totalScanned: number;
}

export interface DiscoverResponse {
  candidates: DiscoveryCandidate[];
  enabledProviders: ProviderId[];
  resolvedMediaProfile?: MediaProfile;
  keyedProvidersAvailable: {
    wallhavenKey: boolean;
    pexels: boolean;
    unsplash: boolean;
    pixabay?: boolean;
    flickr?: boolean;
  };
  warnings: string[];
  page?: number;
  hasMore?: boolean;
  filteredStats?: DiscoverFilteredStats;
}

export interface StudioItem {
  id: string;
  uid: string;
  name: string;
  source: "sample" | "upload" | "paste" | "discover";
  provider?: ProviderId | "local" | "sample";
  objectUrl: string;
  remoteUrl?: string;
  thumbUrl?: string;
  fileSize: number;
  mimeType: string;
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  authorUrl?: string;
  sourceUrl?: string;
  artistSourceUrl?: string;
  downloadLocation?: string;
  report?: QualityReport;
  analyzing?: boolean;
  error?: string;
  pinned?: boolean;
}

export interface PinnedRecord {
  uid: string;
  name: string;
  dhash: string;
  themeId: string;
  provider: string;
  remoteUrl?: string;
  thumbUrl?: string;
  sourceUrl?: string;
  artistSourceUrl?: string;
  attribution?: string;
  authorUrl?: string;
  license?: string;
  licenseUrl?: string;
  downloadLocation?: string;
  width?: number;
  height?: number;
  totalScore?: number;
  mediaProfile?: MediaProfile;
  savedAt: number;
}

export interface CachedAuditRecord {
  uid: string;
  report: QualityReport;
  cachedAt: number;
}

export interface DisplayPrefs {
  aspectRatio: AspectRatioId;
  minResolution: ResolutionTier;
  autoDetected?: boolean;
}

export type ExplicitFeedbackReason =
  | "great_wallpaper"
  | "ai_slop"
  | "blurry_upscaled"
  | "compression_artifacts"
  | "cluttered_wallpaper"
  | "off_topic"
  | "not_my_taste";

export type ImplicitSignalKind =
  | "download"
  | "save_pin"
  | "unpin"
  | "open_darkroom"
  | "zoom_1to1_confirm"
  | "zoom_1to1_inspect"
  | "zoom_1to1_bounce"
  | "keep_anyway"
  | "pairwise_skip";

export interface BlockedRecord {
  uid: string;
  dhash?: string;
  title?: string;
  thumbUrl?: string;
  reason?: ExplicitFeedbackReason;
  blockedAt: number;
}

export interface BlocklistState {
  uids: string[];
  dhashes: string[];
  entries?: BlockedRecord[];
}

export interface FeedbackFeatureSnapshot {
  width: number;
  height: number;
  kbPerMp: number;
  isLossy: boolean;
  sharpness: number;
  blockinessRatio: number;
  edgeRingingScore: number;
  bandingIndex: number;
  logoSlabScore: number;
  aiSlopScore: number;
  aiSubScores: AiSubScores;
  oledBandingPct: number;
  lightGlarePct: number;
  activeTileRatio: number;
  uniqueColorBins: number;
  negativeSpaceScore: number;
  barLegibility: number;
  widgetQuietScore: number;
  meanLuma: number;
  darkRatio: number;
  pureBlackPct: number;
  meanChroma: number;
  warmCoolBias: number;
  hasCameraExif: boolean;
  isPreAi: boolean;
  isHumanJuried: boolean;
  hasUniformLetterbox: boolean;
}

export interface FeedbackEventRecord {
  id: string;
  schemaVersion: 1;
  analyzerVersion: string;
  createdAt: number;
  uid: string;
  dhash: string;
  provider: ProviderId | "local" | "sample";
  mediaProfile: MediaProfile;
  signalKind: "explicit" | ImplicitSignalKind;
  reason?: ExplicitFeedbackReason;
  rejectedByGate?: RejectGateId;
  zoom1to1Ms?: number;
  features: FeedbackFeatureSnapshot;
  provenanceEntities: {
    uploader?: string;
    sourceDomain?: string;
    tags?: string[];
  };
  systemSnapshot: {
    verdict: "verified" | "caution" | "rejected";
    humanQualityScore: number;
    sharpnessMinAtTime: number;
    blockinessMaxAtTime: number;
    aiSlopMaxAtTime: number;
  };
}

export interface PairwisePrefRecord {
  id: string;
  createdAt: number;
  mediaProfile: MediaProfile;
  sessionId: string;
  winnerUid: string;
  loserUid: string;
  weight: number;
  diffTasteVec: number[];
}

export interface EntityReputationRecord {
  entityKey: string; // "uploader:wallhaven:alice" | "tag:hdr" | "domain:civitai.com"
  kind: "uploader" | "tag" | "domain";
  displayName: string;
  aiSlopWeight: number;
  lowTechWeight: number;
  cleanWeight: number;
  tastePosWeight: number;
  tasteNegWeight: number;
  eventCount: number;
  lastDecayedAt: number;
  updatedAt: number;
  userPinnedTrust?: "muted" | "trusted";
}

export interface LearnedProfileModel {
  profileKey: MediaProfile | "global_taste";
  updatedAt: number;
  techEffectiveN: number;
  tasteEffectiveN: number;
  thresholds: LearnedThresholds & {
    gateEffectiveN: Record<CalibratableGateId, number>;
  };
  techModel: {
    weights: number[];
    precisionDiag: number[];
  };
  tasteModel: {
    weights: number[];
    precisionDiag: number[];
    exemplarsPos: Array<{ u: number[]; w: number; t: number; uid: string }>;
    exemplarsNeg: Array<{ u: number[]; w: number; t: number; uid: string }>;
  };
}

export interface LearningRankingAdjustment {
  calibratedTechScore: number;
  tasteDelta: number;
  finalRankScore: number;
  entityRisk: number;
  entityAutoReject: boolean;
  entityCautionNote?: string;
  dinoTasteDelta?: number;
  crowdSignal?: CrowdSignalSummary;
  activeUncertainty: number;
  activePromptQuestion?: {
    kind: "sharpness" | "ai_authenticity";
    prompt: string;
    positiveLabel: string;
    negativeLabel: string;
    negativeReason: ExplicitFeedbackReason;
  };
}
