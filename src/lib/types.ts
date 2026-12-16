export type Polarity = "dark" | "light";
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
  rejected: boolean;
  rejectReason: string;
  badges: string[];
  hygieneNotes: string[];
  dominantHex: string[];
}

export type ProviderId = "wallhaven" | "wikimedia" | "nasa" | "pexels" | "unsplash";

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
  preScore: number;
  colors?: string[];
  license?: string;
  attribution?: string;
  sourceUrl?: string;
  downloadLocation?: string;
}

export interface DiscoverQueryPayload {
  palette: string[];
  polarity: Polarity;
  lumaRange?: [number, number];
  sources?: ProviderId[];
  query?: string;
  wallhavenQueries?: Array<[string, string]>;
  wikimediaCategories?: string[];
  nasaQuery?: string;
  optionalQuery?: string;
  aspectRatio?: AspectRatioId;
  limit?: number;
  excludeUids?: string[];
}

export interface DiscoverResponse {
  candidates: DiscoveryCandidate[];
  enabledProviders: ProviderId[];
  keyedProvidersAvailable: {
    wallhavenKey: boolean;
    pexels: boolean;
    unsplash: boolean;
  };
  warnings: string[];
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
  attribution?: string;
  sourceUrl?: string;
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
  attribution?: string;
  license?: string;
  width?: number;
  height?: number;
  totalScore?: number;
  savedAt: number;
}

export interface BlocklistState {
  uids: string[];
  dhashes: string[];
}
