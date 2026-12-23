import { NextRequest, NextResponse } from "next/server";
import type {
  AspectRatioId,
  DiscoverIntent,
  DiscoverQueryPayload,
  MediaProfileFilter,
  Polarity,
  ProviderId,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";
import { discoverWallpapers } from "@/lib/discovery/providers";

export const runtime = "nodejs";

const VALID_PROVIDERS = new Set<ProviderId>([
  "wallhaven",
  "wikimedia",
  "nasa",
  "esa",
  "blenderartists",
  "pexels",
  "unsplash",
  "pixabay",
  "flickr",
  "cleveland",
  "konachan",
]);

const VALID_ASPECT_RATIOS = new Set<AspectRatioId>(["16:9", "16:10", "21:9", "9:19.5"]);
const VALID_TONES = new Set<ToneFilter>(["any", "dark", "oled", "light"]);
const VALID_MEDIA_PROFILES = new Set<MediaProfileFilter>([
  "auto",
  "photo",
  "anime",
  "art",
  "digital",
]);

const DEFAULT_DARK_PALETTE = ["#000000", "#0b0e18", "#5b6ee1", "#8c5cd6", "#00d4ff"];
const DEFAULT_LIGHT_PALETTE = ["#f8f1ee", "#efe7df", "#8f3d38", "#775652", "#2a2523"];

const CURATED_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400",
};
const SEARCH_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600",
};

function getCacheHeaders(intent?: DiscoverIntent): Record<string, string> {
  return intent === "curated" ? CURATED_CACHE_HEADERS : SEARCH_CACHE_HEADERS;
}

function clampStr(val: unknown, maxLen = 120): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim().replace(/[\x00-\x1f\x7f]/g, "");
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function clampLimit(val: unknown, fallback = 24): number {
  const num = typeof val === "number" ? val : Number.parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(60, Math.floor(num)));
}

function sanitizeIntent(val: unknown, hasQuery: boolean): DiscoverIntent {
  if (typeof val === "string") {
    const clean = val.trim().toLowerCase();
    if (clean === "curated") return "curated";
    if (clean === "search") return "search";
  }
  return hasQuery ? "search" : "curated";
}

function clampPage(val: unknown, fallback = 1): number {
  const num = typeof val === "number" ? val : Number.parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(10, Math.floor(num)));
}

function sanitizePolarity(val: unknown): Polarity | undefined {
  if (val === "light") return "light";
  if (val === "dark") return "dark";
  return undefined;
}

function sanitizeTone(val: unknown): ToneFilter | undefined {
  if (typeof val === "string" && VALID_TONES.has(val as ToneFilter)) {
    return val as ToneFilter;
  }
  return undefined;
}

function sanitizeColorHex(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(trimmed)) return undefined;
  return `#${trimmed.toLowerCase()}`;
}

function sanitizeMinResolution(val: unknown): ResolutionTier {
  return val === "2k" ? "2k" : "4k";
}

function sanitizeStrictAiFilter(val: unknown): boolean {
  if (val === false || val === "false" || val === "0") return false;
  return true;
}

function sanitizeMediaProfile(val: unknown): MediaProfileFilter | undefined {
  if (typeof val === "string") {
    const clean = val.trim().toLowerCase() as MediaProfileFilter;
    if (VALID_MEDIA_PROFILES.has(clean)) {
      return clean;
    }
  }
  return undefined;
}

function sanitizeAllowSketchy(val: unknown): boolean {
  return val === true || val === "true" || val === "1";
}

function sanitizeLikeWallhavenId(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  if (!/^[a-z0-9]{4,16}$/i.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeAspectRatio(val: unknown): AspectRatioId {
  if (typeof val === "string" && VALID_ASPECT_RATIOS.has(val as AspectRatioId)) {
    return val as AspectRatioId;
  }
  return "16:9";
}

function sanitizePalette(
  val: unknown,
  explicitPolarity: Polarity | undefined,
  tone: ToneFilter | undefined,
): string[] | undefined {
  const out: string[] = [];
  if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
        out.push(trimmed.startsWith("#") ? trimmed : `#${trimmed}`);
        if (out.length >= 16) break;
      }
    }
  }
  if (out.length > 0) {
    return out;
  }
  if (tone === "any") {
    return undefined;
  }
  if (explicitPolarity) {
    return explicitPolarity === "light" ? [...DEFAULT_LIGHT_PALETTE] : [...DEFAULT_DARK_PALETTE];
  }
  return undefined;
}

function sanitizeLumaRange(val: unknown): [number, number] | undefined {
  if (!Array.isArray(val) || val.length !== 2) return undefined;
  const a = Number(val[0]);
  const b = Number(val[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
  const lo = Math.max(0, Math.min(1, Math.min(a, b)));
  const hi = Math.max(0, Math.min(1, Math.max(a, b)));
  return [lo, hi];
}

function sanitizeSources(val: unknown): ProviderId[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: ProviderId[] = [];
  for (const item of val) {
    if (typeof item === "string" && VALID_PROVIDERS.has(item as ProviderId)) {
      if (!out.includes(item as ProviderId)) {
        out.push(item as ProviderId);
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeWallhavenQueries(val: unknown): Array<[string, string]> | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: Array<[string, string]> = [];
  for (const pair of val) {
    if (!Array.isArray(pair) || pair.length < 1) continue;
    const q = clampStr(pair[0], 120);
    if (!q) continue;
    const rawColor = typeof pair[1] === "string" ? pair[1].trim().replace(/^#/, "") : "";
    const color = /^[0-9a-f]{6}$/i.test(rawColor) ? rawColor.toLowerCase() : "";
    out.push([q, color]);
    if (out.length >= 4) break;
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeStringList(val: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: string[] = [];
  for (const item of val) {
    const cleaned = clampStr(item, maxLen);
    if (cleaned) {
      out.push(cleaned);
      if (out.length >= maxItems) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseDiscoverBody(raw: unknown): DiscoverQueryPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const polarity = sanitizePolarity(obj.polarity);
  const tone = sanitizeTone(obj.tone);
  const query = clampStr(obj.query, 120);

  return {
    intent: sanitizeIntent(obj.intent, Boolean(query)),
    palette: sanitizePalette(obj.palette, polarity, tone),
    polarity,
    tone,
    mediaProfile: sanitizeMediaProfile(obj.mediaProfile),
    allowSketchy: sanitizeAllowSketchy(obj.allowSketchy),
    likeWallhavenId: sanitizeLikeWallhavenId(obj.likeWallhavenId),
    colorHex: sanitizeColorHex(obj.colorHex),
    lumaRange: sanitizeLumaRange(obj.lumaRange),
    sources: sanitizeSources(obj.sources),
    query,
    wallhavenQueries: sanitizeWallhavenQueries(obj.wallhavenQueries),
    wikimediaCategories: sanitizeStringList(obj.wikimediaCategories, 5, 120),
    nasaQuery: clampStr(obj.nasaQuery, 120),
    optionalQuery: clampStr(obj.optionalQuery, 120),
    aspectRatio: sanitizeAspectRatio(obj.aspectRatio),
    minResolution: sanitizeMinResolution(obj.minResolution),
    page: clampPage(obj.page, 1),
    strictAiFilter: sanitizeStrictAiFilter(obj.strictAiFilter),
    limit: clampLimit(obj.limit, 24),
    excludeUids: sanitizeStringList(obj.excludeUids, 500, 120),
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const payload = parseDiscoverBody(rawBody);
  if (!payload) {
    return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  try {
    const result = await discoverWallpapers(payload);
    return NextResponse.json(result, { status: 200, headers: getCacheHeaders(payload.intent) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Discovery failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(req.url);

  if (searchParams.get("health") === "1" || searchParams.get("health") === "true") {
    return NextResponse.json(
      {
        ok: true,
        keyedProvidersAvailable: {
          wallhavenKey: Boolean((process.env.WALLHAVEN_API_KEY ?? "").trim()),
          pexels: Boolean((process.env.PEXELS_API_KEY ?? "").trim()),
          unsplash: Boolean((process.env.UNSPLASH_ACCESS_KEY ?? "").trim()),
          pixabay: Boolean((process.env.PIXABAY_API_KEY ?? "").trim()),
          flickr: Boolean((process.env.FLICKR_API_KEY ?? "").trim()),
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const polarity = sanitizePolarity(searchParams.get("polarity"));
  const tone = sanitizeTone(searchParams.get("tone"));
  const sourcesParam = searchParams.get("sources");
  const sources = sourcesParam
    ? sanitizeSources(
        sourcesParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : undefined;

  const query = clampStr(searchParams.get("q") ?? searchParams.get("query"), 120);
  const payload: DiscoverQueryPayload = {
    intent: sanitizeIntent(searchParams.get("intent"), Boolean(query)),
    palette: sanitizePalette(undefined, polarity, tone),
    polarity,
    tone,
    mediaProfile: sanitizeMediaProfile(searchParams.get("mediaProfile")),
    allowSketchy: sanitizeAllowSketchy(searchParams.get("allowSketchy")),
    likeWallhavenId: sanitizeLikeWallhavenId(
      searchParams.get("likeWallhavenId") ?? searchParams.get("like"),
    ),
    colorHex: sanitizeColorHex(searchParams.get("colorHex") ?? searchParams.get("color")),
    query,
    sources,
    aspectRatio: sanitizeAspectRatio(searchParams.get("aspectRatio")),
    minResolution: sanitizeMinResolution(searchParams.get("minResolution")),
    page: clampPage(searchParams.get("page"), 1),
    strictAiFilter: sanitizeStrictAiFilter(searchParams.get("strictAiFilter")),
    limit: clampLimit(searchParams.get("limit"), 24),
  };

  try {
    const result = await discoverWallpapers(payload);
    return NextResponse.json(result, { status: 200, headers: getCacheHeaders(payload.intent) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Discovery failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
