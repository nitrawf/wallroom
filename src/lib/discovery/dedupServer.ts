import type { DiscoveryCandidate } from "@/lib/types";
import { isAllowedProxyUrl } from "@/lib/discovery/filters";
import {
  deduplicateCandidatesPerceptually,
  dhashFromGray9x8,
  type DualDhash,
} from "@/lib/discovery/dedup";

const MAX_THUMB_HASH_CACHE = 3000;
const THUMB_HASH_TTL_MS = 24 * 60 * 60 * 1000;
const THUMB_FETCH_TIMEOUT_MS = 2_000;
const ENRICH_TOTAL_BUDGET_MS = 2_400;
const MAX_THUMB_BYTES = 1_500_000;
const THUMB_CONCURRENCY = 8;

const thumbHashCache = new Map<string, { hashes: DualDhash; expiresAt: number }>();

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
 * Computes both full-frame 64-bit dHash and center-70% crop 64-bit dHash from an image buffer.
 */
export async function computeDualDhashFromBuffer(
  buf: Uint8Array | Buffer,
): Promise<DualDhash | null> {
  const sharpFn = await getSharp();
  if (!sharpFn || buf.byteLength < 64) return null;

  try {
    const base = sharpFn(buf, { failOn: "none" });
    const meta = await base.metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (w < 16 || h < 16) return null;

    const fullGray = await sharpFn(buf, { failOn: "none" })
      .rotate()
      .resize(9, 8, { fit: "fill" })
      .greyscale()
      .raw()
      .toBuffer();
    const fullDhash = dhashFromGray9x8(fullGray);

    const cropW = Math.max(9, Math.round(w * 0.7));
    const cropH = Math.max(8, Math.round(h * 0.7));
    const left = Math.max(0, Math.floor((w - cropW) / 2));
    const top = Math.max(0, Math.floor((h - cropH) / 2));

    const centerGray = await sharpFn(buf, { failOn: "none" })
      .rotate()
      .extract({
        left,
        top,
        width: Math.min(cropW, w - left),
        height: Math.min(cropH, h - top),
      })
      .resize(9, 8, { fit: "fill" })
      .greyscale()
      .raw()
      .toBuffer();
    const centerDhash = dhashFromGray9x8(centerGray);

    return { fullDhash, centerDhash };
  } catch {
    return null;
  }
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

function getCachedThumbHash(url: string): DualDhash | null {
  const hit = thumbHashCache.get(url);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    thumbHashCache.delete(url);
    return null;
  }
  thumbHashCache.delete(url);
  thumbHashCache.set(url, hit);
  return hit.hashes;
}

function setCachedThumbHash(url: string, hashes: DualDhash): void {
  if (thumbHashCache.has(url)) {
    thumbHashCache.delete(url);
  } else if (thumbHashCache.size >= MAX_THUMB_HASH_CACHE) {
    const oldest = thumbHashCache.keys().next().value;
    if (oldest !== undefined) thumbHashCache.delete(oldest);
  }
  thumbHashCache.set(url, { hashes, expiresAt: Date.now() + THUMB_HASH_TTL_MS });
}

async function fetchThumbDualDhash(
  url: string,
  userAgent: string,
  deadlineMs: number,
): Promise<DualDhash | null> {
  const cached = getCachedThumbHash(url);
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
    const hashes = await computeDualDhashFromBuffer(Buffer.from(ab));
    if (hashes) {
      setCachedThumbHash(url, hashes);
    }
    return hashes;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Server-side thumbnail enrichment & perceptual near-duplicate elimination.
 * Runs bounded parallel fetches on compact (~15 KB) thumbnails inside `/api/discover`
 * (outbound only — 0 Fast Origin Transfer impact except +40 bytes of hex per candidate!),
 * attaches `thumbDhash` + `thumbCenterDhash`, and drops exact & cropped duplicates.
 */
export async function enrichAndDeduplicateCandidates(
  candidates: DiscoveryCandidate[],
  opts?: { userAgent?: string; budgetMs?: number },
): Promise<DiscoveryCandidate[]> {
  if (candidates.length === 0) return candidates;
  const sharpFn = await getSharp();
  if (!sharpFn) return candidates;

  const userAgent = opts?.userAgent ?? "Wallroom/1.0 (+https://wallroom.vercel.app)";
  const deadlineMs = Date.now() + (opts?.budgetMs ?? ENRICH_TOTAL_BUDGET_MS);

  const enriched = candidates.map((c) => ({ ...c }));
  let cursor = 0;

  const worker = async () => {
    while (cursor < enriched.length && Date.now() < deadlineMs) {
      const idx = cursor++;
      const cand = enriched[idx];
      if (cand.thumbDhash && cand.thumbCenterDhash) continue;
      const thumbUrl = pickCompactThumbUrl(cand);
      if (!thumbUrl) continue;
      const hashes = await fetchThumbDualDhash(thumbUrl, userAgent, deadlineMs);
      if (hashes) {
        cand.thumbDhash = hashes.fullDhash;
        cand.thumbCenterDhash = hashes.centerDhash;
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(THUMB_CONCURRENCY, enriched.length) },
    () => worker(),
  );
  await Promise.all(workers);

  return deduplicateCandidatesPerceptually(enriched);
}
