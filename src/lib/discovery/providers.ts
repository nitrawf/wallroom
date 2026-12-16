import type {
  AspectRatioId,
  DiscoverQueryPayload,
  DiscoverResponse,
  DiscoveryCandidate,
  ProviderId,
} from "@/lib/types";
import {
  AI_TAG_PATTERNS,
  MAX_IMAGE_BYTES,
  isAllowedProxyUrl,
  isBannedTitle,
  stripHtml,
} from "./filters";

export const WALLROOM_USER_AGENT =
  "Wallroom/1.0 (https://github.com/nitrawf/wallroom; wallpaper-curator)";

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 10_000;
const SUBREQUEST_TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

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

const ASPECT_SPECS: Record<AspectRatioId, AspectSpec> = {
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
    maxRatio: 0.72,
    orientation: "portrait",
    unsplashTargetWidth: 1440,
  },
};

function getAspectSpec(aspectRatio?: AspectRatioId): AspectSpec {
  if (aspectRatio && aspectRatio in ASPECT_SPECS) {
    return ASPECT_SPECS[aspectRatio];
  }
  return ASPECT_SPECS["16:9"];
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

// ---------------------------------------------------------------------------
// Portable Hashing, HTTP & Concurrency Helpers
// ---------------------------------------------------------------------------

function stableShortHash(input: string): string {
  // Dual 32-bit FNV-1a for a compact 16-char deterministic hex key (no node:crypto needed)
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

async function fetchJsonWithTimeout<T>(
  url: string,
  opts: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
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
        "User-Agent": WALLROOM_USER_AGENT,
        Accept: "application/json",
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
      if (Number.isFinite(parsedLen) && parsedLen > MAX_JSON_BYTES) {
        throw new Error(`JSON response exceeded size limit (${parsedLen})`);
      }
    }

    const text = await res.text();
    if (text.length > MAX_JSON_BYTES) {
      throw new Error(`JSON payload exceeded ${MAX_JSON_BYTES} bytes`);
    }
    return JSON.parse(text) as T;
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
// Provider 1: Wallhaven v1 Search & Optional Metadata Verification
// ---------------------------------------------------------------------------

export interface WallhavenMeta {
  isAi: boolean;
  tags: string[];
  source: string;
  uploader: string;
  createdAt: string;
}

export async function fetchWallhavenMeta(
  wid: string,
  wallhavenKey?: string,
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
  const key = (wallhavenKey ?? process.env.WALLHAVEN_API_KEY ?? "").trim();
  const headers: Record<string, string> = {};
  if (key) {
    headers["X-API-Key"] = key;
  }
  try {
    const res = await fetchJsonWithTimeout<{
      data?: {
        tags?: Array<{ name?: string }>;
        source?: string;
        uploader?: { username?: string };
        created_at?: string;
      };
    }>(`https://wallhaven.cc/api/v1/w/${wid}`, {
      headers,
      timeoutMs: SUBREQUEST_TIMEOUT_MS,
    });
    const data = res?.data ?? {};
    const tags = (data.tags ?? [])
      .map((t) => (t && typeof t.name === "string" ? t.name : ""))
      .filter(Boolean);
    const isAi = tags.some((tag) => AI_TAG_PATTERNS.test(tag));
    return {
      isAi,
      tags,
      source: String(data.source ?? "").trim(),
      uploader: String(data.uploader?.username ?? "").trim(),
      createdAt: String(data.created_at ?? ""),
    };
  } catch {
    return empty;
  }
}

const WALLHAVEN_NEGATIVE_TOKENS = ["girl", "woman", "car", "anime", "ai"] as const;

function buildWallhavenQueryString(qText: string): string {
  const trimmed = qText.trim();
  const negs = WALLHAVEN_NEGATIVE_TOKENS.filter((tok) => {
    const re = new RegExp(`\\b${tok}s?\\b`, "i");
    return !re.test(trimmed);
  }).map((tok) => `-${tok}`);
  return [trimmed, ...negs].filter(Boolean).join(" ");
}

interface WallhavenSearchItem {
  id?: string;
  path?: string;
  url?: string;
  file_size?: number;
  favorites?: number;
  colors?: string[];
  resolution?: string;
  dimension_x?: number;
  dimension_y?: number;
  thumbs?: { large?: string; original?: string; small?: string };
}

export async function collectWallhavenCandidates(
  payload: DiscoverQueryPayload,
  wallhavenKey?: string,
  maxItems = 24,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate[]> {
  const aspect = getAspectSpec(payload.aspectRatio);
  const key = (wallhavenKey ?? process.env.WALLHAVEN_API_KEY ?? "").trim();
  const headers: Record<string, string> = {};
  if (key) {
    headers["X-API-Key"] = key;
  }

  const customQ = (payload.query ?? "").trim();
  let queries: Array<[string, string]>;
  if (customQ) {
    queries = [[customQ, ""]];
  } else if (payload.wallhavenQueries && payload.wallhavenQueries.length > 0) {
    queries = payload.wallhavenQueries.slice(0, 3);
  } else if (payload.polarity === "light") {
    queries = [
      ["minimalist light landscape", ""],
      ["pastel minimal illustration", ""],
    ];
  } else {
    queries = [
      ["minimalist dark landscape", ""],
      ["abstract 3d dark", ""],
    ];
  }

  const lumaRange: [number, number] =
    payload.lumaRange ?? (payload.polarity === "light" ? [0.54, 0.94] : [0.05, 0.55]);
  const minFileSize = aspect.orientation === "portrait" ? 120_000 : 260_000;
  const maxFileSize = 26_000_000;

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();
  let requestCount = 0;

  for (const [rawQ, rawColor] of queries) {
    if (out.length >= maxItems || signal?.aborted) break;

    const passes: Array<{ sorting: "favorites" | "toplist"; extra: Record<string, string> }> = [
      { sorting: "favorites", extra: {} },
      { sorting: "toplist", extra: { topRange: "1y" } },
    ];

    for (const pass of passes) {
      if (out.length >= maxItems || signal?.aborted) break;
      if (requestCount > 0) {
        await sleep(120, signal);
      }
      requestCount++;

      const params = new URLSearchParams({
        q: buildWallhavenQueryString(rawQ),
        categories: "100",
        purity: "100",
        atleast: aspect.wallhavenAtleast,
        ratios: aspect.wallhavenRatios,
        ai_art_filter: "1",
        sorting: pass.sorting,
        order: "desc",
        ...pass.extra,
      });

      const cleanColor = (rawColor ?? "").trim().replace(/^#/, "").toLowerCase();
      if (/^[0-9a-f]{6}$/.test(cleanColor)) {
        params.set("colors", cleanColor);
      }

      const url = `https://wallhaven.cc/api/v1/search?${params.toString()}`;
      const res = await fetchJsonWithTimeout<{ data?: WallhavenSearchItem[] }>(url, {
        headers,
        timeoutMs: Math.min(8_000, PROVIDER_TIMEOUT_MS),
        signal,
      });

      for (const item of res?.data ?? []) {
        const wid = String(item.id ?? "").trim();
        const imgUrl = String(item.path ?? "").trim();
        if (!wid || !imgUrl || seen.has(wid)) continue;
        if (!isAllowedProxyUrl(imgUrl).ok) continue;

        const fsize = Number(item.file_size ?? 0);
        if (fsize < minFileSize || fsize > maxFileSize) continue;

        seen.add(wid);
        const favs = Math.max(0, Number(item.favorites ?? 0));
        const colorsHex = Array.isArray(item.colors) ? item.colors.map(String) : [];
        const palPre = oklabPreScoreSwatches(colorsHex, payload.palette ?? [], lumaRange);
        const favBoost = Math.min(14.0, Math.log1p(favs) * 2.2);
        const pre = Math.min(96.0, 0.78 * palPre + 10.0 + favBoost);
        const ext = fileExtFromUrl(imgUrl, ".jpg");
        const resolution = String(item.resolution || aspect.wallhavenAtleast);
        const rawThumb = item.thumbs?.large || item.thumbs?.original || "";
        const thumbUrl = rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

        out.push({
          uid: `wh-${wid}`,
          title: `Wallhaven #${wid} (${resolution})`,
          filename: `wallhaven-${wid}${ext}`,
          url: imgUrl,
          thumbUrl,
          provider: "wallhaven",
          resolutionHint: resolution,
          width: Number(item.dimension_x) || undefined,
          height: Number(item.dimension_y) || undefined,
          preScore: Math.round(pre * 10) / 10,
          colors: colorsHex,
          sourceUrl: String(item.url || `https://wallhaven.cc/w/${wid}`),
        });
      }

      // Skip toplist fallback if favorites already returned a strong batch
      if (out.length >= Math.max(8, Math.floor(maxItems / 2))) {
        break;
      }
    }
  }

  out.sort((a, b) => b.preScore - a.preScore);
  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 2: Wikimedia Commons Featured Pictures (Zero-Key)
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
    Artist?: { value?: string };
  };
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

function parseWikimediaPages(
  res: WikimediaQueryResponse,
  aspect: AspectSpec,
  qTokens: string[],
  seenUrls: Set<string>,
): DiscoveryCandidate[] {
  const isPortrait = aspect.orientation === "portrait";
  const pages = res?.query?.pages ?? {};
  const out: DiscoveryCandidate[] = [];

  for (const page of Object.values(pages)) {
    const ii = page.imageinfo?.[0];
    if (!ii) continue;

    const w = Number(ii.width ?? 0);
    const h = Number(ii.height ?? 0);
    const size = Number(ii.size ?? 0);
    const mime = String(ii.mime ?? "").toLowerCase();
    const imgUrl = String(ii.url ?? "").trim();

    if (!imgUrl || seenUrls.has(imgUrl)) continue;
    if (!isAllowedProxyUrl(imgUrl).ok) continue;
    if (w < aspect.minWidth || h < aspect.minHeight) continue;

    const ratio = w / Math.max(1, h);
    if (ratio < aspect.minRatio || ratio > aspect.maxRatio) continue;
    if (size <= 0 || size > Math.min(24_000_000, MAX_IMAGE_BYTES)) continue;
    if (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") continue;

    const title = String(page.title ?? "").replace(/^File:/i, "").trim();
    if (!title || isBannedTitle(title, isPortrait)) continue;
    if (qTokens.length > 0 && !qTokens.every((tok) => title.toLowerCase().includes(tok))) {
      continue;
    }

    seenUrls.add(imgUrl);
    const extMeta = ii.extmetadata ?? {};
    const licenseStr = stripHtml(extMeta.LicenseShortName?.value ?? "");
    const artistStr = stripHtml(extMeta.Artist?.value ?? "");
    const sourceUrl = String(ii.descriptionurl || imgUrl);
    const rawThumb = String(ii.thumburl || "");
    const thumbUrl = rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;
    const ext = mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
    const key = stableShortHash(imgUrl);

    out.push({
      uid: `wm-${key}`,
      title: `Wikimedia Featured: ${title.slice(0, 46)}`,
      filename: `wikimedia-${key}${ext}`,
      url: imgUrl,
      thumbUrl,
      provider: "wikimedia",
      resolutionHint: `${w}x${h}`,
      width: w,
      height: h,
      preScore: 78.0,
      license: licenseStr || "Wikimedia Commons",
      attribution: artistStr || undefined,
      sourceUrl,
    });
  }

  return out;
}

export async function collectWikimediaCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 16,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate[]> {
  const aspect = getAspectSpec(payload.aspectRatio);
  const customQ = (payload.query ?? "").trim();
  const qTokens = customQ
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0);

  const categories =
    payload.wikimediaCategories && payload.wikimediaCategories.length > 0
      ? payload.wikimediaCategories.slice(0, 3)
      : payload.polarity === "light"
        ? ["Featured_pictures_of_clouds", "Featured_pictures_of_Japan"]
        : ["Featured_pictures_of_astronomy", "Featured_pictures_of_night_views"];

  const seenUrls = new Set<string>();
  const out: DiscoveryCandidate[] = [];

  const settled = await Promise.allSettled(
    categories.map(async (rawCat) => {
      const cat = rawCat.trim().replace(/^Category:/i, "");
      if (!cat) return [] as DiscoveryCandidate[];
      const params = new URLSearchParams({
        action: "query",
        generator: "categorymembers",
        gcmtitle: `Category:${cat}`,
        gcmtype: "file",
        gcmlimit: "24",
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: "640",
        format: "json",
      });
      const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
      const res = await fetchJsonWithTimeout<WikimediaQueryResponse>(url, {
        headers: { "User-Agent": WALLROOM_USER_AGENT },
        timeoutMs: PROVIDER_TIMEOUT_MS,
        signal,
      });
      return parseWikimediaPages(res, aspect, qTokens, seenUrls);
    }),
  );

  for (const r of settled) {
    if (r.status === "fulfilled") {
      out.push(...r.value);
    }
  }

  // If a custom query didn't match the preset's Wikimedia categories, run a direct Commons File search
  if (customQ && out.length === 0 && !signal?.aborted) {
    try {
      const params = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: `${customQ} filetype:bitmap`,
        gsrlimit: "20",
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: "640",
        format: "json",
      });
      const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
      const res = await fetchJsonWithTimeout<WikimediaQueryResponse>(url, {
        headers: { "User-Agent": WALLROOM_USER_AGENT },
        timeoutMs: Math.min(7_000, PROVIDER_TIMEOUT_MS),
        signal,
      });
      out.push(...parseWikimediaPages(res, aspect, [], seenUrls));
    } catch {
      // Non-fatal fallback
    }
  }

  return out.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Provider 3: NASA Image and Video Library (Zero-Key, Public Domain)
// ---------------------------------------------------------------------------

interface NasaSearchEntry {
  href?: string;
  data?: Array<{
    nasa_id?: string;
    title?: string;
    secondary_creator?: string;
    center?: string;
  }>;
  links?: Array<{ rel?: string; href?: string }>;
}

interface NasaSearchResponse {
  collection?: {
    items?: NasaSearchEntry[];
  };
}

function upgradeNasaHttps(rawUrl: string): string {
  return rawUrl.replace(/^http:\/\/images-assets\.nasa\.gov\//i, "https://images-assets.nasa.gov/");
}

export async function collectNasaCandidates(
  payload: DiscoverQueryPayload,
  maxItems = 8,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate[]> {
  const query = (payload.query ?? "").trim() || (payload.nasaQuery ?? "").trim();
  if (!query) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio);
  const isPortrait = aspect.orientation === "portrait";
  const pageSize = Math.min(20, Math.max(6, maxItems * 2));
  const params = new URLSearchParams({
    q: query,
    media_type: "image",
    page_size: String(pageSize),
  });
  const searchUrl = `https://images-api.nasa.gov/search?${params.toString()}`;
  const res = await fetchJsonWithTimeout<NasaSearchResponse>(searchUrl, {
    timeoutMs: Math.min(7_000, PROVIDER_TIMEOUT_MS),
    signal,
  });

  const rawEntries = (res?.collection?.items ?? []).slice(0, Math.min(12, maxItems * 2));
  const candidatesToResolve = rawEntries
    .map((entry) => {
      const meta = entry.data?.[0];
      const nasaId = String(meta?.nasa_id ?? "").trim();
      const title = String(meta?.title ?? nasaId).trim();
      const collHref = upgradeNasaHttps(String(entry.href ?? "").trim());
      if (!nasaId || !collHref) return null;
      if (!isAllowedProxyUrl(collHref).ok) return null;
      if (isBannedTitle(title, isPortrait)) return null;

      let thumbUrl = "";
      for (const lnk of entry.links ?? []) {
        if (lnk.rel === "preview" && lnk.href) {
          const upgraded = upgradeNasaHttps(String(lnk.href).trim());
          if (isAllowedProxyUrl(upgraded).ok) {
            thumbUrl = upgraded;
            break;
          }
        }
      }
      const credit = String(meta?.secondary_creator || meta?.center || "NASA").trim();
      return { nasaId, title, collHref, thumbUrl, credit };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);

  // Resolve up to 6 NASA asset manifests concurrently with a 6s timeout each
  const resolved = await mapWithConcurrency(candidatesToResolve, 6, async (item) => {
    if (signal?.aborted) return null;
    try {
      const assets = await fetchJsonWithTimeout<unknown>(item.collHref, {
        timeoutMs: SUBREQUEST_TIMEOUT_MS,
        signal,
      });
      if (!Array.isArray(assets)) return null;

      let origUrl = "";
      for (const a of assets) {
        const s = upgradeNasaHttps(String(a));
        const sl = s.toLowerCase();
        if (sl.includes("~orig.") && /\.(jpg|jpeg|png)$/.test(sl)) {
          origUrl = s;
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

      const ext = fileExtFromUrl(origUrl, ".jpg");
      const slug = sanitizeSlug(item.nasaId, 48);
      const candidate: DiscoveryCandidate = {
        uid: `nasa-${stableShortHash(item.nasaId)}`,
        title: `NASA: ${item.title.slice(0, 48)}`,
        filename: `nasa-${slug}${ext}`,
        url: origUrl,
        thumbUrl: item.thumbUrl || origUrl,
        provider: "nasa",
        resolutionHint: "4K+ NASA",
        preScore: 82.0,
        license: "Public Domain (NASA)",
        attribution: item.credit,
        sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(item.nasaId)}`,
      };
      return candidate;
    } catch {
      return null;
    }
  });

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();
  for (const cand of resolved) {
    if (!cand || seen.has(cand.url)) continue;
    seen.add(cand.url);
    out.push(cand);
    if (out.length >= maxItems) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Provider 4 & 5: Optional Keyed High-Craft APIs (Pexels & Unsplash)
// ---------------------------------------------------------------------------

interface PexelsSearchResponse {
  photos?: Array<{
    id?: number | string;
    width?: number;
    height?: number;
    alt?: string;
    photographer?: string;
    url?: string;
    src?: { original?: string; large?: string; medium?: string };
  }>;
}

export async function collectPexelsCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.PEXELS_API_KEY ?? "").trim();
  const query = (payload.query ?? "").trim() || (payload.optionalQuery ?? "").trim();
  if (!key || !query) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio);
  const isPortrait = aspect.orientation === "portrait";
  const params = new URLSearchParams({
    query,
    orientation: aspect.orientation,
    size: "large",
    per_page: "16",
  });
  const url = `https://api.pexels.com/v1/search?${params.toString()}`;
  const res = await fetchJsonWithTimeout<PexelsSearchResponse>(url, {
    headers: { Authorization: key },
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
  });

  const out: DiscoveryCandidate[] = [];
  for (const p of res?.photos ?? []) {
    const w = Number(p.width ?? 0);
    const h = Number(p.height ?? 0);
    if (w < aspect.minWidth || h < aspect.minHeight) continue;
    if (isPortrait ? h <= w : w <= h) continue;

    const orig = String(p.src?.original ?? "").trim();
    if (!orig || !isAllowedProxyUrl(orig).ok) continue;

    const pid = String(p.id ?? "px");
    const alt = String(p.alt ?? "").trim();
    if (alt && isBannedTitle(alt, isPortrait)) continue;

    const rawThumb = String(p.src?.large || p.src?.medium || orig);
    const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : orig;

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
      preScore: 84.0,
      license: "Pexels License",
      attribution: String(p.photographer ?? "").trim() || undefined,
      sourceUrl: String(p.url ?? "").trim() || undefined,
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
    user?: { name?: string };
  }>;
}

export async function collectUnsplashCandidates(
  payload: DiscoverQueryPayload,
  apiKey?: string,
  maxItems = 12,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate[]> {
  const key = (apiKey ?? process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  const query = (payload.query ?? "").trim() || (payload.optionalQuery ?? "").trim();
  if (!key || !query) {
    return [];
  }

  const aspect = getAspectSpec(payload.aspectRatio);
  const isPortrait = aspect.orientation === "portrait";
  const params = new URLSearchParams({
    query,
    orientation: aspect.orientation,
    per_page: "16",
  });
  const url = `https://api.unsplash.com/search/photos?${params.toString()}`;
  const res = await fetchJsonWithTimeout<UnsplashSearchResponse>(url, {
    headers: { Authorization: `Client-ID ${key}` },
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
  });

  const out: DiscoveryCandidate[] = [];
  for (const u of res?.results ?? []) {
    const w = Number(u.width ?? 0);
    const h = Number(u.height ?? 0);
    if (w < aspect.minWidth || h < aspect.minHeight) continue;
    if (isPortrait ? h <= w : w <= h) continue;

    const rawUrl = String(u.urls?.raw ?? "").trim();
    if (!rawUrl) continue;

    const sep = rawUrl.includes("?") ? "&" : "?";
    const sizedUrl = `${rawUrl}${sep}w=${aspect.unsplashTargetWidth}&q=92&fm=jpg`;
    if (!isAllowedProxyUrl(sizedUrl).ok) continue;

    const id = String(u.id ?? "un");
    const alt = String(u.alt_description ?? "").trim();
    if (alt && isBannedTitle(alt, isPortrait)) continue;

    const rawThumb = String(u.urls?.small || u.urls?.regular || sizedUrl);
    const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : sizedUrl;

    out.push({
      uid: `unsplash-${id}`,
      title: `Unsplash: ${(alt || id).slice(0, 48)}`,
      filename: `unsplash-${id}.jpg`,
      url: sizedUrl,
      thumbUrl,
      provider: "unsplash",
      resolutionHint: `${w}x${h}`,
      width: w,
      height: h,
      preScore: 85.0,
      license: "Unsplash License",
      attribution: String(u.user?.name ?? "").trim() || undefined,
      sourceUrl: String(u.links?.html ?? "").trim() || undefined,
      downloadLocation: String(u.links?.download_location ?? "").trim() || undefined,
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Round-Robin Interleaver & Cached Multi-Provider Orchestrator
// ---------------------------------------------------------------------------

export function interleaveRoundRobin(
  buckets: DiscoveryCandidate[][],
  opts: { limit: number; excludeUids?: Set<string> },
): DiscoveryCandidate[] {
  const limit = Math.max(0, opts.limit);
  if (limit === 0 || buckets.length === 0) {
    return [];
  }

  const excludeUids = opts.excludeUids ?? new Set<string>();
  const out: DiscoveryCandidate[] = [];
  const seenUids = new Set<string>();
  const seenUrls = new Set<string>();
  let idx = 0;

  while (out.length < limit && buckets.some((b) => idx < b.length)) {
    for (const bucket of buckets) {
      if (idx < bucket.length) {
        const cand = bucket[idx];
        if (
          cand &&
          !seenUids.has(cand.uid) &&
          !seenUrls.has(cand.url) &&
          !excludeUids.has(cand.uid)
        ) {
          seenUids.add(cand.uid);
          seenUrls.add(cand.url);
          out.push(cand);
          if (out.length >= limit) {
            break;
          }
        }
      }
    }
    idx++;
  }

  return out;
}

interface CacheEntry {
  expiresAt: number;
  buckets: DiscoveryCandidate[][];
  enabledProviders: ProviderId[];
  warnings: string[];
}

const discoveryCache = new Map<string, CacheEntry>();

function buildCacheKey(
  payload: DiscoverQueryPayload,
  keyFlags: { wallhavenKey: boolean; pexels: boolean; unsplash: boolean },
): string {
  const normalized = {
    palette: (payload.palette ?? []).map((c) => c.trim().toLowerCase()),
    polarity: payload.polarity,
    lumaRange: payload.lumaRange ?? null,
    sources: payload.sources ? [...payload.sources].sort() : null,
    query: (payload.query ?? "").trim().toLowerCase(),
    wallhavenQueries: payload.wallhavenQueries ?? null,
    wikimediaCategories: payload.wikimediaCategories ?? null,
    nasaQuery: (payload.nasaQuery ?? "").trim().toLowerCase(),
    optionalQuery: (payload.optionalQuery ?? "").trim().toLowerCase(),
    aspectRatio: payload.aspectRatio ?? "16:9",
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
  if (discoveryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = discoveryCache.keys().next().value;
    if (oldestKey !== undefined) {
      discoveryCache.delete(oldestKey);
    }
  }
  discoveryCache.set(key, entry);
}

export function clearDiscoveryCache(): void {
  discoveryCache.clear();
}

export async function discoverWallpapers(
  payload: DiscoverQueryPayload,
): Promise<DiscoverResponse> {
  const whKey = (process.env.WALLHAVEN_API_KEY ?? "").trim();
  const pexelsKey = (process.env.PEXELS_API_KEY ?? "").trim();
  const unsplashKey = (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();

  const keyedProvidersAvailable = {
    wallhavenKey: Boolean(whKey),
    pexels: Boolean(pexelsKey),
    unsplash: Boolean(unsplashKey),
  };

  const limit = Math.max(1, Math.min(36, Math.floor(payload.limit ?? 18)));
  const excludeUids = new Set(payload.excludeUids ?? []);
  const cacheKey = buildCacheKey(payload, keyedProvidersAvailable);

  const cached = getCachedEntry(cacheKey);
  if (cached) {
    return {
      candidates: interleaveRoundRobin(cached.buckets, { limit, excludeUids }),
      enabledProviders: [...cached.enabledProviders],
      keyedProvidersAvailable,
      warnings: [...cached.warnings],
    };
  }

  const explicitSources = Boolean(payload.sources && payload.sources.length > 0);
  const requested = new Set<ProviderId>(
    explicitSources
      ? payload.sources!
      : (["wallhaven", "wikimedia", "nasa", "pexels", "unsplash"] as ProviderId[]),
  );

  const warnings: string[] = [];
  const tasks: Array<{
    provider: ProviderId;
    run: (signal: AbortSignal) => Promise<DiscoveryCandidate[]>;
  }> = [];

  const perProviderCap = Math.min(24, Math.max(12, limit));

  if (requested.has("wallhaven")) {
    tasks.push({
      provider: "wallhaven",
      run: (sig) => collectWallhavenCandidates(payload, whKey || undefined, perProviderCap, sig),
    });
  }

  if (requested.has("wikimedia")) {
    tasks.push({
      provider: "wikimedia",
      run: (sig) => collectWikimediaCandidates(payload, perProviderCap, sig),
    });
  }

  if (requested.has("nasa")) {
    const hasNasaQuery = Boolean((payload.query ?? "").trim() || (payload.nasaQuery ?? "").trim());
    if (hasNasaQuery) {
      tasks.push({
        provider: "nasa",
        run: (sig) => collectNasaCandidates(payload, Math.min(10, perProviderCap), sig),
      });
    }
  }

  if (requested.has("pexels")) {
    if (pexelsKey) {
      const hasOptQ = Boolean((payload.query ?? "").trim() || (payload.optionalQuery ?? "").trim());
      if (hasOptQ) {
        tasks.push({
          provider: "pexels",
          run: (sig) => collectPexelsCandidates(payload, pexelsKey, perProviderCap, sig),
        });
      }
    } else if (explicitSources) {
      warnings.push("Pexels skipped: PEXELS_API_KEY is not configured.");
    }
  }

  if (requested.has("unsplash")) {
    if (unsplashKey) {
      const hasOptQ = Boolean((payload.query ?? "").trim() || (payload.optionalQuery ?? "").trim());
      if (hasOptQ) {
        tasks.push({
          provider: "unsplash",
          run: (sig) => collectUnsplashCandidates(payload, unsplashKey, perProviderCap, sig),
        });
      }
    } else if (explicitSources) {
      warnings.push("Unsplash skipped: UNSPLASH_ACCESS_KEY is not configured.");
    }
  }

  const enabledProviders = tasks.map((t) => t.provider);

  const settled = await Promise.allSettled(
    tasks.map(async (task) => {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`${task.provider} timed out after ${PROVIDER_TIMEOUT_MS}ms`)),
        PROVIDER_TIMEOUT_MS,
      );
      try {
        return await task.run(controller.signal);
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  const buckets: DiscoveryCandidate[][] = [];
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    const provider = tasks[i].provider;
    if (res.status === "fulfilled") {
      if (res.value.length > 0) {
        buckets.push(res.value);
      }
    } else {
      const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
      warnings.push(`${provider} unavailable: ${msg}`);
    }
  }

  if (buckets.length > 0) {
    setCachedEntry(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      buckets,
      enabledProviders,
      warnings,
    });
  }

  return {
    candidates: interleaveRoundRobin(buckets, { limit, excludeUids }),
    enabledProviders,
    keyedProvidersAvailable,
    warnings,
  };
}
