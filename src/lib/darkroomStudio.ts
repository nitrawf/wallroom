/**
 * Darkroom Wallpaper Studio — Adjustments, Curated Looks, Smart Device Crop Presets,
 * Export Filename Formatting, and CSS Preview Fallback Helpers.
 *
 * Pure TypeScript module with zero DOM dependencies so it can be shared cleanly
 * across UI components, WebGL2 rendering, export pipelines, and Node/Vitest tests.
 */

export type StudioCropPresetId = "original" | "16:9" | "16:10" | "21:9" | "9:19.5";

export interface StudioAdjustments {
  /** Exposure compensation in EV-like stops: [-1, 1], neutral 0 */
  exposure: number;
  /** Filmic midpoint contrast: [-0.5, 0.5], neutral 0 */
  contrast: number;
  /** Rec.709 saturation delta: [-1, 1], neutral 0 (-1 = pure monochrome) */
  saturation: number;
  /** Icon-friendly uniform dim overlay: [0, 0.65], neutral 0 */
  dim: number;
  /** Smooth radial edge vignette: [0, 1], neutral 0 */
  vignette: number;
  /** Lockscreen silk Gaussian blur radius in preview px: [0, 24], neutral 0 */
  blur: number;
  /** Organic screen-space film grain intensity: [0, 0.35], neutral 0 */
  grain: number;
  /** Crush near-black shadows smoothly to true OLED #000000 */
  oledBlack: boolean;
}

export interface StudioCropPreset {
  id: StudioCropPresetId;
  label: string;
  shortLabel: string;
  ratio: number | null;
}

export interface StudioLookPreset {
  id: string;
  label: string;
  description: string;
  swatches: [string, string, string];
  adjustments: Partial<StudioAdjustments>;
}

export interface StudioExportCropRect {
  sx: number;
  sy: number;
  cw: number;
  ch: number;
}

export const STUDIO_ADJUSTMENT_RANGES = {
  exposure: { min: -1, max: 1, default: 0 },
  contrast: { min: -0.5, max: 0.5, default: 0 },
  saturation: { min: -1, max: 1, default: 0 },
  dim: { min: 0, max: 0.65, default: 0 },
  vignette: { min: 0, max: 1, default: 0 },
  blur: { min: 0, max: 24, default: 0 },
  grain: { min: 0, max: 0.35, default: 0 },
} as const;

export const DEFAULT_STUDIO_ADJUSTMENTS: StudioAdjustments = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  dim: 0,
  vignette: 0,
  blur: 0,
  grain: 0,
  oledBlack: false,
};

export const STUDIO_CROP_PRESETS: ReadonlyArray<{
  id: StudioCropPresetId;
  label: string;
  shortLabel: string;
  ratio: number | null;
}> = [
  { id: "original", label: "Original", shortLabel: "Original", ratio: null },
  { id: "16:9", label: "Desktop 16:9", shortLabel: "16:9", ratio: 16 / 9 },
  { id: "16:10", label: "Laptop 16:10", shortLabel: "16:10", ratio: 16 / 10 },
  { id: "21:9", label: "Ultrawide 21:9", shortLabel: "21:9", ratio: 21 / 9 },
  { id: "9:19.5", label: "Phone 9:19.5", shortLabel: "Phone", ratio: 9 / 19.5 },
];

export const STUDIO_LOOKS: readonly StudioLookPreset[] = [
  {
    id: "original",
    label: "Original",
    description: "Untouched native image with zero processing",
    swatches: ["#3a3f4b", "#8a92a3", "#e2e6ee"],
    adjustments: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      dim: 0,
      vignette: 0,
      blur: 0,
      grain: 0,
      oledBlack: false,
    },
  },
  {
    id: "oled-midnight",
    label: "OLED Midnight",
    description: "True #000000 shadow crush with deep contrast for OLED panels",
    swatches: ["#000000", "#111827", "#38bdf8"],
    adjustments: {
      exposure: -0.18,
      contrast: 0.16,
      saturation: 0.06,
      dim: 0.14,
      vignette: 0.28,
      oledBlack: true,
    },
  },
  {
    id: "quiet-icons",
    label: "Quiet Icons",
    description: "Calm icon-friendly dim and soft edge falloff for clean desktops",
    swatches: ["#1e232c", "#475569", "#94a3b8"],
    adjustments: {
      exposure: -0.08,
      contrast: -0.06,
      saturation: -0.14,
      dim: 0.28,
      vignette: 0.34,
    },
  },
  {
    id: "lockscreen-silk",
    label: "Lockscreen Silk",
    description: "Atmospheric Gaussian silk that lets lockscreen clocks float cleanly",
    swatches: ["#1e1b2e", "#6366f1", "#c4b5fd"],
    adjustments: {
      exposure: -0.06,
      contrast: 0.05,
      saturation: 0.08,
      dim: 0.16,
      vignette: 0.22,
      blur: 10,
    },
  },
  {
    id: "silver-mono",
    label: "Silver Mono",
    description: "Editorial monochrome with crisp midtone contrast and subtle grain",
    swatches: ["#111111", "#6b7280", "#e5e7eb"],
    adjustments: {
      exposure: 0.04,
      contrast: 0.22,
      saturation: -1,
      vignette: 0.25,
      grain: 0.12,
    },
  },
  {
    id: "warm-film",
    label: "Warm Film",
    description: "Soft analog highlight rolloff with tactile 35mm grain and vignette",
    swatches: ["#2d1e16", "#b46a3c", "#e7c39c"],
    adjustments: {
      exposure: 0.06,
      contrast: 0.12,
      saturation: -0.08,
      vignette: 0.3,
      grain: 0.16,
    },
  },
];

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const clamped = value < min ? min : value > max ? max : value;
  return clamped === 0 ? 0 : clamped;
}

/**
 * Safely normalizes and clamps partial or out-of-range studio adjustments
 * into guaranteed valid bounds.
 */
export function clampStudioAdjustments(
  raw?: Partial<StudioAdjustments>
): StudioAdjustments {
  if (!raw) {
    return { ...DEFAULT_STUDIO_ADJUSTMENTS };
  }
  return {
    exposure: clampFinite(
      raw.exposure,
      STUDIO_ADJUSTMENT_RANGES.exposure.min,
      STUDIO_ADJUSTMENT_RANGES.exposure.max,
      DEFAULT_STUDIO_ADJUSTMENTS.exposure
    ),
    contrast: clampFinite(
      raw.contrast,
      STUDIO_ADJUSTMENT_RANGES.contrast.min,
      STUDIO_ADJUSTMENT_RANGES.contrast.max,
      DEFAULT_STUDIO_ADJUSTMENTS.contrast
    ),
    saturation: clampFinite(
      raw.saturation,
      STUDIO_ADJUSTMENT_RANGES.saturation.min,
      STUDIO_ADJUSTMENT_RANGES.saturation.max,
      DEFAULT_STUDIO_ADJUSTMENTS.saturation
    ),
    dim: clampFinite(
      raw.dim,
      STUDIO_ADJUSTMENT_RANGES.dim.min,
      STUDIO_ADJUSTMENT_RANGES.dim.max,
      DEFAULT_STUDIO_ADJUSTMENTS.dim
    ),
    vignette: clampFinite(
      raw.vignette,
      STUDIO_ADJUSTMENT_RANGES.vignette.min,
      STUDIO_ADJUSTMENT_RANGES.vignette.max,
      DEFAULT_STUDIO_ADJUSTMENTS.vignette
    ),
    blur: clampFinite(
      raw.blur,
      STUDIO_ADJUSTMENT_RANGES.blur.min,
      STUDIO_ADJUSTMENT_RANGES.blur.max,
      DEFAULT_STUDIO_ADJUSTMENTS.blur
    ),
    grain: clampFinite(
      raw.grain,
      STUDIO_ADJUSTMENT_RANGES.grain.min,
      STUDIO_ADJUSTMENT_RANGES.grain.max,
      DEFAULT_STUDIO_ADJUSTMENTS.grain
    ),
    oledBlack: Boolean(raw.oledBlack),
  };
}

const NEUTRAL_EPS = 1e-4;

/**
 * Returns true when all studio sliders are at zero and OLED pure-black crush is off.
 */
export function isNeutralStudioAdjustments(a?: StudioAdjustments | null): boolean {
  if (!a) return true;
  const c = clampStudioAdjustments(a);
  return (
    !c.oledBlack &&
    Math.abs(c.exposure) < NEUTRAL_EPS &&
    Math.abs(c.contrast) < NEUTRAL_EPS &&
    Math.abs(c.saturation) < NEUTRAL_EPS &&
    Math.abs(c.dim) < NEUTRAL_EPS &&
    Math.abs(c.vignette) < NEUTRAL_EPS &&
    Math.abs(c.blur) < NEUTRAL_EPS &&
    Math.abs(c.grain) < NEUTRAL_EPS
  );
}

/**
 * Resolves a Studio crop preset id into its numeric width/height target aspect ratio,
 * or `null` for `"original"`.
 */
export function resolveStudioCropTargetRatio(
  cropId: StudioCropPresetId
): number | null {
  const preset = STUDIO_CROP_PRESETS.find((p) => p.id === cropId);
  return preset ? preset.ratio : null;
}

/**
 * Computes a clean integer crop rectangle `{ sx, sy, cw, ch }` in source pixel coordinates.
 *
 * Uses centered horizontal framing and matches `smartCrop.ts` vertical compositional
 * weighting (upper-third ~34% anchor for portrait targets like `9:19.5` so subjects,
 * faces, and skylines are never awkwardly decapitated).
 */
export function computeStudioExportCropRect(
  srcW: number,
  srcH: number,
  cropId: StudioCropPresetId
): { sx: number; sy: number; cw: number; ch: number } {
  const safeW = Math.max(1, Math.round(Number.isFinite(srcW) ? srcW : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(srcH) ? srcH : 1));
  const targetRatio = resolveStudioCropTargetRatio(cropId);

  if (targetRatio === null) {
    return { sx: 0, sy: 0, cw: safeW, ch: safeH };
  }

  const srcRatio = safeW / safeH;
  let cw = safeW;
  let ch = safeH;

  if (srcRatio > targetRatio) {
    cw = Math.max(1, Math.min(safeW, Math.round(safeH * targetRatio)));
  } else if (srcRatio < targetRatio) {
    ch = Math.max(1, Math.min(safeH, Math.round(safeW / targetRatio)));
  }

  const trimX = Math.max(0, safeW - cw);
  const trimY = Math.max(0, safeH - ch);

  if (trimX <= 0 && trimY <= 0) {
    return { sx: 0, sy: 0, cw, ch };
  }

  const sx = Math.max(0, Math.min(trimX, Math.round(trimX * 0.5)));
  const verticalAnchor = targetRatio < 1 ? 0.34 : 0.5;
  const sy = Math.max(0, Math.min(trimY, Math.round(trimY * verticalAnchor)));

  return { sx, sy, cw, ch };
}

const CROP_FILENAME_SLUG: Record<StudioCropPresetId, string> = {
  original: "",
  "16:9": "16x9",
  "16:10": "16x10",
  "21:9": "21x9",
  "9:19.5": "9x19-5",
};

/**
 * Formats a clean, cross-platform-safe export filename (free of colons or illegal path chars).
 */
export function buildStudioExportFilename(
  baseName: string,
  cropId: StudioCropPresetId,
  ext: "png" | "jpg"
): string {
  const stripped = (baseName || "")
    .trim()
    .replace(/\.(?:png|jpe?g|webp|avif|gif|bmp|tiff?)$/i, "");

  const sanitized = stripped
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 72);

  const stem = sanitized || "wallroom-wallpaper";
  const cropSlug = CROP_FILENAME_SLUG[cropId] ?? "";
  const suffix = cropSlug ? `-studio-${cropSlug}` : "-studio";
  return `${stem}${suffix}.${ext}`;
}

/**
 * Builds a graceful CSS `filter` string approximating studio tone/blur adjustments
 * for 2D/CSS fallback rendering when WebGL2 is unavailable.
 */
export function buildStudioCssFilter(a: StudioAdjustments): string {
  const s = clampStudioAdjustments(a);
  if (isNeutralStudioAdjustments(s)) {
    return "none";
  }

  const filters: string[] = [];

  const brightness = Math.max(
    0.05,
    Math.pow(2, s.exposure * 1.15) * (1 - s.dim)
  );
  if (Math.abs(brightness - 1) > 0.004) {
    filters.push(`brightness(${brightness.toFixed(3)})`);
  }

  const contrast = Math.max(
    0.2,
    1 + s.contrast * 0.9 + (s.oledBlack ? 0.08 : 0)
  );
  if (Math.abs(contrast - 1) > 0.004) {
    filters.push(`contrast(${contrast.toFixed(3)})`);
  }

  if (Math.abs(s.saturation) > 0.004) {
    const saturate = Math.max(0, 1 + s.saturation);
    filters.push(`saturate(${saturate.toFixed(3)})`);
  }

  if (s.blur > 0.05) {
    filters.push(`blur(${Number(s.blur.toFixed(2))}px)`);
  }

  return filters.length > 0 ? filters.join(" ") : "none";
}
