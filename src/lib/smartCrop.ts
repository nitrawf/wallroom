import type { AspectRatioId, ProviderId } from "./types";

export interface AspectRatioBounds {
  minRatio: number;
  maxRatio: number;
  orientation: "landscape" | "portrait";
}

/**
 * Orientation & aspect ratio bounds enforced consistently across discovery and client audits.
 * Prevents landscape 5K photos from passing 1440x2560 portrait checks (or vice versa).
 */
export const ASPECT_RATIO_BOUNDS: Record<AspectRatioId, AspectRatioBounds> = {
  "16:9": { minRatio: 1.42, maxRatio: 2.25, orientation: "landscape" },
  "16:10": { minRatio: 1.42, maxRatio: 2.05, orientation: "landscape" },
  "21:9": { minRatio: 2.05, maxRatio: 3.65, orientation: "landscape" },
  "9:19.5": { minRatio: 0.34, maxRatio: 0.77, orientation: "portrait" },
};

function buildWikimediaThumbUrl(
  rawUrl: string | undefined,
  targetWidth: 960 | 1920
): string | null {
  if (!rawUrl) return null;
  const cleanUrl = rawUrl.split("?")[0];
  // Already a /thumb/ URL — swap width step cleanly
  if (/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/thumb\/.+\/\d+px-[^/]+$/i.test(cleanUrl)) {
    return cleanUrl.replace(/\/(\d+)px-([^/]+)$/i, `/${targetWidth}px-$2`);
  }
  // Raw /commons/a/ab/Filename.(jpg|jpeg|png|webp) -> official cached /thumb/ step
  const rawMatch =
    /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/([0-9a-f]\/[0-9a-f]{2})\/([^/?#]+\.(?:jpe?g|png|webp))$/i.exec(
      cleanUrl
    );
  if (rawMatch) {
    const [, hashPath, filename] = rawMatch;
    return `https://upload.wikimedia.org/wikipedia/commons/thumb/${hashPath}/${filename}/${targetWidth}px-${filename}`;
  }
  return null;
}

/**
 * Wallhaven's `/lg/` thumbnails are always hard-cropped to 432x243 (16:9 landscape),
 * which destroys ~90% of a portrait wallpaper when rendered inside a vertical mobile card.
 * `/orig/` thumbnails preserve the wallpaper's true uncropped aspect ratio.
 * For Wikimedia raw 20MB+ files, uses Wikimedia's official 960px cached thumbnail tier.
 */
export function normalizeDisplayThumbUrl(
  thumbUrl: string | undefined,
  opts: {
    provider?: ProviderId | string;
    width?: number;
    height?: number;
    aspectRatio?: AspectRatioId;
  }
): string | undefined {
  if (!thumbUrl) return thumbUrl;
  const prov = (opts.provider || "").toLowerCase();
  if (prov === "wikimedia") {
    return buildWikimediaThumbUrl(thumbUrl, 960) || thumbUrl;
  }
  if (prov !== "wallhaven") return thumbUrl;

  const w = opts.width ?? 0;
  const h = opts.height ?? 0;
  const isPortrait =
    opts.aspectRatio === "9:19.5" || (w > 0 && h > 0 && h > w);
  const isUltrawide =
    opts.aspectRatio === "21:9" || (w > 0 && h > 0 && w / h >= 2.08);

  if (!isPortrait && !isUltrawide) return thumbUrl;

  // Upgrade Wallhaven's 16:9-cropped `/lg/` or 3:2-cropped `/small/` thumbnail to `/orig/`
  return thumbUrl.replace(
    /^(https:\/\/th\.wallhaven\.cc\/)(?:lg|small)(\/[^/]+\/[^/]+)$/i,
    "$1orig$2"
  );
}

/**
 * Returns a crisp high-resolution direct-CDN display URL (1920px–4K) for large showcase
 * surfaces (HeroSpotlight & 2x2 Bento featured cards) with ZERO `/api/proxy` usage.
 * Prefers fast CDN-resized 1920px tiers for massive archival hosts (Wikimedia/NASA/Pexels/Unsplash)
 * and native full CDN URLs for direct wallpaper hosts (Wallhaven/ESA/Blender Artists/Konachan/Cleveland).
 */
export function getHighResShowcaseUrl(opts: {
  provider?: ProviderId | string;
  url: string;
  thumbUrl?: string;
  width?: number;
}): string {
  const prov = (opts.provider || "").toLowerCase();
  const url = opts.url;
  const thumb = opts.thumbUrl || "";

  if (prov === "wikimedia") {
    const targetW: 960 | 1920 = opts.width && opts.width < 1200 ? 960 : 1920;
    return (
      buildWikimediaThumbUrl(thumb, targetW) ||
      buildWikimediaThumbUrl(url, targetW) ||
      url
    );
  }

  if (prov === "nasa") {
    if (thumb && /~(?:thumb|small|medium)\.jpg$/i.test(thumb)) {
      return thumb.replace(/~(?:thumb|small|medium)\.jpg$/i, "~large.jpg");
    }
    return url;
  }

  if (prov === "pexels") {
    if (thumb && /[?&]w=\d+/i.test(thumb)) {
      return thumb.replace(/([?&]w=)\d+/i, "$11920");
    }
    return url;
  }

  if (prov === "unsplash") {
    if (thumb && /[?&]w=\d+/i.test(thumb)) {
      return thumb.replace(/([?&]w=)\d+/i, "$11920");
    }
    return url;
  }

  if (prov === "esa") {
    // ESA/ESO candidate `url` is `/large/<id>.jpg` (~2048px-4K direct CDN JPEG)
    return url || thumb;
  }

  // Wallhaven, Blender Artists, Konachan, Cleveland, Pixabay, Flickr: direct high-res CDN URL
  return url || thumb;
}

export interface CropRect {
  sx: number;
  sy: number;
  cw: number;
  ch: number;
}

/**
 * Saliency-guided smart crop window selector.
 *
 * Uses a fast downscaled luminance gradient + local contrast map to locate the highest-energy
 * focal region along the single axis that must be trimmed, blended with a gentle compositional
 * prior (centered horizontally; upper-third weighted at ~34% vertically so faces, characters,
 * and horizons are never awkwardly decapitated on portrait crops).
 */
export function computeSmartCropRect(
  rgba: Uint8ClampedArray,
  sampleW: number,
  sampleH: number,
  srcW: number,
  srcH: number,
  targetRatio: number
): CropRect {
  const safeW = Math.max(1, Math.round(srcW));
  const safeH = Math.max(1, Math.round(srcH));
  const srcRatio = safeW / safeH;

  // Target crop dimensions at full source resolution
  let cw = safeW;
  let ch = safeH;
  if (srcRatio > targetRatio) {
    cw = Math.max(1, Math.min(safeW, Math.round(safeH * targetRatio)));
  } else {
    ch = Math.max(1, Math.min(safeH, Math.round(safeW / targetRatio)));
  }

  // Already essentially exact — zero shift needed
  const trimX = safeW - cw;
  const trimY = safeH - ch;
  if (trimX <= 2 && trimY <= 2) {
    return {
      sx: Math.round(trimX / 2),
      sy: Math.round(trimY / 2),
      cw,
      ch,
    };
  }

  const sw = Math.max(2, Math.floor(sampleW));
  const sh = Math.max(2, Math.floor(sampleH));
  if (rgba.length < sw * sh * 4) {
    return {
      sx: Math.round(trimX / 2),
      sy: targetRatio < 1 ? Math.round(trimY * 0.34) : Math.round(trimY / 2),
      cw,
      ch,
    };
  }

  // Convert sample buffer to luminance
  const luma = new Float32Array(sw * sh);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    luma[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  // Compute per-pixel gradient + chroma salience (rewards sharp focal detail & colorful subjects)
  const colEnergy = new Float64Array(sw);
  const rowEnergy = new Float64Array(sh);

  for (let y = 1; y < sh - 1; y++) {
    const rowOff = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      const idx = rowOff + x;
      const gx = luma[idx + 1] - luma[idx - 1];
      const gy = luma[idx + sw] - luma[idx - sw];
      const grad = Math.sqrt(gx * gx + gy * gy);

      const p = idx * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      // Weight edges strongly, plus mild chroma boost (captures anime hair/eyes & warm highlights)
      // Mild upper-middle vertical emphasis avoids locking onto foreground ground clutter
      const yNorm = y / sh;
      const vWeight = yNorm >= 0.12 && yNorm <= 0.68 ? 1.18 : 0.9;
      const energy = (grad * 1.0 + chroma * 0.14) * vWeight;
      colEnergy[x] += energy;
      rowEnergy[y] += energy;
    }
  }

  if (trimX > 2) {
    // Slide horizontal window of width winW across sample columns
    const winW = Math.max(1, Math.min(sw, Math.round((cw / safeW) * sw)));
    const maxStart = sw - winW;
    if (maxStart <= 0) {
      return { sx: Math.round(trimX / 2), sy: 0, cw, ch };
    }

    const prefix = new Float64Array(sw + 1);
    for (let x = 0; x < sw; x++) {
      prefix[x + 1] = prefix[x] + colEnergy[x];
    }
    const totalEnergy = prefix[sw] || 1;
    const centerStart = maxStart / 2;

    let bestStart = centerStart;
    let bestScore = -Infinity;
    for (let start = 0; start <= maxStart; start++) {
      const windowFraction = (prefix[start + winW] - prefix[start]) / totalEnergy;
      // Gentle center prior so uniform scenes stay gracefully centered
      const distNorm = Math.abs(start - centerStart) / Math.max(1, centerStart);
      const prior = 1 - 0.12 * distNorm * distNorm;
      const score = windowFraction * prior;
      if (score > bestScore) {
        bestScore = score;
        bestStart = start;
      }
    }

    const sx = Math.max(
      0,
      Math.min(trimX, Math.round((bestStart / maxStart) * trimX))
    );
    return { sx, sy: 0, cw, ch };
  }

  // Slide vertical window of height winH across sample rows
  const winH = Math.max(1, Math.min(sh, Math.round((ch / safeH) * sh)));
  const maxStart = sh - winH;
  if (maxStart <= 0) {
    return { sx: 0, sy: Math.round(trimY / 2), cw, ch };
  }

  const prefix = new Float64Array(sh + 1);
  for (let y = 0; y < sh; y++) {
    prefix[y + 1] = prefix[y] + rowEnergy[y];
  }
  const totalEnergy = prefix[sh] || 1;
  // Slightly upper-weighted compositional anchor for portrait crops (protects heads & skies)
  const anchorStart = targetRatio < 1 ? maxStart * 0.34 : maxStart * 0.45;

  let bestStart = anchorStart;
  let bestScore = -Infinity;
  for (let start = 0; start <= maxStart; start++) {
    const windowFraction = (prefix[start + winH] - prefix[start]) / totalEnergy;
    const distNorm = Math.abs(start - anchorStart) / Math.max(1, maxStart * 0.5);
    const prior = 1 - 0.14 * distNorm * distNorm;
    const score = windowFraction * prior;
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }

  const sy = Math.max(
    0,
    Math.min(trimY, Math.round((bestStart / maxStart) * trimY))
  );
  return { sx: 0, sy, cw, ch };
}
