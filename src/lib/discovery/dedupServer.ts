import type {
  DiscoverFilteredStats,
  DiscoveryCandidate,
  MediaProfile,
  MediaProfileFilter,
  ToneFilter,
} from "@/lib/types";
import { isAllowedProxyUrl } from "@/lib/discovery/filters";
import {
  deduplicateCandidatesPerceptually,
  dhashFromGray9x8,
  type DualDhash,
} from "@/lib/discovery/dedup";
import {
  detectArtStudioBorder,
  detectInteriorDividerBar,
  detectSevereLetterbox,
  detectWhiteCutoutPerimeter,
} from "@/lib/analyzer";

const MAX_THUMB_HASH_CACHE = 3000;
const THUMB_HASH_TTL_MS = 24 * 60 * 60 * 1000;
const THUMB_FETCH_TIMEOUT_MS = 2_000;
const ENRICH_TOTAL_BUDGET_MS = 2_400;
const MAX_THUMB_BYTES = 1_500_000;
const THUMB_CONCURRENCY = 8;

export interface ThumbPixelMetrics {
  meanLuma: number;
  darkRatio: number;
  pureBlackPct: number;
  hasInteriorDivider: boolean;
  hasWhiteCutoutPerimeter: boolean;
  hasArtStudioBorder: boolean;
  hasSevereLetterbox: boolean;
}

export interface ThumbEnrichment {
  hashes: DualDhash;
  metrics: ThumbPixelMetrics;
}

const thumbHashCache = new Map<string, { enrichment: ThumbEnrichment; expiresAt: number }>();

export function clearThumbHashCache(): void {
  thumbHashCache.clear();
}

type SharpFactory = typeof import("sharp").default;
let cachedSharp: SharpFactory | null | undefined;

async function getSharp(): Promise<SharpFactory | null> {
  if (cachedSharp !== undefined) return cachedSharp;
  try {
    const mod = await import("sharp");
    cachedSharp = (mod.default ?? mod) as unknown as SharpFactory;
    return cachedSharp;
  } catch {
    cachedSharp = null;
    return null;
  }
}

/**
 * Pure, fast (< 0.5 ms on 160x90) RGB thumbnail pixel metrics & structural curation detectors.
 */
export function analyzeThumbnailRgb(
  rgb: Uint8Array,
  width: number,
  height: number,
): ThumbPixelMetrics {
  const totalPixels = width * height;
  if (width <= 0 || height <= 0 || rgb.length < totalPixels * 3) {
    return {
      meanLuma: 0.5,
      darkRatio: 0,
      pureBlackPct: 0,
      hasInteriorDivider: false,
      hasWhiteCutoutPerimeter: false,
      hasArtStudioBorder: false,
      hasSevereLetterbox: false,
    };
  }

  const inv255 = 1.0 / 255.0;
  let sumL = 0.0;
  let darkCount = 0;
  let pureBlackCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    const off = i * 3;
    const r = rgb[off];
    const g = rgb[off + 1];
    const b = rgb[off + 2];
    const l = (0.299 * r + 0.587 * g + 0.114 * b) * inv255;
    sumL += l;
    if (l < 0.14) darkCount++;
    if (r <= 5 && g <= 5 && b <= 5) pureBlackCount++;
  }

  const invTotal = 1.0 / totalPixels;
  const meanLuma = Math.round(sumL * invTotal * 1000) / 1000;
  const darkRatio = Math.round(darkCount * invTotal * 1000) / 1000;
  const pureBlackPct = Math.round(pureBlackCount * invTotal * 1000) / 10;

  return {
    meanLuma,
    darkRatio,
    pureBlackPct,
    hasInteriorDivider: detectInteriorDividerBar(rgb, width, height, 3),
    hasWhiteCutoutPerimeter: detectWhiteCutoutPerimeter(rgb, width, height, 3),
    hasArtStudioBorder: detectArtStudioBorder(rgb, width, height, 3),
    hasSevereLetterbox: detectSevereLetterbox(rgb, width, height, 3),
  };
}

/**
 * Pure server-side thumbnail curation rejection policy driven by decoded pixel metrics.
 */
export function shouldRejectThumbnail(
  metrics: ThumbPixelMetrics,
  opts: {
    tone?: ToneFilter;
    mediaProfile?: MediaProfileFilter;
    detectedProfile?: MediaProfile;
  } = {},
): { reject: boolean; reason?: string } {
  if (metrics.hasInteriorDivider) {
    return { reject: true, reason: "multi-panel split/divider" };
  }
  if (metrics.hasWhiteCutoutPerimeter) {
    return { reject: true, reason: "white cutout backdrop" };
  }
  if (
    (opts.mediaProfile === "art" || opts.detectedProfile === "art") &&
    metrics.hasArtStudioBorder
  ) {
    return { reject: true, reason: "studio backdrop border" };
  }
  if (opts.tone !== "oled" && metrics.hasSevereLetterbox) {
    return { reject: true, reason: "uniform letterbox/pillarbox" };
  }
  if (
    opts.tone === "oled" &&
    (metrics.meanLuma > 0.44 || (metrics.darkRatio < 0.22 && metrics.pureBlackPct < 4.0))
  ) {
    return { reject: true, reason: "too bright for OLED" };
  }
  if (opts.tone === "light" && metrics.meanLuma < 0.28) {
    return { reject: true, reason: "too dark for Light" };
  }
  return { reject: false };
}

function dhashFromRgbBox(
  rgb: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  cw: number,
  ch: number,
): string {
  const gray9x8 = new Uint8Array(9 * 8);
  for (let oy = 0; oy < 8; oy++) {
    const ys = y0 + Math.floor((oy * ch) / 8);
    const ye = Math.max(ys + 1, Math.min(height, y0 + Math.ceil(((oy + 1) * ch) / 8)));
    for (let ox = 0; ox < 9; ox++) {
      const xs = x0 + Math.floor((ox * cw) / 9);
      const xe = Math.max(xs + 1, Math.min(width, x0 + Math.ceil(((ox + 1) * cw) / 9)));
      let sum = 0.0;
      let cnt = 0;
      for (let y = ys; y < ye; y++) {
        const rowOff = y * width * 3;
        for (let x = xs; x < xe; x++) {
          const off = rowOff + x * 3;
          sum += 0.299 * rgb[off] + 0.587 * rgb[off + 1] + 0.114 * rgb[off + 2];
          cnt++;
        }
      }
      gray9x8[oy * 9 + ox] = cnt > 0 ? Math.round(sum / cnt) : 0;
    }
  }
  return dhashFromGray9x8(gray9x8);
}

/**
 * Decodes an image buffer once to 160x90 (or 90x160 for portrait) raw sRGB in sharp
 * and computes both dual 64-bit dHashes and thumbnail pixel curation metrics.
 */
export async function computeThumbEnrichmentFromBuffer(
  buf: Uint8Array | Buffer,
): Promise<ThumbEnrichment | null> {
  const sharpFn = await getSharp();
  if (!sharpFn || buf.byteLength < 64) return null;

  try {
    const meta = await sharpFn(buf, { failOn: "none" }).metadata();
    const rawW = meta.width ?? 0;
    const rawH = meta.height ?? 0;
    if (rawW < 16 || rawH < 16) return null;

    const orientation = meta.orientation ?? 1;
    const swapped = orientation >= 5 && orientation <= 8;
    const w = swapped ? rawH : rawW;
    const h = swapped ? rawW : rawH;
    const isPortrait = h > w;
    const tw = isPortrait ? 90 : 160;
    const th = isPortrait ? 160 : 90;

    const { data: rgbBuf, info } = await sharpFn(buf, { failOn: "none" })
      .rotate()
      .resize(tw, th, { fit: "fill" })
      .flatten({ background: "#ffffff" })
      .toColorspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (info.channels !== 3 || rgbBuf.length < tw * th * 3) return null;

    const fullDhash = dhashFromRgbBox(rgbBuf, tw, th, 0, 0, tw, th);

    const cropW = Math.max(9, Math.round(tw * 0.7));
    const cropH = Math.max(8, Math.round(th * 0.7));
    const left = Math.max(0, Math.floor((tw - cropW) / 2));
    const top = Math.max(0, Math.floor((th - cropH) / 2));
    const centerDhash = dhashFromRgbBox(
      rgbBuf,
      tw,
      th,
      left,
      top,
      Math.min(cropW, tw - left),
      Math.min(cropH, th - top),
    );

    const metrics = analyzeThumbnailRgb(rgbBuf, tw, th);
    return {
      hashes: { fullDhash, centerDhash },
      metrics,
    };
  } catch {
    return null;
  }
}

/**
 * Computes both full-frame 64-bit dHash and center-70% crop 64-bit dHash from an image buffer.
 */
export async function computeDualDhashFromBuffer(
  buf: Uint8Array | Buffer,
): Promise<DualDhash | null> {
  const enriched = await computeThumbEnrichmentFromBuffer(buf);
  return enriched ? enriched.hashes : null;
}

function pickCompactThumbUrl(cand: DiscoveryCandidate): string {
  const raw = cand.thumbUrl || cand.url;
  if (!raw) return "";
  if (cand.provider === "wallhaven") {
    const small = raw
      .replace("https://th.wallhaven.cc/lg/", "https://th.wallhaven.cc/small/")
      .replace("https://th.wallhaven.cc/orig/", "https://th.wallhaven.cc/small/");
    if (isAllowedProxyUrl(small).ok) return small;
  }
  return isAllowedProxyUrl(raw).ok ? raw : "";
}

function getCachedThumbEnrichment(url: string): ThumbEnrichment | null {
  const hit = thumbHashCache.get(url);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    thumbHashCache.delete(url);
    return null;
  }
  thumbHashCache.delete(url);
  thumbHashCache.set(url, hit);
  return hit.enrichment;
}

function setCachedThumbEnrichment(url: string, enrichment: ThumbEnrichment): void {
  if (thumbHashCache.has(url)) {
    thumbHashCache.delete(url);
  } else if (thumbHashCache.size >= MAX_THUMB_HASH_CACHE) {
    const oldest = thumbHashCache.keys().next().value;
    if (oldest !== undefined) thumbHashCache.delete(oldest);
  }
  thumbHashCache.set(url, { enrichment, expiresAt: Date.now() + THUMB_HASH_TTL_MS });
}

async function fetchThumbEnrichment(
  url: string,
  userAgent: string,
  deadlineMs: number,
): Promise<ThumbEnrichment | null> {
  const cached = getCachedThumbEnrichment(url);
  if (cached) return cached;

  const remaining = deadlineMs - Date.now();
  if (remaining < 180) return null;

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(THUMB_FETCH_TIMEOUT_MS, remaining),
  );
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": userAgent,
        Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
      },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const cl = Number.parseInt(res.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(cl) && cl > MAX_THUMB_BYTES) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_THUMB_BYTES || ab.byteLength < 64) return null;
    const enrichment = await computeThumbEnrichmentFromBuffer(Buffer.from(ab));
    if (enrichment) {
      setCachedThumbEnrichment(url, enrichment);
    }
    return enrichment;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Server-side thumbnail enrichment, pixel curation gating & perceptual near-duplicate elimination.
 * Runs bounded parallel fetches on compact (~15 KB) thumbnails inside `/api/discover`
 * (outbound only — 0 Fast Origin Transfer impact except +40 bytes of hex per candidate!),
 * attaches `thumbDhash` + `thumbCenterDhash`, filters structural non-wallpapers / tone mismatches
 * when thumbnail pixels were decoded (fail-open on timeout), and drops exact & cropped duplicates.
 */
export async function enrichAndDeduplicateCandidates(
  candidates: DiscoveryCandidate[],
  opts?: {
    userAgent?: string;
    budgetMs?: number;
    tone?: ToneFilter;
    mediaProfile?: MediaProfileFilter;
    stats?: DiscoverFilteredStats;
  },
): Promise<DiscoveryCandidate[]> {
  if (candidates.length === 0) return candidates;
  const sharpFn = await getSharp();
  if (!sharpFn) return candidates;

  const userAgent = opts?.userAgent ?? "Wallroom/1.0 (+https://wallroom.vercel.app)";
  const deadlineMs = Date.now() + (opts?.budgetMs ?? ENRICH_TOTAL_BUDGET_MS);

  const enriched = candidates.map((c) => ({ ...c }));
  const rejectedIndices = new Set<number>();
  let cursor = 0;

  const worker = async () => {
    while (cursor < enriched.length && Date.now() < deadlineMs) {
      const idx = cursor++;
      const cand = enriched[idx];
      const thumbUrl = pickCompactThumbUrl(cand);

      let enrichment: ThumbEnrichment | null = thumbUrl
        ? getCachedThumbEnrichment(thumbUrl)
        : null;

      if (!enrichment) {
        if (cand.thumbDhash && cand.thumbCenterDhash) continue;
        if (!thumbUrl) continue;
        enrichment = await fetchThumbEnrichment(thumbUrl, userAgent, deadlineMs);
      }

      if (enrichment) {
        cand.thumbDhash = cand.thumbDhash ?? enrichment.hashes.fullDhash;
        cand.thumbCenterDhash = cand.thumbCenterDhash ?? enrichment.hashes.centerDhash;
        const decision = shouldRejectThumbnail(enrichment.metrics, {
          tone: opts?.tone,
          mediaProfile: opts?.mediaProfile,
          detectedProfile: cand.provenance?.detectedProfile,
        });
        if (decision.reject) {
          rejectedIndices.add(idx);
          if (opts?.stats) {
            opts.stats.nonWallpaper++;
          }
        }
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(THUMB_CONCURRENCY, enriched.length) },
    () => worker(),
  );
  await Promise.all(workers);

  const kept =
    rejectedIndices.size > 0
      ? enriched.filter((_, idx) => !rejectedIndices.has(idx))
      : enriched;

  return deduplicateCandidatesPerceptually(kept);
}
