import React from "react";
import { ImageResponse } from "next/og";
import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { decodeSharedBoardParam } from "@/lib/boards";
import {
  isAllowedImageContentType,
  isAllowedProxyUrl,
  isValidImageMagic,
} from "@/lib/discovery/filters";
import { getWallroomUserAgent } from "@/lib/discovery/providers";
import { resolveWallpaperByUid } from "@/lib/discovery/resolveWallpaper";
import {
  sanitizeSharedBoardToken,
  sanitizeWallpaperUid,
  sanitizeWikimediaFilename,
} from "@/lib/navigationHistory";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type { DiscoveryCandidate } from "@/lib/types";

export const runtime = "nodejs";

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const MAX_OG_SOURCE_BYTES = 12 * 1024 * 1024;
const SINGLE_FETCH_TIMEOUT_MS = 6_000;
const SINGLE_RESOLVE_TIMEOUT_MS = 6_000;
const BOARD_TOTAL_BUDGET_MS = 5_000;
const MAX_REDIRECTS = 3;

const OG_MEDIA_CACHE_CONTROL =
  "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000";
const OG_FALLBACK_CACHE_CONTROL = "public, max-age=86400, s-maxage=604800";

const OBSIDIAN_BG = { r: 13, g: 13, b: 16, alpha: 1 } as const;

interface CollageSlot {
  left: number;
  top: number;
  width: number;
  height: number;
}

function buildWikimediaSizedThumb(
  rawUrl: string | undefined,
  targetWidth: 960 | 1280,
): string | null {
  if (!rawUrl) return null;
  const cleanUrl = rawUrl.split("?")[0];
  if (
    /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/thumb\/.+\/\d+px-[^/]+$/i.test(
      cleanUrl,
    )
  ) {
    return cleanUrl.replace(/\/(\d+)px-([^/]+)$/i, `/${targetWidth}px-$2`);
  }
  const rawMatch =
    /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/([0-9a-f]\/[0-9a-f]{2})\/([^/?#]+\.(?:jpe?g|png|webp))$/i.exec(
      cleanUrl,
    );
  if (rawMatch) {
    const [, hashPath, filename] = rawMatch;
    return `https://upload.wikimedia.org/wikipedia/commons/thumb/${hashPath}/${filename}/${targetWidth}px-${filename}`;
  }
  return null;
}

function upgradeWallhavenOrigThumb(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  if (/^https:\/\/th\.wallhaven\.cc\/(?:lg|small)\/[^/]+\/[^/]+$/i.test(rawUrl)) {
    return rawUrl.replace(
      /^(https:\/\/th\.wallhaven\.cc\/)(?:lg|small)(\/[^/]+\/[^/]+)$/i,
      "$1orig$2",
    );
  }
  return rawUrl;
}

/**
 * Selects an ordered list of fast, compact, SSRF-validated source URLs for OG rendering.
 */
function getOgSourceUrlCandidates(
  candidate: DiscoveryCandidate,
  mode: "single" | "tile",
): string[] {
  const rawList: Array<string | null | undefined> = [];
  const prov = candidate.provider;

  if (prov === "wikimedia") {
    const thumb960 = normalizeDisplayThumbUrl(
      candidate.thumbUrl || candidate.url,
      {
        provider: "wikimedia",
        width: candidate.width,
        height: candidate.height,
      },
    );
    if (mode === "single" && (!candidate.width || candidate.width >= 1280)) {
      rawList.push(
        buildWikimediaSizedThumb(candidate.thumbUrl || candidate.url, 1280),
      );
    }
    rawList.push(thumb960, candidate.thumbUrl);
    if (!candidate.fileSize || candidate.fileSize <= MAX_OG_SOURCE_BYTES) {
      rawList.push(candidate.url);
    }
  } else if (prov === "esa") {
    const screenFromUrl = candidate.url.includes("/large/")
      ? candidate.url.replace("/large/", "/screen/")
      : null;
    rawList.push(candidate.thumbUrl, screenFromUrl, candidate.url);
  } else if (prov === "wallhaven") {
    const origThumb = upgradeWallhavenOrigThumb(candidate.thumbUrl);
    const smallFileOk =
      !candidate.fileSize || candidate.fileSize <= 6 * 1024 * 1024;
    if (mode === "single" && smallFileOk) {
      rawList.push(candidate.url, origThumb, candidate.thumbUrl);
    } else if (mode === "tile") {
      const displayThumb = normalizeDisplayThumbUrl(candidate.thumbUrl, {
        provider: "wallhaven",
        width: candidate.width,
        height: candidate.height,
      });
      rawList.push(origThumb, displayThumb, candidate.thumbUrl, candidate.url);
    } else {
      rawList.push(origThumb, candidate.thumbUrl, candidate.url);
    }
  } else if (prov === "pexels" || prov === "unsplash") {
    const targetW = mode === "single" ? 1200 : 720;
    const sized =
      candidate.thumbUrl && /[?&]w=\d+/i.test(candidate.thumbUrl)
        ? candidate.thumbUrl.replace(/([?&]w=)\d+/i, `$1${targetW}`)
        : null;
    rawList.push(sized, candidate.thumbUrl, candidate.url);
  } else if (prov === "nasa") {
    if (
      mode === "single" &&
      candidate.thumbUrl &&
      /~(?:thumb|small)\.jpe?g$/i.test(candidate.thumbUrl)
    ) {
      rawList.push(
        candidate.thumbUrl.replace(/~(?:thumb|small)\.jpe?g$/i, "~medium.jpg"),
      );
    }
    rawList.push(candidate.thumbUrl, candidate.url);
  } else {
    rawList.push(candidate.thumbUrl, candidate.url);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!isAllowedProxyUrl(trimmed).ok) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function fetchImageBufferSafe(
  rawUrl: string,
  opts: {
    timeoutMs: number;
    maxBytes: number;
    signal?: AbortSignal;
  },
): Promise<Buffer | null> {
  const initialCheck = isAllowedProxyUrl(rawUrl);
  if (!initialCheck.ok || !initialCheck.url) return null;

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("OG image fetch timeout")),
    opts.timeoutMs,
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
    let currentUrl = initialCheck.url;
    let res: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const attempt = await fetch(currentUrl.toString(), {
        method: "GET",
        headers: {
          "User-Agent": getWallroomUserAgent(),
          Accept: "image/webp,image/png,image/jpeg,image/*;q=0.8",
        },
        redirect: "manual",
        signal: controller.signal,
        cache: "no-store",
      });

      if (attempt.status >= 300 && attempt.status < 400) {
        const location = attempt.headers.get("location");
        await attempt.body?.cancel().catch(() => {});
        if (!location || hop === MAX_REDIRECTS) return null;
        let nextRaw: string;
        try {
          nextRaw = new URL(location, currentUrl).toString();
        } catch {
          return null;
        }
        const nextCheck = isAllowedProxyUrl(nextRaw);
        if (!nextCheck.ok || !nextCheck.url) return null;
        currentUrl = nextCheck.url;
        continue;
      }

      res = attempt;
      break;
    }

    if (!res || !res.ok) {
      await res?.body?.cancel().catch(() => {});
      return null;
    }

    if (!isAllowedImageContentType(res.headers.get("content-type"))) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const clHeader = res.headers.get("content-length");
    if (clHeader) {
      const parsedLen = Number.parseInt(clHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > opts.maxBytes) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
    }

    let buf: Buffer;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          totalBytes += value.byteLength;
          if (totalBytes > opts.maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
          }
          chunks.push(value);
        }
      } catch {
        await reader.cancel().catch(() => {});
        return null;
      }
      buf = Buffer.concat(chunks, totalBytes);
    } else {
      const arr = await res.arrayBuffer();
      if (arr.byteLength > opts.maxBytes) return null;
      buf = Buffer.from(arr);
    }

    if (buf.byteLength < 12 || !isValidImageMagic(buf)) {
      return null;
    }
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

async function fetchCandidateImage(
  candidate: DiscoveryCandidate,
  mode: "single" | "tile",
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<Buffer | null> {
  const urls = getOgSourceUrlCandidates(candidate, mode).slice(0, 2);
  for (const url of urls) {
    if (opts.signal?.aborted) return null;
    const buf = await fetchImageBufferSafe(url, {
      timeoutMs: opts.timeoutMs,
      maxBytes: MAX_OG_SOURCE_BYTES,
      signal: opts.signal,
    });
    if (buf) return buf;
  }
  return null;
}

function getCollageSlots(count: number): CollageSlot[] {
  if (count >= 4) {
    return [
      { left: 12, top: 12, width: 582, height: 297 },
      { left: 606, top: 12, width: 582, height: 297 },
      { left: 12, top: 321, width: 582, height: 297 },
      { left: 606, top: 321, width: 582, height: 297 },
    ];
  }
  if (count === 3) {
    return [
      { left: 12, top: 12, width: 588, height: 606 },
      { left: 612, top: 12, width: 576, height: 297 },
      { left: 612, top: 321, width: 576, height: 297 },
    ];
  }
  if (count === 2) {
    return [
      { left: 12, top: 12, width: 582, height: 606 },
      { left: 606, top: 12, width: 582, height: 606 },
    ];
  }
  return [{ left: 0, top: 0, width: OG_WIDTH, height: OG_HEIGHT }];
}

/**
 * Pure geometric rounded-rectangle alpha mask (zero `<text>` elements for Linux Lambda safety).
 */
function buildRoundedMaskSvg(width: number, height: number, radius = 10): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#ffffff"/></svg>`,
  );
}

async function renderSingleWallpaperOg(
  uid: string,
  wf: string | null,
  reqSignal: AbortSignal,
): Promise<NextResponse | null> {
  const resolveController = new AbortController();
  const resolveTimer = setTimeout(
    () => resolveController.abort(new Error("OG wallpaper resolve timeout")),
    SINGLE_RESOLVE_TIMEOUT_MS,
  );
  const onReqAbort = () => resolveController.abort();
  reqSignal.addEventListener("abort", onReqAbort, { once: true });

  let candidate: DiscoveryCandidate | null = null;
  try {
    candidate = await resolveWallpaperByUid(uid, {
      wf,
      signal: resolveController.signal,
    });
  } catch {
    candidate = null;
  } finally {
    clearTimeout(resolveTimer);
    reqSignal.removeEventListener("abort", onReqAbort);
  }

  if (!candidate) return null;

  const imgBuf = await fetchCandidateImage(candidate, "single", {
    timeoutMs: SINGLE_FETCH_TIMEOUT_MS,
    signal: reqSignal,
  });
  if (!imgBuf) return null;

  try {
    const jpegBuf = await sharp(imgBuf, { failOn: "none" })
      .rotate()
      .resize(OG_WIDTH, OG_HEIGHT, { fit: "cover", position: "attention" })
      .jpeg({ quality: 86, progressive: true, mozjpeg: true })
      .toBuffer();

    return new NextResponse(new Uint8Array(jpegBuf), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": OG_MEDIA_CACHE_CONTROL,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return null;
  }
}

async function renderBoardCollageOg(
  boardToken: string,
  reqSignal: AbortSignal,
): Promise<NextResponse | null> {
  const decoded = decodeSharedBoardParam(boardToken);
  if (!decoded || decoded.items.length === 0) return null;

  const topItems = decoded.items.slice(0, 4);
  const budgetController = new AbortController();
  const budgetTimer = setTimeout(
    () => budgetController.abort(new Error("OG board budget exceeded")),
    BOARD_TOTAL_BUDGET_MS,
  );
  const onReqAbort = () => budgetController.abort();
  reqSignal.addEventListener("abort", onReqAbort, { once: true });

  try {
    const resolvedSettled = await Promise.allSettled(
      topItems.map((item) =>
        resolveWallpaperByUid(item.uid, {
          wf: item.wf,
          signal: budgetController.signal,
        }),
      ),
    );

    const candidates = resolvedSettled
      .filter(
        (r): r is PromiseFulfilledResult<DiscoveryCandidate | null> =>
          r.status === "fulfilled",
      )
      .map((r) => r.value)
      .filter((c): c is DiscoveryCandidate => Boolean(c));

    if (candidates.length === 0) return null;

    const fetchedSettled = await Promise.allSettled(
      candidates.map((cand) =>
        fetchCandidateImage(cand, "tile", {
          timeoutMs: BOARD_TOTAL_BUDGET_MS,
          signal: budgetController.signal,
        }),
      ),
    );

    const rawBuffers = fetchedSettled
      .filter(
        (r): r is PromiseFulfilledResult<Buffer | null> =>
          r.status === "fulfilled",
      )
      .map((r) => r.value)
      .filter((b): b is Buffer => Boolean(b));

    if (rawBuffers.length === 0) return null;

    // Pre-verify decodable image buffers so layout slots never contain blank gaps
    const validatedBuffers: Buffer[] = [];
    for (const buf of rawBuffers) {
      try {
        const meta = await sharp(buf, { failOn: "none" }).metadata();
        if (meta.width && meta.height && meta.width > 0 && meta.height > 0) {
          validatedBuffers.push(buf);
        }
      } catch {
        // Skip corrupt buffer
      }
      if (validatedBuffers.length >= 4) break;
    }

    if (validatedBuffers.length === 0) return null;

    let jpegBuf: Buffer;
    if (validatedBuffers.length === 1) {
      jpegBuf = await sharp(validatedBuffers[0], { failOn: "none" })
        .rotate()
        .resize(OG_WIDTH, OG_HEIGHT, { fit: "cover", position: "attention" })
        .jpeg({ quality: 85, progressive: true, mozjpeg: true })
        .toBuffer();
    } else {
      const slots = getCollageSlots(validatedBuffers.length);
      const tiles = await Promise.all(
        slots.map(async (slot, idx) => {
          const roundedMask = buildRoundedMaskSvg(slot.width, slot.height, 10);
          const tilePng = await sharp(validatedBuffers[idx], { failOn: "none" })
            .rotate()
            .resize(slot.width, slot.height, {
              fit: "cover",
              position: "attention",
            })
            .ensureAlpha()
            .composite([{ input: roundedMask, blend: "dest-in" }])
            .png()
            .toBuffer();

          return {
            input: tilePng,
            left: slot.left,
            top: slot.top,
          };
        }),
      );

      jpegBuf = await sharp({
        create: {
          width: OG_WIDTH,
          height: OG_HEIGHT,
          channels: 4,
          background: OBSIDIAN_BG,
        },
      })
        .composite(tiles)
        .flatten({ background: { r: 13, g: 13, b: 16 } })
        .jpeg({ quality: 85, progressive: true, mozjpeg: true })
        .toBuffer();
    }

    return new NextResponse(new Uint8Array(jpegBuf), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": OG_MEDIA_CACHE_CONTROL,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return null;
  } finally {
    clearTimeout(budgetTimer);
    reqSignal.removeEventListener("abort", onReqAbort);
  }
}

function renderBrandedFallbackCard(): ImageResponse {
  const emblemSvg = React.createElement(
    "svg",
    {
      width: 78,
      height: 78,
      viewBox: "0 0 78 78",
      fill: "none",
    },
    React.createElement("rect", {
      x: 3,
      y: 3,
      width: 72,
      height: 72,
      rx: 20,
      fill: "rgba(255, 255, 255, 0.04)",
      stroke: "rgba(244, 241, 236, 0.22)",
      strokeWidth: 1.5,
    }),
    React.createElement("rect", {
      x: 13,
      y: 13,
      width: 52,
      height: 52,
      rx: 13,
      fill: "none",
      stroke: "rgba(78, 139, 255, 0.45)",
      strokeWidth: 1.5,
    }),
    React.createElement("circle", {
      cx: 39,
      cy: 39,
      r: 17,
      fill: "none",
      stroke: "#F4F1EC",
      strokeWidth: 2.2,
    }),
    React.createElement("circle", {
      cx: 39,
      cy: 39,
      r: 9,
      fill: "rgba(147, 104, 255, 0.26)",
      stroke: "#38BDF8",
      strokeWidth: 1.8,
    }),
    React.createElement("circle", {
      cx: 39,
      cy: 39,
      r: 3.5,
      fill: "#F4F1EC",
    }),
  );

  const card = React.createElement(
    "div",
    {
      style: {
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        backgroundColor: "#0D0D10",
        backgroundImage:
          "radial-gradient(circle at 22% 24%, rgba(78, 139, 255, 0.28) 0%, rgba(78, 139, 255, 0) 48%), radial-gradient(circle at 78% 28%, rgba(147, 104, 255, 0.26) 0%, rgba(147, 104, 255, 0) 46%), radial-gradient(circle at 56% 84%, rgba(34, 211, 238, 0.20) 0%, rgba(34, 211, 238, 0) 48%)",
        color: "#F4F1EC",
        fontFamily: "sans-serif",
      },
    },
    // Subtle outer gallery frame
    React.createElement(
      "div",
      {
        style: {
          width: 1128,
          height: 558,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 28,
          border: "1px solid rgba(244, 241, 236, 0.12)",
          backgroundColor: "rgba(16, 16, 22, 0.52)",
          padding: "48px 64px",
        },
      },
      // Emblem badge
      React.createElement(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 28,
          },
        },
        emblemSvg,
      ),
      // Brand title
      React.createElement(
        "div",
        {
          style: {
            display: "flex",
            fontSize: 78,
            fontWeight: 600,
            letterSpacing: "-0.03em",
            color: "#F4F1EC",
            lineHeight: 1.05,
            marginBottom: 18,
          },
        },
        "Wallroom",
      ),
      // Subtitle
      React.createElement(
        "div",
        {
          style: {
            display: "flex",
            fontSize: 27,
            fontWeight: 400,
            letterSpacing: "0.01em",
            color: "#AEAAA2",
            marginBottom: 38,
          },
        },
        "Curated 4K Wallpapers · Verified at 1:1",
      ),
      // Prismatic indigo-to-cyan hairline accent
      React.createElement("div", {
        style: {
          width: 240,
          height: 2,
          borderRadius: 999,
          backgroundImage:
            "linear-gradient(90deg, rgba(78, 139, 255, 0) 0%, #4E8BFF 28%, #9368FF 52%, #22D3EE 76%, rgba(34, 211, 238, 0) 100%)",
        },
      }),
    ),
  );

  return new ImageResponse(card, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    headers: {
      "Cache-Control": OG_FALLBACK_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(req: NextRequest): Promise<Response> {
  const sp = req.nextUrl.searchParams;

  // Mode A: Single Shared Wallpaper (?wp=<uid>[&wf=<filename>])
  const wp = sanitizeWallpaperUid(sp.get("wp"));
  if (wp) {
    const wf = wp.startsWith("wm-")
      ? sanitizeWikimediaFilename(sp.get("wf"))
      : null;
    const singleRes = await renderSingleWallpaperOg(wp, wf, req.signal);
    if (singleRes) return singleRes;
  }

  // Mode B: Shared Collection Board Collage (?board=<token>)
  const boardToken = sanitizeSharedBoardToken(sp.get("board"));
  if (boardToken) {
    const boardRes = await renderBoardCollageOg(boardToken, req.signal);
    if (boardRes) return boardRes;
  }

  // Mode C: Default Branded Homepage / Graceful Fallback Card
  return renderBrandedFallbackCard();
}
