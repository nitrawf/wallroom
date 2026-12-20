import type { AspectRatioId, ResolutionTier } from "./types";

export type NativeResolutionTier = "5K+" | "4K" | "2K" | "1080p" | "HD";

export interface MinResolutionTierLabels {
  /** Short badge shown in Display trigger & empty states, e.g. "4K+", "1440p+" */
  primary: string;
  /** Compact summary token without trailing plus where appropriate, e.g. "4K", "1440p+" */
  summary: string;
  /** Secondary descriptor, e.g. "UHD", "UWQHD", "QHD+" */
  sub: string;
}

/**
 * Honest minimum-resolution tier labels matching the actual pixel thresholds enforced
 * per aspect ratio in `providers.ts` & `CuratorView.tsx`:
 * - 16:9 / 16:10: "4k" => 3840x2160 (4K+ UHD), "2k" => 2560x1440/1600 (2K+ QHD)
 * - 21:9:         "4k" => 3440x1440 (1440p+ UWQHD), "2k" => 2560x1080 (1080p+ UWFHD)
 * - 9:19.5 Phone: "4k" => 1440x2560 (1440p+ QHD+),  "2k" => 1080x1920 (1080p+ FHD+)
 */
export function getMinResolutionTierLabels(
  aspectRatio: AspectRatioId,
  tier: ResolutionTier,
): MinResolutionTierLabels {
  if (aspectRatio === "9:19.5") {
    return tier === "4k"
      ? { primary: "1440p+", summary: "1440p+", sub: "QHD+" }
      : { primary: "1080p+", summary: "1080p+", sub: "FHD+" };
  }
  if (aspectRatio === "21:9") {
    return tier === "4k"
      ? { primary: "1440p+", summary: "1440p+", sub: "UWQHD" }
      : { primary: "1080p+", summary: "1080p+", sub: "UWFHD" };
  }
  return tier === "4k"
    ? { primary: "4K+", summary: "4K", sub: "UHD" }
    : { primary: "2K+", summary: "2K", sub: "QHD" };
}

/**
 * Honest, orientation-independent resolution classifier using both long & short edges.
 *
 * Prevents inflating 1080p phone wallpapers (1080×1920), 1440p phone wallpapers (1440×2560),
 * 3440×1440 UWQHD ultrawides, or 2560×1920 desktop photos into "4K".
 */
export function classifyResolutionTier(
  width?: number,
  height?: number,
): NativeResolutionTier | null {
  const w = width ?? 0;
  const h = height ?? 0;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }

  const longEdge = Math.max(w, h);
  const shortEdge = Math.min(w, h);

  // 5K+ (e.g. 5120×2880, 5120×2160 5K2K, 2880×5120, 6000×4000)
  if (longEdge >= 5120 && shortEdge >= 2160) {
    return "5K+";
  }

  // True 4K (e.g. 3840×2160, 2160×3840, 4096×2304, 2731×4096, 3840×1600 ultrawide)
  if (
    (longEdge >= 3800 && shortEdge >= 2100) ||
    (longEdge >= 3800 && shortEdge >= 1600 && w * h >= 6_000_000)
  ) {
    return "4K";
  }

  // 2K / QHD (e.g. 2560×1440, 1440×2560, 1440×3120, 3440×1440 UWQHD, 2560×1600, 2000×3000)
  if (longEdge >= 2500 && shortEdge >= 1400) {
    return "2K";
  }

  // 1080p / Full HD (e.g. 1920×1080, 1080×1920, 1080×2340, 1170×2532, 1290×2796, 1359×1920)
  if (longEdge >= 1900 && shortEdge >= 1050) {
    return "1080p";
  }

  return "HD";
}

/**
 * Plain-English verification label for the Lightbox archival disclosure row.
 */
export function formatNativeVerifiedLabel(
  width?: number,
  height?: number,
): string {
  const tier = classifyResolutionTier(width, height);
  if (!tier || tier === "HD") {
    return "Native detail verified";
  }
  return `Native ${tier} verified`;
}
