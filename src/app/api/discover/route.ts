import { NextRequest, NextResponse } from "next/server";
import type { AspectRatioId, DiscoverQueryPayload, Polarity, ProviderId } from "@/lib/types";
import { discoverWallpapers } from "@/lib/discovery/providers";

export const runtime = "nodejs";

const VALID_PROVIDERS = new Set<ProviderId>([
  "wallhaven",
  "wikimedia",
  "nasa",
  "pexels",
  "unsplash",
]);

const VALID_ASPECT_RATIOS = new Set<AspectRatioId>(["16:9", "16:10", "21:9", "9:19.5"]);

const DEFAULT_DARK_PALETTE = ["#000000", "#0b0e18", "#5b6ee1", "#8c5cd6", "#00d4ff"];
const DEFAULT_LIGHT_PALETTE = ["#f8f1ee", "#efe7df", "#8f3d38", "#775652", "#2a2523"];

const CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
};

function clampStr(val: unknown, maxLen = 120): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim().replace(/[\x00-\x1f\x7f]/g, "");
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function clampLimit(val: unknown, fallback = 18): number {
  const num = typeof val === "number" ? val : Number.parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(36, Math.floor(num)));
}

function sanitizePolarity(val: unknown): Polarity {
  return val === "light" ? "light" : "dark";
}

function sanitizeAspectRatio(val: unknown): AspectRatioId {
  if (typeof val === "string" && VALID_ASPECT_RATIOS.has(val as AspectRatioId)) {
    return val as AspectRatioId;
  }
  return "16:9";
}

function sanitizePalette(val: unknown, polarity: Polarity): string[] {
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
  if (out.length === 0) {
    return polarity === "light" ? [...DEFAULT_LIGHT_PALETTE] : [...DEFAULT_DARK_PALETTE];
  }
  return out;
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

  return {
    palette: sanitizePalette(obj.palette, polarity),
    polarity,
    lumaRange: sanitizeLumaRange(obj.lumaRange),
    sources: sanitizeSources(obj.sources),
    query: clampStr(obj.query, 120),
    wallhavenQueries: sanitizeWallhavenQueries(obj.wallhavenQueries),
    wikimediaCategories: sanitizeStringList(obj.wikimediaCategories, 5, 120),
    nasaQuery: clampStr(obj.nasaQuery, 120),
    optionalQuery: clampStr(obj.optionalQuery, 120),
    aspectRatio: sanitizeAspectRatio(obj.aspectRatio),
    limit: clampLimit(obj.limit, 18),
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
    return NextResponse.json(result, { status: 200, headers: CACHE_HEADERS });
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
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const polarity = sanitizePolarity(searchParams.get("polarity"));
  const sourcesParam = searchParams.get("sources");
  const sources = sourcesParam
    ? sanitizeSources(
        sourcesParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : undefined;

  const payload: DiscoverQueryPayload = {
    palette: polarity === "light" ? [...DEFAULT_LIGHT_PALETTE] : [...DEFAULT_DARK_PALETTE],
    polarity,
    query: clampStr(searchParams.get("q") ?? searchParams.get("query"), 120),
    sources,
    aspectRatio: sanitizeAspectRatio(searchParams.get("aspectRatio")),
    limit: clampLimit(searchParams.get("limit"), 12),
  };

  try {
    const result = await discoverWallpapers(payload);
    return NextResponse.json(result, { status: 200, headers: CACHE_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Discovery failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
