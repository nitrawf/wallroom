export type NativeResolutionTier = "5K+" | "4K" | "2K" | "1080p" | "HD";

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
