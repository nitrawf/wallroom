import type {
  AspectRatioId,
  DiscoverFilteredStats,
  DiscoverIntent,
  DiscoverQueryPayload,
  DiscoverResponse,
  DiscoveryCandidate,
  MediaProfile,
  ProvenanceInfo,
  ProviderId,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";
import { deduplicateCandidatesPerceptually } from "./dedup";
import {
  clearThumbHashCache,
  enrichAndDeduplicateCandidates,
} from "./dedupServer";
import {
  AI_SOURCE_HOST_PATTERNS,
  AI_TAG_PATTERNS,
  ALWAYS_BANNED_PATTERNS,
  ART_DIGITAL_FANTASY_QUERY_RE,
  MAX_IMAGE_BYTES,
  NON_WALLPAPER_CATEGORY_PATTERNS,
  PORTRAIT_TITLE_RE,
  RAW_CAMERA_DUMP_TITLE_RE,
  SCREENSHOT_TAG_PATTERNS,
  SKETCHY_BANNED_PATTERNS,
  WALLHAVEN_NON_TRADITIONAL_ART_TAG_RE,
  WALLHAVEN_TRADITIONAL_FINE_ART_TAG_RE,
  detectMediaProfileFromQuery,
  hasScreenshotTag,
  inferWallhavenProfileFromTags,
  isAllowedProxyUrl,
  isBannedTitle,
  isSpaceQuery,
  normalizeTypography,
  stripHtml,
} from "./filters";

export { inferWallhavenProfileFromTags };

/**
 * WMF & upstream API-compliant User-Agent string.
 * Configure `WALLROOM_CONTACT_EMAIL` on public deployments so Wikimedia Commons admins
 * have a direct operator email alongside the project repository and issue tracker.
 */
export function getWallroomUserAgent(contactEmail?: string): string {
  const email = (contactEmail ?? process.env.WALLROOM_CONTACT_EMAIL ?? "").trim();
  const contact = email
    ? `mailto:${email}`
    : "https://github.com/nitrawf/wallroom/issues";
  return `Wallroom/1.0 (https://github.com/nitrawf/wallroom; ${contact}; wallpaper-curator)`;
}

export const WALLROOM_USER_AGENT = getWallroomUserAgent();

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_XML_BYTES = 4 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 10_000;
const SUBREQUEST_TIMEOUT_MS = 6_000;
const META_TIMEOUT_MS = 4_500;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const CURATED_CACHE_TTL_MS = 15 * 60 * 1000;
const ESA_FEED_CACHE_TTL_MS = 30 * 60 * 1000;
const BLENDER_TOP_CACHE_TTL_MS = 30 * 60 * 1000;
const BLENDER_TOPIC_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BLENDER_TOPIC_CACHE_ENTRIES = 300;
const PIXABAY_DEFAULT_COOLDOWN_MS = 60_000;
const PIXABAY_MIN_REMAINING = 5;
const MAX_CACHE_ENTRIES = 120;
const WALLHAVEN_META_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_WALLHAVEN_META_ENTRIES = 2000;
const WALLHAVEN_COOLDOWN_MS = 60_000;
const WALLHAVEN_WINDOW_MS = 60_000;
const WALLHAVEN_SOFT_CAP = 36;
const WALLHAVEN_SECONDARY_PASS_LIMIT = 38;
const UNSPLASH_WINDOW_MS = 60 * 60 * 1000;
const UNSPLASH_HOURLY_CAP = 40;
const UNSPLASH_MIN_REMAINING = 5;
const PEXELS_DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;
const PEXELS_MIN_REMAINING = 5;
const WIKIMEDIA_DEFAULT_COOLDOWN_MS = 60_000;
const WIKIMEDIA_MAX_COOLDOWN_MS = 10 * 60_000;
const WIKIMEDIA_INLINE_RETRY_MAX_MS = 2_000;
const KONACHAN_PACE_MS = 350;
const KONACHAN_COOLDOWN_MS = 60_000;

interface AspectSpec {
  id: AspectRatioId;
  wallhavenAtleast: string;
  wallhavenRatios: string;
  minWidth: number;
  minHeight: number;
  minRatio: number;
  maxRatio: number;
  orientation: "landscape" | "portrait";
  unsplashTargetWidth: number;
}

const ASPECT_SPECS_4K: Record<AspectRatioId, AspectSpec> = {
  "16:9": {
    id: "16:9",
    wallhavenAtleast: "3840x2160",
    wallhavenRatios: "16x9,16x10",
    minWidth: 3840,
    minHeight: 2160,
    minRatio: 1.45,
    maxRatio: 2.2,
    orientation: "landscape",
    unsplashTargetWidth: 3840,
  },
  "16:10": {
    id: "16:10",
    wallhavenAtleast: "3840x2160",
    wallhavenRatios: "16x10,16x9",
    minWidth: 3840,
    minHeight: 2160,
    minRatio: 1.45,
    maxRatio: 2.0,
    orientation: "landscape",
    unsplashTargetWidth: 3840,
  },
  "21:9": {
    id: "21:9",
    wallhavenAtleast: "3440x1440",
    wallhavenRatios: "21x9,32x9",
    minWidth: 3440,
    minHeight: 1440,
    minRatio: 2.1,
    maxRatio: 3.6,
    orientation: "landscape",
    unsplashTargetWidth: 3840,
  },
  "9:19.5": {
    id: "9:19.5",
    wallhavenAtleast: "1440x2560",
    wallhavenRatios: "portrait",
    minWidth: 1440,
    minHeight: 2560,
    minRatio: 0.35,
    maxRatio: 0.76,
    orientation: "portrait",
    unsplashTargetWidth: 1440,
  },
};

const ASPECT_SPECS_2K: Record<AspectRatioId, AspectSpec> = {
  "16:9": {
    id: "16:9",
    wallhavenAtleast: "2560x1440",
    wallhavenRatios: "16x9,16x10",
    minWidth: 2560,
    minHeight: 1440,
    minRatio: 1.45,
    maxRatio: 2.2,
    orientation: "landscape",
    unsplashTargetWidth: 2560,
  },
  "16:10": {
    id: "16:10",
    wallhavenAtleast: "2560x1600",
    wallhavenRatios: "16x10,16x9",
    minWidth: 2560,
    minHeight: 1600,
    minRatio: 1.45,
    maxRatio: 2.0,
    orientation: "landscape",
    unsplashTargetWidth: 2560,
  },
  "21:9": {
    id: "21:9",
    wallhavenAtleast: "2560x1080",
    wallhavenRatios: "21x9,32x9",
    minWidth: 2560,
    minHeight: 1080,
    minRatio: 2.1,
    maxRatio: 3.6,
    orientation: "landscape",
    unsplashTargetWidth: 2560,
  },
  "9:19.5": {
    id: "9:19.5",
    wallhavenAtleast: "1080x1920",
    wallhavenRatios: "portrait",
    minWidth: 1080,
    minHeight: 1920,
    minRatio: 0.35,
    maxRatio: 0.76,
    orientation: "portrait",
    unsplashTargetWidth: 1080,
  },
};

function getAspectSpec(
  aspectRatio?: AspectRatioId,
  minResolution?: ResolutionTier,
): AspectSpec {
  const table = minResolution === "2k" ? ASPECT_SPECS_2K : ASPECT_SPECS_4K;
  if (aspectRatio && aspectRatio in table) {
    return table[aspectRatio];
  }
  return table["16:9"];
}

function normalizePage(page?: number): number {
  if (typeof page !== "number" || !Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(10, Math.floor(page)));
}

function normalizeHex6(raw?: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.trim().replace(/^#/, "").toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(clean)) return undefined;
  return clean;
}

function createEmptyStats(): DiscoverFilteredStats {
  return {
    aiBlocked: 0,
    lowResOrDensity: 0,
    nonWallpaper: 0,
    totalScanned: 0,
  };
}

function resolveMediaProfile(payload: DiscoverQueryPayload): MediaProfile {
  if (payload.mediaProfile && payload.mediaProfile !== "auto") {
    return payload.mediaProfile;
  }
  const q = (payload.query ?? "").trim();
  if (q) {
    return detectMediaProfileFromQuery(q);
  }
  if (payload.sources && payload.sources.length === 1) {
    if (payload.sources[0] === "konachan") return "anime";
    if (payload.sources[0] === "cleveland") return "art";
    if (payload.sources[0] === "blenderartists") return "digital";
  }
  return "photo";
}

function resolveDiscoverIntent(payload: DiscoverQueryPayload): DiscoverIntent {
  if (payload.intent === "curated" || payload.intent === "search") {
    return payload.intent;
  }
  return (payload.query ?? "").trim().length > 0 ? "search" : "curated";
}

function normalizeLikeWallhavenId(raw?: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return /^[a-z0-9]{4,16}$/i.test(trimmed) ? trimmed : undefined;
}

function extractDomainFromUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(withProto).hostname.toLowerCase().replace(/^www\./, "");
    return host.includes(".") ? host : undefined;
  } catch {
    return undefined;
  }
}

function normalizeHttpUrlToHttps(
  rawUrl?: string,
  opts?: { allowProtocolRelative?: boolean },
): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  let trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return undefined;
  }
  if (opts?.allowProtocolRelative && trimmed.startsWith("//")) {
    trimmed = `https:${trimmed}`;
  } else if (/^http:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed.slice(7)}`;
  } else if (!/^https:\/\//i.test(trimmed)) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password) return undefined;
  const host = parsed.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host.endsWith(".local")) {
    return undefined;
  }
  return parsed.toString();
}

function extractFirstHrefFromHtml(rawHtml?: string): string | undefined {
  if (!rawHtml || typeof rawHtml !== "string") return undefined;
  const m = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(rawHtml);
  const href = m ? (m[1] ?? m[2] ?? "").trim() : "";
  if (!href || href.startsWith("#") || href.startsWith("/w/index.php")) {
    return undefined;
  }
  if (href.startsWith("/wiki/")) {
    return normalizeHttpUrlToHttps(`https://commons.wikimedia.org${href}`);
  }
  return normalizeHttpUrlToHttps(href, { allowProtocolRelative: true });
}

export function appendUnsplashUtm(rawUrl?: string): string | undefined {
  const normalized = normalizeHttpUrlToHttps(rawUrl);
  if (!normalized) return undefined;
  try {
    const parsed = new URL(normalized);
    parsed.searchParams.set("utm_source", "wallroom");
    parsed.searchParams.set("utm_medium", "referral");
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function parseRetryAfterMs(
  rawHeader: string | null,
  defaultMs: number,
  maxMs: number,
  now = Date.now(),
): number {
  if (!rawHeader) return defaultMs;
  const trimmed = rawHeader.trim();
  if (!trimmed) return defaultMs;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(maxMs, Math.max(0, Math.round(secs * 1000)));
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(maxMs, Math.max(0, parsedDate - now));
  }
  return defaultMs;
}

function parseCreatedEra(raw?: string): { createdYear?: number; isPreAiEra?: boolean } {
  if (!raw || typeof raw !== "string") return {};
  const trimmed = raw.trim();
  const m = /^(?:c\.?\s*|circa\s+)?(\d{4})(?:[:\-/.](\d{1,2}))?/i.exec(trimmed);
  if (!m) return {};
  const year = Number.parseInt(m[1], 10);
  const month = m[2] ? Number.parseInt(m[2], 10) : 1;
  if (!Number.isFinite(year) || year < 1000 || year > 2100) return {};
  const isPreAiEra = year <= 2021 || (year === 2022 && month < 6);
  return { createdYear: year, isPreAiEra };
}

function parseUnixOrDateEra(raw?: number | string): { createdYear?: number; isPreAiEra?: boolean } {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    if (year >= 1000 && year <= 2100) {
      return {
        createdYear: year,
        isPreAiEra: year <= 2021 || (year === 2022 && month < 6),
      };
    }
    return {};
  }
  if (typeof raw === "string") {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 100_000_000) {
      return parseUnixOrDateEra(asNum);
    }
    return parseCreatedEra(raw);
  }
  return {};
}

// ---------------------------------------------------------------------------
// Inline Self-Contained sRGB -> OKLab Helper (Björn Ottosson exact matrices)
// ---------------------------------------------------------------------------

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow(Math.max(0, (c + 0.055) / 1.055), 2.4);
}

function hexToOklab(hex: string): [number, number, number] | null {
  if (typeof hex !== "string") return null;
  let s = hex.trim().replace(/^#/, "");
  if (s.length === 3) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;

  const r = srgbChannelToLinear(Number.parseInt(s.slice(0, 2), 16) / 255);
  const g = srgbChannelToLinear(Number.parseInt(s.slice(2, 4), 16) / 255);
  const b = srgbChannelToLinear(Number.parseInt(s.slice(4, 6), 16) / 255);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const sC = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, sC));

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bOut = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  return [L, a, bOut];
}

function hexPerceivedLuma255(hex: string): number | null {
  if (typeof hex !== "string") return null;
  let s = hex.trim().replace(/^#/, "");
  if (s.length === 3) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  const r = Number.parseInt(s.slice(0, 2), 16);
  const g = Number.parseInt(s.slice(2, 4), 16);
  const b = Number.parseInt(s.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function minPerceivedLuma255(colorsHex: string[]): number | null {
  if (!colorsHex || colorsHex.length === 0) return null;
  let minL = Number.POSITIVE_INFINITY;
  for (const hex of colorsHex) {
    const l = hexPerceivedLuma255(hex);
    if (l !== null && l < minL) {
      minL = l;
    }
  }
  return Number.isFinite(minL) ? minL : null;
}

function meanOklabLuma(colorsHex: string[]): number | null {
  if (!colorsHex || colorsHex.length === 0) return null;
  let sumL = 0;
  let count = 0;
  for (const hex of colorsHex) {
    const lab = hexToOklab(hex);
    if (lab) {
      sumL += lab[0];
      count++;
    }
  }
  return count > 0 ? sumL / count : null;
}

function scoreToneLuma(colorsHex: string[], tone: Exclude<ToneFilter, "any">): number {
  const meanL = meanOklabLuma(colorsHex);
  if (meanL === null) return 62.0;
  const hasPureBlack = colorsHex.some((c) => c.trim().toLowerCase() === "#000000");

  if (tone === "oled") {
    let score = 92.0;
    if (meanL > 0.24) {
      score -= (meanL - 0.24) * 165.0;
    }
    if (hasPureBlack) {
      score += 6.0;
    }
    return Math.max(0.0, Math.min(98.0, score));
  }

  if (tone === "dark") {
    let score = 90.0;
    if (meanL < 0.04) {
      score -= (0.04 - meanL) * 80.0;
    } else if (meanL > 0.48) {
      score -= (meanL - 0.48) * 150.0;
    }
    return Math.max(0.0, Math.min(96.0, score));
  }

  // light
  let score = 90.0;
  if (meanL < 0.54) {
    score -= (0.54 - meanL) * 150.0;
  } else if (meanL > 0.96) {
    score -= (meanL - 0.96) * 80.0;
  }
  return Math.max(0.0, Math.min(96.0, score));
}

/**
 * Fast 0..100 OKLab palette proximity pre-score for Wallhaven 5-swatch metadata.
 * Matches `_oklab_pre_score` in wallpaper_curator.py.
 */
export function oklabPreScoreSwatches(
  colorsHex: string[],
  paletteHex: string[],
  lumaRange: [number, number] = [0.05, 0.55],
): number {
  if (!colorsHex || colorsHex.length === 0) {
    return 62.0;
  }
  const imgLab = colorsHex
    .map(hexToOklab)
    .filter((v): v is [number, number, number] => v !== null);
  const palLab = (paletteHex ?? [])
    .map(hexToOklab)
    .filter((v): v is [number, number, number] => v !== null);

  if (imgLab.length === 0 || palLab.length === 0) {
    return 62.0;
  }

  let sumMinD = 0;
  let sumL = 0;
  for (const [iL, ia, ib] of imgLab) {
    sumL += iL;
    let minD = Number.POSITIVE_INFINITY;
    for (const [pL, pa, pb] of palLab) {
      const dL = iL - pL;
      const da = (ia - pa) * 2.5;
      const db = (ib - pb) * 2.5;
      const d = Math.sqrt(dL * dL + da * da + db * db);
      if (d < minD) {
        minD = d;
      }
    }
    sumMinD += minD;
  }

  const meanD = sumMinD / imgLab.length;
  const meanL = sumL / imgLab.length;
  const [lMin, lMax] = lumaRange;
  let lPen = 0.0;
  if (meanL < lMin) {
    lPen = (lMin - meanL) * 120.0;
  } else if (meanL > lMax) {
    lPen = (meanL - lMax) * 140.0;
  }
  return Math.max(0.0, Math.min(100.0, 96.0 - meanD * 210.0 - lPen));
}

/** Wallhaven API's 29 valid `colors` swatch buckets. */
export const WALLHAVEN_COLOR_SWATCHES = [
  "660000",
  "990000",
  "cc0000",
  "cc3333",
  "ea4c88",
  "993399",
  "663399",
  "333399",
  "0066cc",
  "0099cc",
  "66cccc",
  "77cc33",
  "669900",
  "336600",
  "666600",
  "999900",
  "cccc33",
  "ffff00",
  "ffcc33",
  "ff9900",
  "ff6600",
  "cc6633",
  "996633",
  "663300",
  "000000",
  "999999",
  "cccccc",
  "ffffff",
  "424153",
] as const;

const WALLHAVEN_SWATCH_SET = new Set<string>(WALLHAVEN_COLOR_SWATCHES);
const WALLHAVEN_SWATCH_OKLAB: ReadonlyArray<{ hex: string; lab: [number, number, number] }> =
  WALLHAVEN_COLOR_SWATCHES.map((hex) => ({
    hex,
    lab: hexToOklab(hex)!,
  }));

/**
 * Snap any 6-digit hex color in OKLab space to the nearest of Wallhaven's 29
 * supported color bucket swatches (returned as lowercase 6-digit hex without `#`).
 */
export function snapToWallhavenColor(hex: string): string {
  const clean = normalizeHex6(hex);
  if (clean && WALLHAVEN_SWATCH_SET.has(clean)) {
    return clean;
  }
  const target = hexToOklab(hex);
  if (!target) {
    return "";
  }
  let bestHex = WALLHAVEN_SWATCH_OKLAB[0].hex;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const entry of WALLHAVEN_SWATCH_OKLAB) {
    const dL = target[0] - entry.lab[0];
    const da = target[1] - entry.lab[1];
    const db = target[2] - entry.lab[2];
    const distSq = dL * dL + da * da + db * db;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestHex = entry.hex;
    }
  }
  return bestHex;
}

const UNSPLASH_COLOR_ANCHORS: ReadonlyArray<{ name: string; lab: [number, number, number] }> = (
  [
    ["black", "000000"],
    ["white", "ffffff"],
    ["yellow", "ffd700"],
    ["orange", "ff8000"],
    ["red", "cc2222"],
    ["purple", "663399"],
    ["magenta", "ea4c88"],
    ["green", "2e8b57"],
    ["teal", "008080"],
    ["blue", "0066cc"],
  ] as const
).map(([name, hex]) => ({
  name,
  lab: hexToOklab(hex)!,
}));

function snapToUnsplashColorName(hex: string): string | undefined {
  const target = hexToOklab(hex);
  if (!target) return undefined;
  let bestName: string = UNSPLASH_COLOR_ANCHORS[0].name;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const anchor of UNSPLASH_COLOR_ANCHORS) {
    const dL = target[0] - anchor.lab[0];
    const da = target[1] - anchor.lab[1];
    const db = target[2] - anchor.lab[2];
    const distSq = dL * dL + da * da + db * db;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestName = anchor.name;
    }
  }
  return bestName;
}

// ---------------------------------------------------------------------------
// Portable Hashing, HTTP & Concurrency Helpers
// ---------------------------------------------------------------------------

function stableShortHash(input: string): string {
  // Dual 32-bit FNV-1a for a compact 12-char deterministic hex key (no node:crypto needed)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0")).slice(
    0,
    12,
  );
}

function fileExtFromUrl(rawUrl: string, fallback = ".jpg"): string {
  try {
    const pathname = new URL(rawUrl).pathname;
    const dot = pathname.lastIndexOf(".");
    if (dot > pathname.lastIndexOf("/")) {
      const ext = pathname.slice(dot).toLowerCase();
      if (/^\.(jpg|jpeg|png|webp)$/.test(ext)) {
        return ext === ".jpeg" ? ".jpg" : ext;
      }
    }
  } catch {
    // ignore
  }
  return fallback;
}

function sanitizeSlug(raw: string, maxLen = 48): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, maxLen) || "item";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface FetchJsonMetaResult<T> {
  data: T;
  headers: Headers;
  status: number;
}

async function fetchJsonWithMeta<T>(
  url: string,
  opts: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    allowErrorStatus?: (status: number) => boolean;
  } = {},
): Promise<FetchJsonMetaResult<T>> {
  const timeoutMs = opts.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  const onParentAbort = () => controller.abort(opts.signal?.reason ?? new Error("Aborted"));
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new Error("Request aborted");
    }
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": getWallroomUserAgent(),
        Accept: "application/json",
        ...opts.headers,
      },
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      if (opts.allowErrorStatus?.(res.status)) {
        return { data: {} as T, headers: res.headers, status: res.status };
      }
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    const clHeader = res.headers.get("content-length");
    if (clHeader) {
      const parsedLen = Number.parseInt(clHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > MAX_JSON_BYTES) {
        throw new Error(`JSON response exceeded size limit (${parsedLen})`);
      }
    }

    const text = await res.text();
    if (text.length > MAX_JSON_BYTES) {
      throw new Error(`JSON payload exceeded ${MAX_JSON_BYTES} bytes`);
    }
    return {
      data: JSON.parse(text) as T,
      headers: res.headers,
      status: res.status,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  opts: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const { data } = await fetchJsonWithMeta<T>(url, opts);
  return data;
}

async function fetchTextWithTimeout(
  url: string,
  opts: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    maxBytes?: number;
  } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_XML_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)),
    timeoutMs,
  );
  const onParentAbort = () => controller.abort(opts.signal?.reason ?? new Error("Aborted"));
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new Error("Request aborted");
    }
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": getWallroomUserAgent(),
        Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
        ...opts.headers,
      },
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    const clHeader = res.headers.get("content-length");
    if (clHeader) {
      const parsedLen = Number.parseInt(clHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
        throw new Error(`Text response exceeded size limit (${parsedLen})`);
      }
    }

    const text = await res.text();
    if (text.length > maxBytes) {
      throw new Error(`Text payload exceeded ${maxBytes} bytes`);
    }
    return text;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < items.length) {
      const cur = nextIdx++;
      results[cur] = await fn(items[cur], cur);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Provider 1: Wallhaven v1 Search & Real Anti-AI Metadata Verification
// ---------------------------------------------------------------------------

export interface WallhavenMeta {
  isAi: boolean;
  tags: string[];
  source: string;
  uploader: string;
  createdAt: string;
  rateLimited?: boolean;
}

interface WallhavenMetaCacheEntry {
  expiresAt: number;
  meta: WallhavenMeta;
}

const wallhavenMetaCache = new Map<string, WallhavenMetaCacheEntry>();
let wallhavenCooldownUntil = 0;

// Sliding-window upstream quota governors (Wallhaven 36/60s soft cap; Unsplash 40/hr + fail-open;
// Pexels remaining/429 cooldown; Wikimedia Retry-After cooldown; Konachan 350ms pacing + 429 cooldown)
const wallhavenRequestTimestamps: number[] = [];
const unsplashRequestTimestamps: number[] = [];
let unsplashCooldownUntil = 0;
let pexelsCooldownUntil = 0;
let pixabayCooldownUntil = 0;
let wikimediaCooldownUntil = 0;
let konachanLastRequestAt = 0;
let konachanCooldownUntil = 0;

function pruneWallhavenWindow(now = Date.now()): number {
  const cutoff = now - WALLHAVEN_WINDOW_MS;
  let drop = 0;
  while (drop < wallhavenRequestTimestamps.length && wallhavenRequestTimestamps[drop] <= cutoff) {
    drop++;
  }
  if (drop > 0) {
    wallhavenRequestTimestamps.splice(0, drop);
  }
  return wallhavenRequestTimestamps.length;
}

function recordWallhavenRequest(now = Date.now()): number {
  pruneWallhavenWindow(now);
  wallhavenRequestTimestamps.push(now);
  return wallhavenRequestTimestamps.length;
}

export function getWallhavenRecentRequestCount(now = Date.now()): number {
  return pruneWallhavenWindow(now);
}

export function computeWallhavenAuditBudget(recentReqs: number): number {
  if (recentReqs >= 27) return 0;
  if (recentReqs >= 15) return 2;
  return 5;
}

function pruneUnsplashWindow(now = Date.now()): number {
  const cutoff = now - UNSPLASH_WINDOW_MS;
  let drop = 0;
  while (drop < unsplashRequestTimestamps.length && unsplashRequestTimestamps[drop] <= cutoff) {
    drop++;
  }
  if (drop > 0) {
    unsplashRequestTimestamps.splice(0, drop);
  }
  return unsplashRequestTimestamps.length;
}

function recordUnsplashRequest(now = Date.now()): number {
  pruneUnsplashWindow(now);
  unsplashRequestTimestamps.push(now);
  return unsplashRequestTimestamps.length;
}

function triggerUnsplashCooldown(now = Date.now()): void {
  unsplashCooldownUntil = now + UNSPLASH_WINDOW_MS;
}

export function isUnsplashInCooldown(now = Date.now()): boolean {
  return now < unsplashCooldownUntil;
}

export function getUnsplashRecentRequestCount(now = Date.now()): number {
  return pruneUnsplashWindow(now);
}

function canInvokeUnsplash(now = Date.now()): boolean {
  if (isUnsplashInCooldown(now)) return false;
  return pruneUnsplashWindow(now) < UNSPLASH_HOURLY_CAP;
}

function computePexelsResetCooldownMs(headers: Headers, now = Date.now()): number {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null && retryAfter.trim() !== "") {
    return parseRetryAfterMs(retryAfter, PEXELS_DEFAULT_COOLDOWN_MS, PEXELS_DEFAULT_COOLDOWN_MS, now);
  }
  const resetHeader = headers.get("x-ratelimit-reset");
  if (resetHeader !== null && resetHeader.trim() !== "") {
    const resetVal = Number.parseInt(resetHeader, 10);
    if (Number.isFinite(resetVal) && resetVal > 0) {
      const resetMs = resetVal > 1e12 ? resetVal : resetVal * 1000;
      const delta = resetMs - now;
      if (delta > 0) {
        return Math.min(PEXELS_DEFAULT_COOLDOWN_MS, Math.max(5_000, delta));
      }
    }
  }
  return PEXELS_DEFAULT_COOLDOWN_MS;
}

function triggerPexelsCooldown(cooldownMs = PEXELS_DEFAULT_COOLDOWN_MS, now = Date.now()): void {
  pexelsCooldownUntil = Math.max(pexelsCooldownUntil, now + Math.max(1_000, cooldownMs));
}

export function isPexelsInCooldown(now = Date.now()): boolean {
  return now < pexelsCooldownUntil;
}

function triggerPixabayCooldown(cooldownMs = PIXABAY_DEFAULT_COOLDOWN_MS, now = Date.now()): void {
  pixabayCooldownUntil = Math.max(pixabayCooldownUntil, now + Math.max(1_000, cooldownMs));
}

export function isPixabayInCooldown(now = Date.now()): boolean {
  return now < pixabayCooldownUntil;
}

function triggerWikimediaCooldown(retryAfterMs: number, now = Date.now()): void {
  const ms = Math.max(1_000, Math.min(WIKIMEDIA_MAX_COOLDOWN_MS, retryAfterMs));
  wikimediaCooldownUntil = Math.max(wikimediaCooldownUntil, now + ms);
}

export function isWikimediaInCooldown(now = Date.now()): boolean {
  return now < wikimediaCooldownUntil;
}

export function getWikimediaCooldownUntil(): number {
  return wikimediaCooldownUntil;
}

function triggerKonachanCooldown(cooldownMs = KONACHAN_COOLDOWN_MS, now = Date.now()): void {
  konachanCooldownUntil = Math.max(konachanCooldownUntil, now + Math.max(1_000, cooldownMs));
}

export function isKonachanInCooldown(now = Date.now()): boolean {
  return now < konachanCooldownUntil;
}

export function resetProviderGovernors(): void {
  wallhavenRequestTimestamps.length = 0;
  wallhavenCooldownUntil = 0;
  unsplashRequestTimestamps.length = 0;
  unsplashCooldownUntil = 0;
  pexelsCooldownUntil = 0;
  pixabayCooldownUntil = 0;
  wikimediaCooldownUntil = 0;
  konachanLastRequestAt = 0;
  konachanCooldownUntil = 0;
}

function isWallhavenInCooldown(): boolean {
  return Date.now() < wallhavenCooldownUntil;
}

function triggerWallhavenCooldown(): void {
  wallhavenCooldownUntil = Date.now() + WALLHAVEN_COOLDOWN_MS;
}

function getCachedWallhavenMeta(widKey: string): WallhavenMeta | null {
  const entry = wallhavenMetaCache.get(widKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    wallhavenMetaCache.delete(widKey);
    return null;
  }
  // LRU refresh
  wallhavenMetaCache.delete(widKey);
  wallhavenMetaCache.set(widKey, entry);
  return entry.meta;
}

function setCachedWallhavenMeta(widKey: string, meta: WallhavenMeta): void {
  if (wallhavenMetaCache.has(widKey)) {
    wallhavenMetaCache.delete(widKey);
  } else if (wallhavenMetaCache.size >= MAX_WALLHAVEN_META_ENTRIES) {
    const oldestKey = wallhavenMetaCache.keys().next().value;
    if (oldestKey !== undefined) {
      wallhavenMetaCache.delete(oldestKey);
    }
  }
  wallhavenMetaCache.set(widKey, {
    expiresAt: Date.now() + WALLHAVEN_META_TTL_MS,
    meta,
  });
}

export function clearWallhavenMetaCache(): void {
  wallhavenMetaCache.clear();
  wallhavenCooldownUntil = 0;
}

export async function fetchWallhavenMeta(
  wid: string,
  wallhavenKey?: string,
  signal?: AbortSignal,
): Promise<WallhavenMeta> {
  const empty: WallhavenMeta = {
    isAi: false,
    tags: [],
    source: "",
    uploader: "",
    createdAt: "",
  };
  if (!wid || !/^[a-z0-9]{4,16}$/i.test(wid)) {
    return empty;
  }

  const cacheKey = wid.toLowerCase();
  const cached = getCachedWallhavenMeta(cacheKey);
  if (cached) {
    return cached;
  }

  if (isWallhavenInCooldown()) {
    return { ...empty, rateLimited: true };
  }

  const key = (wallhavenKey ?? process.env.WALLHAVEN_API_KEY ?? "").trim();
  const headers: Record<string, string> = {
    "User-Agent": getWallroomUserAgent(),
    Accept: "application/json",
  };
  if (key) {
    headers["X-API-Key"] = key;
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Wallhaven meta timeout after ${META_TIMEOUT_MS}ms`)),
    META_TIMEOUT_MS,
  );
  const onParentAbort = () => controller.abort(signal?.reason ?? new Error("Aborted"));
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return empty;
    }
    signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    recordWallhavenRequest();
    const res = await fetch(`https://wallhaven.cc/api/v1/w/${wid}`, {
      method: "GET",
      headers,
      signal: controller.signal,
      cache: "no-store",
    });

    if (res.status === 429) {
      triggerWallhavenCooldown();
      return { ...empty, rateLimited: true };
    }
    if (!res.ok) {
      return empty;
    }

    const text = await res.text();
    if (text.length > MAX_JSON_BYTES) {
      return empty;
    }
    const parsed = JSON.parse(text) as {
      data?: {
        tags?: Array<{ name?: string }>;
        source?: string;
        uploader?: { username?: string };
        created_at?: string;
      };
    };

    const data = parsed?.data ?? {};
    const tags = (data.tags ?? [])
      .map((t) => (t && typeof t.name === "string" ? t.name.trim() : ""))
      .filter(Boolean);
    const source = String(data.source ?? "").trim();
    const isAi =
      tags.some((tag) => AI_TAG_PATTERNS.test(tag)) ||
      (source.length > 0 && AI_SOURCE_HOST_PATTERNS.test(source));

    const meta: WallhavenMeta = {
      isAi,
      tags,
      source,
      uploader: String(data.uploader?.username ?? "").trim(),
      createdAt: String(data.created_at ?? "").trim(),
    };
    setCachedWallhavenMeta(cacheKey, meta);
    return meta;
  } catch {
    return empty;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

const WALLHAVEN_GENERIC_TAGS = new Set([
  "4k",
  "5k",
  "8k",
  "hd",
  "uhd",
  "full hd",
  "2160p",
  "1440p",
  "1080p",
  "wallpaper",
  "wallpapers",
  "widescreen",
  "ultrawide",
  "dual monitors",
  "portrait display",
  "high resolution",
  "general",
  "no people",
  "depth of field",
  "vertical",
  "horizontal",
  "digital art",
  "artwork",
  "photography",
  "photo",
  "picture",
  "image",
  "background",
  "backgrounds",
  "desktop",
]);

const WATERMARK_HARD_REJECT_TAG_RE =
  /^(?:watermark|watermarked|watermark[\s_-]*text|web[\s_-]*address|sample|copyright[\s_-]*notice|paid[\s_-]*reward)$/i;

const WALLHAVEN_NON_WALLPAPER_TAG_RE =
  /^(?:art[\s_-]*gallery|picture[\s_-]*frames?|collage|split[\s_-]*screen|comparison|comic|4koma|calendar|memes?)$/i;

const BANNER_OR_TEXT_DEMOTE_TAG_RE =
  /^(?:commission|commissioned|text|english[\s_-]*text|artist[\s_-]*name|signature|signed|twitter[\s_-]*username|patreon[\s_-]*username|logo)$/i;

const TITLE_CASE_MINOR_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "but",
  "or",
  "nor",
  "for",
  "yet",
  "so",
  "as",
  "at",
  "by",
  "in",
  "of",
  "off",
  "on",
  "per",
  "to",
  "up",
  "via",
  "with",
  "from",
  "into",
  "over",
]);

function formatEditorialTitle(raw: string, fallback: string, maxLen = 64): string {
  const cleaned = raw
    .replace(/^unsplash\s*[:\-–—]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  const isAllUpper = cleaned === cleaned.toUpperCase() && cleaned !== cleaned.toLowerCase();
  const words = cleaned.split(" ");
  const formatted = words
    .map((word, idx) => {
      const isFirstOrLast = idx === 0 || idx === words.length - 1;
      const lower = word.toLowerCase();
      if (!isFirstOrLast && TITLE_CASE_MINOR_WORDS.has(lower)) {
        return lower;
      }
      return word
        .split("-")
        .map((part) => {
          if (!part) return "";
          if (!isAllUpper && /^[0-9]*[A-Z]{2,4}[0-9]*$/.test(part)) {
            return part;
          }
          return part[0].toUpperCase() + part.slice(1).toLowerCase();
        })
        .join("-");
    })
    .join(" ");
  return formatted.slice(0, maxLen).trim() || fallback;
}

function titleCaseTag(tag: string): string {
  return tag
    .trim()
    .split(/\s+/)
    .map((word) =>
      word
        .split("-")
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ""))
        .join("-"),
    )
    .join(" ");
}

function buildWallhavenTagTitle(tags: string[], fallbackTitle: string): string {
  if (!tags || tags.length === 0) return fallbackTitle;
  const specific = tags.filter((t) => {
    const lower = t.trim().toLowerCase();
    return lower.length >= 2 && !WALLHAVEN_GENERIC_TAGS.has(lower);
  });
  const chosen = (specific.length > 0 ? specific : tags).slice(0, 3);
  if (chosen.length === 0) return fallbackTitle;
  return chosen.map(titleCaseTag).join(" · ");
}

const CAR_QUERY_HINT_RE =
  /\b(cars?|porsche|ferrari|lambo|lamborghini|bmw|mercedes|lancia|formula|motorsport|racing|supercar|automotive|sedan|coupe)\b/i;
const ANIME_QUERY_HINT_RE =
  /\b(anime|manga|ghibli|shinkai|kyoani|frieren|evangelion|naruto|genshin|honkai|vocaloid|miku|waifu|onepiece|one\s+piece|dragonball|berserk|chainsaw|makima|gojo|sukuna|cowboy\s+bebop|akira|suzume|totoro|mononoke|nier|vtuber|mecha)\b/i;

const WALLHAVEN_ALL_PROFILE_EXCLUSIONS = [
  "-meme",
  "-collage",
  "-split_screen",
  "-calendar",
] as const;

const WALLHAVEN_PHOTO_EXCLUSIONS = [
  "-digital_art",
  "-3d",
  "-render",
  "-blender",
  "-cgi",
  "-artwork",
  "-illustration",
  "-vector",
  "-screenshot",
  "-meme",
  "-collage",
] as const;

const WALLHAVEN_ART_EXCLUSIONS = [
  "-digital_art",
  "-fantasy_art",
  "-concept_art",
  "-3d",
  "-cyberpunk",
  "-art_gallery",
  "-picture_frames",
  "-museum",
  "-photography",
  "-photograph",
  "-screenshot",
  "-meme",
  "-collage",
] as const;

const WALLHAVEN_ANIME_EXCLUSIONS = [
  "-photography",
  "-photograph",
  "-cosplay",
  "-screenshot",
  "-comic",
  "-4koma",
  "-meme",
] as const;

const MAX_WALLHAVEN_QUERY_LEN = 220;

function queryMentionsNegativeToken(queryLower: string, negTok: string): boolean {
  const raw = negTok.replace(/^-/, "");
  const spaced = raw.replace(/_/g, " ");
  const escapedRaw = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?<![a-z0-9])${escapedRaw}(?![a-z0-9])`, "i").test(queryLower)) {
    return true;
  }
  if (spaced !== raw) {
    const escapedSpaced = spaced.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?<![a-z0-9])${escapedSpaced}(?![a-z0-9])`, "i").test(queryLower)) {
      return true;
    }
  }
  return false;
}

function appendWallhavenExclusions(
  base: string,
  tokens: readonly string[],
  maxLen = MAX_WALLHAVEN_QUERY_LEN,
): string {
  const queryLower = base.toLowerCase();
  const seen = new Set<string>();
  let acc = base;
  for (const tok of tokens) {
    const lowerTok = tok.toLowerCase();
    if (seen.has(lowerTok)) continue;
    seen.add(lowerTok);
    if (queryMentionsNegativeToken(queryLower, tok)) continue;
    const next = acc ? `${acc} ${tok}` : tok;
    if (next.length > maxLen) break;
    acc = next;
  }
  return acc;
}

export function buildWallhavenQueryString(
  qText: string,
  mediaProfile: MediaProfile = "photo",
  isEmptyUserQuery = false,
  opts?: { explicitPhoto?: boolean },
): string {
  const trimmed = qText.trim();
  if (mediaProfile === "anime") {
    return appendWallhavenExclusions(trimmed, [
      ...WALLHAVEN_ANIME_EXCLUSIONS,
      ...WALLHAVEN_ALL_PROFILE_EXCLUSIONS,
    ]);
  }
  if (mediaProfile === "art") {
    if (ART_DIGITAL_FANTASY_QUERY_RE.test(trimmed)) {
      return appendWallhavenExclusions(trimmed, WALLHAVEN_ALL_PROFILE_EXCLUSIONS);
    }
    return appendWallhavenExclusions(trimmed, [
      ...WALLHAVEN_ART_EXCLUSIONS,
      ...WALLHAVEN_ALL_PROFILE_EXCLUSIONS,
    ]);
  }

  const negs: string[] = [];
  if (!ANIME_QUERY_HINT_RE.test(trimmed)) {
    negs.push("-anime");
  }
  if (isEmptyUserQuery && !CAR_QUERY_HINT_RE.test(trimmed)) {
    negs.push("-car");
  }
  if (mediaProfile === "photo" && opts?.explicitPhoto !== false) {
    negs.push(...WALLHAVEN_PHOTO_EXCLUSIONS);
  }
  negs.push(...WALLHAVEN_ALL_PROFILE_EXCLUSIONS);
  return appendWallhavenExclusions(trimmed, negs);
}

interface WallhavenSearchItem {
  id?: string;
  path?: string;
  url?: string;
  category?: string;
  file_size?: number;
  favorites?: number;
  colors?: string[];
  resolution?: string;
  dimension_x?: number;
  dimension_y?: number;
  thumbs?: { large?: string; original?: string; small?: string };
}

const QUERY_NOISE_WORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "and",
  "or",
  "wallpaper",
  "wallpapers",
  "background",
  "backgrounds",
  "4k",
  "5k",
  "8k",
  "uhd",
  "hd",
  "high",
  "quality",
  "super",
  "best",
  "photo",
  "photos",
  "image",
  "images",
  "picture",
  "pictures",
]);

const RELAXATION_MODIFIER_STOPSET = new Set([
  "dark",
  "light",
  "night",
  "minimal",
  "minimalist",
  "cool",
  "best",
  "warm",
  "cold",
  "soft",
  "deep",
  "pure",
  "black",
  "white",
  "blue",
  "red",
  "green",
  "purple",
  "pink",
  "gold",
  "golden",
  "silver",
  "gray",
  "grey",
  "neon",
  "pastel",
  "bright",
  "moody",
  "aesthetic",
  "ultra",
  "wide",
  "epic",
  "real",
  "realistic",
  "style",
  "art",
  "view",
  "scene",
  "scenery",
  "color",
  "colors",
  "tones",
  "vibe",
  "vibes",
  "clean",
  "simple",
  "modern",
  "vintage",
  "retro",
  "abstract",
  "digital",
  "anime",
  "2d",
  "3d",
  "oled",
  "amoled",
]);

function isConcreteFallbackNoun(token: string): boolean {
  const lower = token.toLowerCase();
  if (lower.length < 4) return false;
  if (/^\d+$/.test(lower)) return false;
  if (RELAXATION_MODIFIER_STOPSET.has(lower)) return false;
  return /[a-z]/.test(lower);
}

/**
 * Build a progressive query-relaxation ladder for multi-word human searches.
 * Always tries the exact cleaned phrase first, then relaxes to core 2-word
 * combinations and finally the primary subject noun ONLY when it is a concrete
 * non-modifier noun (never a bare modifier, year, or number).
 */
export function buildRelaxedQueries(rawQuery: string): string[] {
  const trimmed = rawQuery.trim().replace(/\s+/g, " ");
  if (!trimmed) return [];

  const tokens = trimmed.split(" ").filter(Boolean);
  const core = tokens.filter((t) => !QUERY_NOISE_WORDS.has(t.toLowerCase()));
  const active = core.length > 0 ? core : tokens;

  const out: string[] = [];
  const pushUnique = (q: string) => {
    const clean = q.trim().replace(/\s+/g, " ");
    if (clean && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };

  // 1. Exact cleaned phrase
  pushUnique(active.join(" "));

  if (active.length >= 3) {
    const last = active[active.length - 1];
    if (!isConcreteFallbackNoun(last)) {
      // Preserve primary leading pair when trailing token is a year/modifier (e.g. "blade runner 2049" -> "blade runner")
      pushUnique(`${active[0]} ${active[1]}`);
    }
    // 2. First + last meaningful words (e.g. "misty alpine mountains" -> "misty mountains", "webb deep space nebula" -> "webb nebula")
    pushUnique(`${active[0]} ${last}`);
    // 3. Last two meaningful words (e.g. "brutalist concrete architecture" -> "concrete architecture")
    pushUnique(`${active[active.length - 2]} ${last}`);
  }

  if (active.length >= 2) {
    // 4. Primary anchor noun ONLY when it is a concrete non-modifier noun
    const last = active[active.length - 1];
    if (isConcreteFallbackNoun(last)) {
      pushUnique(last);
    }
  }

  return out.slice(0, 4);
}

function mapWallhavenCategory(
  rawCategory: string | undefined,
  fallbackProfile: MediaProfile,
): ProvenanceInfo["providerCategory"] {
  const cat = (rawCategory ?? "").trim().toLowerCase();
  if (cat === "anime") return "anime";
  if (cat === "people") return "people";
  if (cat === "general") return "general";
  return fallbackProfile === "anime" ? "anime" : "general";
}

export async function collectWallhavenCandidates(
  payload: DiscoverQueryPayload,
  wallhavenKey?: string,
  maxItems = 36,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
  opts?: { isSingleProvider?: boolean },
): Promise<DiscoveryCandidate[]> {
  if (isWallhavenInCooldown()) {
    throw new Error("HTTP 429 Wallhaven cooldown active");
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const key = (wallhavenKey ?? process.env.WALLHAVEN_API_KEY ?? "").trim();
  const headers: Record<string, string> = {};
  if (key) {
    headers["X-API-Key"] = key;
  }

  const likeId = normalizeLikeWallhavenId(payload.likeWallhavenId);
  const isSingleProvider =
    opts?.isSingleProvider ??
    ((payload.sources?.length === 1 && payload.sources[0] === "wallhaven") ||
      (!payload.sources?.length && Boolean(likeId)));
  const customQ = (payload.query ?? "").trim();
  const hasUserQuery = customQ.length > 0 || Boolean(likeId);
  const effectiveMinResolution: ResolutionTier = payload.minResolution === "2k" ? "2k" : "4k";
  const isAutoProfile = !payload.mediaProfile || payload.mediaProfile === "auto";
  const isExplicitPhotoProfile = payload.mediaProfile === "photo";
  const isCuratedHome = !hasUserQuery && isAutoProfile;
  const isTraditionalArtSearch =
    resolvedProfile === "art" && !ART_DIGITAL_FANTASY_QUERY_RE.test(customQ);
  const userAskedForScreenshot = SCREENSHOT_TAG_PATTERNS.test(customQ);
  const queryWantsOled = /\b(?:oled|amoled|true\s+black|pure\s+black)\b/i.test(customQ);
  const effectiveTone: ToneFilter | undefined =
    payload.tone && payload.tone !== "any"
      ? payload.tone
      : queryWantsOled
        ? "oled"
        : payload.tone;
  const explicitColorHex = normalizeHex6(payload.colorHex);
  const hasPalette = Boolean(payload.palette && payload.palette.length > 0);

  let queries: Array<[string, string]>;
  if (likeId) {
    queries = [[`like:${likeId}`, ""]];
  } else if (customQ) {
    const basePairs: Array<[string, string]> = [];
    const pushPair = (qStr: string, color: string) => {
      const clean = qStr.trim().replace(/\s+/g, " ");
      if (
        clean &&
        !basePairs.some(
          ([existingQ, existingC]) =>
            existingQ.toLowerCase() === clean.toLowerCase() && existingC === color,
        )
      ) {
        basePairs.push([clean, color]);
      }
    };

    if (queryWantsOled) {
      // Wallhaven rarely uses literal "oled"/"amoled" tags; translate display intent
      // into canonical Wallhaven tags + colors=000000 first so searches never return 0 hits.
      const stripped = customQ
        .replace(/\b(?:oled|amoled|true\s+black|pure\s+black)\b/gi, " ")
        .replace(/\bminimal(?:ist)?\b/gi, "minimalism")
        .replace(/\s+/g, " ")
        .trim();
      if (!stripped || /^minimalism$/i.test(stripped)) {
        pushPair("minimalism dark", "000000");
        pushPair("minimalism black", "000000");
        pushPair("minimalism abstract", "000000");
      } else {
        pushPair(`${stripped} dark`, "000000");
        pushPair(stripped, "000000");
      }
    }

    for (const q of buildRelaxedQueries(customQ)) {
      // In traditional Fine Art mode, never relax a query down to bare nature/photo nouns
      // (like "landscape" or "moonlight") without anchoring it to "painting", otherwise
      // Wallhaven returns ordinary photography in the Fine Art tab on portrait/sparse queries.
      let anchoredQ = q;
      if (
        isTraditionalArtSearch &&
        !/\b(?:painting|oil|watercolor|ukiyo[\s-]?e|woodblock|impressionis|art|ink|pastel|etching|canvas|renaissance|baroque|monet|hokusai|hiroshige|rembrandt|turner|van\s+gogh)\b/i.test(
          q,
        )
      ) {
        anchoredQ = `${q} painting`;
      }
      pushPair(anchoredQ, effectiveTone === "oled" ? "000000" : "");
      // Wallhaven's canonical tag is "minimalism" (10x more 4K results than bare "minimal")
      if (/\bminimal\b/i.test(anchoredQ) && !/\bminimalism\b/i.test(anchoredQ)) {
        pushPair(
          anchoredQ.replace(/\bminimal\b/gi, "minimalism"),
          effectiveTone === "oled" ? "000000" : "",
        );
      }
    }

    queries = basePairs.slice(0, 4);
  } else if (payload.wallhavenQueries && payload.wallhavenQueries.length > 0) {
    queries = payload.wallhavenQueries.slice(0, 3);
  } else if (resolvedProfile === "anime") {
    queries =
      effectiveTone === "oled"
        ? [
            ["anime night dark", "000000"],
            ["anime silhouette dark", "000000"],
          ]
        : effectiveTone === "light" || (!effectiveTone && payload.polarity === "light")
          ? [
              ["anime scenery pastel", ""],
              ["anime sky clouds", ""],
            ]
          : [
              ["anime scenery landscape", ""],
              ["anime night sky", ""],
            ];
  } else if (resolvedProfile === "art") {
    queries = [
      ["oil painting landscape", ""],
      ["ukiyo-e painting", ""],
    ];
  } else if (resolvedProfile === "digital") {
    queries =
      effectiveTone === "oled"
        ? [
            ["minimalism dark", "000000"],
            ["abstract dark", "000000"],
            ["night dark", "000000"],
          ]
        : [
            ["3d abstract", ""],
            ["digital art abstract", ""],
            ["minimalism abstract", ""],
          ];
  } else if (effectiveTone === "oled") {
    queries = [
      ["minimalism dark", "000000"],
      ["abstract dark", "000000"],
      ["night dark", "000000"],
    ];
  } else if (effectiveTone === "light" || (!effectiveTone && payload.polarity === "light")) {
    queries = [
      ["minimalist light landscape", ""],
      ["pastel minimal photography", ""],
    ];
  } else if (effectiveTone === "any") {
    queries = [
      ["landscape nature", ""],
      ["minimalist architecture", ""],
    ];
  } else {
    queries = [
      ["minimalist dark landscape", ""],
      ["abstract 3d dark", ""],
    ];
  }

  const initialCategories = likeId
    ? payload.mediaProfile === "anime"
      ? "010"
      : payload.mediaProfile === "photo" || payload.mediaProfile === "digital"
        ? "100"
        : "110"
    : resolvedProfile === "anime"
      ? "010"
      : resolvedProfile === "art"
        ? "110"
        : "100";

  const purityParam = payload.allowSketchy && key ? "110" : "100";

  const toneLumaRange: [number, number] =
    payload.lumaRange ??
    (effectiveTone === "oled"
      ? [0.0, 0.25]
      : effectiveTone === "light" || (!effectiveTone && payload.polarity === "light")
        ? [0.54, 0.94]
        : [0.05, 0.55]);

  const useRelevanceOnly =
    Boolean(likeId) ||
    (hasUserQuery && (!effectiveTone || effectiveTone === "any") && !explicitColorHex) ||
    (!hasUserQuery && effectiveTone === "any" && !explicitColorHex);

  const minFileSize =
    aspect.minWidth < 3000
      ? aspect.orientation === "portrait"
        ? 80_000
        : 140_000
      : aspect.orientation === "portrait"
        ? 120_000
        : 260_000;
  const maxFileSize = 26_000_000;
  const minJpegKbPerMp =
    resolvedProfile === "anime" || resolvedProfile === "digital" ? 28 : 45;

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();
  let requestCount = 0;
  let firstError: unknown = null;
  let hitRateLimit = false;

  const ingestSearchItems = (items: WallhavenSearchItem[], passIdx: number): void => {
    for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
      const item = items[itemIdx];
      const wid = String(item.id ?? "").trim();
      const imgUrl = String(item.path ?? "").trim();
      if (!wid || !imgUrl || seen.has(wid)) continue;
      seen.add(wid);
      if (stats) stats.totalScanned++;
      if (!isAllowedProxyUrl(imgUrl).ok) continue;

      const fsize = Number(item.file_size ?? 0);
      if (fsize < minFileSize || fsize > maxFileSize) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const w = Number(item.dimension_x) || 0;
      const h = Number(item.dimension_y) || 0;
      if ((w > 0 && w < aspect.minWidth) || (h > 0 && h < aspect.minHeight)) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }
      if (w > 0 && h > 0) {
        const ratio = w / h;
        if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
          if (stats) stats.lowResOrDensity++;
          continue;
        }
      }

      const effW = w || aspect.minWidth;
      const effH = h || aspect.minHeight;
      const mp = (effW * effH) / 1e6;
      const kbPerMp = fsize / 1024 / Math.max(1, mp);

      const colorsHex = Array.isArray(item.colors) ? item.colors.map(String) : [];
      const ext = fileExtFromUrl(imgUrl, ".jpg");

      // Strict true-black verification when explicit OLED tone is requested:
      // reject mid-charcoal/grey wallpapers (e.g. #383635, luma ~54) that contain zero true black.
      const minLuma = minPerceivedLuma255(colorsHex);
      if (payload.tone === "oled" && minLuma !== null && minLuma > 42) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      // Server-side KB/MP density pre-filter (exempt OLED-black compositions)
      const meanL = meanOklabLuma(colorsHex);
      const isOledBlack =
        colorsHex.some((c) => c.trim().toLowerCase() === "#000000") ||
        (meanL !== null && meanL < 0.16);
      if (!isOledBlack && ext === ".jpg" && kbPerMp < minJpegKbPerMp) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const favs = Math.max(0, Number(item.favorites ?? 0));
      const favBoost = Math.min(12.0, Math.log1p(favs) * 2.0);
      const resBonus = effW >= 5120 ? 5.0 : effW >= 3840 ? 3.0 : effW >= 2560 ? 1.0 : 0.0;
      const densityBonus =
        kbPerMp >= 250 ? 4.0 : kbPerMp >= 120 ? 2.0 : kbPerMp >= 70 ? 0.5 : -1.5;
      const rankBase = Math.max(46.0, 74.0 - (itemIdx + passIdx * 6) * 1.4);
      const relevanceScore = Math.max(
        0.0,
        Math.min(96.0, rankBase + favBoost + resBonus + densityBonus),
      );

      let pre: number;
      if (useRelevanceOnly) {
        pre = relevanceScore;
      } else if (explicitColorHex) {
        const colorScore = oklabPreScoreSwatches(
          colorsHex,
          [`#${explicitColorHex}`],
          toneLumaRange,
        );
        pre = Math.min(96.0, 0.55 * colorScore + 0.45 * relevanceScore);
      } else if (effectiveTone && effectiveTone !== "any") {
        if (!hasUserQuery && hasPalette) {
          const palPre = oklabPreScoreSwatches(colorsHex, payload.palette!, toneLumaRange);
          pre = Math.min(96.0, 0.65 * palPre + 0.35 * relevanceScore);
        } else {
          const toneScore = scoreToneLuma(colorsHex, effectiveTone);
          pre = Math.min(96.0, 0.5 * toneScore + 0.5 * relevanceScore);
        }
      } else if (!hasUserQuery && hasPalette) {
        // Legacy theme-only curated feed with explicit palette
        const palPre = oklabPreScoreSwatches(colorsHex, payload.palette!, toneLumaRange);
        pre = Math.min(96.0, 0.78 * palPre + 10.0 + Math.min(14.0, Math.log1p(favs) * 2.2));
      } else {
        pre = relevanceScore;
      }

      // When OLED tone is active, boost candidates with primary #000000 swatches
      // and strongly demote non-black / mid-charcoal images so genuine OLED walls always lead.
      if (effectiveTone === "oled" && colorsHex.length > 0) {
        const primaryBlack = colorsHex
          .slice(0, 2)
          .some((c) => c.trim().toLowerCase() === "#000000");
        const anyBlack = colorsHex.some((c) => c.trim().toLowerCase() === "#000000");
        if (minLuma !== null && minLuma > 36) {
          pre = Math.max(10.0, pre - 22.0);
        } else if (primaryBlack) {
          pre = Math.min(96.0, pre + 5.0);
        } else if (!anyBlack && meanL !== null && meanL > 0.24) {
          pre = Math.max(20.0, pre - 14.0);
        }
      }

      // Keep generic Wallhaven uploads slightly below juried museum masters on traditional Fine Art searches
      if (isTraditionalArtSearch) {
        pre = Math.min(81.0, pre);
      }

      const resolution = String(item.resolution || `${effW}x${effH}`);
      // Wallhaven's `thumbs.large` is always hard-cropped to 432x243 (16:9 landscape),
      // which double-crops portrait & ultrawide wallpapers inside non-16:9 gallery cards.
      // Use `thumbs.original` (uncropped true aspect ratio) for portrait & ultrawide items.
      const preferUncroppedThumb =
        aspect.orientation === "portrait" ||
        aspect.id === "21:9" ||
        (w > 0 && h > 0 && (h > w || w / h >= 2.08));
      const rawThumb = preferUncroppedThumb
        ? item.thumbs?.original || item.thumbs?.large || ""
        : item.thumbs?.large || item.thumbs?.original || "";
      const thumbUrl = rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;
      const providerCategory = mapWallhavenCategory(item.category, resolvedProfile);

      out.push({
        uid: `wh-${wid}`,
        title: `Wallhaven #${wid} (${resolution})`,
        filename: `wallhaven-${wid}${ext}`,
        url: imgUrl,
        thumbUrl,
        provider: "wallhaven",
        resolutionHint: resolution,
        width: w || undefined,
        height: h || undefined,
        fileSize: fsize,
        preScore: Math.round(pre * 10) / 10,
        colors: colorsHex,
        sourceUrl: String(item.url || `https://wallhaven.cc/w/${wid}`),
        provenance: {
          tagsVerified: false,
          fileSizeBytes: fsize,
          providerCategory,
          detectedProfile:
            providerCategory === "anime" ? "anime" : resolvedProfile,
        },
      });
    }
  };

  const runSearchPass = async (opts: {
    q: string;
    categories: string;
    sorting: "relevance" | "favorites" | "toplist";
    extra: Record<string, string>;
    rawColor: string;
    passIdx: number;
  }): Promise<boolean> => {
    if (requestCount > 0) {
      await sleep(120, signal);
    }
    requestCount++;

    const params = new URLSearchParams({
      q: opts.q,
      categories: opts.categories,
      purity: purityParam,
      atleast: aspect.wallhavenAtleast,
      ratios: aspect.wallhavenRatios,
      ai_art_filter: "1",
      sorting: opts.sorting,
      order: "desc",
      page: String(page),
      ...opts.extra,
    });

    const explicitPairColor = normalizeHex6(opts.rawColor);
    const colorParam =
      explicitColorHex ??
      (effectiveTone === "oled" ? "000000" : explicitPairColor);
    if (colorParam) {
      const snapped = snapToWallhavenColor(colorParam);
      if (snapped) {
        params.set("colors", snapped);
      }
    }

    const url = `https://wallhaven.cc/api/v1/search?${params.toString()}`;
    try {
      recordWallhavenRequest();
      const res = await fetchJsonWithTimeout<{ data?: WallhavenSearchItem[] }>(url, {
        headers,
        timeoutMs: Math.min(8_000, PROVIDER_TIMEOUT_MS),
        signal,
      });
      ingestSearchItems(res?.data ?? [], opts.passIdx);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/\b429\b/.test(msg)) {
        triggerWallhavenCooldown();
        hitRateLimit = true;
      }
      if (!firstError) {
        firstError = err;
      }
      return false;
    }
  };

  const singleProviderTarget = Math.min(28, maxItems);
  const queryStopThreshold = isSingleProvider
    ? singleProviderTarget
    : hasUserQuery
      ? Math.min(8, maxItems)
      : maxItems;
  const passStopThreshold = isSingleProvider
    ? singleProviderTarget
    : hasUserQuery
      ? Math.min(8, maxItems)
      : Math.max(8, Math.floor(maxItems / 2));

  for (let qIdx = 0; qIdx < queries.length; qIdx++) {
    const [rawQ, rawColor] = queries[qIdx];
    if (out.length >= queryStopThreshold || signal?.aborted || hitRateLimit) break;
    if (requestCount > 0 && getWallhavenRecentRequestCount() >= WALLHAVEN_SECONDARY_PASS_LIMIT) {
      break;
    }
    if (isSingleProvider && requestCount >= 2 && out.length >= 8) {
      break;
    }

    const passes: Array<{
      sorting: "relevance" | "favorites" | "toplist";
      extra: Record<string, string>;
    }> = likeId
      ? [{ sorting: "relevance", extra: {} }]
      : hasUserQuery
        ? qIdx === 0
          ? [
              { sorting: "relevance", extra: {} },
              { sorting: "favorites", extra: {} },
            ]
          : [{ sorting: "relevance", extra: {} }]
        : [
            { sorting: "toplist", extra: { topRange: "1y" } },
            { sorting: "favorites", extra: {} },
          ];

    const formattedQ = likeId
      ? rawQ
      : buildWallhavenQueryString(rawQ, resolvedProfile, !hasUserQuery, {
          explicitPhoto: isExplicitPhotoProfile,
        });

    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
      const pass = passes[passIdx];
      if (out.length >= maxItems || signal?.aborted || hitRateLimit) break;
      if (requestCount > 0 && getWallhavenRecentRequestCount() >= WALLHAVEN_SECONDARY_PASS_LIMIT) {
        break;
      }

      await runSearchPass({
        q: formattedQ,
        categories: initialCategories,
        sorting: pass.sorting,
        extra: pass.extra,
        rawColor,
        passIdx,
      });

      if (hitRateLimit) break;

      // Skip fallback pass if pass 1 already returned a strong batch
      if (out.length >= passStopThreshold) {
        break;
      }
    }
  }

  // Auto-mode fallback: when user searched a specific query and General-only ("100")
  // returned < 4 hits, retry with General+Anime ("110") and NO `-anime` token so niche
  // show/character/game queries still find matching artwork.
  if (
    !likeId &&
    isAutoProfile &&
    customQ.length > 0 &&
    initialCategories === "100" &&
    out.length < 4 &&
    !signal?.aborted &&
    !hitRateLimit &&
    !isWallhavenInCooldown() &&
    getWallhavenRecentRequestCount() < WALLHAVEN_SECONDARY_PASS_LIMIT
  ) {
    await runSearchPass({
      q: queries[0][0],
      categories: "110",
      sorting: "relevance",
      extra: {},
      rawColor: "",
      passIdx: 1,
    });
  }

  if (out.length === 0 && firstError) {
    throw firstError;
  }

  out.sort((a, b) => b.preScore - a.preScore);

  const applyUnverifiedPenalty = (cand: DiscoveryCandidate): DiscoveryCandidate => {
    if (cand.provenance?.tagsVerified === true) {
      return cand;
    }
    const isAnimeCand =
      resolvedProfile === "anime" ||
      cand.provenance?.detectedProfile === "anime" ||
      cand.provenance?.providerCategory === "anime";
    const isStrictDemotion =
      isAnimeCand || resolvedProfile === "art" || effectiveTone === "oled";
    let penalty = isStrictDemotion ? 7.5 : 4.0;
    const hasKnownSource = Boolean(cand.provenance?.sourceDomain || cand.artistSourceUrl);
    if (isAnimeCand && !hasKnownSource) {
      penalty += 6.0;
    }
    const nextPre = Math.max(0.0, cand.preScore - penalty);
    return {
      ...cand,
      preScore: Math.round(nextPre * 10) / 10,
      provenance: {
        ...cand.provenance,
        tagsVerified: false,
      },
    };
  };

  // Real Anti-AI tag & source metadata audit on top candidates when strictAiFilter !== false.
  // Scale detail lookups adaptively via the 60s sliding-window governor (<15 -> 5, 15..26 -> 2,
  // >=27 -> 0) so Wallhaven's 45 req/min cap is never tripped during rapid browsing.
  const strictAi = payload.strictAiFilter !== false;
  if (strictAi && out.length > 0 && !signal?.aborted && !isWallhavenInCooldown()) {
    const auditBudget = computeWallhavenAuditBudget(getWallhavenRecentRequestCount());
    const auditCount = Math.min(auditBudget, out.length);
    if (auditCount > 0) {
      const toAudit = out.slice(0, auditCount);
      const remainder = out.slice(auditCount).map((cand) => ({
        ...cand,
        provenance: {
          ...cand.provenance,
          tagsVerified: false,
        },
      }));
      let rateLimited = false;
      let lastMetaReqAt = 0;

      const audited = await mapWithConcurrency(toAudit, 2, async (cand) => {
        if (rateLimited || isWallhavenInCooldown() || signal?.aborted) {
          return cand;
        }
        const wid = cand.uid.replace(/^wh-/, "");
        const hasCachedMeta = Boolean(getCachedWallhavenMeta(wid.toLowerCase()));
        if (!hasCachedMeta) {
          if (getWallhavenRecentRequestCount() >= WALLHAVEN_SOFT_CAP) {
            return cand;
          }
          const now = Date.now();
          const waitMs = Math.max(0, lastMetaReqAt + 140 - now);
          lastMetaReqAt = now + waitMs;
          if (waitMs > 0) {
            await sleep(waitMs, signal);
          }
        }
        if (rateLimited || isWallhavenInCooldown() || signal?.aborted) {
          return cand;
        }
        if (!hasCachedMeta && getWallhavenRecentRequestCount() >= WALLHAVEN_SOFT_CAP) {
          return cand;
        }
        const meta = await fetchWallhavenMeta(wid, key || undefined, signal);
        if (meta.rateLimited) {
          rateLimited = true;
          return cand;
        }
        if (meta.isAi) {
          if (stats) stats.aiBlocked++;
          return null;
        }

        const tagsVerified = meta.tags.length > 0;

        // Hard-reject explicit watermark / web-address / sample / paid-reward and non-wallpaper tags
        if (
          tagsVerified &&
          meta.tags.some(
            (t) =>
              WATERMARK_HARD_REJECT_TAG_RE.test(t.trim()) ||
              WALLHAVEN_NON_WALLPAPER_TAG_RE.test(t.trim()),
          )
        ) {
          if (stats) stats.nonWallpaper++;
          return null;
        }

        // Strongly demote commission / text / artist-signature / banner tags
        const bannerPenalty =
          tagsVerified &&
          meta.tags.some((t) => BANNER_OR_TEXT_DEMOTE_TAG_RE.test(t.trim()))
            ? -14.0
            : 0.0;

        // Reject 4K TV/anime screenshot upscales; strongly demote on 2K fallback
        let screenshotPenalty = 0.0;
        if (tagsVerified && !userAskedForScreenshot && hasScreenshotTag(meta.tags)) {
          if (effectiveMinResolution === "4k") {
            if (stats) stats.lowResOrDensity++;
            return null;
          }
          screenshotPenalty = -18.0;
        }

        // Exclude digital/fantasy/concept/3D/cyberpunk uploads from traditional Fine Art searches
        // unless they also carry explicit traditional fine-art tags
        const hasTraditionalFineArtTag =
          tagsVerified && meta.tags.some((t) => WALLHAVEN_TRADITIONAL_FINE_ART_TAG_RE.test(t));
        const hasNonTraditionalArtTag =
          tagsVerified && meta.tags.some((t) => WALLHAVEN_NON_TRADITIONAL_ART_TAG_RE.test(t));
        if (isTraditionalArtSearch && hasNonTraditionalArtTag && !hasTraditionalFineArtTag) {
          if (stats) stats.nonWallpaper++;
          return null;
        }

        // Deterministically classify true media profile from verified Wallhaven tags
        const fallbackProfile = cand.provenance?.detectedProfile ?? resolvedProfile;
        const inferredProfile = tagsVerified
          ? inferWallhavenProfileFromTags(
              meta.tags,
              cand.provenance?.providerCategory,
              fallbackProfile,
            )
          : fallbackProfile;

        // In explicit Photos mode, exclude candidates whose verified tags reveal digital/vector/3D or anime art
        if (
          isExplicitPhotoProfile &&
          tagsVerified &&
          (inferredProfile === "digital" || inferredProfile === "anime")
        ) {
          if (stats) stats.nonWallpaper++;
          return null;
        }

        // In Anime mode, exclude DSLR photos / cosplay misfiled under Wallhaven's Anime category
        if (
          resolvedProfile === "anime" &&
          tagsVerified &&
          inferredProfile === "photo"
        ) {
          if (stats) stats.nonWallpaper++;
          return null;
        }

        const era = parseCreatedEra(meta.createdAt);
        const cleanTitle = tagsVerified
          ? buildWallhavenTagTitle(meta.tags, cand.title)
          : cand.title;
        const eraBoost = era.isPreAiEra ? 2.0 : tagsVerified ? 0.5 : 0.0;

        let adjustedPre = cand.preScore + eraBoost + screenshotPenalty + bannerPenalty;
        if (isTraditionalArtSearch) {
          adjustedPre = hasTraditionalFineArtTag
            ? Math.min(85.0, adjustedPre + 2.0)
            : Math.min(81.0, adjustedPre);
        } else if (isCuratedHome && tagsVerified && inferredProfile === "digital") {
          // Keep digital/vector art cleanly labeled on Curated Home, behind flagship DSLR/Featured photography
          adjustedPre = Math.min(82.0, adjustedPre - 10.0);
        } else {
          adjustedPre = Math.min(96.0, adjustedPre);
        }
        adjustedPre = Math.max(0.0, adjustedPre);

        const artistSourceUrl = normalizeHttpUrlToHttps(meta.source);

        return {
          ...cand,
          title: cleanTitle,
          preScore: Math.round(adjustedPre * 10) / 10,
          attribution: cand.attribution || meta.uploader || undefined,
          artistSourceUrl: artistSourceUrl ?? cand.artistSourceUrl,
          provenance: {
            ...cand.provenance,
            createdYear: era.createdYear,
            isPreAiEra: era.isPreAiEra,
            tagsVerified,
            tags: meta.tags.slice(0, 6),
            fileSizeBytes: cand.fileSize,
            uploader: meta.uploader || undefined,
            sourceDomain: extractDomainFromUrl(meta.source),
            detectedProfile: inferredProfile,
          },
        };
      });

      const combined = [
        ...audited.filter((c): c is DiscoveryCandidate => c !== null),
        ...remainder,
      ].map(applyUnverifiedPenalty);
      combined.sort((a, b) => {
        const av = a.provenance?.tagsVerified ? 1 : 0;
        const bv = b.provenance?.tagsVerified ? 1 : 0;
        if (av !== bv) return bv - av;
        return b.preScore - a.preScore;
      });
      return combined.slice(0, maxItems);
    }
  }

  return out
    .map(applyUnverifiedPenalty)
    .sort((a, b) => b.preScore - a.preScore)
    .slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 2: Wikimedia Commons Featured & Quality Pictures (Zero-Key)
// ---------------------------------------------------------------------------

interface WikimediaImageInfo {
  url?: string;
  thumburl?: string;
  descriptionurl?: string;
  width?: number;
  height?: number;
  size?: number;
  mime?: string;
  extmetadata?: {
    LicenseShortName?: { value?: string };
    LicenseUrl?: { value?: string };
    UsageTerms?: { value?: string };
    Artist?: { value?: string };
    Credit?: { value?: string };
    AttributionRequired?: { value?: string };
    Categories?: { value?: string };
    ImageDescription?: { value?: string };
    DateTimeOriginal?: { value?: string };
  };
  metadata?: Array<{ name?: string; value?: unknown }>;
}

interface WikimediaQueryResponse {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        imageinfo?: WikimediaImageInfo[];
      }
    >;
  };
}

function cleanWikimediaTitle(rawPageTitle: string): string {
  return String(rawPageTitle ?? "")
    .replace(/^File:/i, "")
    .replace(/\.(?:jpe?g|png|webp|tif?f)$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
}

function extractWikimediaCamera(
  metadata?: Array<{ name?: string; value?: unknown }>,
): string | undefined {
  if (!Array.isArray(metadata)) return undefined;
  let make = "";
  let model = "";
  for (const entry of metadata) {
    if (!entry || typeof entry.name !== "string") continue;
    const key = entry.name.toLowerCase();
    if (key === "make" && typeof entry.value === "string") {
      make = entry.value.trim();
    } else if (key === "model" && typeof entry.value === "string") {
      model = entry.value.trim();
    }
  }
  if (!make && !model) return undefined;
  if (!make) return model;
  if (!model) return make;

  const makeLower = make.toLowerCase();
  const modelLower = model.toLowerCase();
  const makeFirstWord = makeLower.split(/\s+/)[0] ?? "";
  if (
    modelLower.includes(makeLower) ||
    (makeFirstWord.length >= 3 && modelLower.startsWith(makeFirstWord))
  ) {
    return model;
  }
  return `${make} ${model}`.trim();
}

function extractWikimediaDate(
  metadata?: Array<{ name?: string; value?: unknown }>,
  extDate?: string,
): string {
  if (Array.isArray(metadata)) {
    for (const entry of metadata) {
      if (!entry || typeof entry.name !== "string") continue;
      const key = entry.name.toLowerCase();
      if (
        (key === "datetimeoriginal" || key === "datetimedigitized") &&
        typeof entry.value === "string" &&
        entry.value.trim()
      ) {
        return entry.value.trim();
      }
    }
  }
  return stripHtml(extDate ?? "");
}

const WIKIMEDIA_AI_CATEGORY_RE = /(AI-generated|Midjourney|Stable\s+Diffusion)/i;
const WIKIMEDIA_JURIED_RE = /\b(Featured pictures|Quality images)\b/i;
const WIKIMEDIA_FINE_ART_CATEGORY_RE =
  /\b(paintings?|ukiyo-e|woodblock|watercolors?|artwork|fine\s+art|frescoes?|drawings?|engraving|museum|pd-art|oil\s+on\s+canvas|impressionis(?:m|t))\b/i;
const WIKIMEDIA_SPACE_CATEGORY_RE = /\b(astronomy|nebula|nebulae|galaxy|galaxies|astrophotography|space)\b/i;
const WIKIMEDIA_CURATED_BUSY_TEXTURE_RE =
  /\b(?:geolog[a-z]*|erosion|eroded|pinnacles?|badlands|macro|close-?ups?|textures?|minerals?|fossils?|bark|soil|mud)\b/i;
const WIKIMEDIA_NON_WALLPAPER_DESC_RE =
  /(?:\b(?:conference|workshop|seminar|symposium|auditorium|press\s+briefing|edit-a-thon|wikimania|wikiforhumanrights|microscope|microscopic|histology|stained\s+section|cross[- ]section\s+of\s+(?:a\s+)?(?:leaf|stem|root|needle|stomata)|scale\s+model|model\s+of\s+a|on\s+display\s+at|exhibition\s+label|museum\s+plaque|cement\s+mixer|concrete\s+trucks?|construction\s+site|emergency\s+spillway|2nd[- ]floor\s+lobby|street\s+food\s+stall|yatai|side[- ]by[- ]side|comparison\s+(?:of|between|image|view)|(?:first|second|third|fourth|fifth|sixth|final|left|right|top|bottom|upper|lower)\s+panel|panel\s+[1-6]|(?:first|second|third)\s+box|pull-?out\s+(?:box|panel|view|inset)|zoomed[- ]in\s+(?:box|panel|view|inset)|annotated|compass\s+arrows?|scale\s+bar|finder\s+chart|infographic|diagram\s+of|space\s+calendar|digital\s+calendar|calendar\s+showcasing)\b|\(\s*(?:webb|hubble|spitzer|wise|chandra|nircam|miri)\b[^)]{0,45}\bcomparison\s*\)|\bat\s+left\b[^.]{0,140}\bat\s+right\b|\bin\s+(?:optical|visible|near-?infrared|mid-?infrared|infrared)\s+light\s*\((?:l|left)\)|二階ロビー)/i;
const WIKIMEDIA_SPACE_CONTEXT_RE =
  /\b(?:webb|jwst|hubble|spitzer|stsci|nasa|esa|eso|chandra|nebula|nebulae|galaxy|galaxies|supernova|exoplanet|astrophotography|astronomy)\b/i;
const WIKIMEDIA_SPACE_NON_WALLPAPER_RE =
  /(?:^\s*illustration\s+of\b|\(\s*(?:artist'?s?\s+)?(?:illustration|concept|impression|animation)\s*\)|\b(?:none\s+of\s+these\s+illustrations|artist'?s?\s+(?:concept(?:ion)?|impression|illustration))\b|\(\s*hubble\b[^)]{0,40},\s*webb\b[^)]{0,40},\s*and\s+webb\b[^)]{0,40}\bimages?\s*\))/i;
const WIKIMEDIA_PARENT_FEATURED_CATEGORIES = new Set([
  "Featured_pictures_of_paintings",
  "Featured_pictures_of_artwork",
  "Featured_pictures_of_night_scenes",
  "Featured_pictures_of_astronomy",
]);

function normalizeWikimediaSeriesPrefix(title: string): string {
  const cleaned = normalizeTypography(title)
    .toLowerCase()
    .replace(/\b(?:19|20)\d{2}[-./]\d{1,2}[-./]\d{1,2}\b/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(" ").filter((w) => w.length >= 2);
  if (words.length < 2) return "";
  return words.slice(0, Math.min(3, words.length)).join(" ");
}

function applyWikimediaPass2DiversityCap(
  items: DiscoveryCandidate[],
  maxPerUploader = 2,
  maxPerSeries = 2,
): DiscoveryCandidate[] {
  const sorted = [...items].sort((a, b) => b.preScore - a.preScore);
  const uploaderCounts = new Map<string, number>();
  const seriesCounts = new Map<string, number>();
  const kept: DiscoveryCandidate[] = [];

  for (const cand of sorted) {
    if (cand.provenance?.isHumanJuried) {
      kept.push(cand);
      continue;
    }
    const uploaderKey = (cand.attribution ?? "").trim().toLowerCase();
    if (uploaderKey && (uploaderCounts.get(uploaderKey) ?? 0) >= maxPerUploader) {
      continue;
    }
    const seriesKey = normalizeWikimediaSeriesPrefix(cand.title);
    if (seriesKey && (seriesCounts.get(seriesKey) ?? 0) >= maxPerSeries) {
      continue;
    }
    if (uploaderKey) {
      uploaderCounts.set(uploaderKey, (uploaderCounts.get(uploaderKey) ?? 0) + 1);
    }
    if (seriesKey) {
      seriesCounts.set(seriesKey, (seriesCounts.get(seriesKey) ?? 0) + 1);
    }
    kept.push(cand);
  }
  return kept;
}

function parseWikimediaPages(
  res: WikimediaQueryResponse,
  aspect: AspectSpec,
  userQuery: string,
  seenUrls: Set<string>,
  opts: {
    fromFeaturedCategory?: boolean;
    stats?: DiscoverFilteredStats;
    mediaProfile?: MediaProfile;
    allowSketchy?: boolean;
    strictAi?: boolean;
  } = {},
): DiscoveryCandidate[] {
  const isPortrait = aspect.orientation === "portrait";
  const pages = res?.query?.pages ?? {};
  const out: DiscoveryCandidate[] = [];
  const stats = opts.stats;
  const strictAi = opts.strictAi !== false;

  for (const page of Object.values(pages)) {
    const ii = page.imageinfo?.[0];
    if (!ii) continue;

    const w = Number(ii.width ?? 0);
    const h = Number(ii.height ?? 0);
    const size = Number(ii.size ?? 0);
    const mime = String(ii.mime ?? "").toLowerCase();
    const imgUrl = String(ii.url ?? "").trim();

    if (!imgUrl || seenUrls.has(imgUrl)) continue;
    seenUrls.add(imgUrl);
    if (stats) stats.totalScanned++;
    if (!isAllowedProxyUrl(imgUrl).ok) continue;

    if (w < aspect.minWidth || h < aspect.minHeight) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    if (size <= 0 || size > Math.min(24_000_000, MAX_IMAGE_BYTES)) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }
    if (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    const mp = (w * h) / 1e6;
    const kbPerMp = size / 1024 / Math.max(1, mp);
    if (mime === "image/jpeg" && kbPerMp < 40) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const rawFileTitle = String(page.title ?? "").replace(/^File:/i, "").trim();
    const cleanTitle = cleanWikimediaTitle(page.title ?? "");
    if (!cleanTitle) continue;

    if (strictAi && AI_TAG_PATTERNS.test(rawFileTitle)) {
      if (stats) stats.aiBlocked++;
      continue;
    }
    if (
      isBannedTitle(rawFileTitle, isPortrait, userQuery, {
        mediaProfile: opts.mediaProfile,
        allowSketchy: opts.allowSketchy,
        strictAi,
      })
    ) {
      if (stats) {
        if (strictAi && AI_TAG_PATTERNS.test(rawFileTitle)) {
          stats.aiBlocked++;
        } else {
          stats.nonWallpaper++;
        }
      }
      continue;
    }

    const extMeta = ii.extmetadata ?? {};
    const categoriesStr = stripHtml(extMeta.Categories?.value ?? "");
    const imageDescStr = normalizeTypography(stripHtml(extMeta.ImageDescription?.value ?? ""));
    const normRawFileTitle = normalizeTypography(rawFileTitle);
    const normCleanTitle = normalizeTypography(cleanTitle);

    if (
      strictAi &&
      (WIKIMEDIA_AI_CATEGORY_RE.test(categoriesStr) || AI_TAG_PATTERNS.test(categoriesStr))
    ) {
      if (stats) stats.aiBlocked++;
      continue;
    }

    const isSpaceWikimediaFile =
      WIKIMEDIA_SPACE_CATEGORY_RE.test(categoriesStr) ||
      WIKIMEDIA_SPACE_CONTEXT_RE.test(normRawFileTitle) ||
      WIKIMEDIA_SPACE_CONTEXT_RE.test(categoriesStr);

    // Apply NON_WALLPAPER_CATEGORY_PATTERNS strictly to categoriesStr (NOT prose ImageDescription),
    // and apply crisp WIKIMEDIA_NON_WALLPAPER_DESC_RE to ImageDescription + filename/title.
    if (
      NON_WALLPAPER_CATEGORY_PATTERNS.test(categoriesStr) ||
      WIKIMEDIA_NON_WALLPAPER_DESC_RE.test(imageDescStr) ||
      WIKIMEDIA_NON_WALLPAPER_DESC_RE.test(normRawFileTitle) ||
      WIKIMEDIA_NON_WALLPAPER_DESC_RE.test(normCleanTitle) ||
      (isSpaceWikimediaFile &&
        (WIKIMEDIA_SPACE_NON_WALLPAPER_RE.test(imageDescStr) ||
          WIKIMEDIA_SPACE_NON_WALLPAPER_RE.test(normRawFileTitle) ||
          WIKIMEDIA_SPACE_NON_WALLPAPER_RE.test(normCleanTitle)))
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    const wikimediaCategories = categoriesStr
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 8);

    const providerCategory: ProvenanceInfo["providerCategory"] =
      WIKIMEDIA_FINE_ART_CATEGORY_RE.test(categoriesStr) || opts.mediaProfile === "art"
        ? "fine-art"
        : WIKIMEDIA_SPACE_CATEGORY_RE.test(categoriesStr)
          ? "space"
          : "general";

    const licenseShort = stripHtml(extMeta.LicenseShortName?.value ?? "");
    const usageTerms = stripHtml(extMeta.UsageTerms?.value ?? "");
    const licenseStr = licenseShort || usageTerms;
    const licenseUrl = normalizeHttpUrlToHttps(stripHtml(extMeta.LicenseUrl?.value ?? ""), {
      allowProtocolRelative: true,
    });
    const rawArtistHtml = extMeta.Artist?.value ?? "";
    const artistStr = stripHtml(rawArtistHtml);
    const rawCreditHtml = extMeta.Credit?.value ?? "";
    const creditStr = stripHtml(rawCreditHtml);
    const attribution = (artistStr || creditStr).slice(0, 160).trim() || undefined;
    const authorUrl = artistStr
      ? extractFirstHrefFromHtml(rawArtistHtml)
      : extractFirstHrefFromHtml(rawCreditHtml);
    const sourceUrl = String(ii.descriptionurl || imgUrl);
    const rawThumb = String(ii.thumburl || "");
    const thumbUrl = rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;
    const ext = mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
    const key = stableShortHash(imgUrl);

    const camera = extractWikimediaCamera(ii.metadata);
    const rawDate = extractWikimediaDate(ii.metadata, extMeta.DateTimeOriginal?.value);
    const era = parseCreatedEra(rawDate);
    const isHumanJuried =
      WIKIMEDIA_JURIED_RE.test(categoriesStr) || Boolean(opts.fromFeaturedCategory);
    const hasFineArtCategory = WIKIMEDIA_FINE_ART_CATEGORY_RE.test(categoriesStr);
    const isArchivalPainting =
      hasFineArtCategory &&
      (isHumanJuried ||
        /\b(?:PD-Art|museums?|galleries|oil\s+on\s+canvas)\b/i.test(categoriesStr) ||
        Boolean(era.isPreAiEra));
    const hasCameraDumpToken =
      RAW_CAMERA_DUMP_TITLE_RE.test(rawFileTitle) || RAW_CAMERA_DUMP_TITLE_RE.test(cleanTitle);

    // Differentiated preScore favoring human-juried (Featured/Quality) & archival fine-art masters
    // over un-juried casual self-published camera-dump snapshots
    let pre = 66.0;
    if (isHumanJuried) {
      pre += 14.0;
    } else if (!isArchivalPainting) {
      pre -= 3.0;
    }
    if (!isHumanJuried && hasCameraDumpToken) {
      pre -= 6.0;
    }
    if (camera) {
      pre += 7.0;
    } else if (isArchivalPainting) {
      // Museum painting reproductions rarely carry DSLR camera EXIF; reward archival provenance
      pre += 6.0;
    }
    if (era.isPreAiEra) pre += 2.5;
    if (w >= 5120) pre += 4.5;
    else if (w >= 3840) pre += 3.0;
    else if (w >= 2560) pre += 1.5;
    if (kbPerMp >= 350) pre += 4.0;
    else if (kbPerMp >= 180) pre += 2.5;
    else if (kbPerMp >= 90) pre += 1.0;

    let finalPre = Math.max(40.0, Math.min(95.0, pre));
    const isCuratedBlankPhoto = !userQuery.trim() && opts.mediaProfile === "photo";
    if (
      isCuratedBlankPhoto &&
      (WIKIMEDIA_CURATED_BUSY_TEXTURE_RE.test(cleanTitle) ||
        WIKIMEDIA_CURATED_BUSY_TEXTURE_RE.test(categoriesStr))
    ) {
      finalPre = Math.max(40.0, finalPre - 6.0);
    }

    out.push({
      uid: `wm-${key}`,
      title: cleanTitle,
      filename: `wikimedia-${key}${ext}`,
      url: imgUrl,
      thumbUrl,
      provider: "wikimedia",
      resolutionHint: `${w}x${h}`,
      width: w,
      height: h,
      fileSize: size,
      preScore: Math.round(finalPre * 10) / 10,
      license: licenseStr || undefined,
      licenseUrl,
      attribution,
      authorUrl,
      sourceUrl,
      provenance: {
        camera,
        createdYear: era.createdYear,
        isPreAiEra: era.isPreAiEra,
        isHumanJuried,
        fileSizeBytes: size,
        providerCategory,
        wikimediaCategories: wikimediaCategories.length > 0 ? wikimediaCategories : undefined,
        detectedProfile: providerCategory === "fine-art" ? "art" : "photo",
      },
    });
  }

  return out;
}

const WIKIMEDIA_CURATED_ART = [
  "Featured_pictures_of_paintings",
  "Ukiyo-e_prints_by_Utagawa_Hiroshige",
  "Featured_pictures_of_artwork",
  "Featured_pictures_of_architecture",
];

const WIKIMEDIA_CURATED_BY_TONE: Record<ToneFilter, string[]> = {
  oled: [
    "Featured_pictures_of_night_scenes",
    "Featured_pictures_of_astronomy",
    "Featured_pictures_of_mountains",
    "Featured_pictures_of_architecture",
  ],
  dark: [
    "Featured_pictures_of_night_scenes",
    "Featured_pictures_of_mountains",
    "Featured_pictures_of_forests",
    "Featured_pictures_of_astronomy",
    "Featured_pictures_of_architecture",
    "Featured_pictures_of_landscapes",
  ],
  light: [
    "Featured_pictures_of_clouds",
    "Featured_pictures_of_landscapes",
    "Featured_pictures_of_architecture",
    "Featured_pictures_of_mountains",
    "Featured_pictures_of_forests",
  ],
  any: [
    "Featured_pictures_of_landscapes",
    "Featured_pictures_of_mountains",
    "Featured_pictures_of_architecture",
    "Featured_pictures_of_forests",
    "Featured_pictures_of_night_scenes",
    "Featured_pictures_of_clouds",
    "Featured_pictures_of_astronomy",
  ],
};

function selectCuratedWikimediaCategories(
  payload: DiscoverQueryPayload,
  page: number,
  resolvedProfile: MediaProfile,
): { categories: string[]; reverseDir: boolean } {
  let pool: string[];
  if (payload.wikimediaCategories && payload.wikimediaCategories.length > 0) {
    pool = payload.wikimediaCategories.map((c) => c.trim().replace(/^Category:/i, "")).filter(Boolean);
  } else if (resolvedProfile === "art") {
    pool = WIKIMEDIA_CURATED_ART;
  } else {
    const toneKey: ToneFilter =
      payload.tone ?? (payload.polarity === "light" ? "light" : "dark");
    pool = WIKIMEDIA_CURATED_BY_TONE[toneKey] ?? WIKIMEDIA_CURATED_BY_TONE.any;
  }

  if (pool.length === 0) {
    return { categories: [], reverseDir: false };
  }

  const perPage = Math.min(2, pool.length);
  const start = ((page - 1) * perPage) % pool.length;
  const reverseDir = Math.floor(((page - 1) * perPage) / pool.length) % 2 === 1;
  const selected: string[] = [];
  for (let i = 0; i < perPage; i++) {
    const cat = pool[(start + i) % pool.length];
    if (!selected.includes(cat)) {
      selected.push(cat);
    }
  }
  return { categories: selected, reverseDir };
}

async function fetchWikimediaJson(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<WikimediaQueryResponse> {
  if (isWikimediaInCooldown()) {
    throw new Error("HTTP 429 Wikimedia cooldown active");
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchJsonWithMeta<WikimediaQueryResponse>(url, {
      headers: { "User-Agent": getWallroomUserAgent() },
      timeoutMs,
      signal,
      allowErrorStatus: (status) => status === 429,
    });

    if (res.status !== 429) {
      return res.data;
    }

    const retryHeader = res.headers.get("retry-after");
    const retryMs = parseRetryAfterMs(
      retryHeader,
      WIKIMEDIA_DEFAULT_COOLDOWN_MS,
      WIKIMEDIA_MAX_COOLDOWN_MS,
    );

    if (
      attempt === 0 &&
      retryHeader !== null &&
      retryMs <= WIKIMEDIA_INLINE_RETRY_MAX_MS &&
      !signal?.aborted
    ) {
      await sleep(retryMs, signal);
      if (signal?.aborted) {
        throw new Error("Request aborted");
      }
      continue;
    }

    triggerWikimediaCooldown(retryMs);
    throw new Error(`HTTP 429 Too Many Requests (Retry-After ${Math.ceil(retryMs / 1000)}s)`);
  }

  throw new Error("HTTP 429 Too Many Requests");
}

export async function collectWikimediaCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 36,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  if (isWikimediaInCooldown()) {
    throw new Error("HTTP 429 Wikimedia cooldown active");
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const strictAi = payload.strictAiFilter !== false;
  const customQ = (payload.query ?? "").trim();
  const seenUrls = new Set<string>();
  const out: DiscoveryCandidate[] = [];

  // Keyword Search mode: CirrusSearch directly with dual-axis resolution + AI exclusion filters (max 2 calls)
  if (customQ) {
    const dimFilter = `filew:>${aspect.minWidth - 40} fileh:>${aspect.minHeight - 40} -incategory:"AI-generated_images"`;
    const exclusions =
      resolvedProfile === "art"
        ? "-map -diagram -chart -logo -flag"
        : "-map -diagram -chart -scan -logo -flag -comparison";
    const offset = (page - 1) * 20;

    const runCirrusPass = async (gsrsearch: string): Promise<DiscoveryCandidate[]> => {
      const params = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrnamespace: "6",
        gsrsearch,
        gsrlimit: "36",
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata|metadata",
        iiurlwidth: "960",
        format: "json",
      });
      if (offset > 0) {
        params.set("gsroffset", String(offset));
      }
      const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
      const res = await fetchWikimediaJson(url, Math.min(7_500, PROVIDER_TIMEOUT_MS), signal);
      return parseWikimediaPages(res, aspect, customQ, seenUrls, {
        fromFeaturedCategory: false,
        stats,
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      });
    };

    const relaxed = buildRelaxedQueries(customQ);
    const primaryQ = relaxed[0] ?? customQ;
    let pass1Error: unknown = null;

    // Call 1 (max 2 CirrusSearch calls total)
    try {
      const pass1 = await runCirrusPass(
        `${primaryQ} filetype:bitmap ${dimFilter} incategory:Quality_images`,
      );
      out.push(...pass1);
    } catch (err) {
      pass1Error = err;
    }

    // Call 2
    if (out.length < 6 && !signal?.aborted && !isWikimediaInCooldown()) {
      try {
        const pass2 = await runCirrusPass(
          `${primaryQ} filetype:bitmap ${dimFilter} ${exclusions}`,
        );
        out.push(...applyWikimediaPass2DiversityCap(pass2, 2, 2));
      } catch (err) {
        if (pass1Error && out.length === 0) {
          throw err;
        }
      }
    } else if (pass1Error && out.length === 0) {
      throw pass1Error;
    }

    out.sort((a, b) => {
      const aj = a.provenance?.isHumanJuried ? 1 : 0;
      const bj = b.provenance?.isHumanJuried ? 1 : 0;
      if (aj !== bj && Math.abs(b.preScore - a.preScore) < 6) {
        return bj - aj;
      }
      return b.preScore - a.preScore;
    });
    return out.slice(0, maxItems);
  }

  // Empty-query curated feed: pull from photographic or fine-art Featured Pictures categories serially
  const { categories, reverseDir } = selectCuratedWikimediaCategories(
    payload,
    page,
    resolvedProfile,
  );

  let rejectedErr: unknown = null;
  let fulfilledCount = 0;

  for (const cat of categories) {
    if (signal?.aborted || isWikimediaInCooldown()) break;
    const params = new URLSearchParams({
      action: "query",
      generator: "categorymembers",
      gcmtitle: `Category:${cat}`,
      gcmtype: "file",
      gcmlimit: "36",
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata|metadata",
      iiurlwidth: "960",
      format: "json",
    });
    if (reverseDir) {
      params.set("gcmsort", "timestamp");
      params.set("gcmdir", "descending");
    }
    const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
    try {
      const res = await fetchWikimediaJson(url, PROVIDER_TIMEOUT_MS, signal);
      fulfilledCount++;
      const parsed = parseWikimediaPages(res, aspect, "", seenUrls, {
        fromFeaturedCategory: /^Featured_pictures/i.test(cat),
        stats,
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      });
      out.push(...parsed);

      // The 4 parent Featured categories hold mostly subcategories with few/zero direct files;
      // fall back to CirrusSearch deepcategory:"..." when categorymembers yields < 3 usable files.
      if (
        WIKIMEDIA_PARENT_FEATURED_CATEGORIES.has(cat) &&
        parsed.length < 3 &&
        !signal?.aborted &&
        !isWikimediaInCooldown()
      ) {
        const dimFilter = `filew:>${aspect.minWidth - 40} fileh:>${aspect.minHeight - 40} -incategory:"AI-generated_images"`;
        const deepParams = new URLSearchParams({
          action: "query",
          generator: "search",
          gsrnamespace: "6",
          gsrsearch: `deepcategory:"${cat}" filetype:bitmap ${dimFilter}`,
          gsrlimit: "36",
          prop: "imageinfo",
          iiprop: "url|size|mime|extmetadata|metadata",
          iiurlwidth: "960",
          format: "json",
        });
        const deepOffset = (page - 1) * 20;
        if (deepOffset > 0) {
          deepParams.set("gsroffset", String(deepOffset));
        }
        const deepUrl = `https://commons.wikimedia.org/w/api.php?${deepParams.toString()}`;
        try {
          const deepRes = await fetchWikimediaJson(
            deepUrl,
            Math.min(7_500, PROVIDER_TIMEOUT_MS),
            signal,
          );
          out.push(
            ...parseWikimediaPages(deepRes, aspect, "", seenUrls, {
              fromFeaturedCategory: true,
              stats,
              mediaProfile: resolvedProfile,
              allowSketchy: payload.allowSketchy,
              strictAi,
            }),
          );
        } catch {
          // Non-fatal fallback; keep any primary hits
        }
      }
    } catch (err) {
      if (!rejectedErr) {
        rejectedErr = err;
      }
    }
  }

  if (fulfilledCount === 0 && rejectedErr) {
    throw rejectedErr;
  }

  out.sort((a, b) => b.preScore - a.preScore);
  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 3: NASA Image and Video Library (Zero-Key, Public Domain)
// ---------------------------------------------------------------------------

interface NasaSearchLink {
  rel?: string;
  href?: string;
  render?: string;
  width?: number;
  height?: number;
  size?: number;
}

interface NasaSearchEntry {
  href?: string;
  data?: Array<{
    nasa_id?: string;
    title?: string;
    description?: string;
    description_508?: string;
    keywords?: string[];
    location?: string;
    album?: string[];
    photographer?: string;
    secondary_creator?: string;
    center?: string;
    date_created?: string;
  }>;
  links?: NasaSearchLink[];
}

interface NasaSearchResponse {
  collection?: {
    items?: NasaSearchEntry[];
  };
}

const NASA_HUMAN_SPACEFLIGHT_QUERY_RE =
  /\b(?:rockets?|launch(?:es|ing)?|shuttles?|astronauts?|spacesuits?)\b/i;

const NASA_HQ_ID_RE = /(?:^NHQ\d|\dHQ$)/i;

const NASA_FACILITY_OR_EVENT_ID_RE =
  /^(?:jsc\d{4}e\d+|ARC-\d+|ACD\d+|KSC-|com-axiom-|axemu-|axiom-|GSFC_\d{8}_\d{4}-\d+)|-ACD\d+/i;

const NASA_TERRESTRIAL_LOCATION_RE =
  /\b(?:Headquarters|Moscone\s+Center|Convention\s+Center|Auditorium|Mockup\s+Facility|Visitor\s+Complex|Vehicle\s+Assembly|Launch\s+Complex|Test\s+Chamber|Clean\s*Room|University|College|School|Museum)\b/i;

const NASA_PRESS_EVENTS_PEOPLE_RE =
  /\b(?:ceremony|briefing|press\s+conference|conference|symposium|keynote|town\s+hall|plenary|auditorium|podium|broadcast|members\s+of\s+the\s+media|audience|guests\s+watch|on\s+a\s+screen|shown\s+on\s+a\s+screen|video\s+wall|speaks\s+about|speaks\s+during|delivers\s+a|moderates\s+a\s+panel|panel\s+discussion|Q\s+and\s+A|interview|signing|award|meeting|unveils\s+the|visits\s+.*telescope|google\+\s*hangout|clean\s*room|mockup|mock-?up|training|test\s+chamber|alignment\s+testing|payload\s+processing|rollout|laboratory|containerized\s+server|server\s+rack|data\s+center|supercomputer|wind\s+tunnel|hangar|shipping\s+container|technicians?|engineers?\s+(?:work|kneel|use|enclose|lift|inspect|install)|crew\s+selfie|selfie|by\s+touch|visually\s+impaired|mission\s+patch|official\s+emblem|insignia|configuration)\b/i;

const NASA_SPACESUIT_RE = /\bspacesuits?\b/i;

const NASA_ARTIST_CONCEPT_OR_DIAGRAM_RE =
  /(?:\(\s*(?:illustration|animation)\s*\)|^\s*(?:illustration\s+of|this\s+animation\s+shows|this\s+video\s+clip\s+shows)\b|\b(?:artist'?s?\s+(?:concept(?:ion)?|impression|illustration|rendering|rendition|view|depiction|animation)|artist\s+concept|in\s+this\s+illustration|diagram|infographic|finder\s+chart|chart|graph|spectra|spectrum|poster|calendars?|logo|emblem|patch|movie|time\s+series|figure\s+\d+)\b)/i;

const NASA_MULTIPANEL_OR_OVERLAY_RE =
  /\b(?:side[- ]by[- ]side\s+(?:comparison|view|views|image|images)|images?\s+side[- ]by[- ]side|set\s+side[- ]by[- ]side|(?:first|second|third|fourth|fifth|sixth|final|left|right)\s+panel|panel\s+[1-6]|(?:first|second|third)\s+box|remaining\s+three\s+panels?|in\s+the\s+image\s+at\s+left|at\s+left\b[^.]{0,120}\bat\s+right|component\s+images\s+are\s+also\s+available|postage[- ]stamp\s+images?|trio\s+of\s+(?:ghostly\s+)?images|collage\s+of|this\s+collage|four\s+famous\s+nebulae|montage|series\s+of\s+enhanced[- ]color\s+images|white\s+box|pull-?out|inset\s+(?:image|box|view)|drawing\s+overlaid|overlaid\s+(?:on\s+a\s+map|with\s+a\s+map)|annotated|compass\s+arrows?|scale\s+bar)\b/i;

const NASA_HUMAN_PORTRAIT_RE =
  /\b(?:(?:crew|astronaut)\s+portrait|official\s+(?:portrait|photo)|portrait\s+of\s+(?:nasa|astronaut|administrator|director|engineer|scientist)\b|portrait\s+of\s+dr\.(?:\s|$)|portrait\s+of\s+dr\b)/i;

const NASA_INSTITUTIONAL_CREDIT_RE =
  /\b(?:NASA\s+ESA|STScI|JPL|Hubble|Spitzer|Chandra|Webb|Cassini|Juno|SOHO|SDO|ESA)\b/i;

const NASA_CELESTIAL_OBS_RE =
  /\b(?:nebula|galaxy|galaxies|star[- ]forming|constellation|milky\s+way|aurora|earth\s+limb|earthrise|saturn|jupiter|mars\s+surface|lunar\s+surface|crater|comet|supernova|exoplanet|cluster\s+of\s+stars)\b/i;

const NASA_OLED_DAYLIGHT_RE =
  /\b(?:daylight|day\s+pass|sunlit\s+ground|observatory\s+in\s+chile)\b/i;

function buildNasaUid(nasaId: string): string {
  return /^[a-z0-9._:-]{2,88}$/i.test(nasaId) && nasaId.length <= 70
    ? `nasa-${nasaId}`
    : `nasa-${stableShortHash(nasaId)}`;
}

function upgradeNasaHttps(rawUrl: string): string {
  return rawUrl.replace(/^http:\/\/images-assets\.nasa\.gov\//i, "https://images-assets.nasa.gov/");
}

function cleanNasaTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^NASA\s*[:\-–—]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
}

export async function collectNasaCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 8,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const customQ = (payload.query ?? "").trim();
  if (payload.tone === "light" && customQ === "") {
    return [];
  }

  const query = customQ || (payload.nasaQuery ?? "").trim();
  if (!query) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";
  const userAskedForHumanSpaceflight = NASA_HUMAN_SPACEFLIGHT_QUERY_RE.test(query);
  const userAskedForSpacesuit = NASA_SPACESUIT_RE.test(query);
  const pageSize = 50;

  const relaxedQueries = buildRelaxedQueries(query);
  if (/\b(?:webb|jwst)\b/i.test(query)) {
    for (const fallbackQ of ["spitzer nebula", "hubble nebula", "andromeda galaxy"]) {
      if (!relaxedQueries.some((q) => q.toLowerCase() === fallbackQ)) {
        relaxedQueries.push(fallbackQ);
      }
    }
  }

  interface PreparedNasaEntry {
    nasaId: string;
    title: string;
    collHref: string;
    thumbUrl: string;
    credit: string;
    era: { createdYear?: number; isPreAiEra?: boolean };
    directUrl?: string;
    directIsOrig?: boolean;
    width?: number;
    height?: number;
    fileSize?: number;
  }

  const out: DiscoveryCandidate[] = [];
  const seenUrls = new Set<string>();
  const seenNasaIds = new Set<string>();

  const buildCandidate = (
    item: PreparedNasaEntry,
    origUrl: string,
    isOrig: boolean,
    orderIdx: number,
  ): DiscoveryCandidate => {
    const ext = fileExtFromUrl(origUrl, ".jpg");
    const slug = sanitizeSlug(item.nasaId, 48);
    const pre = Math.max(68.0, Math.min(92.0, (isOrig ? 85.0 : 79.0) - orderIdx * 0.9));
    const resolutionHint =
      item.width && item.height
        ? `${item.width}x${item.height}`
        : isOrig
          ? "4K+ NASA"
          : "NASA Large";

    return {
      uid: buildNasaUid(item.nasaId),
      title: item.title,
      filename: `nasa-${slug}${ext}`,
      url: origUrl,
      thumbUrl: item.thumbUrl || origUrl,
      provider: "nasa",
      resolutionHint,
      width: item.width,
      height: item.height,
      fileSize: item.fileSize,
      preScore: Math.round(pre * 10) / 10,
      license: "Public Domain (NASA)",
      attribution: item.credit,
      sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(item.nasaId)}`,
      provenance: {
        createdYear: item.era.createdYear,
        isPreAiEra: item.era.isPreAiEra,
        fileSizeBytes: item.fileSize,
        providerCategory: "space",
        detectedProfile: "photo",
      },
    };
  };

  for (let qi = 0; qi < relaxedQueries.length; qi++) {
    if (signal?.aborted || out.length >= maxItems) break;

    const params = new URLSearchParams({
      q: relaxedQueries[qi],
      media_type: "image",
      page_size: String(pageSize),
      page: String(page),
    });
    const searchUrl = `https://images-api.nasa.gov/search?${params.toString()}`;
    const res = await fetchJsonWithTimeout<NasaSearchResponse>(searchUrl, {
      timeoutMs: Math.min(7_000, PROVIDER_TIMEOUT_MS),
      signal,
    });
    const rawItems = res?.collection?.items ?? [];
    if (rawItems.length === 0) continue;

    const prepared: PreparedNasaEntry[] = [];
    const remainingBudget = maxItems - out.length;
    let directReadyCount = 0;

    for (const entry of rawItems) {
      const meta = entry.data?.[0];
      const nasaId = String(meta?.nasa_id ?? "").trim();
      const collHref = upgradeNasaHttps(String(entry.href ?? "").trim());
      if (!nasaId || seenNasaIds.has(nasaId.toLowerCase())) continue;
      seenNasaIds.add(nasaId.toLowerCase());
      if (stats) stats.totalScanned++;

      const rawTitle = String(meta?.title ?? nasaId).trim();
      const center = String(meta?.center ?? "").trim();
      const location = normalizeTypography(stripHtml(String(meta?.location ?? "")));
      const photographer = String(meta?.photographer ?? "").trim();

      // 1. Center & ID prefix & terrestrial event location gate
      if (!userAskedForHumanSpaceflight) {
        if (
          center.toUpperCase() === "HQ" ||
          NASA_HQ_ID_RE.test(nasaId) ||
          NASA_FACILITY_OR_EVENT_ID_RE.test(nasaId) ||
          (location.length > 0 && NASA_TERRESTRIAL_LOCATION_RE.test(location))
        ) {
          if (stats) stats.nonWallpaper++;
          continue;
        }
      }

      // 2. Full-metadata normalized text gates (title, description, description_508, keywords, album)
      const normTitle = normalizeTypography(stripHtml(rawTitle));
      const normDesc = normalizeTypography(stripHtml(String(meta?.description ?? "")));
      const normDesc508 = normalizeTypography(stripHtml(String(meta?.description_508 ?? "")));
      const keywordsStr = normalizeTypography(
        stripHtml(
          Array.isArray(meta?.keywords) ? meta.keywords.join(" ") : String(meta?.keywords ?? ""),
        ),
      );
      const albumStr = normalizeTypography(
        stripHtml(
          Array.isArray(meta?.album) ? meta.album.join(" ") : String(meta?.album ?? ""),
        ),
      );
      const metaFields = [normTitle, normDesc, normDesc508, keywordsStr, albumStr].filter(Boolean);
      const fullMetaText = metaFields.join(" ");

      if (
        NASA_PRESS_EVENTS_PEOPLE_RE.test(fullMetaText) ||
        (!userAskedForSpacesuit && NASA_SPACESUIT_RE.test(fullMetaText)) ||
        metaFields.some((f) => NASA_ARTIST_CONCEPT_OR_DIAGRAM_RE.test(f)) ||
        NASA_MULTIPANEL_OR_OVERLAY_RE.test(fullMetaText) ||
        NASA_HUMAN_PORTRAIT_RE.test(fullMetaText)
      ) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      // OLED tone: skip terrestrial daylight/observatory shots
      if (payload.tone === "oled" && NASA_OLED_DAYLIGHT_RE.test(fullMetaText)) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      // Staff photojournalist heuristic
      if (
        !userAskedForHumanSpaceflight &&
        photographer.length > 0 &&
        center.toUpperCase() !== "JSC" &&
        !NASA_INSTITUTIONAL_CREDIT_RE.test(photographer) &&
        !NASA_CELESTIAL_OBS_RE.test(normDesc || normTitle)
      ) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      // Banned title check (allowPortrait=true so "Mars Portrait" passes; vertical dims enforced via links[] & PORTRAIT_TITLE_RE)
      if (!isPortrait) {
        const dimMatch = PORTRAIT_TITLE_RE.exec(normTitle);
        if (dimMatch) {
          const tw = Number.parseInt(dimMatch[1], 10);
          const th = Number.parseInt(dimMatch[2], 10);
          if (tw > 0 && th > 0 && th > tw) {
            if (stats) stats.nonWallpaper++;
            continue;
          }
        }
      }
      if (
        isBannedTitle(normTitle, true, query, {
          mediaProfile: resolvedProfile,
          allowSketchy: payload.allowSketchy,
          strictAi,
        })
      ) {
        if (stats) {
          if (strictAi && AI_TAG_PATTERNS.test(normTitle)) stats.aiBlocked++;
          else stats.nonWallpaper++;
        }
        continue;
      }

      // 3. Zero-extra-RTT dimension, aspect & size gate via entry.links[]
      let canonicalLink: NasaSearchLink | undefined;
      let canonicalRawLink: NasaSearchLink | undefined;
      let largeLink: NasaSearchLink | undefined;
      let mediumLink: NasaSearchLink | undefined;
      let previewLink: NasaSearchLink | undefined;
      let variantCount = 0;

      for (const lnk of entry.links ?? []) {
        const href = upgradeNasaHttps(String(lnk.href ?? "").trim());
        if (!href) continue;
        const lower = href.toLowerCase();
        const rel = String(lnk.rel ?? "").toLowerCase();
        const isRaster = /\.(?:jpe?g|png)$/.test(lower);

        if (rel === "preview" || /~thumb\.(?:jpe?g|png)$/.test(lower)) {
          if (!previewLink && isAllowedProxyUrl(href).ok) {
            previewLink = { ...lnk, href };
          }
          continue;
        }

        variantCount++;
        if (rel === "canonical") {
          canonicalRawLink = { ...lnk, href };
        }
        if (
          (rel === "canonical" || /~orig\.(?:jpe?g|png)$/.test(lower)) &&
          /~orig\.(?:jpe?g|png)$/.test(lower)
        ) {
          if (!canonicalLink && isAllowedProxyUrl(href).ok) {
            canonicalLink = { ...lnk, href };
          }
        } else if (isRaster && /~large\.(?:jpe?g|png)$/.test(lower)) {
          if (!largeLink && isAllowedProxyUrl(href).ok) {
            largeLink = { ...lnk, href };
          }
        } else if (isRaster && /~medium\.(?:jpe?g|png)$/.test(lower)) {
          if (!mediumLink && isAllowedProxyUrl(href).ok) {
            mediumLink = { ...lnk, href };
          }
        }
      }

      const thumbUrl =
        previewLink?.href || mediumLink?.href || largeLink?.href || "";
      const credit = String(
        photographer || meta?.secondary_creator || center || "NASA",
      ).trim();
      const era = parseCreatedEra(meta?.date_created);
      const title = cleanNasaTitle(normTitle) || nasaId;

      const canonicalW = Number(canonicalLink?.width ?? canonicalRawLink?.width ?? 0);
      const canonicalH = Number(canonicalLink?.height ?? canonicalRawLink?.height ?? 0);
      const canonicalSize = Number(canonicalLink?.size ?? canonicalRawLink?.size ?? 0);

      if (canonicalSize > MAX_IMAGE_BYTES) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      if (canonicalLink && canonicalW > 0 && canonicalH > 0) {
        const ratio = canonicalW / Math.max(1, canonicalH);
        if (
          canonicalW < aspect.minWidth ||
          canonicalH < aspect.minHeight ||
          ratio < aspect.minRatio ||
          ratio > aspect.maxRatio
        ) {
          if (stats) stats.lowResOrDensity++;
          continue;
        }
        prepared.push({
          nasaId,
          title,
          collHref,
          thumbUrl,
          credit,
          era,
          directUrl: canonicalLink.href,
          directIsOrig: true,
          width: canonicalW,
          height: canonicalH,
          fileSize: canonicalSize > 0 ? canonicalSize : undefined,
        });
        directReadyCount++;
      } else if (variantCount > 0) {
        // Legacy canonical with 0x0 dims (e.g. GSFC_20171208_Archive_*, iss*, as*):
        // require ~large to exist (proves original > 1920px) and verify aspect ratio on ~large/~medium/~thumb.
        if (!largeLink) {
          if (stats) stats.lowResOrDensity++;
          continue;
        }
        const ratioSource =
          Number(largeLink.width ?? 0) > 0 && Number(largeLink.height ?? 0) > 0
            ? largeLink
            : Number(mediumLink?.width ?? 0) > 0 && Number(mediumLink?.height ?? 0) > 0
              ? mediumLink
              : Number(previewLink?.width ?? 0) > 0 && Number(previewLink?.height ?? 0) > 0
                ? previewLink
                : undefined;
        if (ratioSource) {
          const rw = Number(ratioSource.width ?? 0);
          const rh = Number(ratioSource.height ?? 0);
          const ratio = rw / Math.max(1, rh);
          if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
            if (stats) stats.lowResOrDensity++;
            continue;
          }
        }

        if (canonicalLink?.href) {
          prepared.push({
            nasaId,
            title,
            collHref,
            thumbUrl,
            credit,
            era,
            directUrl: canonicalLink.href,
            directIsOrig: true,
            fileSize: canonicalSize > 0 ? canonicalSize : undefined,
          });
          directReadyCount++;
        } else if (collHref && isAllowedProxyUrl(collHref).ok) {
          prepared.push({
            nasaId,
            title,
            collHref,
            thumbUrl,
            credit,
            era,
          });
        } else if (largeLink.href) {
          prepared.push({
            nasaId,
            title,
            collHref,
            thumbUrl,
            credit,
            era,
            directUrl: largeLink.href,
            directIsOrig: false,
            width: Number(largeLink.width ?? 0) || undefined,
            height: Number(largeLink.height ?? 0) || undefined,
            fileSize: Number(largeLink.size ?? 0) || undefined,
          });
          directReadyCount++;
        }
      } else {
        // Legacy responses & Vitest mocks with only preview or no links[]: fall back to collection.json
        if (!collHref || !isAllowedProxyUrl(collHref).ok) continue;
        prepared.push({
          nasaId,
          title,
          collHref,
          thumbUrl,
          credit,
          era,
        });
      }

      if (directReadyCount >= remainingBudget) {
        break;
      }
    }

    // Resolve prepared items (0 extra HTTP calls for direct links[]; concurrency-3 cap for collection.json fallback)
    const manifestCap = Math.min(prepared.length, remainingBudget + 6);
    const sliceToResolve = prepared.slice(0, manifestCap);

    const resolved = await mapWithConcurrency(sliceToResolve, 3, async (item, idx) => {
      if (signal?.aborted) return null;
      const orderIdx = out.length + idx;

      if (item.directUrl) {
        return buildCandidate(item, item.directUrl, item.directIsOrig !== false, orderIdx);
      }

      try {
        const assets = await fetchJsonWithTimeout<unknown>(item.collHref, {
          timeoutMs: SUBREQUEST_TIMEOUT_MS,
          signal,
        });
        if (!Array.isArray(assets)) return null;

        let origUrl = "";
        let isOrig = false;
        for (const a of assets) {
          const s = upgradeNasaHttps(String(a));
          const sl = s.toLowerCase();
          if (sl.includes("~orig.") && /\.(jpg|jpeg|png)$/.test(sl)) {
            origUrl = s;
            isOrig = true;
            break;
          }
        }
        if (!origUrl) {
          for (const a of assets) {
            const s = upgradeNasaHttps(String(a));
            const sl = s.toLowerCase();
            if (sl.includes("~large.") && /\.(jpg|jpeg|png)$/.test(sl)) {
              origUrl = s;
              break;
            }
          }
        }
        if (!origUrl || !isAllowedProxyUrl(origUrl).ok) return null;

        return buildCandidate(item, origUrl, isOrig, orderIdx);
      } catch {
        return null;
      }
    });

    for (const cand of resolved) {
      if (!cand || seenUrls.has(cand.url)) continue;
      seenUrls.add(cand.url);
      out.push(cand);
      if (out.length >= maxItems) break;
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Provider 4: Konachan.net High-Res Desktop Anime Board (Zero-Key)
// ---------------------------------------------------------------------------

interface KonachanPost {
  id?: number | string;
  tags?: string;
  created_at?: number | string;
  author?: string;
  source?: string;
  score?: number;
  file_size?: number;
  file_url?: string;
  jpeg_url?: string;
  jpeg_width?: number;
  jpeg_height?: number;
  jpeg_file_size?: number;
  sample_url?: string;
  preview_url?: string;
  width?: number;
  height?: number;
  rating?: string;
}

const KONACHAN_EXPLICIT_TAG_RE =
  /^(?:nude|nudity|uncensored|hentai|nsfw|sex|explicit|gore|pussy|penis|nipples|areola|genitals|rape|bdsm|loli)$/i;

const KONACHAN_SFW_BLOCK_TAG_RE =
  /^(?:swimsuit|bikini|lingerie|underwear|panties|cleavage|ecchi|nudity|nude|uncensored|breasts|boobs|lewd|erotic|ass|bra|thong|nopan|cameltoe|see_through|micro_bikini|school_swimsuit|bottomless|naked_shirt|naked_apron|naked_ribbon|topless|skirt_lift|pantyshot|panty_peek|spread_legs|sideboob|underboob|sports_bra|loli)$/i;

const KONACHAN_NON_WALLPAPER_TAG_RE =
  /^(?:aliasing|jpeg_artifacts|lowres|comic|4koma|manga|speech_bubble|calendar|poster|cover|magazine|dakimakura|character_sheet|reference_sheet|model_sheet|turnaround|multiple_views|split_screen|collage|border|white_border|letterboxed|pillarboxed|black_bars|logo|english_text|japanese_text|text|meme|cosplay|photo|sketch|wip|lineart|third-party_edit)$/i;

function konachanTagJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const tok of small) {
    if (big.has(tok)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

const KONACHAN_GENERIC_TAGS = new Set([
  "wallpaper",
  "wide_image",
  "highres",
  "absurdres",
  "incredibly_absurdres",
  "tagme",
  "original",
  "scenic",
  "1girl",
  "2girls",
  "solo",
  "looking_at_viewer",
  "long_hair",
  "short_hair",
  "blue_eyes",
  "red_eyes",
  "green_eyes",
  "brown_hair",
  "black_hair",
  "blonde_hair",
  "dress",
  "skirt",
  "nobody",
  "no_humans",
  "vector",
]);

function normalizeKonachanUrl(raw?: string): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return `https:${s}`;
  return s;
}

function buildKonachanTitle(tags: string[], postId: string): string {
  const specific = tags.filter((t) => {
    const lower = t.toLowerCase();
    return lower.length >= 2 && !KONACHAN_GENERIC_TAGS.has(lower);
  });
  const chosen = (specific.length > 0 ? specific : tags).slice(0, 3);
  if (chosen.length === 0) return `Konachan #${postId}`;
  return chosen.map((t) => titleCaseTag(t.replace(/_/g, " "))).join(" · ");
}

function extractKonachanSearchTokens(rawQuery: string): string[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const filtered = tokens.filter(
    (t) => !QUERY_NOISE_WORDS.has(t) && t !== "anime" && t !== "manga",
  );
  return filtered.slice(0, 3);
}

export async function collectKonachanCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 36,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  if (isKonachanInCooldown()) {
    throw new Error("HTTP 429 Konachan cooldown active");
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const allowSketchy = Boolean(payload.allowSketchy);
  const strictAi = payload.strictAiFilter !== false;
  const customQ = (payload.query ?? "").trim();

  const ratingTag = allowSketchy ? "-rating:e" : "rating:s";
  const dimTag =
    aspect.orientation === "portrait"
      ? `height:>=${aspect.minHeight}`
      : `width:>=${aspect.minWidth}`;

  const searchTokens = customQ ? extractKonachanSearchTokens(customQ) : [];
  const tagQueries: string[] = [];
  if (searchTokens.length > 0) {
    tagQueries.push([ratingTag, dimTag, ...searchTokens].join(" "));
    if (searchTokens.length === 2) {
      // Moebooru character/series tags often use underscores (e.g. violet_evergarden, studio_ghibli)
      tagQueries.push([ratingTag, dimTag, `${searchTokens[0]}_${searchTokens[1]}`].join(" "));
    }
  } else {
    tagQueries.push([ratingTag, dimTag, "order:score"].join(" "));
  }

  let posts: KonachanPost[] = [];
  for (let qi = 0; qi < tagQueries.length; qi++) {
    if (signal?.aborted || isKonachanInCooldown()) break;

    const now = Date.now();
    const waitMs =
      konachanLastRequestAt > 0
        ? Math.max(0, konachanLastRequestAt + KONACHAN_PACE_MS - now)
        : 0;
    konachanLastRequestAt = now + waitMs;
    if (waitMs > 0) {
      await sleep(waitMs, signal);
      if (signal?.aborted) break;
    }

    const params = new URLSearchParams({
      tags: tagQueries[qi],
      limit: "40",
      page: String(page),
    });
    const url = `https://konachan.net/post.json?${params.toString()}`;
    const metaRes = await fetchJsonWithMeta<unknown>(url, {
      timeoutMs: Math.min(8_000, PROVIDER_TIMEOUT_MS),
      signal,
      allowErrorStatus: (status) => status === 429,
    });
    if (metaRes.status === 429) {
      const retryMs = parseRetryAfterMs(
        metaRes.headers.get("retry-after"),
        KONACHAN_COOLDOWN_MS,
        10 * 60_000,
      );
      triggerKonachanCooldown(retryMs);
      throw new Error(`HTTP 429 Konachan rate limited (Retry-After ${Math.ceil(retryMs / 1000)}s)`);
    }
    const res = metaRes.data;
    if (Array.isArray(res) && res.length > 0) {
      posts = res as KonachanPost[];
      break;
    }
  }

  interface ScoredKonachanItem {
    numId: number;
    tagSet: Set<string>;
    candidate: DiscoveryCandidate;
  }

  const validItems: ScoredKonachanItem[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < posts.length; idx++) {
    const post = posts[idx];
    const id = String(post.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (stats) stats.totalScanned++;

    const rating = String(post.rating ?? "").trim().toLowerCase();
    // Always skip explicit porn ("e"); require "s" unless allowSketchy permits "q"
    if (rating === "e" || (!allowSketchy && rating !== "s") || (allowSketchy && rating !== "s" && rating !== "q")) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    const rawFileUrl = normalizeKonachanUrl(post.file_url);
    const rawJpegUrl = normalizeKonachanUrl(post.jpeg_url);
    const origW = Number(post.width ?? 0);
    const origH = Number(post.height ?? 0);
    const origSize = Number(post.file_size ?? 0);
    const jpegW = Number(post.jpeg_width ?? 0);
    const jpegH = Number(post.jpeg_height ?? 0);
    const jpegSize = Number(post.jpeg_file_size ?? 0);

    // Konachan hosts do not send CORS headers and cannot be Edge-cached (`private, no-store`).
    // When a post's raw PNG exceeds 5 MB (often 12-45 MB!) and Konachan serves a full-resolution
    // `jpeg_url` that still satisfies the user's target resolution & aspect bounds at a fraction
    // of the byte size, prefer `jpeg_url` so anime browsing stays fast and avoids origin-transfer spikes.
    const jpegRatio = jpegW / Math.max(1, jpegH);
    const canUseJpeg =
      Boolean(rawJpegUrl) &&
      rawJpegUrl !== rawFileUrl &&
      isAllowedProxyUrl(rawJpegUrl).ok &&
      jpegW >= aspect.minWidth &&
      jpegH >= aspect.minHeight &&
      jpegRatio >= aspect.minRatio &&
      jpegRatio <= aspect.maxRatio &&
      jpegSize >= 80_000 &&
      jpegSize <= 8_000_000 &&
      (origSize <= 0 || origSize > 5_000_000) &&
      (origSize <= 0 || jpegSize < origSize);

    const fileUrl = canUseJpeg ? rawJpegUrl : rawFileUrl;
    if (!fileUrl || !isAllowedProxyUrl(fileUrl).ok) {
      continue;
    }

    const w = canUseJpeg ? jpegW : origW;
    const h = canUseJpeg ? jpegH : origH;
    if (w < aspect.minWidth || h < aspect.minHeight) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const fsize = canUseJpeg ? jpegSize : origSize;
    if (fsize > Math.min(8_000_000, MAX_IMAGE_BYTES) || (fsize > 0 && fsize < 80_000)) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const rawTags = String(post.tags ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const spaceTags = rawTags.map((t) => t.replace(/_/g, " "));
    const sourceStr = String(post.source ?? "").trim();

    if (
      strictAi &&
      (rawTags.some((t) => AI_TAG_PATTERNS.test(t)) ||
        spaceTags.some((t) => AI_TAG_PATTERNS.test(t)) ||
        (sourceStr.length > 0 && AI_SOURCE_HOST_PATTERNS.test(sourceStr)))
    ) {
      if (stats) stats.aiBlocked++;
      continue;
    }

    // Always block explicit/porn/gore tags
    const hasExplicitTag =
      rawTags.some((t) => KONACHAN_EXPLICIT_TAG_RE.test(t)) ||
      spaceTags.some((t) => ALWAYS_BANNED_PATTERNS.test(t));
    if (hasExplicitTag) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    // Hard-reject explicit watermark / web_address / sample / copyright_notice / paid_reward
    // and non-wallpaper quality/format tags (calendar, logo, aliasing, sketch, text, comic, etc.)
    const hasHardRejectTag = rawTags.some(
      (t) =>
        WATERMARK_HARD_REJECT_TAG_RE.test(t) ||
        WATERMARK_HARD_REJECT_TAG_RE.test(t.replace(/_/g, " ")) ||
        KONACHAN_NON_WALLPAPER_TAG_RE.test(t),
    );
    if (hasHardRejectTag) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    // When SFW (!allowSketchy), also block swimsuit/bikini/lingerie/ecchi/cleavage/breasts/bottomless/etc. tags
    if (!allowSketchy) {
      const hasSketchyTag =
        rawTags.some((t) => KONACHAN_SFW_BLOCK_TAG_RE.test(t)) ||
        spaceTags.some((t) => SKETCHY_BANNED_PATTERNS.test(t));
      if (hasSketchyTag) {
        if (stats) stats.nonWallpaper++;
        continue;
      }
    }

    // Strongly demote posts tagged with commission / artist-signature / signed / banner tags (-14)
    // and soft-demote print scans (-8)
    const hasBannerOrTextTag = rawTags.some(
      (t) =>
        BANNER_OR_TEXT_DEMOTE_TAG_RE.test(t) ||
        BANNER_OR_TEXT_DEMOTE_TAG_RE.test(t.replace(/_/g, " ")),
    );
    const hasScanTag = rawTags.some((t) => /^scan$/i.test(t));

    const rawThumb =
      normalizeKonachanUrl(post.sample_url) || normalizeKonachanUrl(post.preview_url);
    const thumbUrl = rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : fileUrl;
    const ext = fileExtFromUrl(fileUrl, ".jpg");
    const era = parseUnixOrDateEra(post.created_at);
    const uploader = String(post.author ?? "").trim() || undefined;
    const sourceDomain = extractDomainFromUrl(sourceStr);
    const artistSourceUrl = normalizeHttpUrlToHttps(sourceStr);
    const score = Math.max(0, Number(post.score ?? 0));
    const scoreBoost = Math.min(12.0, Math.log1p(score) * 2.5);
    const resBonus = w >= 5120 ? 5.0 : w >= 3840 ? 3.5 : 1.5;
    const eraBonus = era.isPreAiEra ? 2.0 : 0.0;
    const basePre = Math.max(
      62.0,
      Math.min(94.0, 74.0 + scoreBoost + resBonus + eraBonus - idx * 0.8),
    );
    const pre = Math.max(
      0.0,
      basePre - (hasBannerOrTextTag ? 14.0 : 0.0) - (hasScanTag ? 8.0 : 0.0),
    );

    const numId = Number.parseInt(id, 10);
    validItems.push({
      numId: Number.isFinite(numId) ? numId : Number.NaN,
      tagSet: new Set(rawTags.map((t) => t.toLowerCase())),
      candidate: {
        uid: `kn-${id}`,
        title: buildKonachanTitle(rawTags, id),
        filename: `konachan-${id}${ext}`,
        url: fileUrl,
        thumbUrl,
        provider: "konachan",
        resolutionHint: `${w}x${h}`,
        width: w,
        height: h,
        fileSize: fsize || undefined,
        preScore: Math.round(pre * 10) / 10,
        // Never miscredit the booru uploader (`post.author`) as the original artist;
        // surface `provenance.uploader` separately and expose clickable `artistSourceUrl`.
        attribution: undefined,
        sourceUrl: `https://konachan.net/post/show/${encodeURIComponent(id)}`,
        artistSourceUrl,
        provenance: {
          uploader,
          sourceDomain,
          createdYear: era.createdYear,
          isPreAiEra: era.isPreAiEra,
          tagsVerified: true,
          tags: spaceTags.slice(0, 8),
          fileSizeBytes: fsize || undefined,
          providerCategory: "anime",
          detectedProfile: "anime",
        },
      },
    });
  }

  // Sort highest-scored first, then collapse consecutive-ID (|id1 - id2| <= 5) variant posts
  // sharing >= 0.85 tag Jaccard similarity (retaining the highest-scored variant).
  validItems.sort((a, b) => b.candidate.preScore - a.candidate.preScore);
  const kept: ScoredKonachanItem[] = [];
  for (const item of validItems) {
    const isNearDuplicateVariant =
      Number.isFinite(item.numId) &&
      kept.some(
        (existing) =>
          Number.isFinite(existing.numId) &&
          Math.abs(item.numId - existing.numId) <= 5 &&
          konachanTagJaccard(item.tagSet, existing.tagSet) >= 0.85,
      );
    if (isNearDuplicateVariant) continue;
    kept.push(item);
    if (kept.length >= maxItems) break;
  }

  return kept.map((item) => item.candidate);
}

// ---------------------------------------------------------------------------
// Provider 5: Cleveland Museum of Art Open Access CC0 (Zero-Key)
// ---------------------------------------------------------------------------

interface ClevelandImageRendition {
  url?: string;
  width?: string | number;
  height?: string | number;
  filesize?: string | number;
}

interface ClevelandArtwork {
  id?: number | string;
  title?: string;
  creation_date?: string;
  creation_date_earliest?: number | null;
  creation_date_latest?: number | null;
  technique?: string;
  type?: string;
  url?: string;
  creators?: Array<{ description?: string }>;
  images?: {
    web?: ClevelandImageRendition;
    print?: ClevelandImageRendition;
    full?: ClevelandImageRendition;
  };
}

interface ClevelandSearchResponse {
  data?: ClevelandArtwork[];
}

const CLEVELAND_NON_PAINTING_QUERY_RE =
  /\b(print|prints|woodblock|ukiyo[\s-]?e|drawing|drawings|watercolor|etching|engraving|pastel|sketch|photograph|ink|scroll|ceramic|sculpture)\b/i;

const CLEVELAND_PRINT_QUERY_RE =
  /\b(?:woodblock|ukiyo[\s-]?e|prints?|etching|engraving)\b/i;

const CLEVELAND_PHOTO_QUERY_RE =
  /\b(?:photo|photograph|daguerreotype|portrait)\b/i;

const CLEVELAND_ALLOWED_2D_TYPES = new Set(["painting", "print", "drawing"]);

const CLEVELAND_REJECTED_TYPES = new Set([
  "manuscript",
  "ceramic",
  "sculpture",
  "lacquer",
  "miscellaneous",
  "textile",
  "furniture",
  "metalwork",
  "jewelry",
  "arms and armor",
  "coin",
  "vessel",
  "book",
  "garment",
  "glass",
  "wood",
  "ivory",
  "stone",
  "basketry",
  "enamel",
  "miniature",
]);

const CLEVELAND_NON_WALLPAPER_ARTIFACT_RE =
  /\b(?:text\s+page|(?<!\bone\s+of\s+a\s+)pair\s+of\s+(?:two|four|six|eight)[- ](?:panel|fold)\s+screens?|recto\)\s*;\s*.*verso|frame\s+with\s+velvet|copper\s+alloy\s+frame|locket|miniature\s+case)\b/i;

function parseClevelandYear(artwork: ClevelandArtwork): number | undefined {
  if (
    typeof artwork.creation_date_earliest === "number" &&
    Number.isFinite(artwork.creation_date_earliest)
  ) {
    return Math.round(artwork.creation_date_earliest);
  }
  const dateStr = String(artwork.creation_date ?? "").trim();
  const m = /(?:^|\D)(\d{4})(?:\D|$)/.exec(dateStr);
  if (m) {
    const year = Number.parseInt(m[1], 10);
    if (Number.isFinite(year) && year >= 1000 && year <= 2100) {
      return year;
    }
  }
  return undefined;
}

export async function collectClevelandCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 36,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const isPortrait = aspect.orientation === "portrait";
  const customQ = (payload.query ?? "").trim();
  const skip = (page - 1) * 40;

  const buildClevelandUrl = (queryStr: string): string => {
    const params = new URLSearchParams({
      cc0: "1",
      has_image: "1",
      limit: "40",
      skip: String(skip),
    });
    if (queryStr && CLEVELAND_PRINT_QUERY_RE.test(queryStr)) {
      params.set("type", "Print");
    } else if (!queryStr || !CLEVELAND_NON_PAINTING_QUERY_RE.test(queryStr)) {
      params.set("type", "Painting");
    }
    if (queryStr) {
      const cleaned = buildRelaxedQueries(queryStr)[0] ?? queryStr;
      params.set("q", cleaned);
    }
    return `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`;
  };

  const primaryRes = await fetchJsonWithTimeout<ClevelandSearchResponse>(
    buildClevelandUrl(customQ),
    {
      timeoutMs: Math.min(8_500, PROVIDER_TIMEOUT_MS),
      signal,
    },
  );

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();

  // Archival museum print masters (~3400px) pass cleanly with honest dimensions
  const minMuseumW = isPortrait ? Math.min(aspect.minWidth, 1080) : Math.min(aspect.minWidth, 2400);
  const minMuseumH = isPortrait ? Math.min(aspect.minHeight, 2000) : Math.min(aspect.minHeight, 1200);

  const ingestArtworks = (artworks: ClevelandArtwork[]) => {
    for (let idx = 0; idx < artworks.length; idx++) {
      const art = artworks[idx];
      const id = String(art.id ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (stats) stats.totalScanned++;

      const printImg = art.images?.print;
      const imgUrl = String(printImg?.url ?? "").trim();
      if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) continue;

      const w = Number(printImg?.width ?? 0);
      const h = Number(printImg?.height ?? 0);
      if (w < minMuseumW || h < minMuseumH) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const ratio = w / Math.max(1, h);
      if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const fsize = Number(printImg?.filesize ?? 0);
      if (fsize > Math.min(28_000_000, MAX_IMAGE_BYTES)) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const rawType = String(art.type ?? "").trim().toLowerCase();
      if (rawType) {
        const allowPhoto = CLEVELAND_PHOTO_QUERY_RE.test(customQ);
        const isAllowedType =
          CLEVELAND_ALLOWED_2D_TYPES.has(rawType) ||
          (allowPhoto && rawType === "photograph");
        if (!isAllowedType || CLEVELAND_REJECTED_TYPES.has(rawType)) {
          if (stats) stats.nonWallpaper++;
          continue;
        }
      }

      const fullTitle = normalizeTypography(stripHtml(String(art.title ?? "")));
      const techniqueStr = normalizeTypography(stripHtml(String(art.technique ?? "")));
      if (
        CLEVELAND_NON_WALLPAPER_ARTIFACT_RE.test(fullTitle) ||
        CLEVELAND_NON_WALLPAPER_ARTIFACT_RE.test(techniqueStr)
      ) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      const title = fullTitle.slice(0, 72) || `CMA Artwork #${id}`;
      if (
        isBannedTitle(title, isPortrait, customQ, {
          mediaProfile: "art",
          allowSketchy: payload.allowSketchy,
          strictAi: payload.strictAiFilter !== false,
        })
      ) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      const rawWeb = String(art.images?.web?.url ?? "").trim();
      const thumbUrl = rawWeb && isAllowedProxyUrl(rawWeb).ok ? rawWeb : imgUrl;
      const ext = fileExtFromUrl(imgUrl, ".jpg");
      const createdYear = parseClevelandYear(art);
      const attribution =
        stripHtml(String(art.creators?.[0]?.description ?? "")) || "Cleveland Museum of Art";
      const sourceUrl = String(art.url ?? "").trim() || `https://www.clevelandart.org/art/${encodeURIComponent(id)}`;

      const resBonus = w >= 3200 ? 4.0 : w >= 2600 ? 2.5 : 1.0;
      const pre = Math.max(78.0, Math.min(94.0, 88.0 + resBonus - idx * 0.7));

      out.push({
        uid: `cma-${id}`,
        title,
        filename: `cleveland-${sanitizeSlug(id, 32)}${ext}`,
        url: imgUrl,
        thumbUrl,
        provider: "cleveland",
        resolutionHint: `${w}x${h}`,
        width: w,
        height: h,
        fileSize: fsize || undefined,
        preScore: Math.round(pre * 10) / 10,
        license: "CC0 (Cleveland Museum of Art)",
        licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
        attribution,
        sourceUrl,
        provenance: {
          createdYear,
          isPreAiEra: true,
          isHumanJuried: true,
          fileSizeBytes: fsize || undefined,
          providerCategory: "fine-art",
          detectedProfile: "art",
        },
      });
      if (out.length >= maxItems) break;
    }
  };

  ingestArtworks(primaryRes?.data ?? []);

  // In portrait mode, museum queries containing "landscape" bias heavily toward horizontal canvases.
  // If < 4 portrait paintings matched, broaden once by stripping "landscape" (or falling back to
  // CC0 Paintings) so Fine Art on phones is always led by genuine vertical museum masters.
  if (isPortrait && out.length < 4 && customQ && !signal?.aborted) {
    const strippedLandscape = customQ
      .replace(/\blandscapes?\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const fallbackQuery =
      strippedLandscape && strippedLandscape.toLowerCase() !== customQ.toLowerCase()
        ? strippedLandscape
        : "";
    try {
      const fbRes = await fetchJsonWithTimeout<ClevelandSearchResponse>(
        buildClevelandUrl(fallbackQuery),
        {
          timeoutMs: Math.min(7_000, PROVIDER_TIMEOUT_MS),
          signal,
        },
      );
      ingestArtworks(fbRes?.data ?? []);
    } catch {
      // Non-fatal fallback
    }
  }

  out.sort((a, b) => b.preScore - a.preScore);
  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 8: ESA/Webb, ESA/Hubble & ESO Observatories (Zero-Key, CC BY 4.0)
// ---------------------------------------------------------------------------

type EsaAgency = "webb" | "hubble" | "eso";

interface EsaFeedSpec {
  agency: EsaAgency;
  feedUrl: string;
  imageBase: string;
  credit: string;
}

interface ParsedEsaRssItem {
  agency: EsaAgency;
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  imageBase: string;
  credit: string;
  createdYear?: number;
  pubTimestamp: number;
  feedIdx: number;
}

interface EsaFeedCacheEntry {
  expiresAt: number;
  items: ParsedEsaRssItem[];
}

const ESA_FEEDS: readonly EsaFeedSpec[] = [
  {
    agency: "webb",
    feedUrl: "https://esawebb.org/images/feed/",
    imageBase: "https://cdn.esawebb.org/archives/images",
    credit: "ESA/Webb, NASA & CSA",
  },
  {
    agency: "hubble",
    feedUrl: "https://esahubble.org/images/feed/",
    imageBase: "https://cdn.esahubble.org/archives/images",
    credit: "ESA/Hubble & NASA",
  },
  {
    agency: "eso",
    feedUrl: "https://www.eso.org/public/images/feed/",
    imageBase: "https://cdn.eso.org/images",
    credit: "ESO",
  },
] as const;

const esaFeedCache = new Map<EsaAgency, EsaFeedCacheEntry>();

export function clearEsaFeedCache(): void {
  esaFeedCache.clear();
}

const ESA_NON_WALLPAPER_TITLE_RE =
  /\b(?:diagram|diagrams|chart|charts|graph|graphs|compass|spectrum|spectra|infographic|annotated|artist'?s?\s+impression|illustration|labeled|labelled|comparison\s+chart|poster|logo|press\s+conference|portrait\s+of)\b/i;

const ESA_NON_WALLPAPER_DESC_LEAD_RE =
  /^(?:an?\s+|this\s+)?(?:artist'?s?\s+impression|diagram|chart|graph|infographic|spectrum|annotated\s+image)\b/i;

const ESA_ANNOTATION_OR_DIAGRAM_RE =
  /\b(?:annotated|labelled|labeled|compass(?:\s+image)?|inset|callout|comparison|side[- ]by[- ]side|infographic|diagrams?|finder\s+chart|spectra|spectrum|graphs?|charts?|poster|logo|zoom[- ]in|zoom\s+box|white\s+box|pullout|artist'?s?\s+(?:impression|concept|illustration)|this\s+graphic\s+shows|graph\s+titled|graphic\s+titled|collage|quadrants?|two\s+views\s+of|three\s+views\s+of|labels?\s+reads?|dashed\s+circle|zoomed[- ]in\s+version|zoom\s+in\s+of\s+the\s+region|crosshair|calendar|cover\s+page|season'?s?\s+greetings|happy\s+holidays|careers?|recruit(?:ing|ment)?|work\s+placements?|newsletter|banner|workshop|visitors?\s+may\s+have|visitors?\s+can\s+explore|accompanied\s+by\s+guides|combined\s+analysis\s+of\b.*\bdata|safety\s+harness|hard\s+hat|red\s+helmets?|large\s+wrench|protective\s+cover|re-?installing|recoated|platform\s+lift|engineers?\s+(?:work(?:s|ing)?|put(?:s|ting)?|watch(?:es|ing)?|paus(?:e|es|ed|ing)|follow(?:s|ing)?))\b/i;

const ESA_MULTI_INSTRUMENT_CALLOUT_RE =
  /(?:\(\s*[^)]*(?:(?:hubble|spitzer)[^)]*,\s*[^)]*webb|webb[^)]*,\s*[^)]*(?:hubble|spitzer))[^)]*\bimages\s*\)|\b(?:nircam|miri|nirspec|niriss)\s*\+\s*(?:nircam|miri|nirspec|niriss)\b)/i;

const ESA_CROP_VARIANT_TITLE_RE = /\(\s*crop\s*\)$/i;

const ESA_ESO_DAYLIGHT_OR_DOME_RE =
  /\b(?:daylight|daytime|sunny|sunlit|blue\s+sky|bright\s+sky|midday|afternoon|morning\s+sun|sunrise|telescope\s+domes?|observatory\s+domes?|elt\s+dome|vlt\s+dome|domes?\s+at\s+(?:paranal|la\s+silla|armazones)|domes?\s+(?:of|under)|enclosure|observatory\s+buildings?|mirror\s+segments?|antenna\s+transporter|paranal\s+residen[cz]ia)\b/i;

const ESA_ANNOTATED_ID_RE = /(?:[-_]annotated|[-_]?compass)$/i;

const ESA_ANNOTATED_TITLE_RE = /^\s*annotated\b|\(\s*annotated\s*\)/i;

const ESA_BROAD_SPACE_TOKENS = new Set([
  "space",
  "deep",
  "cosmos",
  "cosmic",
  "astronomy",
  "astrophotography",
  "universe",
  "night",
  "sky",
  "oled",
  "amoled",
  "dark",
  "black",
  "pure",
  "stars",
  "starfield",
  "telescope",
  "esa",
  "observatory",
  "observatories",
]);

const ESA_TOKEN_STOPWORDS = new Set([
  "way",
  "from",
  "into",
  "over",
  "under",
  "near",
  "view",
  "new",
  "our",
  "its",
  "by",
]);

const ESA_WEBB_TOKENS = new Set(["webb", "jwst"]);
const ESA_HUBBLE_TOKENS = new Set(["hubble", "hst"]);
const ESA_ESO_TOKENS = new Set(["eso", "paranal", "atacama", "vlt", "alma"]);

function unwrapXmlCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function decodeBasicXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'");
}

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const m = re.exec(block);
  return m ? m[1] : "";
}

function extractEsaImageId(link: string): string | null {
  try {
    const parsed = new URL(link);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const m = /\/images\/([a-z0-9_-]{3,48})$/i.exec(cleanPath);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function parseRssPubDate(raw: string): { createdYear?: number; timestamp: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { timestamp: 0 };
  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) {
    const year = new Date(ms).getUTCFullYear();
    return {
      createdYear: year >= 1000 && year <= 2100 ? year : undefined,
      timestamp: ms,
    };
  }
  const m = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/.exec(trimmed);
  if (m) {
    const year = Number.parseInt(m[1], 10);
    return { createdYear: year, timestamp: Date.UTC(year, 0, 1) };
  }
  return { timestamp: 0 };
}

function parseEsaRssFeed(xml: string, spec: EsaFeedSpec): ParsedEsaRssItem[] {
  const items: ParsedEsaRssItem[] = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const rawLink = decodeBasicXmlEntities(unwrapXmlCdata(extractXmlTag(block, "link"))).trim();
    const sourceUrl = normalizeHttpUrlToHttps(rawLink);
    if (!sourceUrl) continue;

    const id = extractEsaImageId(sourceUrl);
    if (!id) continue;

    const rawTitle = decodeBasicXmlEntities(unwrapXmlCdata(extractXmlTag(block, "title")));
    const title = stripHtml(rawTitle).slice(0, 72);
    if (!title) continue;

    const rawDesc = decodeBasicXmlEntities(unwrapXmlCdata(extractXmlTag(block, "description")));
    const description = stripHtml(rawDesc).slice(0, 6000);
    const pubRaw = stripHtml(
      decodeBasicXmlEntities(unwrapXmlCdata(extractXmlTag(block, "pubDate"))),
    );
    const pub = parseRssPubDate(pubRaw);

    items.push({
      agency: spec.agency,
      id,
      title,
      description,
      sourceUrl,
      imageBase: spec.imageBase,
      credit: spec.credit,
      createdYear: pub.createdYear,
      pubTimestamp: pub.timestamp,
      feedIdx: idx++,
    });
  }

  return items;
}

function matchesEsaToken(haystack: string, token: string): boolean {
  if (!token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let pattern = escaped;
  if (token === "nebula" || token === "nebulae") {
    pattern = "nebulae?s?";
  } else if (token === "galaxy" || token === "galaxies") {
    pattern = "galax(?:y|ies)";
  } else if (token.endsWith("s") && token.length >= 4) {
    pattern = `${escaped.slice(0, -1)}s?`;
  } else if (token.length >= 4) {
    pattern = `${escaped}s?`;
  }
  return new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, "i").test(haystack);
}

async function loadEsaFeed(
  spec: EsaFeedSpec,
  signal?: AbortSignal,
): Promise<ParsedEsaRssItem[]> {
  const now = Date.now();
  const cached = esaFeedCache.get(spec.agency);
  if (cached && cached.expiresAt > now) {
    return cached.items;
  }

  const xml = await fetchTextWithTimeout(spec.feedUrl, {
    timeoutMs: Math.min(7_500, PROVIDER_TIMEOUT_MS),
    signal,
  });
  const items = parseEsaRssFeed(xml, spec);
  esaFeedCache.set(spec.agency, {
    expiresAt: Date.now() + ESA_FEED_CACHE_TTL_MS,
    items,
  });
  return items;
}

export async function collectEsaCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";
  const customQ = (payload.query ?? "").trim();
  if (payload.tone === "light" && customQ === "") {
    return [];
  }
  const query = customQ || (payload.nasaQuery ?? "").trim();

  const settled = await Promise.allSettled(
    ESA_FEEDS.map((spec) => loadEsaFeed(spec, signal)),
  );

  const allItems: ParsedEsaRssItem[] = [];
  let fulfilledCount = 0;
  let firstError: unknown = null;

  for (const res of settled) {
    if (res.status === "fulfilled") {
      fulfilledCount++;
      allItems.push(...res.value);
    } else if (!firstError) {
      firstError = res.reason;
    }
  }

  if (fulfilledCount === 0 && firstError) {
    throw firstError;
  }

  const rawTokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !QUERY_NOISE_WORDS.has(t));

  const requestedAgencies = new Set<EsaAgency>();
  const specificTokens: string[] = [];
  let hasBroadSpaceToken = false;

  for (const tok of rawTokens) {
    if (ESA_WEBB_TOKENS.has(tok)) {
      requestedAgencies.add("webb");
      continue;
    }
    if (ESA_HUBBLE_TOKENS.has(tok)) {
      requestedAgencies.add("hubble");
      continue;
    }
    if (ESA_ESO_TOKENS.has(tok)) {
      requestedAgencies.add("eso");
      if (tok !== "eso" && !specificTokens.includes(tok)) {
        specificTokens.push(tok);
      }
      continue;
    }
    if (ESA_BROAD_SPACE_TOKENS.has(tok)) {
      hasBroadSpaceToken = true;
      continue;
    }
    if (ESA_TOKEN_STOPWORDS.has(tok)) {
      continue;
    }
    if (!specificTokens.includes(tok)) {
      specificTokens.push(tok);
    }
  }

  const normalizedQuery = query.toLowerCase().replace(/\s+/g, " ");
  const phraseMatches: string[] = [];
  if (/\bmilky\s+way\b/.test(normalizedQuery)) phraseMatches.push("milky way");
  if (/\bblack\s+hole\b/.test(normalizedQuery)) phraseMatches.push("black hole");
  if (/\bstar\s+cluster\b/.test(normalizedQuery)) phraseMatches.push("star cluster");

  const isEmptyOrBroadOnly =
    query.length === 0 || (requestedAgencies.size === 0 && specificTokens.length === 0 && phraseMatches.length === 0);
  const allowBroadFallback = isEmptyOrBroadOnly || hasBroadSpaceToken;

  interface ScoredEsaCandidate {
    candidate: DiscoveryCandidate;
    feedIdx: number;
    pubTimestamp: number;
  }

  const scored: ScoredEsaCandidate[] = [];
  const seenKeys = new Set<string>();
  const seenWebbHubbleTitles = new Set<string>();

  for (const item of allItems) {
    const dedupeKey = `${item.agency}:${item.id.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    if (stats) stats.totalScanned++;

    const normTitle = normalizeTypography(item.title);
    const normDesc = normalizeTypography(item.description);

    // Reject empty/tiny descriptions (catches ST-ECF-Newsletters-Banner, sci26005, etc.)
    if (normDesc.length < 40) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    // Reject (crop) duplicate variants
    if (ESA_CROP_VARIANT_TITLE_RE.test(normTitle)) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    // In OLED tone, skip bright daylight/dome observatory shots on ESO
    if (
      payload.tone === "oled" &&
      item.agency === "eso" &&
      ESA_ESO_DAYLIGHT_OR_DOME_RE.test(`${normTitle} ${normDesc}`)
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    if (
      NON_WALLPAPER_CATEGORY_PATTERNS.test(normTitle) ||
      ESA_NON_WALLPAPER_TITLE_RE.test(normTitle) ||
      ESA_NON_WALLPAPER_DESC_LEAD_RE.test(normDesc) ||
      ESA_ANNOTATION_OR_DIAGRAM_RE.test(normTitle) ||
      ESA_ANNOTATION_OR_DIAGRAM_RE.test(normDesc) ||
      ESA_MULTI_INSTRUMENT_CALLOUT_RE.test(normTitle) ||
      ESA_MULTI_INSTRUMENT_CALLOUT_RE.test(normDesc) ||
      ESA_ANNOTATED_ID_RE.test(item.id) ||
      ESA_ANNOTATED_TITLE_RE.test(normTitle)
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    if (
      isBannedTitle(normTitle, isPortrait, query, {
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      })
    ) {
      if (stats) {
        if (strictAi && AI_TAG_PATTERNS.test(normTitle)) stats.aiBlocked++;
        else stats.nonWallpaper++;
      }
      continue;
    }

    // Deduplicate identical normalized titles across webb + hubble feeds (preferring webb, which runs first)
    if (item.agency === "webb" || item.agency === "hubble") {
      const normTitleKey = normTitle.toLowerCase().replace(/\s+/g, " ").trim();
      if (seenWebbHubbleTitles.has(normTitleKey)) {
        continue;
      }
      seenWebbHubbleTitles.add(normTitleKey);
    }

    const imgUrl = `${item.imageBase}/large/${encodeURIComponent(item.id)}.jpg`;
    const thumbUrl = `${item.imageBase}/screen/${encodeURIComponent(item.id)}.jpg`;
    if (!isAllowedProxyUrl(imgUrl).ok) continue;
    const safeThumbUrl = isAllowedProxyUrl(thumbUrl).ok ? thumbUrl : imgUrl;

    const agencyMatched = requestedAgencies.has(item.agency);
    let subjectScore = 0;
    let subjectMatched = false;

    for (const phrase of phraseMatches) {
      const phraseRe = new RegExp(`(?<![a-z0-9])${phrase.replace(/\s+/g, "\\s+")}(?![a-z0-9])`, "i");
      if (phraseRe.test(item.title)) {
        subjectScore += 10.0;
        subjectMatched = true;
      } else if (phraseRe.test(item.description)) {
        subjectScore += 5.5;
        subjectMatched = true;
      }
    }

    for (const tok of specificTokens) {
      if (matchesEsaToken(item.title, tok)) {
        subjectScore += 10.0;
        subjectMatched = true;
      } else if (matchesEsaToken(item.description, tok)) {
        subjectScore += 5.0;
        subjectMatched = true;
      }
    }

    if (!isEmptyOrBroadOnly && !agencyMatched && !subjectMatched && !allowBroadFallback) {
      continue;
    }

    const recencyDecay = Math.min(10.0, item.feedIdx * 0.45);
    let pre: number;
    if (isEmptyOrBroadOnly) {
      pre = 84.0 - recencyDecay;
    } else if (agencyMatched || subjectMatched) {
      const agencyBoost = agencyMatched ? 5.5 : 0;
      pre = 80.0 - recencyDecay + agencyBoost + Math.min(14.0, subjectScore);
    } else {
      // Broad space fallback below direct subject/agency matches
      pre = 78.0 - recencyDecay;
    }
    pre = Math.max(68.0, Math.min(94.0, pre));

    const slug = sanitizeSlug(item.id, 32);
    scored.push({
      feedIdx: item.feedIdx,
      pubTimestamp: item.pubTimestamp,
      candidate: {
        uid: `esa-${item.agency}-${slug}`,
        title: item.title,
        filename: `esa-${item.agency}-${slug}.jpg`,
        url: imgUrl,
        thumbUrl: safeThumbUrl,
        provider: "esa",
        resolutionHint: "4K+ Space",
        preScore: Math.round(pre * 10) / 10,
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        attribution: item.credit,
        sourceUrl: item.sourceUrl,
        provenance: {
          createdYear: item.createdYear,
          isPreAiEra: false,
          isHumanJuried: true,
          providerCategory: "space",
          detectedProfile: "photo",
        },
      },
    });
  }

  scored.sort((a, b) => {
    if (b.candidate.preScore !== a.candidate.preScore) {
      return b.candidate.preScore - a.candidate.preScore;
    }
    if (a.feedIdx !== b.feedIdx) {
      return a.feedIdx - b.feedIdx;
    }
    return b.pubTimestamp - a.pubTimestamp;
  });

  const start = (page - 1) * maxItems;
  return scored.slice(start, start + maxItems).map((s) => s.candidate);
}

// ---------------------------------------------------------------------------
// Provider 9: Blender Artists Finished Projects (Zero-Key, Direct-CORS 3D/Digital)
// ---------------------------------------------------------------------------

type BlenderRawTag = string | { id?: number; name?: string; slug?: string };

interface BlenderTopicSummary {
  id?: number;
  category_id?: number;
  title?: string;
  slug?: string;
  image_url?: string | null;
  like_count?: number;
  views?: number;
  created_at?: string;
  tags?: BlenderRawTag[];
}

interface BlenderTopResponse {
  topic_list?: {
    topics?: BlenderTopicSummary[];
  };
}

interface BlenderSearchResponse {
  topics?: BlenderTopicSummary[];
  topic_list?: {
    topics?: BlenderTopicSummary[];
  };
}

interface BlenderTopicPost {
  username?: string;
  name?: string | null;
  created_at?: string;
  cooked?: string;
}

interface BlenderTopicDetail {
  id?: number;
  category_id?: number;
  title?: string;
  slug?: string;
  image_url?: string | null;
  like_count?: number;
  views?: number;
  tags?: BlenderRawTag[];
  post_stream?: {
    posts?: BlenderTopicPost[];
  };
}

function extractBlenderTagStrings(raw?: BlenderRawTag[]): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    let label = "";
    if (typeof entry === "string") {
      label = entry.trim();
    } else if (entry && typeof entry === "object") {
      label = String(entry.name ?? entry.slug ?? "").trim();
    }
    if (!label || /^\[object\s+[^\]]+\]$/i.test(label)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

interface BlenderLightboxImage {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  fileSize?: number;
}

const blenderTopCache = new Map<number, { expiresAt: number; topics: BlenderTopicSummary[] }>();
const blenderTopicCache = new Map<number, { expiresAt: number; detail: BlenderTopicDetail | null }>();

export function clearBlenderArtistsCache(): void {
  blenderTopCache.clear();
  blenderTopicCache.clear();
}

const BLENDER_BROAD_QUERY_RE =
  /^(?:blender(?:\s+3d)?|3d(?:\s+render(?:s|ing)?|\s+art)?|digital\s+art|cgi|render(?:s|ing)?)$/i;

function normalizeBlenderUrl(raw?: string | null): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const decoded = decodeBasicXmlEntities(s);
  if (decoded.startsWith("//")) {
    return normalizeHttpUrlToHttps(`https:${decoded}`) ?? "";
  }
  if (decoded.startsWith("/")) {
    return normalizeHttpUrlToHttps(`https://blenderartists.org${decoded}`) ?? "";
  }
  return normalizeHttpUrlToHttps(decoded) ?? "";
}

function parseBlenderFileSizeBytes(infoStr: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(KB|MB|GB)\b/i.exec(infoStr);
  if (!m) return undefined;
  const val = Number.parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return undefined;
  const unit = m[2].toUpperCase();
  if (unit === "GB") return Math.round(val * 1024 * 1024 * 1024);
  if (unit === "MB") return Math.round(val * 1024 * 1024);
  return Math.round(val * 1024);
}

const BLENDER_BREAKDOWN_IMAGE_RE =
  /\b(?:wireframe|wire|clay|solid|matcap|ao|ambient[\s_-]*occlusion|viewport|screenshot|screen[\s_-]*shot|nodes?|node[\s_-]*tree|shader|uv[\s_-]*map|uvs?|3view|turnaround|turntable|phases?|breakdown|wip|process|compo|passes?|ref(?:erence)?|topology|retopo)\b/i;

function normalizeBlenderLabel(raw: string): string {
  if (!raw) return "";
  let text = raw;
  try {
    text = decodeURIComponent(text);
  } catch {
    // keep raw if malformed percent encoding
  }
  return stripHtml(decodeBasicXmlEntities(text))
    .replace(/\.(?:jpe?g|png|webp|gif|bmp|tiff?)$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-./]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractBlenderFilename(rawUrl: string): string {
  try {
    const pathname = new URL(rawUrl).pathname;
    const base = pathname.slice(pathname.lastIndexOf("/") + 1);
    return base;
  } catch {
    return rawUrl;
  }
}

function extractBlenderUploadStem(rawUrl: string): string {
  const base = extractBlenderFilename(rawUrl);
  return base
    .replace(/_2_\d+x\d+(?=\.[^.]+$)/i, "")
    .replace(/\.[^.]+$/, "")
    .toLowerCase();
}

function isBlenderBreakdownLabel(raw: string): boolean {
  const normalized = normalizeBlenderLabel(raw);
  if (!normalized) return false;
  return BLENDER_BREAKDOWN_IMAGE_RE.test(normalized);
}

function extractBlenderLightboxImages(cookedHtml: string): BlenderLightboxImage[] {
  if (!cookedHtml) return [];
  const out: BlenderLightboxImage[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRe.exec(cookedHtml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    if (!/\bclass\s*=\s*(?:"[^"]*\blightbox\b[^"]*"|'[^']*\blightbox\b[^']*')/i.test(attrs)) {
      continue;
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? "") : "";
    const origUrl = normalizeBlenderUrl(rawHref);
    if (!origUrl || !origUrl.includes("/uploads/") || !isAllowedProxyUrl(origUrl).ok) {
      continue;
    }

    // Reject breakdown / wireframe / clay / viewport / node-tree / reference images via title, alt, or filename
    const titleMatch = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const anchorTitle = titleMatch ? (titleMatch[1] ?? titleMatch[2] ?? "") : "";
    const altMatch = /<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(inner);
    const imgAlt = altMatch ? (altMatch[1] ?? altMatch[2] ?? "") : "";
    const urlFilename = extractBlenderFilename(origUrl);
    if (
      isBlenderBreakdownLabel(anchorTitle) ||
      isBlenderBreakdownLabel(imgAlt) ||
      isBlenderBreakdownLabel(urlFilename)
    ) {
      continue;
    }

    const infoMatch =
      /<span\b[^>]*class\s*=\s*(?:"[^"]*\binformations\b[^"]*"|'[^']*\binformations\b[^']*')[^>]*>([\s\S]*?)<\/span>/i.exec(
        inner,
      );
    const infoRaw = infoMatch ? infoMatch[1] : inner;
    const dimMatch = /(\d{3,5})\s*(?:×|x|X|&times;|&#215;)\s*(\d{3,5})/.exec(infoRaw);
    if (!dimMatch) continue;

    const width = Number.parseInt(dimMatch[1], 10);
    const height = Number.parseInt(dimMatch[2], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      continue;
    }

    const imgSrcMatch = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(inner);
    const rawThumb = imgSrcMatch ? (imgSrcMatch[1] ?? imgSrcMatch[2] ?? "") : "";
    const normalizedThumb = normalizeBlenderUrl(rawThumb);
    const thumbUrl =
      normalizedThumb && isAllowedProxyUrl(normalizedThumb).ok ? normalizedThumb : origUrl;

    out.push({
      url: origUrl,
      thumbUrl,
      width,
      height,
      fileSize: parseBlenderFileSizeBytes(infoRaw),
    });
  }

  return out;
}

async function fetchBlenderTopTopics(
  discoursePage: number,
  signal?: AbortSignal,
): Promise<BlenderTopicSummary[]> {
  const now = Date.now();
  const cached = blenderTopCache.get(discoursePage);
  if (cached && cached.expiresAt > now) {
    return cached.topics;
  }

  const url = `https://blenderartists.org/c/artwork/finished-projects/18/l/top.json?period=yearly&page=${discoursePage}`;
  const res = await fetchJsonWithTimeout<BlenderTopResponse>(url, {
    timeoutMs: Math.min(7_500, PROVIDER_TIMEOUT_MS),
    signal,
  });
  const topics = Array.isArray(res?.topic_list?.topics) ? res.topic_list.topics : [];
  blenderTopCache.set(discoursePage, {
    expiresAt: Date.now() + BLENDER_TOP_CACHE_TTL_MS,
    topics,
  });
  return topics;
}

async function fetchBlenderTopicDetail(
  topicId: number,
  signal?: AbortSignal,
): Promise<BlenderTopicDetail | null> {
  const now = Date.now();
  const cached = blenderTopicCache.get(topicId);
  if (cached && cached.expiresAt > now) {
    // LRU refresh
    blenderTopicCache.delete(topicId);
    blenderTopicCache.set(topicId, cached);
    return cached.detail;
  }

  try {
    const detail = await fetchJsonWithTimeout<BlenderTopicDetail>(
      `https://blenderartists.org/t/${topicId}.json`,
      {
        timeoutMs: Math.min(4_500, PROVIDER_TIMEOUT_MS),
        signal,
      },
    );
    if (blenderTopicCache.has(topicId)) {
      blenderTopicCache.delete(topicId);
    } else if (blenderTopicCache.size >= MAX_BLENDER_TOPIC_CACHE_ENTRIES) {
      const oldestKey = blenderTopicCache.keys().next().value;
      if (oldestKey !== undefined) {
        blenderTopicCache.delete(oldestKey);
      }
    }
    blenderTopicCache.set(topicId, {
      expiresAt: Date.now() + BLENDER_TOPIC_CACHE_TTL_MS,
      detail,
    });
    return detail;
  } catch {
    return null;
  }
}

export async function collectBlenderArtistsCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const isPortrait = aspect.orientation === "portrait";
  const strictAi = payload.strictAiFilter !== false;
  const customQ = (payload.query ?? "").trim();
  const cleanedQ = customQ ? buildRelaxedQueries(customQ)[0] ?? customQ : "";
  const isBroadOrEmpty = !cleanedQ || BLENDER_BROAD_QUERY_RE.test(cleanedQ);

  const topicEntries: Array<{ topic: BlenderTopicSummary; fromSearch: boolean }> = [];
  let searchError: unknown = null;

  if (isBroadOrEmpty) {
    const topTopics = await fetchBlenderTopTopics(page - 1, signal);
    for (const t of topTopics) {
      topicEntries.push({ topic: t, fromSearch: false });
    }
  } else {
    try {
      const searchUrl = `https://blenderartists.org/search.json?q=${encodeURIComponent(
        `${cleanedQ} #artwork:finished-projects`,
      )}&page=${page}`;
      const res = await fetchJsonWithTimeout<BlenderSearchResponse>(searchUrl, {
        timeoutMs: Math.min(7_500, PROVIDER_TIMEOUT_MS),
        signal,
      });
      const searchTopics = Array.isArray(res?.topics)
        ? res.topics
        : Array.isArray(res?.topic_list?.topics)
          ? res.topic_list.topics
          : [];
      for (const t of searchTopics) {
        topicEntries.push({ topic: t, fromSearch: true });
      }
    } catch (err) {
      searchError = err;
    }

    if (topicEntries.length < 3 && !signal?.aborted) {
      try {
        const topTopics = await fetchBlenderTopTopics(page - 1, signal);
        const queryTokens = cleanedQ
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, " ")
          .split(/\s+/)
          .filter(
            (t) =>
              t.length >= 3 &&
              !QUERY_NOISE_WORDS.has(t) &&
              t !== "blender" &&
              t !== "digital" &&
              t !== "art" &&
              t !== "render" &&
              t !== "renders",
          );
        const existingIds = new Set(
          topicEntries
            .map((e) => e.topic.id)
            .filter((id): id is number => typeof id === "number"),
        );
        const filteredTop =
          queryTokens.length > 0
            ? topTopics.filter((t) => {
                const titleLower = String(t.title ?? "").toLowerCase();
                return queryTokens.some((tok) => titleLower.includes(tok));
              })
            : topTopics;
        for (const t of filteredTop) {
          if (typeof t.id === "number" && !existingIds.has(t.id)) {
            existingIds.add(t.id);
            topicEntries.push({ topic: t, fromSearch: false });
          }
        }
      } catch (err) {
        if (topicEntries.length === 0 && searchError) {
          throw searchError;
        }
        if (topicEntries.length === 0) {
          throw err;
        }
      }
    }
  }

  const dedupedTopics: Array<{ topic: BlenderTopicSummary; fromSearch: boolean }> = [];
  const seenIds = new Set<number>();
  for (const entry of topicEntries) {
    const tid = Number(entry.topic.id ?? 0);
    if (!Number.isInteger(tid) || tid <= 0 || seenIds.has(tid)) continue;
    seenIds.add(tid);
    dedupedTopics.push(entry);
    if (dedupedTopics.length >= 10) break;
  }

  const minW = isPortrait ? aspect.minWidth : Math.min(aspect.minWidth, 2560);
  const minH = isPortrait ? aspect.minHeight : Math.min(aspect.minHeight, 1440);

  const resolved = await mapWithConcurrency(dedupedTopics, 4, async (entry, idx) => {
    if (signal?.aborted) return null;
    const { topic, fromSearch } = entry;
    const topicId = Number(topic.id);
    if (stats) stats.totalScanned++;

    const summaryTitle = stripHtml(String(topic.title ?? "")).slice(0, 72);
    if (summaryTitle) {
      if (strictAi && AI_TAG_PATTERNS.test(summaryTitle)) {
        if (stats) stats.aiBlocked++;
        return null;
      }
      if (
        isBannedTitle(summaryTitle, isPortrait, customQ, {
          mediaProfile: "digital",
          allowSketchy: payload.allowSketchy,
          strictAi,
        })
      ) {
        if (stats) stats.nonWallpaper++;
        return null;
      }
    }

    const detail = await fetchBlenderTopicDetail(topicId, signal);
    if (!detail) return null;

    // On search.json results, strictly require Finished Projects (category_id === 18)
    if (fromSearch && detail.category_id !== 18) {
      if (stats) stats.nonWallpaper++;
      return null;
    }

    const firstPost = detail.post_stream?.posts?.[0];
    if (!firstPost?.cooked) return null;

    const title =
      stripHtml(String(detail.title ?? topic.title ?? "")).slice(0, 72) ||
      `Blender Render #${topicId}`;
    const detailTags = extractBlenderTagStrings(detail.tags);
    const topicTags =
      detailTags.length > 0 ? detailTags : extractBlenderTagStrings(topic.tags);

    if (
      strictAi &&
      (AI_TAG_PATTERNS.test(title) || topicTags.some((t) => AI_TAG_PATTERNS.test(t)))
    ) {
      if (stats) stats.aiBlocked++;
      return null;
    }
    if (
      isBannedTitle(title, isPortrait, customQ, {
        mediaProfile: "digital",
        allowSketchy: payload.allowSketchy,
        strictAi,
      })
    ) {
      if (stats) stats.nonWallpaper++;
      return null;
    }

    const images = extractBlenderLightboxImages(firstPost.cooked);
    // Consider only the first 3 non-square-thumbnail, non-breakdown images in post 1
    // and select the hero render (preferring detail.image_url if valid, else first matching bounds)
    const heroCandidates = images
      .filter((img) => Math.abs(img.width / Math.max(1, img.height) - 1) > 0.06)
      .slice(0, 3);

    const meetsBounds = (img: BlenderLightboxImage): boolean => {
      if (img.width < minW || img.height < minH) return false;
      const ratio = img.width / Math.max(1, img.height);
      if (ratio < aspect.minRatio || ratio > aspect.maxRatio) return false;
      if (img.fileSize && img.fileSize > Math.min(28_000_000, MAX_IMAGE_BYTES)) return false;
      return true;
    };

    const topicThumb = normalizeBlenderUrl(detail.image_url ?? topic.image_url);
    const topicThumbIsBreakdown =
      topicThumb.length > 0 && isBlenderBreakdownLabel(extractBlenderFilename(topicThumb));
    const topicThumbStem = topicThumb ? extractBlenderUploadStem(topicThumb) : "";

    let bestImg: BlenderLightboxImage | null = null;
    if (topicThumb && !topicThumbIsBreakdown) {
      const matchedHero = heroCandidates.find(
        (img) =>
          meetsBounds(img) &&
          (img.url === topicThumb ||
            img.thumbUrl === topicThumb ||
            (topicThumbStem.length >= 6 &&
              (extractBlenderUploadStem(img.url) === topicThumbStem ||
                extractBlenderUploadStem(img.thumbUrl) === topicThumbStem))),
      );
      if (matchedHero) {
        bestImg = matchedHero;
      }
    }
    if (!bestImg) {
      bestImg = heroCandidates.find(meetsBounds) ?? null;
    }

    if (!bestImg) {
      if (stats) stats.lowResOrDensity++;
      return null;
    }

    const thumbUrl =
      bestImg.thumbUrl !== bestImg.url
        ? bestImg.thumbUrl
        : topicThumb && !topicThumbIsBreakdown && isAllowedProxyUrl(topicThumb).ok
          ? topicThumb
          : bestImg.url;

    const username = String(firstPost.username ?? "").trim();
    const displayName = stripHtml(String(firstPost.name ?? "")).trim();
    const attribution = displayName || username || "Blender Artists";
    const slug = String(detail.slug ?? topic.slug ?? "topic").trim() || "topic";
    const era = parseCreatedEra(firstPost.created_at ?? topic.created_at);
    const ext = fileExtFromUrl(bestImg.url, ".jpg");

    const likes = Math.max(0, Number(detail.like_count ?? topic.like_count ?? 0));
    const likeBoost = Math.min(6.0, Math.log1p(likes) * 1.2);
    const resBonus = bestImg.width >= 3840 ? 4.5 : bestImg.width >= 2560 ? 2.5 : 1.0;
    const pre = Math.max(70.0, Math.min(94.0, 81.0 + resBonus + likeBoost - idx * 0.7));

    const candidate: DiscoveryCandidate = {
      uid: `ba-${topicId}`,
      title,
      filename: `blenderartists-${topicId}${ext}`,
      url: bestImg.url,
      thumbUrl,
      provider: "blenderartists",
      resolutionHint: `${bestImg.width}x${bestImg.height}`,
      width: bestImg.width,
      height: bestImg.height,
      fileSize: bestImg.fileSize,
      preScore: Math.round(pre * 10) / 10,
      license: "Artist Portfolio (Blender Artists)",
      attribution,
      authorUrl: username
        ? `https://blenderartists.org/u/${encodeURIComponent(username)}`
        : undefined,
      sourceUrl: `https://blenderartists.org/t/${encodeURIComponent(slug)}/${topicId}`,
      provenance: {
        uploader: username || undefined,
        createdYear: era.createdYear,
        isPreAiEra: era.isPreAiEra,
        isHumanJuried: true,
        tags: topicTags.length > 0 ? topicTags.slice(0, 6) : undefined,
        fileSizeBytes: bestImg.fileSize,
        providerCategory: "general",
        detectedProfile: "digital",
      },
    };
    return candidate;
  });

  const out = resolved.filter((c): c is DiscoveryCandidate => c !== null);
  out.sort((a, b) => b.preScore - a.preScore);
  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 10: Pixabay High-Res Photography & 3D Illustrations (Optional Keyed, Direct-CORS)
// ---------------------------------------------------------------------------

interface PixabayHit {
  id?: number | string;
  pageURL?: string;
  tags?: string;
  imageURL?: string;
  fullHDURL?: string;
  largeImageURL?: string;
  webformatURL?: string;
  previewURL?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageSize?: number;
  likes?: number;
  user?: string;
}

interface PixabaySearchResponse {
  hits?: PixabayHit[];
}

function resolveOptionalProviderQuery(
  payload: DiscoverQueryPayload,
  resolvedProfile: MediaProfile,
): string {
  const customQ = (payload.query ?? "").trim();
  if (customQ) return customQ;
  const optQ = (payload.optionalQuery ?? "").trim();
  if (optQ) return optQ;
  if (payload.tone === "oled") {
    return "dark black minimal";
  }
  if (resolvedProfile === "digital") {
    return "abstract 3d geometric";
  }
  return "landscape photography nature";
}

export async function collectPixabayCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.PIXABAY_API_KEY ?? "").trim();
  if (!key) {
    return [];
  }

  if (isPixabayInCooldown()) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const query = resolveOptionalProviderQuery(payload, resolvedProfile);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";
  const wantsOled =
    payload.tone === "oled" ||
    /\b(?:oled|amoled|true\s+black|pure\s+black)\b/i.test(query);

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();

  const runPixabayPass = async (editorsChoice: boolean): Promise<void> => {
    const params = new URLSearchParams({
      key,
      q: query,
      image_type: resolvedProfile === "digital" ? "illustration" : "photo",
      orientation: isPortrait ? "vertical" : "horizontal",
      min_width: String(aspect.minWidth),
      min_height: String(aspect.minHeight),
      safesearch: "true",
      per_page: "24",
      page: String(page),
    });
    if (editorsChoice) {
      params.set("editors_choice", "true");
    }
    if (wantsOled) {
      params.set("colors", "black");
    }

    const url = `https://pixabay.com/api/?${params.toString()}`;
    const metaRes = await fetchJsonWithMeta<PixabaySearchResponse>(url, {
      timeoutMs: PROVIDER_TIMEOUT_MS,
      signal,
      allowErrorStatus: (status) => status === 429,
    });

    const remHeader = metaRes.headers.get("x-ratelimit-remaining");
    if (remHeader !== null && remHeader.trim() !== "") {
      const rem = Number.parseInt(remHeader, 10);
      if (Number.isFinite(rem) && rem <= PIXABAY_MIN_REMAINING) {
        triggerPixabayCooldown(
          parseRetryAfterMs(
            metaRes.headers.get("x-ratelimit-reset"),
            PIXABAY_DEFAULT_COOLDOWN_MS,
            10 * 60_000,
          ),
        );
      }
    }

    if (metaRes.status === 429) {
      triggerPixabayCooldown(
        parseRetryAfterMs(
          metaRes.headers.get("retry-after"),
          PIXABAY_DEFAULT_COOLDOWN_MS,
          10 * 60_000,
        ),
      );
      return;
    }

    const hits = metaRes.data?.hits ?? [];
    for (let idx = 0; idx < hits.length; idx++) {
      const hit = hits[idx];
      const id = String(hit.id ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (stats) stats.totalScanned++;

      const w = Number(hit.imageWidth ?? 0);
      const h = Number(hit.imageHeight ?? 0);
      if (w < aspect.minWidth || h < aspect.minHeight) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }
      const ratio = w / Math.max(1, h);
      if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
        if (stats) stats.lowResOrDensity++;
        continue;
      }

      const tagsStr = String(hit.tags ?? "").trim();
      const tagList = tagsStr
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      if (
        strictAi &&
        (AI_TAG_PATTERNS.test(tagsStr) || tagList.some((t) => AI_TAG_PATTERNS.test(t)))
      ) {
        if (stats) stats.aiBlocked++;
        continue;
      }
      if (
        tagsStr &&
        isBannedTitle(tagsStr, isPortrait, query, {
          mediaProfile: resolvedProfile,
          allowSketchy: payload.allowSketchy,
          strictAi,
        })
      ) {
        if (stats) stats.nonWallpaper++;
        continue;
      }

      const rawCandidates = [
        String(hit.imageURL ?? "").trim(),
        String(hit.fullHDURL ?? "").trim(),
        String(hit.largeImageURL ?? "").trim(),
      ];
      const imgUrl = rawCandidates.find((u) => Boolean(u) && isAllowedProxyUrl(u).ok) ?? "";
      if (!imgUrl) continue;

      const rawThumb =
        String(hit.webformatURL ?? "").trim() ||
        String(hit.largeImageURL ?? "").trim() ||
        imgUrl;
      const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

      const cleanTitle =
        tagList.length > 0
          ? buildWallhavenTagTitle(tagList, `Pixabay #${id}`)
          : `Pixabay #${id}`;
      const ext = fileExtFromUrl(imgUrl, ".jpg");
      const likes = Math.max(0, Number(hit.likes ?? 0));
      const likesBoost = Math.min(5.0, Math.log1p(likes) * 0.9);
      const resBonus = w >= 5120 ? 4.5 : w >= 3840 ? 3.0 : w >= 2560 ? 1.5 : 0.0;
      const ecBonus = editorsChoice ? 2.5 : 0.0;
      const pre = Math.max(66.0, Math.min(92.0, 81.0 + resBonus + likesBoost + ecBonus - idx * 0.8));

      const user = String(hit.user ?? "").trim();
      out.push({
        uid: `pxb-${id}`,
        title: cleanTitle,
        filename: `pixabay-${sanitizeSlug(id, 32)}${ext}`,
        url: imgUrl,
        thumbUrl,
        provider: "pixabay",
        resolutionHint: `${w}x${h}`,
        width: w,
        height: h,
        fileSize: Number(hit.imageSize) || undefined,
        preScore: Math.round(pre * 10) / 10,
        license: "Pixabay Content License",
        licenseUrl: "https://pixabay.com/service/license-summary/",
        attribution: user || undefined,
        sourceUrl: normalizeHttpUrlToHttps(hit.pageURL) || "https://pixabay.com",
        provenance: {
          uploader: user || undefined,
          tagsVerified: tagList.length > 0,
          tags: tagList.slice(0, 6),
          fileSizeBytes: Number(hit.imageSize) || undefined,
          providerCategory: "general",
          detectedProfile: resolvedProfile,
        },
      });
      if (out.length >= maxItems) break;
    }
  };

  await runPixabayPass(true);
  if (out.length < 4 && !signal?.aborted && !isPixabayInCooldown()) {
    await runPixabayPass(false);
  }

  out.sort((a, b) => b.preScore - a.preScore);
  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 11: Flickr CC-Licensed 4K/6K DSLR Photography (Optional Keyed, Direct-CORS)
// ---------------------------------------------------------------------------

interface FlickrPhoto {
  id?: string;
  owner?: string;
  ownername?: string;
  title?: string;
  license?: string | number;
  tags?: string;
  datetaken?: string;
  url_o?: string;
  width_o?: number | string;
  height_o?: number | string;
  o_width?: number | string;
  o_height?: number | string;
  url_k?: string;
  width_k?: number | string;
  height_k?: number | string;
  url_h?: string;
}

interface FlickrSearchResponse {
  stat?: string;
  code?: number;
  message?: string;
  photos?: {
    photo?: FlickrPhoto[];
  };
}

const FLICKR_LICENSE_MAP: Readonly<Record<string, { label: string; url: string }>> = {
  "4": {
    label: "CC BY 2.0",
    url: "https://creativecommons.org/licenses/by/2.0/",
  },
  "5": {
    label: "CC BY-SA 2.0",
    url: "https://creativecommons.org/licenses/by-sa/2.0/",
  },
  "6": {
    label: "CC BY-ND 2.0",
    url: "https://creativecommons.org/licenses/by-nd/2.0/",
  },
  "7": {
    label: "No Known Copyright",
    url: "https://www.flickr.com/commons/usage/",
  },
  "9": {
    label: "CC0 1.0",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
  },
  "10": {
    label: "Public Domain Mark",
    url: "https://creativecommons.org/publicdomain/mark/1.0/",
  },
};

export async function collectFlickrCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.FLICKR_API_KEY ?? "").trim();
  if (!key) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const query = resolveOptionalProviderQuery(payload, resolvedProfile);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";

  const params = new URLSearchParams({
    method: "flickr.photos.search",
    api_key: key,
    text: query,
    license: "4,5,6,7,9,10",
    sort: "interestingness-desc",
    safe_search: "1",
    content_type: resolvedProfile === "digital" ? "4" : "1",
    media: "photos",
    extras: "url_o,url_k,url_h,o_dims,owner_name,license,tags,date_taken",
    per_page: "24",
    page: String(page),
    format: "json",
    nojsoncallback: "1",
  });

  const url = `https://www.flickr.com/services/rest/?${params.toString()}`;
  const res = await fetchJsonWithTimeout<FlickrSearchResponse>(url, {
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
  });

  if (res?.stat === "fail") {
    throw new Error(`Flickr API error: ${res.message || res.code || "request failed"}`);
  }

  const photos = res?.photos?.photo ?? [];
  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < photos.length; idx++) {
    const p = photos[idx];
    const id = String(p.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (stats) stats.totalScanned++;

    const urlO = String(p.url_o ?? "").trim();
    const wO = Number(p.width_o ?? p.o_width ?? 0);
    const hO = Number(p.height_o ?? p.o_height ?? 0);
    const urlK = String(p.url_k ?? "").trim();
    const wK = Number(p.width_k ?? 0);
    const hK = Number(p.height_k ?? 0);

    let imgUrl = "";
    let w = 0;
    let h = 0;
    if (urlO && wO >= aspect.minWidth && hO >= aspect.minHeight && isAllowedProxyUrl(urlO).ok) {
      imgUrl = urlO;
      w = wO;
      h = hO;
    } else if (
      urlK &&
      wK >= aspect.minWidth &&
      hK >= aspect.minHeight &&
      isAllowedProxyUrl(urlK).ok
    ) {
      imgUrl = urlK;
      w = wK;
      h = hK;
    }

    if (!imgUrl || w < aspect.minWidth || h < aspect.minHeight) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const rawTitle = stripHtml(String(p.title ?? "")).slice(0, 72);
    const title = rawTitle || `Flickr #${id}`;
    const tagsStr = String(p.tags ?? "").trim();
    const tagList = tagsStr ? tagsStr.split(/\s+/).filter(Boolean) : [];

    if (
      strictAi &&
      (AI_TAG_PATTERNS.test(title) ||
        AI_TAG_PATTERNS.test(tagsStr) ||
        tagList.some((t) => AI_TAG_PATTERNS.test(t)))
    ) {
      if (stats) stats.aiBlocked++;
      continue;
    }
    if (
      isBannedTitle(title, isPortrait, query, {
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      }) ||
      (tagsStr.length > 0 &&
        isBannedTitle(tagsStr, isPortrait, query, {
          mediaProfile: resolvedProfile,
          allowSketchy: payload.allowSketchy,
          strictAi,
        }))
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    const rawThumb = String(p.url_h ?? "").trim() || urlK || imgUrl;
    const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

    const owner = String(p.owner ?? "").trim();
    const ownerName = String(p.ownername ?? "").trim();
    const licenseInfo = FLICKR_LICENSE_MAP[String(p.license ?? "").trim()];
    const era = parseCreatedEra(p.datetaken);
    const isPreAiEra = era.createdYear !== undefined ? era.createdYear <= 2021 : undefined;
    const ext = fileExtFromUrl(imgUrl, ".jpg");

    const resBonus = w >= 5120 ? 4.5 : w >= 3840 ? 3.0 : w >= 2560 ? 1.5 : 0.0;
    const preAiBonus = isPreAiEra ? 2.0 : 0.0;
    const pre = Math.max(68.0, Math.min(93.0, 84.0 + resBonus + preAiBonus - idx * 0.9));

    out.push({
      uid: `flk-${id}`,
      title,
      filename: `flickr-${sanitizeSlug(id, 32)}${ext}`,
      url: imgUrl,
      thumbUrl,
      provider: "flickr",
      resolutionHint: `${w}x${h}`,
      width: w,
      height: h,
      preScore: Math.round(pre * 10) / 10,
      license: licenseInfo?.label ?? "Flickr Creative Commons",
      licenseUrl: licenseInfo?.url,
      attribution: ownerName || undefined,
      authorUrl: owner
        ? `https://www.flickr.com/photos/${encodeURIComponent(owner)}/`
        : undefined,
      sourceUrl: owner
        ? `https://www.flickr.com/photos/${encodeURIComponent(owner)}/${encodeURIComponent(id)}`
        : `https://www.flickr.com/photo.gne?id=${encodeURIComponent(id)}`,
      provenance: {
        createdYear: era.createdYear,
        isPreAiEra,
        tagsVerified: tagList.length > 0,
        tags: tagList.slice(0, 8),
        providerCategory: "general",
        detectedProfile: resolvedProfile,
      },
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Provider 6 & 7: Optional Keyed High-Craft APIs (Pexels & Unsplash)
// ---------------------------------------------------------------------------

interface PexelsSearchResponse {
  photos?: Array<{
    id?: number | string;
    width?: number;
    height?: number;
    alt?: string;
    photographer?: string;
    photographer_url?: string;
    url?: string;
    src?: { original?: string; large?: string; medium?: string };
  }>;
}

export async function collectPexelsCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.PEXELS_API_KEY ?? "").trim();
  if (!key) {
    return [];
  }

  if (isPexelsInCooldown()) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const page = normalizePage(payload.page);
  const resolvedProfile = resolveMediaProfile(payload);
  const query = resolveOptionalProviderQuery(payload, resolvedProfile);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";
  const explicitColorHex = normalizeHex6(payload.colorHex);

  const params = new URLSearchParams({
    query,
    orientation: aspect.orientation,
    size: "large",
    per_page: "16",
    page: String(page),
  });
  if (explicitColorHex) {
    params.set("color", `#${explicitColorHex}`);
  } else if (payload.tone === "oled") {
    params.set("color", "black");
  }
  const url = `https://api.pexels.com/v1/search?${params.toString()}`;
  const metaRes = await fetchJsonWithMeta<PexelsSearchResponse>(url, {
    headers: { Authorization: key },
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
    allowErrorStatus: (status) => status === 429,
  });

  const remainingHeader = metaRes.headers.get("x-ratelimit-remaining");
  if (remainingHeader !== null && remainingHeader.trim() !== "") {
    const remaining = Number.parseInt(remainingHeader, 10);
    if (Number.isFinite(remaining) && remaining <= PEXELS_MIN_REMAINING) {
      triggerPexelsCooldown(computePexelsResetCooldownMs(metaRes.headers));
    }
  }

  if (metaRes.status === 429) {
    triggerPexelsCooldown(computePexelsResetCooldownMs(metaRes.headers));
    return [];
  }

  const res = metaRes.data;

  const out: DiscoveryCandidate[] = [];
  const photos = res?.photos ?? [];
  for (let idx = 0; idx < photos.length; idx++) {
    const p = photos[idx];
    if (stats) stats.totalScanned++;
    const w = Number(p.width ?? 0);
    const h = Number(p.height ?? 0);
    if (w < aspect.minWidth || h < aspect.minHeight) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }
    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const orig = String(p.src?.original ?? "").trim();
    if (!orig || !isAllowedProxyUrl(orig).ok) continue;

    const pid = String(p.id ?? "px");
    const alt = String(p.alt ?? "").trim();
    if (strictAi && alt && AI_TAG_PATTERNS.test(alt)) {
      if (stats) stats.aiBlocked++;
      continue;
    }
    if (
      alt &&
      isBannedTitle(alt, isPortrait, query, {
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      })
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    const rawThumb = String(p.src?.large || p.src?.medium || orig);
    const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : orig;
    const resBonus = w >= 5120 ? 4.5 : w >= 3840 ? 3.0 : w >= 2560 ? 1.5 : 0.0;
    const pre = Math.max(66.0, Math.min(92.0, 84.0 + resBonus - idx * 1.1));
    const authorUrl = normalizeHttpUrlToHttps(p.photographer_url);
    const sourceUrl = normalizeHttpUrlToHttps(p.url) || "https://www.pexels.com";

    out.push({
      uid: `pexels-${pid}`,
      title: `Pexels: ${(alt || pid).slice(0, 48)}`,
      filename: `pexels-${pid}.jpg`,
      url: orig,
      thumbUrl,
      provider: "pexels",
      resolutionHint: `${w}x${h}`,
      width: w,
      height: h,
      preScore: Math.round(pre * 10) / 10,
      license: "Pexels License",
      attribution: String(p.photographer ?? "").trim() || undefined,
      authorUrl,
      sourceUrl,
      provenance: {
        providerCategory: "general",
        detectedProfile: resolvedProfile,
      },
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

interface UnsplashSearchResponse {
  results?: Array<{
    id?: string;
    width?: number;
    height?: number;
    alt_description?: string;
    urls?: { raw?: string; regular?: string; small?: string };
    links?: { html?: string; download_location?: string };
    user?: {
      name?: string;
      username?: string;
      links?: { html?: string };
    };
  }>;
}

export async function collectUnsplashCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
  stats?: DiscoverFilteredStats,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  const customQ = (payload.query ?? "").trim();
  const query = customQ || (payload.optionalQuery ?? "").trim();
  if (!key || !query) {
    return [];
  }

  const page = normalizePage(payload.page);
  const effectiveIntent = resolveDiscoverIntent(payload);
  // Hard policy: NEVER invoke Unsplash on curated feeds or page > 1 (0 calls)
  if (effectiveIntent === "curated" || page > 1) {
    return [];
  }

  // Hourly sliding counter (cap 40/hr) + fail-open cooldown when X-Ratelimit-Remaining <= 5
  if (!canInvokeUnsplash()) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio, payload.minResolution);
  const resolvedProfile = resolveMediaProfile(payload);
  const strictAi = payload.strictAiFilter !== false;
  const isPortrait = aspect.orientation === "portrait";
  const explicitColorHex = normalizeHex6(payload.colorHex);

  const params = new URLSearchParams({
    query,
    orientation: aspect.orientation,
    content_filter: "high",
    per_page: "16",
    page: String(page),
  });
  if (explicitColorHex) {
    const colorName = snapToUnsplashColorName(explicitColorHex);
    if (colorName) {
      params.set("color", colorName);
    }
  } else if (
    payload.tone === "oled" ||
    /\b(?:oled|amoled|true\s+black|pure\s+black)\b/i.test(query)
  ) {
    params.set("color", "black");
  }
  const url = `https://api.unsplash.com/search/photos?${params.toString()}`;
  recordUnsplashRequest();
  const metaRes = await fetchJsonWithMeta<UnsplashSearchResponse>(url, {
    headers: {
      Authorization: `Client-ID ${key}`,
      "Accept-Version": "v1",
    },
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
    allowErrorStatus: (status) => status === 403 || status === 429,
  });

  const remainingHeader = metaRes.headers.get("x-ratelimit-remaining");
  if (remainingHeader !== null && remainingHeader.trim() !== "") {
    const remaining = Number.parseInt(remainingHeader, 10);
    if (Number.isFinite(remaining) && remaining <= UNSPLASH_MIN_REMAINING) {
      triggerUnsplashCooldown();
    }
  }

  if (metaRes.status === 403 || metaRes.status === 429) {
    triggerUnsplashCooldown();
    return [];
  }

  const res = metaRes.data;

  const out: DiscoveryCandidate[] = [];
  const results = res?.results ?? [];
  for (let idx = 0; idx < results.length; idx++) {
    const u = results[idx];
    if (stats) stats.totalScanned++;
    const w = Number(u.width ?? 0);
    const h = Number(u.height ?? 0);
    if (w < aspect.minWidth || h < aspect.minHeight) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }
    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) {
      if (stats) stats.lowResOrDensity++;
      continue;
    }

    const rawUrl = String(u.urls?.raw ?? "").trim();
    if (!rawUrl) continue;

    const sep = rawUrl.includes("?") ? "&" : "?";
    const dimParam = isPortrait
      ? `h=${aspect.minHeight}`
      : `w=${aspect.unsplashTargetWidth}`;
    const sizedUrl = `${rawUrl}${sep}${dimParam}&q=92&fm=jpg`;
    if (!isAllowedProxyUrl(sizedUrl).ok) continue;

    const id = String(u.id ?? "un");
    const alt = String(u.alt_description ?? "").trim();
    if (strictAi && alt && AI_TAG_PATTERNS.test(alt)) {
      if (stats) stats.aiBlocked++;
      continue;
    }
    if (
      alt &&
      isBannedTitle(alt, isPortrait, query, {
        mediaProfile: resolvedProfile,
        allowSketchy: payload.allowSketchy,
        strictAi,
      })
    ) {
      if (stats) stats.nonWallpaper++;
      continue;
    }

    let deliveredW = w;
    let deliveredH = h;
    if (isPortrait) {
      const capH = aspect.minHeight;
      if (h > capH) {
        deliveredH = capH;
        deliveredW = Math.round((w * capH) / h);
      }
    } else {
      const capW = aspect.unsplashTargetWidth;
      if (w > capW) {
        deliveredW = capW;
        deliveredH = Math.round((h * capW) / w);
      }
    }

    const rawThumb = String(u.urls?.small || u.urls?.regular || sizedUrl);
    const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : sizedUrl;
    const resBonus =
      deliveredW >= 5120 ? 4.5 : deliveredW >= 3840 ? 3.0 : deliveredW >= 2560 ? 1.5 : 0.0;
    const pre = Math.max(67.0, Math.min(93.0, 85.0 + resBonus - idx * 1.1));

    const rawAuthorUrl =
      String(u.user?.links?.html ?? "").trim() ||
      (u.user?.username && String(u.user.username).trim()
        ? `https://unsplash.com/@${encodeURIComponent(String(u.user.username).trim().replace(/^@+/, ""))}`
        : "");
    const authorUrl = appendUnsplashUtm(rawAuthorUrl);
    const rawPhotoUrl =
      String(u.links?.html ?? "").trim() ||
      (u.id && String(u.id).trim()
        ? `https://unsplash.com/photos/${encodeURIComponent(String(u.id).trim())}`
        : "");
    const sourceUrl = appendUnsplashUtm(rawPhotoUrl);

    out.push({
      uid: `unsplash-${id}`,
      title: formatEditorialTitle(alt, "Unsplash Photography"),
      filename: `unsplash-${id}.jpg`,
      url: sizedUrl,
      thumbUrl,
      provider: "unsplash",
      resolutionHint: `${deliveredW}x${deliveredH}`,
      width: deliveredW,
      height: deliveredH,
      preScore: Math.round(pre * 10) / 10,
      license: "Unsplash License",
      attribution: String(u.user?.name ?? "").trim() || undefined,
      authorUrl,
      sourceUrl,
      downloadLocation: String(u.links?.download_location ?? "").trim() || undefined,
      provenance: {
        providerCategory: "general",
        detectedProfile: resolvedProfile,
      },
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Score-Aware Round-Robin Interleaver & Cached Multi-Provider Orchestrator
// ---------------------------------------------------------------------------

export function interleaveRoundRobin(
  buckets: DiscoveryCandidate[][],
  opts: {
    limit: number;
    excludeUids?: Set<string>;
    maxScoreLag?: number;
    maxStarveRounds?: number;
  },
): DiscoveryCandidate[] {
  const limit = Math.max(0, opts.limit);
  if (limit === 0 || buckets.length === 0) {
    return [];
  }

  const excludeUids = opts.excludeUids ?? new Set<string>();
  const maxScoreLag = opts.maxScoreLag ?? 16;
  const maxStarveRounds = opts.maxStarveRounds ?? 2;
  const minStarveScore = 60;
  const out: DiscoveryCandidate[] = [];
  const seenUids = new Set<string>();
  const seenUrls = new Set<string>();
  const cursors = buckets.map(() => 0);
  const roundsSkipped = buckets.map(() => 0);

  const peekValid = (bIdx: number): DiscoveryCandidate | null => {
    const bucket = buckets[bIdx];
    while (cursors[bIdx] < bucket.length) {
      const cand = bucket[cursors[bIdx]];
      if (
        cand &&
        !seenUids.has(cand.uid) &&
        !seenUrls.has(cand.url) &&
        !excludeUids.has(cand.uid)
      ) {
        return cand;
      }
      cursors[bIdx]++;
    }
    return null;
  };

  while (out.length < limit) {
    let topNextScore = Number.NEGATIVE_INFINITY;
    for (let bIdx = 0; bIdx < buckets.length; bIdx++) {
      const cand = peekValid(bIdx);
      if (cand && cand.preScore > topNextScore) {
        topNextScore = cand.preScore;
      }
    }
    if (topNextScore === Number.NEGATIVE_INFINITY) {
      break;
    }

    let emittedAny = false;
    for (let bIdx = 0; bIdx < buckets.length && out.length < limit; bIdx++) {
      const cand = peekValid(bIdx);
      if (!cand) continue;
      const withinLag = topNextScore - cand.preScore <= maxScoreLag;
      const starvedValid =
        roundsSkipped[bIdx] >= maxStarveRounds && cand.preScore >= minStarveScore;
      if (!withinLag && !starvedValid) {
        roundsSkipped[bIdx]++;
        continue;
      }
      cursors[bIdx]++;
      roundsSkipped[bIdx] = 0;
      seenUids.add(cand.uid);
      seenUrls.add(cand.url);
      out.push(cand);
      emittedAny = true;
    }

    if (!emittedAny) {
      break;
    }
  }

  return out;
}

interface CacheEntry {
  expiresAt: number;
  fetchedLimit: number;
  buckets: DiscoveryCandidate[][];
  enabledProviders: ProviderId[];
  resolvedMediaProfile: MediaProfile;
  warnings: string[];
  filteredStats: DiscoverFilteredStats;
}

interface InFlightDiscoveryResult {
  buckets: DiscoveryCandidate[][];
  enabledProviders: ProviderId[];
  resolvedMediaProfile: MediaProfile;
  warnings: string[];
  filteredStats: DiscoverFilteredStats;
}

interface InFlightDiscoveryEntry {
  fetchedLimit: number;
  promise: Promise<InFlightDiscoveryResult>;
}

const discoveryCache = new Map<string, CacheEntry>();
const inFlightDiscovery = new Map<string, InFlightDiscoveryEntry>();
let cacheGeneration = 0;

function buildCacheKey(
  payload: DiscoverQueryPayload,
  resolvedMediaProfile: MediaProfile,
  effectiveIntent: DiscoverIntent,
  keyFlags: {
    wallhavenKey: boolean;
    pexels: boolean;
    unsplash: boolean;
    pixabay: boolean;
    flickr: boolean;
  },
): string {
  const normalized = {
    intent: effectiveIntent,
    palette: (payload.palette ?? []).map((c) => c.trim().toLowerCase()),
    polarity: payload.polarity ?? null,
    tone: payload.tone ?? null,
    mediaProfile: payload.mediaProfile ?? "auto",
    resolvedMediaProfile,
    allowSketchy: Boolean(payload.allowSketchy),
    likeWallhavenId: normalizeLikeWallhavenId(payload.likeWallhavenId) ?? null,
    colorHex: normalizeHex6(payload.colorHex) ?? null,
    lumaRange: payload.lumaRange ?? null,
    sources: payload.sources ? [...payload.sources].sort() : null,
    query: (payload.query ?? "").trim().toLowerCase(),
    wallhavenQueries: payload.wallhavenQueries ?? null,
    wikimediaCategories: payload.wikimediaCategories ?? null,
    nasaQuery: (payload.nasaQuery ?? "").trim().toLowerCase(),
    optionalQuery: (payload.optionalQuery ?? "").trim().toLowerCase(),
    aspectRatio: payload.aspectRatio ?? "16:9",
    minResolution: payload.minResolution ?? "4k",
    page: normalizePage(payload.page),
    strictAiFilter: payload.strictAiFilter !== false,
    keyFlags,
  };
  return JSON.stringify(normalized);
}

function getCachedEntry(key: string): CacheEntry | null {
  const entry = discoveryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    discoveryCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedEntry(key: string, entry: CacheEntry): void {
  if (discoveryCache.has(key)) {
    discoveryCache.delete(key);
  } else if (discoveryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = discoveryCache.keys().next().value;
    if (oldestKey !== undefined) {
      discoveryCache.delete(oldestKey);
    }
  }
  discoveryCache.set(key, entry);
}

export function clearDiscoveryCache(): void {
  cacheGeneration++;
  discoveryCache.clear();
  inFlightDiscovery.clear();
  clearWallhavenMetaCache();
  clearEsaFeedCache();
  clearBlenderArtistsCache();
  clearThumbHashCache();
  resetProviderGovernors();
}

function computeHasMore(
  buckets: DiscoveryCandidate[][],
  returnedCount: number,
  limit: number,
  page: number,
): boolean {
  if (page >= 10) return false;
  const totalAvailable = buckets.reduce((sum, b) => sum + b.length, 0);
  return returnedCount >= Math.min(limit, 8) || totalAvailable > returnedCount;
}

export async function discoverWallpapers(
  payload: DiscoverQueryPayload,
): Promise<DiscoverResponse> {
  const whKey = (process.env.WALLHAVEN_API_KEY ?? "").trim();
  const pexelsKey = (process.env.PEXELS_API_KEY ?? "").trim();
  const unsplashKey = (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  const pixabayKey = (process.env.PIXABAY_API_KEY ?? "").trim();
  const flickrKey = (process.env.FLICKR_API_KEY ?? "").trim();

  const keyedProvidersAvailable = {
    wallhavenKey: Boolean(whKey),
    pexels: Boolean(pexelsKey),
    unsplash: Boolean(unsplashKey),
    pixabay: Boolean(pixabayKey),
    flickr: Boolean(flickrKey),
  };

  const limit = Math.max(1, Math.min(60, Math.floor(payload.limit ?? 18)));
  const page = normalizePage(payload.page);
  const excludeUids = new Set(payload.excludeUids ?? []);
  const resolvedMediaProfile = resolveMediaProfile(payload);
  const effectiveIntent = resolveDiscoverIntent(payload);
  const likeId = normalizeLikeWallhavenId(payload.likeWallhavenId);
  const cacheKey = buildCacheKey(
    payload,
    resolvedMediaProfile,
    effectiveIntent,
    keyedProvidersAvailable,
  );

  const buildResponseFromResult = (res: InFlightDiscoveryResult): DiscoverResponse => {
    const rawInterleaved = interleaveRoundRobin(res.buckets, {
      limit: Math.min(60, limit + 12),
      excludeUids,
    });
    let deduped = deduplicateCandidatesPerceptually(rawInterleaved);
    if (res.resolvedMediaProfile === "anime") {
      const isUnverifiedSourcelessWh = (c: DiscoveryCandidate): boolean =>
        c.provider === "wallhaven" &&
        c.provenance?.tagsVerified !== true &&
        !c.provenance?.sourceDomain &&
        !c.artistSourceUrl;
      const preferred: DiscoveryCandidate[] = [];
      const demoted: DiscoveryCandidate[] = [];
      for (const cand of deduped) {
        if (isUnverifiedSourcelessWh(cand)) {
          demoted.push(cand);
        } else {
          preferred.push(cand);
        }
      }
      deduped = [...preferred, ...demoted];
    }
    const candidates = deduped.slice(0, limit);
    return {
      candidates,
      enabledProviders: [...res.enabledProviders],
      resolvedMediaProfile: res.resolvedMediaProfile,
      keyedProvidersAvailable,
      warnings: [...res.warnings],
      page,
      hasMore: computeHasMore(res.buckets, candidates.length, limit, page),
      filteredStats: { ...res.filteredStats },
    };
  };

  const cached = getCachedEntry(cacheKey);
  if (cached && cached.fetchedLimit >= limit) {
    return buildResponseFromResult(cached);
  }

  // Singleflight in-flight Promise coalescing keyed by cacheKey (only reuse when fetchedLimit >= limit)
  const existingInFlight = inFlightDiscovery.get(cacheKey);
  if (existingInFlight && existingInFlight.fetchedLimit >= limit) {
    const shared = await existingInFlight.promise;
    return buildResponseFromResult(shared);
  }

  const gen = cacheGeneration;
  const pending = (async (): Promise<InFlightDiscoveryResult> => {
    const explicitSources = Boolean(payload.sources && payload.sources.length > 0);
    const defaultProviders: ProviderId[] = likeId
      ? ["wallhaven"]
      : resolvedMediaProfile === "anime"
        ? ["wallhaven", "konachan"]
        : resolvedMediaProfile === "art"
          ? ["cleveland", "wikimedia", "wallhaven"]
          : resolvedMediaProfile === "digital"
            ? ["wallhaven", "blenderartists", "unsplash", "pexels", "pixabay"]
            : [
                "wallhaven",
                "wikimedia",
                "nasa",
                "esa",
                "pexels",
                "unsplash",
                "pixabay",
                "flickr",
              ];

    const requested = new Set<ProviderId>(explicitSources ? payload.sources! : defaultProviders);

    const warnings: string[] = [];
    const tasks: Array<{
      provider: ProviderId;
      stats: DiscoverFilteredStats;
      run: (signal: AbortSignal, stats: DiscoverFilteredStats) => Promise<DiscoveryCandidate[]>;
    }> = [];

    const perProviderCap = Math.min(36, Math.max(12, limit));
    const userQuery = (payload.query ?? "").trim();
    let isSingleProvider = false;
    let singleProviderCap = perProviderCap;

    if (requested.has("wallhaven")) {
      tasks.push({
        provider: "wallhaven",
        stats: createEmptyStats(),
        run: (sig, st) =>
          collectWallhavenCandidates(
            payload,
            whKey || undefined,
            isSingleProvider ? singleProviderCap : perProviderCap,
            sig,
            st,
            { isSingleProvider },
          ),
      });
    }

    if (requested.has("konachan")) {
      tasks.push({
        provider: "konachan",
        stats: createEmptyStats(),
        run: (sig, st) =>
          collectKonachanCandidates(
            payload,
            isSingleProvider ? singleProviderCap : perProviderCap,
            sig,
            st,
          ),
      });
    }

    if (requested.has("cleveland")) {
      tasks.push({
        provider: "cleveland",
        stats: createEmptyStats(),
        run: (sig, st) =>
          collectClevelandCandidates(
            payload,
            isSingleProvider ? singleProviderCap : perProviderCap,
            sig,
            st,
          ),
      });
    }

    if (requested.has("wikimedia")) {
      const isExplicitWikimediaOnly =
        explicitSources && payload.sources!.length === 1 && payload.sources![0] === "wikimedia";
      const shouldRunWikimedia =
        (resolvedMediaProfile !== "anime" && resolvedMediaProfile !== "digital") ||
        isExplicitWikimediaOnly;
      if (shouldRunWikimedia) {
        tasks.push({
          provider: "wikimedia",
          stats: createEmptyStats(),
          run: (sig, st) =>
            collectWikimediaCandidates(
              payload,
              isSingleProvider ? singleProviderCap : perProviderCap,
              sig,
              st,
            ),
        });
      }
    }

    if (requested.has("nasa")) {
      const isExplicitNasaOnly =
        explicitSources && payload.sources!.length === 1 && payload.sources![0] === "nasa";
      const hasNasaFallbackQuery = Boolean((payload.nasaQuery ?? "").trim());
      const shouldRunNasa = isExplicitNasaOnly
        ? Boolean(userQuery || hasNasaFallbackQuery)
        : userQuery
          ? isSpaceQuery(userQuery)
          : hasNasaFallbackQuery;

      if (shouldRunNasa) {
        tasks.push({
          provider: "nasa",
          stats: createEmptyStats(),
          run: (sig, st) => collectNasaCandidates(payload, Math.min(10, perProviderCap), sig, st),
        });
      }
    }

    if (requested.has("esa")) {
      const isExplicitEsaOnly =
        explicitSources && payload.sources!.length === 1 && payload.sources![0] === "esa";
      const hasNasaFallbackQuery = Boolean((payload.nasaQuery ?? "").trim());
      const isCuratedBroadPhotoOrOled =
        effectiveIntent === "curated" &&
        !userQuery &&
        (resolvedMediaProfile === "photo" || payload.tone === "oled");
      const shouldRunEsa =
        isExplicitEsaOnly ||
        (userQuery ? isSpaceQuery(userQuery) : hasNasaFallbackQuery) ||
        isCuratedBroadPhotoOrOled;

      if (shouldRunEsa) {
        tasks.push({
          provider: "esa",
          stats: createEmptyStats(),
          run: (sig, st) =>
            collectEsaCandidates(
              payload,
              isSingleProvider ? singleProviderCap : Math.min(12, perProviderCap),
              sig,
              st,
            ),
        });
      }
    }

    if (requested.has("blenderartists")) {
      tasks.push({
        provider: "blenderartists",
        stats: createEmptyStats(),
        run: (sig, st) =>
          collectBlenderArtistsCandidates(
            payload,
            isSingleProvider ? singleProviderCap : Math.min(12, perProviderCap),
            sig,
            st,
          ),
      });
    }

    const isExplicitSingleSource = explicitSources && requested.size === 1;

    if (requested.has("pexels")) {
      if (pexelsKey) {
        if (!isPexelsInCooldown()) {
          tasks.push({
            provider: "pexels",
            stats: createEmptyStats(),
            run: (sig, st) =>
              collectPexelsCandidates(
                payload,
                pexelsKey,
                isSingleProvider ? singleProviderCap : perProviderCap,
                sig,
                st,
              ),
          });
        }
      } else if (isExplicitSingleSource) {
        warnings.push("Pexels skipped: PEXELS_API_KEY is not configured.");
      }
    }

    if (requested.has("unsplash")) {
      // Hard policy: NEVER invoke Unsplash on curated feeds or page > 1 (0 calls)
      if (effectiveIntent === "curated" || page > 1) {
        // intentionally 0 calls
      } else if (unsplashKey) {
        const hasOptQ = Boolean(userQuery || (payload.optionalQuery ?? "").trim());
        if (hasOptQ && canInvokeUnsplash()) {
          tasks.push({
            provider: "unsplash",
            stats: createEmptyStats(),
            run: (sig, st) =>
              collectUnsplashCandidates(payload, unsplashKey, perProviderCap, sig, st),
          });
        }
      } else if (explicitSources) {
        warnings.push("Unsplash skipped: UNSPLASH_ACCESS_KEY is not configured.");
      }
    }

    if (requested.has("pixabay")) {
      if (pixabayKey) {
        if (!isPixabayInCooldown()) {
          tasks.push({
            provider: "pixabay",
            stats: createEmptyStats(),
            run: (sig, st) =>
              collectPixabayCandidates(
                payload,
                pixabayKey,
                isSingleProvider ? singleProviderCap : perProviderCap,
                sig,
                st,
              ),
          });
        }
      } else if (isExplicitSingleSource) {
        warnings.push("Pixabay skipped: PIXABAY_API_KEY is not configured.");
      }
    }

    if (requested.has("flickr")) {
      if (flickrKey) {
        tasks.push({
          provider: "flickr",
          stats: createEmptyStats(),
          run: (sig, st) =>
            collectFlickrCandidates(
              payload,
              flickrKey,
              isSingleProvider ? singleProviderCap : perProviderCap,
              sig,
              st,
            ),
        });
      } else if (isExplicitSingleSource) {
        warnings.push("Flickr skipped: FLICKR_API_KEY is not configured.");
      }
    }

    const enabledProviders = tasks.map((t) => t.provider);
    isSingleProvider = enabledProviders.length === 1;
    singleProviderCap = isSingleProvider
      ? Math.min(60, Math.max(perProviderCap, limit))
      : perProviderCap;

    const settled = await Promise.allSettled(
      tasks.map(async (task) => {
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new Error(`${task.provider} timed out after ${PROVIDER_TIMEOUT_MS}ms`)),
          PROVIDER_TIMEOUT_MS,
        );
        try {
          return await task.run(controller.signal, task.stats);
        } finally {
          clearTimeout(timer);
        }
      }),
    );

    const buckets: DiscoveryCandidate[][] = [];
    const filteredStats = createEmptyStats();
    let hasTransientError = false;

    for (let i = 0; i < settled.length; i++) {
      const res = settled[i];
      const task = tasks[i];
      filteredStats.aiBlocked += task.stats.aiBlocked;
      filteredStats.lowResOrDensity += task.stats.lowResOrDensity;
      filteredStats.nonWallpaper += task.stats.nonWallpaper;
      filteredStats.totalScanned += task.stats.totalScanned;

      if (res.status === "fulfilled") {
        if (res.value.length > 0) {
          buckets.push(res.value);
        }
      } else {
        hasTransientError = true;
        const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
        warnings.push(`${task.provider} unavailable: ${msg}`);
      }
    }

    let effectiveResolvedProfile: MediaProfile = resolvedMediaProfile;
    const isAutoProfileMode = !payload.mediaProfile || payload.mediaProfile === "auto";

    // Dynamic Auto-Anime self-correction: if an unlisted/brand-new anime title fell back to
    // "photo" in Auto mode, and Wallhaven's categories=110 fallback returned predominantly anime
    // hits, flip the resolved profile to "anime", drop noisy stock-photo buckets (Wikimedia /
    // Unsplash / Pexels), and pull Konachan so niche anime queries work automatically.
    if (
      isAutoProfileMode &&
      !explicitSources &&
      userQuery.length > 0 &&
      effectiveResolvedProfile === "photo"
    ) {
      const whBucket = buckets.find((b) => b[0]?.provider === "wallhaven");
      if (whBucket && whBucket.length >= 2) {
        const animeHits = whBucket.filter(
          (c) =>
            c.provenance?.providerCategory === "anime" ||
            c.provenance?.detectedProfile === "anime",
        ).length;
        if (animeHits / whBucket.length >= 0.6) {
          effectiveResolvedProfile = "anime";
          for (let bi = buckets.length - 1; bi >= 0; bi--) {
            const prov = buckets[bi][0]?.provider;
            if (
              prov === "wikimedia" ||
              prov === "unsplash" ||
              prov === "pexels" ||
              prov === "pixabay" ||
              prov === "flickr"
            ) {
              buckets.splice(bi, 1);
            }
          }
          if (!buckets.some((b) => b[0]?.provider === "konachan")) {
            const knController = new AbortController();
            const knTimer = setTimeout(() => knController.abort(), 6_000);
            try {
              const knStats = createEmptyStats();
              const knItems = await collectKonachanCandidates(
                { ...payload, mediaProfile: "anime" },
                perProviderCap,
                knController.signal,
                knStats,
              );
              filteredStats.aiBlocked += knStats.aiBlocked;
              filteredStats.lowResOrDensity += knStats.lowResOrDensity;
              filteredStats.nonWallpaper += knStats.nonWallpaper;
              filteredStats.totalScanned += knStats.totalScanned;
              if (knItems.length > 0) {
                buckets.push(knItems);
                if (!enabledProviders.includes("konachan")) {
                  enabledProviders.push("konachan");
                }
              }
            } catch {
              // Non-fatal fallback; Wallhaven anime hits already succeeded
            } finally {
              clearTimeout(knTimer);
            }
          }
        }
      }
    }

    const isTraditionalArtSearch =
      effectiveResolvedProfile === "art" && !ART_DIGITAL_FANTASY_QUERY_RE.test(userQuery);
    const artBucketPriority = (provider?: ProviderId): number => {
      if (provider === "cleveland") return 0;
      if (provider === "wikimedia") return 1;
      if (provider === "wallhaven") return 2;
      return 3;
    };

    // Order non-empty buckets: preserve museum master priority (cleveland + wikimedia) on traditional
    // fine-art searches, and otherwise sort by strongest top hit for score-gated mixing.
    buckets.sort((a, b) => {
      if (isTraditionalArtSearch) {
        const pa = artBucketPriority(a[0]?.provider);
        const pb = artBucketPriority(b[0]?.provider);
        if (pa !== pb) return pa - pb;
      }
      return (b[0]?.preScore ?? 0) - (a[0]?.preScore ?? 0);
    });

    // Server-side crop-invariant perceptual deduplication & visual curation on compact (~15 KB) thumbnails
    // (runs outside Vitest mocks; caches dual dHashes in-process + Edge CDN at 0 FOT cost).
    if (process.env.NODE_ENV !== "test" && !process.env.VITEST && buckets.length > 0) {
      const previewSlice = interleaveRoundRobin(buckets, {
        limit: Math.min(60, limit + 12),
      });
      if (previewSlice.length > 0) {
        const enrichOpts = {
          userAgent: getWallroomUserAgent(),
          tone: payload.tone,
          mediaProfile: effectiveResolvedProfile,
          stats: filteredStats,
        };
        const deduped = await enrichAndDeduplicateCandidates(previewSlice, enrichOpts);
        const keptByUid = new Map<string, DiscoveryCandidate>(
          deduped.map((c) => [c.uid, c]),
        );
        const inspectedUids = new Set(previewSlice.map((c) => c.uid));
        for (let bi = 0; bi < buckets.length; bi++) {
          buckets[bi] = buckets[bi]
            .filter((c) => !inspectedUids.has(c.uid) || keptByUid.has(c.uid))
            .map((c) => keptByUid.get(c.uid) ?? c);
        }
      }
    }

    const result: InFlightDiscoveryResult = {
      buckets,
      enabledProviders,
      resolvedMediaProfile: effectiveResolvedProfile,
      warnings,
      filteredStats,
    };

    // Never freeze transient provider errors (e.g. HTTP 429) in the discovery cache,
    // and never let a smaller-limit fetch downgrade an already-cached higher fetchedLimit.
    const ttlMs = effectiveIntent === "curated" ? CURATED_CACHE_TTL_MS : SEARCH_CACHE_TTL_MS;
    if (buckets.length > 0 && !hasTransientError && gen === cacheGeneration) {
      const existingCached = getCachedEntry(cacheKey);
      if (!existingCached || existingCached.fetchedLimit <= limit) {
        setCachedEntry(cacheKey, {
          expiresAt: Date.now() + ttlMs,
          fetchedLimit: limit,
          ...result,
        });
      }
    }

    return result;
  })();

  const currentInFlight = inFlightDiscovery.get(cacheKey);
  if (!currentInFlight || limit >= currentInFlight.fetchedLimit) {
    inFlightDiscovery.set(cacheKey, { fetchedLimit: limit, promise: pending });
  }
  try {
    const result = await pending;
    return buildResponseFromResult(result);
  } finally {
    if (inFlightDiscovery.get(cacheKey)?.promise === pending) {
      inFlightDiscovery.delete(cacheKey);
    }
  }
}
