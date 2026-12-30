import {
  sanitizeWallpaperUid,
  sanitizeWikimediaFilename,
} from "@/lib/navigationHistory";
import type {
  DiscoveryCandidate,
  MediaProfile,
  ProvenanceInfo,
} from "@/lib/types";
import { isAllowedProxyUrl, stripHtml } from "./filters";
import {
  appendUnsplashUtm,
  getWallroomUserAgent,
  inferWallhavenProfileFromTags,
} from "./providers";

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;

interface ResolvedCacheEntry {
  expiresAt: number;
  candidate: DiscoveryCandidate;
}

const resolvedWallpaperCache = new Map<string, ResolvedCacheEntry>();

export function clearResolvedWallpaperCache(): void {
  resolvedWallpaperCache.clear();
}

function getCachedCandidate(key: string): DiscoveryCandidate | null {
  const entry = resolvedWallpaperCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    resolvedWallpaperCache.delete(key);
    return null;
  }
  // LRU refresh
  resolvedWallpaperCache.delete(key);
  resolvedWallpaperCache.set(key, entry);
  return entry.candidate;
}

function setCachedCandidate(key: string, candidate: DiscoveryCandidate): void {
  if (resolvedWallpaperCache.has(key)) {
    resolvedWallpaperCache.delete(key);
  } else if (resolvedWallpaperCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = resolvedWallpaperCache.keys().next().value;
    if (oldestKey !== undefined) {
      resolvedWallpaperCache.delete(oldestKey);
    }
  }
  resolvedWallpaperCache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    candidate,
  });
}

// ---------------------------------------------------------------------------
// Shared Normalization & Safe Fetch Helpers
// ---------------------------------------------------------------------------

function normalizeHttpUrlToHttps(
  rawUrl?: string | null,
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

function extractDomainFromUrl(rawUrl?: string | null): string | undefined {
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
  return (
    raw
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, maxLen) || "item"
  );
}

function decodeBasicXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'");
}

function parseCreatedEra(raw?: string | null): {
  createdYear?: number;
  isPreAiEra?: boolean;
} {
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

function parseUnixOrDateEra(raw?: number | string | null): {
  createdYear?: number;
  isPreAiEra?: boolean;
} {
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

function titleCaseTag(tag: string): string {
  return tag
    .trim()
    .split(/\s+/)
    .map((word) =>
      word
        .split("-")
        .map((part) =>
          part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : "",
        )
        .join("-"),
    )
    .join(" ");
}

const GENERIC_TAGS = new Set([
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

function buildTagTitle(
  tags: string[],
  genericSet: ReadonlySet<string>,
  fallbackTitle: string,
  replaceUnderscores = false,
): string {
  if (!tags || tags.length === 0) return fallbackTitle;
  const specific = tags.filter((t) => {
    const lower = t.trim().toLowerCase();
    return lower.length >= 2 && !genericSet.has(lower);
  });
  const chosen = (specific.length > 0 ? specific : tags).slice(0, 3);
  if (chosen.length === 0) return fallbackTitle;
  return chosen
    .map((t) => titleCaseTag(replaceUnderscores ? t.replace(/_/g, " ") : t))
    .join(" · ");
}

async function fetchWithTimeout(
  url: string,
  opts: {
    method?: "GET" | "HEAD";
    headers?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<Response | null> {
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Upstream timeout after ${timeoutMs}ms`)),
    timeoutMs,
  );
  const onParentAbort = () =>
    controller.abort(opts.signal?.reason ?? new Error("Aborted"));

  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      return null;
    }
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    return await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        "User-Agent": getWallroomUserAgent(),
        ...(opts.method !== "HEAD" ? { Accept: "application/json" } : {}),
        ...opts.headers,
      },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

async function fetchJsonSafe<T>(
  url: string,
  opts: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<T | null> {
  const res = await fetchWithTimeout(url, { ...opts, method: "GET" });
  if (!res || !res.ok) return null;

  try {
    const clHeader = res.headers.get("content-length");
    if (clHeader) {
      const parsedLen = Number.parseInt(clHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > MAX_JSON_BYTES) {
        return null;
      }
    }
    const text = await res.text();
    if (!text || text.length > MAX_JSON_BYTES) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function finalizeCandidate(
  candidate: DiscoveryCandidate | null,
): DiscoveryCandidate | null {
  if (!candidate) return null;
  if (!isAllowedProxyUrl(candidate.url).ok) return null;
  const safeThumb = isAllowedProxyUrl(candidate.thumbUrl).ok
    ? candidate.thumbUrl
    : candidate.url;
  return {
    ...candidate,
    thumbUrl: safeThumb,
  };
}

// ---------------------------------------------------------------------------
// 1. Wallhaven (`wh-<id>`)
// ---------------------------------------------------------------------------

interface WallhavenDetailResponse {
  data?: {
    id?: string;
    url?: string;
    uploader?: { username?: string };
    category?: string;
    dimension_x?: number;
    dimension_y?: number;
    resolution?: string;
    file_size?: number;
    created_at?: string;
    colors?: string[];
    path?: string;
    thumbs?: { large?: string; original?: string; small?: string };
    tags?: Array<{ id?: number; name?: string }>;
    source?: string;
  };
}

async function resolveWallhaven(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^[a-z0-9]{4,16}$/i.test(id)) return null;

  const apiKey = (process.env.WALLHAVEN_API_KEY ?? "").trim();
  const baseUrl = `https://wallhaven.cc/api/v1/w/${encodeURIComponent(id)}`;
  const url = apiKey ? `${baseUrl}?apikey=${encodeURIComponent(apiKey)}` : baseUrl;

  const res = await fetchJsonSafe<WallhavenDetailResponse>(url, { signal });
  const data = res?.data;
  if (!data) return null;

  const imgUrl = String(data.path ?? "").trim();
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const width = Number(data.dimension_x) || undefined;
  const height = Number(data.dimension_y) || undefined;
  const fileSize = Number(data.file_size) || undefined;
  const resolution =
    String(data.resolution ?? "").trim() ||
    (width && height ? `${width}x${height}` : "Wallhaven");

  const preferUncroppedThumb = Boolean(
    width && height && (height > width || width / height >= 2.08),
  );
  const rawThumb = preferUncroppedThumb
    ? data.thumbs?.original || data.thumbs?.large || ""
    : data.thumbs?.large || data.thumbs?.original || "";
  const thumbUrl =
    rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

  const tags = (data.tags ?? [])
    .map((t) => (t && typeof t.name === "string" ? t.name.trim() : ""))
    .filter(Boolean);
  const colors = Array.isArray(data.colors)
    ? data.colors.map((c) => String(c).trim()).filter(Boolean)
    : undefined;

  const uploader = String(data.uploader?.username ?? "").trim() || undefined;
  const rawSource = String(data.source ?? "").trim();
  const artistSourceUrl = normalizeHttpUrlToHttps(rawSource);
  const sourceUrl =
    normalizeHttpUrlToHttps(data.url) ||
    `https://wallhaven.cc/w/${encodeURIComponent(id)}`;

  const rawCat = String(data.category ?? "").trim().toLowerCase();
  const providerCategory: ProvenanceInfo["providerCategory"] =
    rawCat === "anime"
      ? "anime"
      : rawCat === "people"
        ? "people"
        : "general";
  const detectedProfile: MediaProfile = inferWallhavenProfileFromTags(
    tags,
    data.category,
    providerCategory === "anime" ? "anime" : "photo",
  );
  const era = parseCreatedEra(data.created_at);
  const title = buildTagTitle(tags, GENERIC_TAGS, `Wallhaven #${id}`);
  const ext = fileExtFromUrl(imgUrl, ".jpg");

  return {
    uid,
    title,
    filename: `wallhaven-${id}${ext}`,
    url: imgUrl,
    thumbUrl,
    provider: "wallhaven",
    resolutionHint: resolution,
    width,
    height,
    fileSize,
    preScore: 88,
    colors: colors && colors.length > 0 ? colors : undefined,
    attribution: uploader,
    sourceUrl,
    artistSourceUrl,
    provenance: {
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      tagsVerified: tags.length > 0,
      tags: tags.length > 0 ? tags.slice(0, 8) : undefined,
      fileSizeBytes: fileSize,
      uploader,
      sourceDomain: extractDomainFromUrl(rawSource),
      providerCategory,
      detectedProfile,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Blender Artists (`ba-<topicId>`)
// ---------------------------------------------------------------------------

type BlenderRawTag = string | { id?: number; name?: string; slug?: string };

interface BlenderTopicDetail {
  id?: number;
  title?: string;
  slug?: string;
  image_url?: string | null;
  created_at?: string;
  tags?: BlenderRawTag[];
  post_stream?: {
    posts?: Array<{
      username?: string;
      name?: string | null;
      created_at?: string;
      cooked?: string;
    }>;
  };
}

interface BlenderLightboxImage {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  fileSize?: number;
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

function extractBlenderLightboxImages(cookedHtml: string): BlenderLightboxImage[] {
  if (!cookedHtml) return [];
  const out: BlenderLightboxImage[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRe.exec(cookedHtml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    if (
      !/\bclass\s*=\s*(?:"[^"]*\blightbox\b[^"]*"|'[^']*\blightbox\b[^']*')/i.test(
        attrs,
      )
    ) {
      continue;
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? "") : "";
    const origUrl = normalizeBlenderUrl(rawHref);
    if (
      !origUrl ||
      !origUrl.includes("/uploads/") ||
      !isAllowedProxyUrl(origUrl).ok
    ) {
      continue;
    }

    const infoMatch =
      /<span\b[^>]*class\s*=\s*(?:"[^"]*\binformations\b[^"]*"|'[^']*\binformations\b[^']*')[^>]*>([\s\S]*?)<\/span>/i.exec(
        inner,
      );
    const infoRaw = infoMatch ? infoMatch[1] : inner;
    const dimMatch = /(\d{3,5})\s*(?:×|x|X|&times;|&#215;)\s*(\d{3,5})/.exec(
      infoRaw,
    );

    let width = dimMatch ? Number.parseInt(dimMatch[1], 10) : 0;
    let height = dimMatch ? Number.parseInt(dimMatch[2], 10) : 0;
    if (width <= 0 || height <= 0) {
      const wAttr = /\bwidth\s*=\s*(?:"(\d{2,5})"|'(\d{2,5})')/i.exec(inner);
      const hAttr = /\bheight\s*=\s*(?:"(\d{2,5})"|'(\d{2,5})')/i.exec(inner);
      width = wAttr ? Number.parseInt(wAttr[1] ?? wAttr[2] ?? "0", 10) : 0;
      height = hAttr ? Number.parseInt(hAttr[1] ?? hAttr[2] ?? "0", 10) : 0;
    }

    const imgSrcMatch = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(
      inner,
    );
    const rawThumb = imgSrcMatch ? (imgSrcMatch[1] ?? imgSrcMatch[2] ?? "") : "";
    const normalizedThumb = normalizeBlenderUrl(rawThumb);
    const thumbUrl =
      normalizedThumb && isAllowedProxyUrl(normalizedThumb).ok
        ? normalizedThumb
        : origUrl;

    out.push({
      url: origUrl,
      thumbUrl,
      width: Number.isFinite(width) && width > 0 ? width : 0,
      height: Number.isFinite(height) && height > 0 ? height : 0,
      fileSize: parseBlenderFileSizeBytes(infoRaw),
    });
  }

  return out;
}

async function resolveBlenderArtists(
  uid: string,
  topicIdStr: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^\d{1,12}$/.test(topicIdStr)) return null;

  const detail = await fetchJsonSafe<BlenderTopicDetail>(
    `https://blenderartists.org/t/${encodeURIComponent(topicIdStr)}.json`,
    { signal },
  );
  if (!detail) return null;

  const firstPost = detail.post_stream?.posts?.[0];
  const cooked = String(firstPost?.cooked ?? "");
  const images = extractBlenderLightboxImages(cooked);

  let bestImg: BlenderLightboxImage | null = null;
  let bestArea = -1;
  for (const img of images) {
    const area = img.width * img.height;
    if (area > bestArea) {
      bestArea = area;
      bestImg = img;
    }
  }

  const topicImage = normalizeBlenderUrl(detail.image_url);
  if (!bestImg && topicImage && isAllowedProxyUrl(topicImage).ok) {
    bestImg = {
      url: topicImage,
      thumbUrl: topicImage,
      width: 0,
      height: 0,
    };
  }
  if (!bestImg) return null;

  const thumbUrl =
    bestImg.thumbUrl !== bestImg.url
      ? bestImg.thumbUrl
      : topicImage && isAllowedProxyUrl(topicImage).ok
        ? topicImage
        : bestImg.url;

  const tags = extractBlenderTagStrings(detail.tags);
  const title =
    stripHtml(String(detail.title ?? "")).slice(0, 72) ||
    `Blender Render #${topicIdStr}`;
  const username = String(firstPost?.username ?? "").trim();
  const displayName = stripHtml(String(firstPost?.name ?? "")).trim();
  const attribution = displayName || username || "Blender Artists";
  const slug = String(detail.slug ?? "topic").trim() || "topic";
  const era = parseCreatedEra(firstPost?.created_at ?? detail.created_at);
  const ext = fileExtFromUrl(bestImg.url, ".jpg");

  return {
    uid,
    title,
    filename: `blenderartists-${topicIdStr}${ext}`,
    url: bestImg.url,
    thumbUrl,
    provider: "blenderartists",
    resolutionHint:
      bestImg.width > 0 && bestImg.height > 0
        ? `${bestImg.width}x${bestImg.height}`
        : "3D Render",
    width: bestImg.width || undefined,
    height: bestImg.height || undefined,
    fileSize: bestImg.fileSize,
    preScore: 86,
    license: "Artist Portfolio (Blender Artists)",
    attribution,
    authorUrl: username
      ? `https://blenderartists.org/u/${encodeURIComponent(username)}`
      : undefined,
    sourceUrl: `https://blenderartists.org/t/${encodeURIComponent(slug)}/${topicIdStr}`,
    provenance: {
      uploader: username || undefined,
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      isHumanJuried: true,
      tags: tags.length > 0 ? tags.slice(0, 8) : undefined,
      fileSizeBytes: bestImg.fileSize,
      providerCategory: "general",
      detectedProfile: "digital",
    },
  };
}

// ---------------------------------------------------------------------------
// 3. ESA / Webb / Hubble / ESO (`esa-webb-<id>`, `esa-hubble-<id>`, `esa-eso-<id>`)
// ---------------------------------------------------------------------------

type EsaAgency = "webb" | "hubble" | "eso";

const ESA_AGENCY_SPECS: Record<
  EsaAgency,
  {
    imageBase: string;
    pageBase: string;
    credit: string;
    label: string;
  }
> = {
  webb: {
    imageBase: "https://cdn.esawebb.org/archives/images",
    pageBase: "https://esawebb.org/images",
    credit: "ESA/Webb, NASA & CSA",
    label: "ESA/Webb",
  },
  hubble: {
    imageBase: "https://cdn.esahubble.org/archives/images",
    pageBase: "https://esahubble.org/images",
    credit: "ESA/Hubble & NASA",
    label: "ESA/Hubble",
  },
  eso: {
    imageBase: "https://cdn.eso.org/images",
    pageBase: "https://www.eso.org/public/images",
    credit: "ESO",
    label: "ESO",
  },
};

async function resolveEsa(
  uid: string,
  agency: EsaAgency,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^[a-z0-9_-]{2,48}$/i.test(id)) return null;
  const spec = ESA_AGENCY_SPECS[agency];
  const encodedId = encodeURIComponent(id);
  const largeUrl = `${spec.imageBase}/large/${encodedId}.jpg`;
  const screenUrl = `${spec.imageBase}/screen/${encodedId}.jpg`;

  if (!isAllowedProxyUrl(largeUrl).ok) return null;

  let resolvedUrl = "";
  let thumbUrl = screenUrl;
  let fileSize: number | undefined;
  let resolutionHint = "4K+ Space";

  const largeHead = await fetchWithTimeout(largeUrl, {
    method: "HEAD",
    signal,
  });

  if (largeHead?.ok) {
    resolvedUrl = largeUrl;
    const cl = Number.parseInt(largeHead.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(cl) && cl > 0) fileSize = cl;
  } else {
    const screenHead = await fetchWithTimeout(screenUrl, {
      method: "HEAD",
      signal,
    });
    if (!screenHead?.ok) return null;
    resolvedUrl = screenUrl;
    thumbUrl = screenUrl;
    resolutionHint = "ESA Space Archive";
    const cl = Number.parseInt(screenHead.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(cl) && cl > 0) fileSize = cl;
  }

  const slug = sanitizeSlug(id, 32);

  return {
    uid,
    title: `${spec.label} ${id}`,
    filename: `esa-${agency}-${slug}.jpg`,
    url: resolvedUrl,
    thumbUrl: isAllowedProxyUrl(thumbUrl).ok ? thumbUrl : resolvedUrl,
    provider: "esa",
    resolutionHint,
    fileSize,
    preScore: 86,
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    attribution: spec.credit,
    sourceUrl: `${spec.pageBase}/${encodedId}/`,
    provenance: {
      isHumanJuried: true,
      fileSizeBytes: fileSize,
      providerCategory: "space",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Konachan (`kn-<id>`)
// ---------------------------------------------------------------------------

interface KonachanPost {
  id?: number | string;
  tags?: string;
  created_at?: number | string;
  author?: string;
  source?: string;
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

function normalizeKonachanUrl(raw?: string): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return `https:${s}`;
  return s;
}

async function resolveKonachan(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^\d{1,12}$/.test(id)) return null;

  const posts = await fetchJsonSafe<KonachanPost[]>(
    `https://konachan.net/post.json?tags=id:${encodeURIComponent(id)}`,
    { signal },
  );
  if (!Array.isArray(posts) || posts.length === 0) return null;

  const post = posts[0];
  if (!post) return null;

  const rating = String(post.rating ?? "").trim().toLowerCase();
  if (rating === "e") return null;

  const rawFileUrl = normalizeKonachanUrl(post.file_url);
  const rawJpegUrl = normalizeKonachanUrl(post.jpeg_url);
  const origW = Number(post.width ?? 0);
  const origH = Number(post.height ?? 0);
  const origSize = Number(post.file_size ?? 0);
  const jpegW = Number(post.jpeg_width ?? 0);
  const jpegH = Number(post.jpeg_height ?? 0);
  const jpegSize = Number(post.jpeg_file_size ?? 0);

  const preferJpeg =
    Boolean(rawJpegUrl) &&
    isAllowedProxyUrl(rawJpegUrl).ok &&
    (origSize > 8_000_000 || !rawFileUrl || !isAllowedProxyUrl(rawFileUrl).ok);

  const fileUrl = preferJpeg ? rawJpegUrl : rawFileUrl;
  if (!fileUrl || !isAllowedProxyUrl(fileUrl).ok) return null;

  const width = (preferJpeg ? jpegW || origW : origW) || undefined;
  const height = (preferJpeg ? jpegH || origH : origH) || undefined;
  const fileSize = (preferJpeg ? jpegSize || origSize : origSize) || undefined;

  const rawThumb =
    normalizeKonachanUrl(post.sample_url) ||
    normalizeKonachanUrl(post.preview_url);
  const thumbUrl =
    rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : fileUrl;

  const rawTags = String(post.tags ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const spaceTags = rawTags.map((t) => t.replace(/_/g, " "));
  const sourceStr = String(post.source ?? "").trim();
  const uploader = String(post.author ?? "").trim() || undefined;
  const artistSourceUrl = normalizeHttpUrlToHttps(sourceStr);
  const era = parseUnixOrDateEra(post.created_at);
  const ext = fileExtFromUrl(fileUrl, ".jpg");

  return {
    uid,
    title: buildTagTitle(rawTags, KONACHAN_GENERIC_TAGS, `Konachan #${id}`, true),
    filename: `konachan-${id}${ext}`,
    url: fileUrl,
    thumbUrl,
    provider: "konachan",
    resolutionHint: width && height ? `${width}x${height}` : "Anime",
    width,
    height,
    fileSize,
    preScore: 84,
    attribution: undefined,
    sourceUrl: `https://konachan.net/post/show/${encodeURIComponent(id)}`,
    artistSourceUrl,
    provenance: {
      uploader,
      sourceDomain: extractDomainFromUrl(sourceStr),
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      tagsVerified: rawTags.length > 0,
      tags: spaceTags.length > 0 ? spaceTags.slice(0, 8) : undefined,
      fileSizeBytes: fileSize,
      providerCategory: "anime",
      detectedProfile: "anime",
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Cleveland Museum of Art (`cma-<id>`)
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
  url?: string;
  creators?: Array<{ description?: string }>;
  images?: {
    web?: ClevelandImageRendition;
    print?: ClevelandImageRendition;
  };
}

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

async function resolveCleveland(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^[a-z0-9._-]{1,32}$/i.test(id)) return null;

  const raw = await fetchJsonSafe<{ data?: ClevelandArtwork } | ClevelandArtwork>(
    `https://openaccess-api.clevelandart.org/api/artworks/${encodeURIComponent(id)}`,
    { signal },
  );
  if (!raw) return null;

  const art: ClevelandArtwork | undefined =
    "data" in raw && raw.data && !Array.isArray(raw.data)
      ? raw.data
      : (raw as ClevelandArtwork);
  if (!art || (!art.images?.print?.url && !art.images?.web?.url)) return null;

  const printImg = art.images?.print;
  const webImg = art.images?.web;
  const rawPrintUrl = String(printImg?.url ?? "").trim();
  const rawWebUrl = String(webImg?.url ?? "").trim();

  const usePrint = Boolean(rawPrintUrl && isAllowedProxyUrl(rawPrintUrl).ok);
  const chosen = usePrint ? printImg : webImg;
  const imgUrl = usePrint ? rawPrintUrl : rawWebUrl;
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const thumbUrl =
    rawWebUrl && isAllowedProxyUrl(rawWebUrl).ok ? rawWebUrl : imgUrl;
  const width = Number(chosen?.width ?? webImg?.width ?? 0) || undefined;
  const height = Number(chosen?.height ?? webImg?.height ?? 0) || undefined;
  const fileSize = Number(chosen?.filesize ?? 0) || undefined;

  const title =
    stripHtml(String(art.title ?? "")).slice(0, 72) || `CMA Artwork #${id}`;
  const attribution =
    stripHtml(String(art.creators?.[0]?.description ?? "")) ||
    "Cleveland Museum of Art";
  const sourceUrl =
    normalizeHttpUrlToHttps(art.url) ||
    `https://www.clevelandart.org/art/${encodeURIComponent(id)}`;
  const createdYear = parseClevelandYear(art);
  const ext = fileExtFromUrl(imgUrl, ".jpg");

  return {
    uid,
    title,
    filename: `cleveland-${sanitizeSlug(id, 32)}${ext}`,
    url: imgUrl,
    thumbUrl,
    provider: "cleveland",
    resolutionHint: width && height ? `${width}x${height}` : "Museum Print",
    width,
    height,
    fileSize,
    preScore: 90,
    license: "CC0 1.0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    attribution,
    sourceUrl,
    provenance: {
      createdYear,
      isPreAiEra: true,
      isHumanJuried: true,
      fileSizeBytes: fileSize,
      providerCategory: "fine-art",
      detectedProfile: "art",
    },
  };
}

// ---------------------------------------------------------------------------
// 6. NASA Image and Video Library (`nasa-<nasaId>`)
// ---------------------------------------------------------------------------

interface NasaSearchResponse {
  collection?: {
    items?: Array<{
      href?: string;
      data?: Array<{
        nasa_id?: string;
        title?: string;
        photographer?: string;
        secondary_creator?: string;
        center?: string;
        date_created?: string;
      }>;
      links?: Array<{
        rel?: string;
        href?: string;
        width?: number;
        height?: number;
        size?: number;
      }>;
    }>;
  };
}

interface NasaAssetResponse {
  collection?: {
    items?: Array<{ href?: string }>;
  };
}

function upgradeNasaHttps(rawUrl: string): string {
  return rawUrl.replace(
    /^http:\/\/images-assets\.nasa\.gov\//i,
    "https://images-assets.nasa.gov/",
  );
}

function cleanNasaTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^NASA\s*[:\-–—]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
}

async function resolveNasa(
  uid: string,
  nasaId: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^[a-z0-9._:-]{2,88}$/i.test(nasaId)) return null;
  const encodedId = encodeURIComponent(nasaId);

  const [searchRes, assetRes] = await Promise.all([
    fetchJsonSafe<NasaSearchResponse>(
      `https://images-api.nasa.gov/search?nasa_id=${encodedId}`,
      { signal },
    ),
    fetchJsonSafe<NasaAssetResponse | string[]>(
      `https://images-api.nasa.gov/asset/${encodedId}`,
      { signal },
    ),
  ]);

  const rawAssetUrls: string[] = Array.isArray(assetRes)
    ? assetRes.map((v) => upgradeNasaHttps(String(v).trim()))
    : (assetRes?.collection?.items ?? []).map((item) =>
        upgradeNasaHttps(String(item?.href ?? "").trim()),
      );

  const allowedAssets = rawAssetUrls.filter(
    (u) => Boolean(u) && isAllowedProxyUrl(u).ok,
  );

  const pickAsset = (re: RegExp): string =>
    allowedAssets.find((u) => re.test(u.toLowerCase())) ?? "";

  const origJpg = pickAsset(/~orig\.jpe?g$/);
  const origPng = pickAsset(/~orig\.png$/);
  const largeJpg = pickAsset(/~large\.jpe?g$/);
  const largePng = pickAsset(/~large\.png$/);
  const mediumJpg = pickAsset(/~medium\.jpe?g$/);
  const fallbackRaster = pickAsset(/(?<!~thumb)\.(?:jpe?g|png)$/);

  const isOrig = Boolean(origJpg || origPng);
  const imgUrl =
    origJpg || origPng || largeJpg || largePng || mediumJpg || fallbackRaster;
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const entry = searchRes?.collection?.items?.[0];
  const meta = entry?.data?.[0];

  const assetThumb = pickAsset(/~thumb\.jpe?g$/) || mediumJpg;
  let previewThumb = "";
  for (const lnk of entry?.links ?? []) {
    if (lnk.rel === "preview" && lnk.href) {
      const upgraded = upgradeNasaHttps(String(lnk.href).trim());
      if (isAllowedProxyUrl(upgraded).ok) {
        previewThumb = upgraded;
        break;
      }
    }
  }
  const thumbUrl = assetThumb || previewThumb || imgUrl;

  const rawTitle = String(meta?.title ?? nasaId).trim();
  const title = cleanNasaTitle(rawTitle) || nasaId;
  const credit = String(
    meta?.photographer || meta?.secondary_creator || meta?.center || "NASA",
  ).trim();
  const era = parseCreatedEra(meta?.date_created);
  const ext = fileExtFromUrl(imgUrl, ".jpg");

  let width: number | undefined;
  let height: number | undefined;
  let fileSize: number | undefined;
  const imgUrlLower = imgUrl.toLowerCase();
  const matchedLink =
    (entry?.links ?? []).find(
      (lnk) =>
        lnk.href &&
        upgradeNasaHttps(String(lnk.href).trim()).toLowerCase() === imgUrlLower,
    ) ??
    (isOrig
      ? (entry?.links ?? []).find(
          (lnk) => String(lnk.rel ?? "").toLowerCase() === "canonical",
        )
      : (entry?.links ?? []).find((lnk) =>
          /~large\.(?:jpe?g|png)$/i.test(String(lnk.href ?? "")),
        ));

  if (matchedLink) {
    const lw = Number(matchedLink.width ?? 0);
    const lh = Number(matchedLink.height ?? 0);
    const ls = Number(matchedLink.size ?? 0);
    if (lw > 0 && lh > 0) {
      width = lw;
      height = lh;
    }
    if (ls > 0) {
      fileSize = ls;
    }
  }

  return {
    uid,
    title,
    filename: `nasa-${sanitizeSlug(nasaId, 48)}${ext}`,
    url: imgUrl,
    thumbUrl,
    provider: "nasa",
    resolutionHint:
      width && height ? `${width}x${height}` : isOrig ? "4K+ NASA" : "NASA Large",
    width,
    height,
    fileSize,
    preScore: isOrig ? 86 : 80,
    license: "Public Domain (NASA)",
    attribution: credit,
    sourceUrl: `https://images.nasa.gov/details/${encodedId}`,
    provenance: {
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      fileSizeBytes: fileSize,
      providerCategory: "space",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Wikimedia Commons (`wm-<hash>` + `wf`)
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
    Categories?: { value?: string };
    DateTimeOriginal?: { value?: string };
  };
  metadata?: Array<{ name?: string; value?: unknown }>;
}

interface WikimediaQueryResponse {
  query?: {
    pages?: Record<
      string,
      {
        missing?: string;
        title?: string;
        imageinfo?: WikimediaImageInfo[];
      }
    >;
  };
}

const WIKIMEDIA_JURIED_RE = /\b(Featured pictures|Quality images)\b/i;
const WIKIMEDIA_FINE_ART_CATEGORY_RE =
  /\b(paintings?|ukiyo-e|woodblock|watercolors?|artwork|fine\s+art|frescoes?|drawings?|engraving|museum|pd-art|oil\s+on\s+canvas|impressionis(?:m|t))\b/i;
const WIKIMEDIA_SPACE_CATEGORY_RE =
  /\b(astronomy|nebula|nebulae|galaxy|galaxies|astrophotography|space)\b/i;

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

async function resolveWikimedia(
  uid: string,
  wfRaw: string | null | undefined,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  const wf = sanitizeWikimediaFilename(wfRaw);
  if (!wf) return null;

  const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=File:${encodeURIComponent(wf)}&prop=imageinfo&iiprop=url|size|mime|extmetadata|metadata&iiurlwidth=960&format=json&origin=*`;

  const res = await fetchJsonSafe<WikimediaQueryResponse>(apiUrl, { signal });
  const pages = res?.query?.pages;
  if (!pages) return null;

  const page = Object.values(pages).find(
    (p) => p && p.missing === undefined && Array.isArray(p.imageinfo) && p.imageinfo.length > 0,
  );
  const ii = page?.imageinfo?.[0];
  if (!page || !ii) return null;

  const imgUrl = String(ii.url ?? "").trim();
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const mime = String(ii.mime ?? "").toLowerCase();
  if (mime && mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") {
    return null;
  }

  const width = Number(ii.width ?? 0) || undefined;
  const height = Number(ii.height ?? 0) || undefined;
  const fileSize = Number(ii.size ?? 0) || undefined;
  const rawThumb = String(ii.thumburl ?? "").trim();
  const thumbUrl =
    rawThumb && isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

  const extMeta = ii.extmetadata ?? {};
  const categoriesStr = stripHtml(extMeta.Categories?.value ?? "");
  const wikimediaCategories = categoriesStr
    .split("|")
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, 8);

  const licenseShort = stripHtml(extMeta.LicenseShortName?.value ?? "");
  const usageTerms = stripHtml(extMeta.UsageTerms?.value ?? "");
  const license = licenseShort || usageTerms || undefined;
  const licenseUrl = normalizeHttpUrlToHttps(
    stripHtml(extMeta.LicenseUrl?.value ?? ""),
    { allowProtocolRelative: true },
  );

  const rawArtistHtml = extMeta.Artist?.value ?? "";
  const artistStr = stripHtml(rawArtistHtml);
  const rawCreditHtml = extMeta.Credit?.value ?? "";
  const creditStr = stripHtml(rawCreditHtml);
  const attribution = (artistStr || creditStr).slice(0, 160).trim() || undefined;
  const authorUrl = artistStr
    ? extractFirstHrefFromHtml(rawArtistHtml)
    : extractFirstHrefFromHtml(rawCreditHtml);
  const sourceUrl =
    normalizeHttpUrlToHttps(ii.descriptionurl) ||
    `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(wf)}`;

  const camera = extractWikimediaCamera(ii.metadata);
  const rawDate = extractWikimediaDate(
    ii.metadata,
    extMeta.DateTimeOriginal?.value,
  );
  const era = parseCreatedEra(rawDate);
  const isHumanJuried = WIKIMEDIA_JURIED_RE.test(categoriesStr);
  const providerCategory: ProvenanceInfo["providerCategory"] =
    WIKIMEDIA_FINE_ART_CATEGORY_RE.test(categoriesStr)
      ? "fine-art"
      : WIKIMEDIA_SPACE_CATEGORY_RE.test(categoriesStr)
        ? "space"
        : "general";

  const title = cleanWikimediaTitle(page.title ?? wf) || wf;
  const ext =
    mime === "image/png"
      ? ".png"
      : mime === "image/webp"
        ? ".webp"
        : fileExtFromUrl(imgUrl, ".jpg");
  const hashPart = sanitizeSlug(uid.slice(3), 32);

  return {
    uid,
    title,
    filename: `wikimedia-${hashPart}${ext}`,
    url: imgUrl,
    thumbUrl,
    provider: "wikimedia",
    resolutionHint: width && height ? `${width}x${height}` : "Wikimedia",
    width,
    height,
    fileSize,
    preScore: isHumanJuried ? 90 : 82,
    license,
    licenseUrl,
    attribution,
    authorUrl,
    sourceUrl,
    provenance: {
      camera,
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      isHumanJuried,
      fileSizeBytes: fileSize,
      providerCategory,
      wikimediaCategories:
        wikimediaCategories.length > 0 ? wikimediaCategories : undefined,
      detectedProfile: providerCategory === "fine-art" ? "art" : "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 8. Pexels (`px-<id>` / `pexels-<id>`)
// ---------------------------------------------------------------------------

interface PexelsPhotoResponse {
  id?: number | string;
  width?: number;
  height?: number;
  alt?: string;
  photographer?: string;
  photographer_url?: string;
  url?: string;
  avg_color?: string;
  src?: { original?: string; large?: string; medium?: string };
}

async function resolvePexels(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^\d{1,12}$/.test(id)) return null;
  const apiKey = (process.env.PEXELS_API_KEY ?? "").trim();
  if (!apiKey) return null;

  const p = await fetchJsonSafe<PexelsPhotoResponse>(
    `https://api.pexels.com/v1/photos/${encodeURIComponent(id)}`,
    {
      headers: { Authorization: apiKey },
      signal,
    },
  );
  if (!p) return null;

  const imgUrl = String(p.src?.original ?? "").trim();
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const rawThumb = String(p.src?.large || p.src?.medium || imgUrl).trim();
  const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;
  const width = Number(p.width ?? 0) || undefined;
  const height = Number(p.height ?? 0) || undefined;
  const alt = String(p.alt ?? "").trim();
  const avgColor = String(p.avg_color ?? "").trim();

  return {
    uid,
    title: alt ? `Pexels: ${alt.slice(0, 48)}` : `Pexels #${id}`,
    filename: `pexels-${id}.jpg`,
    url: imgUrl,
    thumbUrl,
    provider: "pexels",
    resolutionHint: width && height ? `${width}x${height}` : "Pexels",
    width,
    height,
    preScore: 86,
    colors: /^#[0-9a-f]{6}$/i.test(avgColor) ? [avgColor.toLowerCase()] : undefined,
    license: "Pexels License",
    attribution: String(p.photographer ?? "").trim() || undefined,
    authorUrl: normalizeHttpUrlToHttps(p.photographer_url),
    sourceUrl: normalizeHttpUrlToHttps(p.url) || "https://www.pexels.com",
    provenance: {
      providerCategory: "general",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 9. Unsplash (`un-<id>` / `unsplash-<id>`)
// ---------------------------------------------------------------------------

interface UnsplashPhotoResponse {
  id?: string;
  width?: number;
  height?: number;
  alt_description?: string | null;
  description?: string | null;
  color?: string | null;
  created_at?: string;
  exif?: { make?: string | null; model?: string | null; name?: string | null };
  urls?: { raw?: string; full?: string; regular?: string; small?: string };
  links?: { html?: string; download_location?: string };
  user?: {
    name?: string;
    username?: string;
    links?: { html?: string };
  };
}

async function resolveUnsplash(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^[a-zA-Z0-9_-]{3,48}$/.test(id)) return null;
  const apiKey = (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  if (!apiKey) return null;

  const u = await fetchJsonSafe<UnsplashPhotoResponse>(
    `https://api.unsplash.com/photos/${encodeURIComponent(id)}`,
    {
      headers: {
        Authorization: `Client-ID ${apiKey}`,
        "Accept-Version": "v1",
      },
      signal,
    },
  );
  if (!u) return null;

  const width = Number(u.width ?? 0) || undefined;
  const height = Number(u.height ?? 0) || undefined;
  const rawUrl = String(u.urls?.raw ?? "").trim();

  let imgUrl = "";
  if (rawUrl) {
    const sep = rawUrl.includes("?") ? "&" : "?";
    const isPortrait = Boolean(width && height && height > width);
    const dimParam = isPortrait ? "h=2560" : "w=3840";
    imgUrl = `${rawUrl}${sep}${dimParam}&q=92&fm=jpg`;
  } else {
    imgUrl = String(u.urls?.full || u.urls?.regular || "").trim();
  }
  if (!imgUrl || !isAllowedProxyUrl(imgUrl).ok) return null;

  const rawThumb = String(u.urls?.small || u.urls?.regular || imgUrl).trim();
  const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

  const rawAuthorUrl =
    String(u.user?.links?.html ?? "").trim() ||
    (u.user?.username && String(u.user.username).trim()
      ? `https://unsplash.com/@${encodeURIComponent(String(u.user.username).trim().replace(/^@+/, ""))}`
      : "");
  const authorUrl = appendUnsplashUtm(rawAuthorUrl);

  const rawPhotoUrl =
    String(u.links?.html ?? "").trim() ||
    `https://unsplash.com/photos/${encodeURIComponent(id)}`;
  const sourceUrl = appendUnsplashUtm(rawPhotoUrl);

  const alt = String(u.alt_description || u.description || "").trim();
  const camera =
    String(u.exif?.name ?? "").trim() ||
    [u.exif?.make, u.exif?.model]
      .map((s) => String(s ?? "").trim())
      .filter(Boolean)
      .join(" ") ||
    undefined;
  const era = parseCreatedEra(u.created_at);
  const color = String(u.color ?? "").trim();

  return {
    uid,
    title: alt ? `Unsplash: ${alt.slice(0, 48)}` : `Unsplash #${id}`,
    filename: `unsplash-${sanitizeSlug(id, 32)}.jpg`,
    url: imgUrl,
    thumbUrl,
    provider: "unsplash",
    resolutionHint: width && height ? `${width}x${height}` : "Unsplash",
    width,
    height,
    preScore: 87,
    colors: /^#[0-9a-f]{6}$/i.test(color) ? [color.toLowerCase()] : undefined,
    license: "Unsplash License",
    attribution: String(u.user?.name ?? "").trim() || undefined,
    authorUrl,
    sourceUrl,
    downloadLocation:
      String(u.links?.download_location ?? "").trim() || undefined,
    provenance: {
      camera,
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      providerCategory: "general",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 10. Pixabay (`pxb-<id>`)
// ---------------------------------------------------------------------------

interface PixabayHit {
  id?: number | string;
  pageURL?: string;
  tags?: string;
  imageURL?: string;
  fullHDURL?: string;
  largeImageURL?: string;
  webformatURL?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageSize?: number;
  user?: string;
}

interface PixabayResponse {
  hits?: PixabayHit[];
}

async function resolvePixabay(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^\d{1,16}$/.test(id)) return null;
  const apiKey = (process.env.PIXABAY_API_KEY ?? "").trim();
  if (!apiKey) return null;

  const res = await fetchJsonSafe<PixabayResponse>(
    `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(id)}`,
    { signal },
  );
  const hit = res?.hits?.[0];
  if (!hit) return null;

  const imgUrl =
    [
      String(hit.imageURL ?? "").trim(),
      String(hit.fullHDURL ?? "").trim(),
      String(hit.largeImageURL ?? "").trim(),
    ].find((u) => Boolean(u) && isAllowedProxyUrl(u).ok) ?? "";
  if (!imgUrl) return null;

  const rawThumb =
    String(hit.webformatURL ?? "").trim() ||
    String(hit.largeImageURL ?? "").trim() ||
    imgUrl;
  const thumbUrl = isAllowedProxyUrl(rawThumb).ok ? rawThumb : imgUrl;

  const width = Number(hit.imageWidth ?? 0) || undefined;
  const height = Number(hit.imageHeight ?? 0) || undefined;
  const fileSize = Number(hit.imageSize ?? 0) || undefined;
  const tagList = String(hit.tags ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const title = buildTagTitle(tagList, GENERIC_TAGS, `Pixabay #${id}`);
  const user = String(hit.user ?? "").trim() || undefined;
  const ext = fileExtFromUrl(imgUrl, ".jpg");

  return {
    uid,
    title,
    filename: `pixabay-${sanitizeSlug(id, 32)}${ext}`,
    url: imgUrl,
    thumbUrl,
    provider: "pixabay",
    resolutionHint: width && height ? `${width}x${height}` : "Pixabay",
    width,
    height,
    fileSize,
    preScore: 84,
    license: "Pixabay Content License",
    licenseUrl: "https://pixabay.com/service/license-summary/",
    attribution: user,
    sourceUrl: normalizeHttpUrlToHttps(hit.pageURL) || "https://pixabay.com",
    provenance: {
      uploader: user,
      tagsVerified: tagList.length > 0,
      tags: tagList.length > 0 ? tagList.slice(0, 6) : undefined,
      fileSizeBytes: fileSize,
      providerCategory: "general",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// 11. Flickr (`flk-<id>`)
// ---------------------------------------------------------------------------

interface FlickrGetInfoResponse {
  stat?: string;
  photo?: {
    id?: string;
    license?: string | number;
    owner?: { nsid?: string; username?: string; realname?: string };
    title?: { _content?: string };
    dates?: { taken?: string };
    tags?: { tag?: Array<{ raw?: string; _content?: string }> };
    urls?: { url?: Array<{ type?: string; _content?: string }> };
  };
}

interface FlickrSizeEntry {
  label?: string;
  width?: number | string;
  height?: number | string;
  source?: string;
  media?: string;
}

interface FlickrGetSizesResponse {
  stat?: string;
  sizes?: {
    size?: FlickrSizeEntry[];
  };
}

const FLICKR_LICENSE_MAP: Readonly<
  Record<string, { label: string; url: string }>
> = {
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

async function resolveFlickr(
  uid: string,
  id: string,
  signal?: AbortSignal,
): Promise<DiscoveryCandidate | null> {
  if (!/^\d{1,20}$/.test(id)) return null;
  const apiKey = (process.env.FLICKR_API_KEY ?? "").trim();
  if (!apiKey) return null;

  const baseParams = `api_key=${encodeURIComponent(apiKey)}&photo_id=${encodeURIComponent(id)}&format=json&nojsoncallback=1`;
  const [infoRes, sizesRes] = await Promise.all([
    fetchJsonSafe<FlickrGetInfoResponse>(
      `https://www.flickr.com/services/rest/?method=flickr.photos.getInfo&${baseParams}`,
      { signal },
    ),
    fetchJsonSafe<FlickrGetSizesResponse>(
      `https://www.flickr.com/services/rest/?method=flickr.photos.getSizes&${baseParams}`,
      { signal },
    ),
  ]);

  if (!sizesRes || sizesRes.stat === "fail") return null;
  const sizes = sizesRes.sizes?.size ?? [];
  if (sizes.length === 0) return null;

  const allowedPhotoSizes = sizes
    .filter((s) => {
      if (s.media === "video") return false;
      const src = String(s.source ?? "").trim();
      return Boolean(src) && isAllowedProxyUrl(src).ok;
    })
    .map((s) => ({
      source: String(s.source ?? "").trim(),
      width: Number(s.width ?? 0) || 0,
      height: Number(s.height ?? 0) || 0,
      isJpeg: /\.jpe?g(?:$|\?)/i.test(String(s.source ?? "")),
    }));

  if (allowedPhotoSizes.length === 0) return null;

  const jpegSizes = allowedPhotoSizes.filter((s) => s.isJpeg);
  const pool = jpegSizes.length > 0 ? jpegSizes : allowedPhotoSizes;
  pool.sort((a, b) => b.width * b.height - a.width * a.height);
  const largest = pool[0];

  const thumbCandidate =
    pool
      .filter((s) => s.width >= 640 && s.width <= 1600)
      .sort((a, b) => Math.abs(a.width - 1024) - Math.abs(b.width - 1024))[0] ??
    largest;

  const photo = infoRes?.stat !== "fail" ? infoRes?.photo : undefined;
  const rawTitle = stripHtml(String(photo?.title?._content ?? "")).slice(0, 72);
  const title = rawTitle || `Flickr #${id}`;
  const ownerNsid = String(photo?.owner?.nsid ?? "").trim();
  const attribution =
    String(photo?.owner?.realname || photo?.owner?.username || "").trim() ||
    undefined;
  const pageUrl = photo?.urls?.url?.find((u) => u.type === "photopage")?._content;
  const sourceUrl =
    normalizeHttpUrlToHttps(pageUrl) ||
    (ownerNsid
      ? `https://www.flickr.com/photos/${encodeURIComponent(ownerNsid)}/${encodeURIComponent(id)}`
      : `https://www.flickr.com/photo.gne?id=${encodeURIComponent(id)}`);
  const licenseInfo = FLICKR_LICENSE_MAP[String(photo?.license ?? "").trim()];
  const tags = (photo?.tags?.tag ?? [])
    .map((t) => String(t.raw || t._content || "").trim())
    .filter(Boolean);
  const era = parseCreatedEra(photo?.dates?.taken);
  const ext = fileExtFromUrl(largest.source, ".jpg");

  return {
    uid,
    title,
    filename: `flickr-${sanitizeSlug(id, 32)}${ext}`,
    url: largest.source,
    thumbUrl: thumbCandidate.source,
    provider: "flickr",
    resolutionHint:
      largest.width > 0 && largest.height > 0
        ? `${largest.width}x${largest.height}`
        : "Flickr",
    width: largest.width || undefined,
    height: largest.height || undefined,
    preScore: 86,
    license: licenseInfo?.label ?? "Flickr Creative Commons",
    licenseUrl: licenseInfo?.url,
    attribution,
    authorUrl: ownerNsid
      ? `https://www.flickr.com/photos/${encodeURIComponent(ownerNsid)}/`
      : undefined,
    sourceUrl,
    provenance: {
      createdYear: era.createdYear,
      isPreAiEra: era.isPreAiEra,
      tagsVerified: tags.length > 0,
      tags: tags.length > 0 ? tags.slice(0, 8) : undefined,
      providerCategory: "general",
      detectedProfile: "photo",
    },
  };
}

// ---------------------------------------------------------------------------
// Public Resolver Entrypoint
// ---------------------------------------------------------------------------

export async function resolveWallpaperByUid(
  uid: string,
  opts?: { wf?: string | null; signal?: AbortSignal },
): Promise<DiscoveryCandidate | null> {
  const cleanUid = sanitizeWallpaperUid(uid);
  if (!cleanUid) return null;
  if (opts?.signal?.aborted) return null;

  const cleanWf = cleanUid.startsWith("wm-")
    ? sanitizeWikimediaFilename(opts?.wf)
    : null;
  const cacheKey = cleanUid.startsWith("wm-")
    ? `${cleanUid}::${cleanWf ?? ""}`
    : cleanUid;

  const cached = getCachedCandidate(cacheKey);
  if (cached) return cached;

  let resolved: DiscoveryCandidate | null = null;

  try {
    if (cleanUid.startsWith("wh-")) {
      resolved = await resolveWallhaven(cleanUid, cleanUid.slice(3), opts?.signal);
    } else if (cleanUid.startsWith("ba-")) {
      resolved = await resolveBlenderArtists(
        cleanUid,
        cleanUid.slice(3),
        opts?.signal,
      );
    } else if (cleanUid.startsWith("esa-")) {
      const m = /^esa-(webb|hubble|eso)-([a-z0-9_-]{2,48})$/i.exec(cleanUid);
      if (m) {
        resolved = await resolveEsa(
          cleanUid,
          m[1].toLowerCase() as EsaAgency,
          m[2],
          opts?.signal,
        );
      }
    } else if (cleanUid.startsWith("kn-")) {
      resolved = await resolveKonachan(cleanUid, cleanUid.slice(3), opts?.signal);
    } else if (cleanUid.startsWith("cma-")) {
      resolved = await resolveCleveland(cleanUid, cleanUid.slice(4), opts?.signal);
    } else if (cleanUid.startsWith("nasa-")) {
      resolved = await resolveNasa(cleanUid, cleanUid.slice(5), opts?.signal);
    } else if (cleanUid.startsWith("wm-")) {
      resolved = await resolveWikimedia(cleanUid, cleanWf, opts?.signal);
    } else if (cleanUid.startsWith("px-")) {
      resolved = await resolvePexels(cleanUid, cleanUid.slice(3), opts?.signal);
    } else if (cleanUid.startsWith("pexels-")) {
      resolved = await resolvePexels(cleanUid, cleanUid.slice(7), opts?.signal);
    } else if (cleanUid.startsWith("un-")) {
      resolved = await resolveUnsplash(cleanUid, cleanUid.slice(3), opts?.signal);
    } else if (cleanUid.startsWith("unsplash-")) {
      resolved = await resolveUnsplash(cleanUid, cleanUid.slice(9), opts?.signal);
    } else if (cleanUid.startsWith("pxb-")) {
      resolved = await resolvePixabay(cleanUid, cleanUid.slice(4), opts?.signal);
    } else if (cleanUid.startsWith("flk-")) {
      resolved = await resolveFlickr(cleanUid, cleanUid.slice(4), opts?.signal);
    }
  } catch {
    return null;
  }

  const safeCandidate = finalizeCandidate(resolved);
  if (safeCandidate) {
    setCachedCandidate(cacheKey, safeCandidate);
  }
  return safeCandidate;
}
