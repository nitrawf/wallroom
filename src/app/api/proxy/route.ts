import { NextRequest, NextResponse, after } from "next/server";
import {
  MAX_IMAGE_BYTES,
  detectImageMimeFromMagic,
  isAllowedImageContentType,
  isAllowedProxyUrl,
  isAllowedUnsplashTrackUrl,
  isValidImageMagic,
  validateSameOriginHeader,
} from "@/lib/discovery/filters";
import { WALLROOM_USER_AGENT } from "@/lib/discovery/providers";

export const runtime = "nodejs";

const PROXY_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const MAGIC_PEEK_BYTES = 16;

// Only CC0 / CC BY 4.0 / Wikimedia Commons / NASA / ESA & ESO open-access hosts may be cached publicly on shared CDN edges.
// Hotlink-restricted or third-party copyrighted hosts must always return `private, no-store`.
const PUBLIC_CACHE_PROXY_HOSTS: ReadonlySet<string> = new Set([
  "upload.wikimedia.org",
  "openaccess-cdn.clevelandart.org",
  "images-assets.nasa.gov",
  "cdn.esawebb.org",
  "cdn.esahubble.org",
  "cdn.eso.org",
]);

function fireUnsplashTrackPing(trackParam: string | null): void {
  if (!trackParam) return;
  const accessKey = (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  if (!accessKey) return;

  const check = isAllowedUnsplashTrackUrl(trackParam);
  if (!check.ok || !check.url) return;

  const trackUrl = check.url;
  const runPing = () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);

    return fetch(trackUrl.toString(), {
      method: "GET",
      headers: {
        Authorization: `Client-ID ${accessKey}`,
        "Accept-Version": "v1",
        "User-Agent": WALLROOM_USER_AGENT,
      },
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store",
    })
      .catch(() => {
        // Non-blocking best-effort Unsplash download tracking
      })
      .finally(() => {
        clearTimeout(timer);
      });
  };

  try {
    after(runPing);
  } catch {
    // Outside Next.js request scope (e.g. unit tests) -> fire-and-forget
    void runPing();
  }
}

async function fetchWithValidatedRedirects(
  initialUrl: URL,
  signal: AbortSignal,
): Promise<
  | { ok: true; response: Response; finalUrl: URL }
  | { ok: false; status: number; error: string }
> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl.toString(), {
      method: "GET",
      headers: {
        "User-Agent": WALLROOM_USER_AGENT,
        Accept: "image/webp,image/png,image/jpeg,image/*;q=0.8",
      },
      redirect: "manual",
      signal,
      cache: "no-store",
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) {
        return { ok: false, status: 502, error: "Upstream redirect missing Location header" };
      }
      if (hop === MAX_REDIRECTS) {
        return { ok: false, status: 502, error: "Too many upstream redirects" };
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(location, currentUrl).toString();
      } catch {
        return { ok: false, status: 403, error: "Invalid redirect target URL" };
      }
      const nextCheck = isAllowedProxyUrl(nextRaw);
      if (!nextCheck.ok || !nextCheck.url) {
        return {
          ok: false,
          status: 403,
          error: nextCheck.reason || "Redirect target is not allowed",
        };
      }
      currentUrl = nextCheck.url;
      continue;
    }

    return { ok: true, response: res, finalUrl: currentUrl };
  }

  return { ok: false, status: 502, error: "Too many upstream redirects" };
}

function resolveResponseContentType(upstreamHeader: string | null, head: Uint8Array): string {
  const detected = detectImageMimeFromMagic(head);
  const normalized = (upstreamHeader ?? "").split(";", 1)[0].trim().toLowerCase();
  if (
    normalized &&
    normalized.startsWith("image/") &&
    !normalized.includes("svg") &&
    normalized !== "image/jpg"
  ) {
    return normalized;
  }
  if (normalized === "image/jpg") {
    return "image/jpeg";
  }
  return detected ?? "application/octet-stream";
}

export async function GET(req: NextRequest): Promise<Response> {
  const reqUrl = new URL(req.url);
  const reqHost = reqUrl.host;

  let validatedOrigin: string | null = null;
  const originHeader = req.headers.get("origin");
  if (originHeader !== null && originHeader.trim() !== "") {
    const originCheck = validateSameOriginHeader(originHeader, reqHost);
    if (!originCheck.ok) {
      return NextResponse.json(
        { error: "Cross-origin proxy requests are forbidden" },
        { status: 403 },
      );
    }
    validatedOrigin = originCheck.origin;
  }

  const refererHeader = req.headers.get("referer");
  if (refererHeader !== null && refererHeader.trim() !== "") {
    const refererCheck = validateSameOriginHeader(refererHeader, reqHost);
    if (!refererCheck.ok) {
      return NextResponse.json(
        { error: "Cross-site proxy requests are forbidden" },
        { status: 403 },
      );
    }
  }

  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite.trim() !== "") {
    const site = secFetchSite.trim().toLowerCase();
    if (site !== "same-origin" && site !== "same-site" && site !== "none") {
      return NextResponse.json(
        { error: "Cross-site proxy requests are forbidden" },
        { status: 403 },
      );
    }
  }

  const { searchParams } = reqUrl;
  const rawUrl = searchParams.get("url");

  if (!rawUrl) {
    return NextResponse.json({ error: "Missing required 'url' query parameter" }, { status: 400 });
  }

  const check = isAllowedProxyUrl(rawUrl);
  if (!check.ok || !check.url) {
    return NextResponse.json(
      { error: check.reason || "Disallowed proxy URL" },
      { status: 403 },
    );
  }

  // Non-blocking Unsplash API download tracking ping when requested
  fireUnsplashTrackPing(searchParams.get("track"));

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    controller.abort(new Error(`Upstream fetch timed out after ${PROXY_TIMEOUT_MS}ms`));
  }, PROXY_TIMEOUT_MS);

  let upstreamRes: Response;
  let finalUpstreamUrl: URL;
  try {
    const fetched = await fetchWithValidatedRedirects(check.url, controller.signal);
    if (!fetched.ok) {
      clearTimeout(timeoutTimer);
      return NextResponse.json({ error: fetched.error }, { status: fetched.status });
    }
    upstreamRes = fetched.response;
    finalUpstreamUrl = fetched.finalUrl;
  } catch (err) {
    clearTimeout(timeoutTimer);
    const isAbort = err instanceof Error && (err.name === "AbortError" || err.message.includes("timed out"));
    return NextResponse.json(
      { error: isAbort ? "Upstream request timed out" : "Failed to fetch upstream image" },
      { status: isAbort ? 504 : 502 },
    );
  }

  if (!upstreamRes.ok) {
    clearTimeout(timeoutTimer);
    await upstreamRes.body?.cancel().catch(() => {});
    const status = upstreamRes.status === 404 ? 404 : 502;
    return NextResponse.json(
      { error: `Upstream returned HTTP ${upstreamRes.status}` },
      { status },
    );
  }

  const upstreamCt = upstreamRes.headers.get("content-type");
  if (!isAllowedImageContentType(upstreamCt)) {
    clearTimeout(timeoutTimer);
    await upstreamRes.body?.cancel().catch(() => {});
    return NextResponse.json(
      { error: `Disallowed upstream Content-Type: ${upstreamCt ?? "unknown"}` },
      { status: 415 },
    );
  }

  const clHeader = upstreamRes.headers.get("content-length");
  let parsedContentLength: number | null = null;
  if (clHeader) {
    const n = Number.parseInt(clHeader, 10);
    if (Number.isFinite(n) && n >= 0) {
      if (n > MAX_IMAGE_BYTES) {
        clearTimeout(timeoutTimer);
        await upstreamRes.body?.cancel().catch(() => {});
        return NextResponse.json(
          { error: `Image exceeds maximum size limit (${MAX_IMAGE_BYTES} bytes)` },
          { status: 413 },
        );
      }
      parsedContentLength = n;
    }
  }

  if (!upstreamRes.body) {
    clearTimeout(timeoutTimer);
    return NextResponse.json({ error: "Upstream response has no body" }, { status: 502 });
  }

  const reader = upstreamRes.body.getReader();
  const initialChunks: Uint8Array[] = [];
  let initialBytes = 0;
  let reachedEof = false;

  try {
    while (initialBytes < MAGIC_PEEK_BYTES) {
      const { value, done } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (value && value.byteLength > 0) {
        initialBytes += value.byteLength;
        if (initialBytes > MAX_IMAGE_BYTES) {
          clearTimeout(timeoutTimer);
          await reader.cancel().catch(() => {});
          return NextResponse.json(
            { error: `Image exceeded maximum size limit (${MAX_IMAGE_BYTES} bytes)` },
            { status: 413 },
          );
        }
        initialChunks.push(value);
      }
    }
  } catch (err) {
    clearTimeout(timeoutTimer);
    await reader.cancel().catch(() => {});
    const isAbort = err instanceof Error && (err.name === "AbortError" || err.message.includes("timed out"));
    return NextResponse.json(
      { error: isAbort ? "Upstream stream timed out" : "Failed reading upstream image header" },
      { status: isAbort ? 504 : 502 },
    );
  }

  const headLen = Math.min(MAGIC_PEEK_BYTES, initialBytes);
  const head = new Uint8Array(headLen);
  let offset = 0;
  for (const chunk of initialChunks) {
    const take = Math.min(chunk.byteLength, headLen - offset);
    if (take > 0) {
      head.set(chunk.subarray(0, take), offset);
      offset += take;
    }
    if (offset >= headLen) break;
  }

  if (!isValidImageMagic(head)) {
    clearTimeout(timeoutTimer);
    await reader.cancel().catch(() => {});
    return NextResponse.json(
      { error: "Upstream payload failed image magic-byte validation" },
      { status: 415 },
    );
  }

  const contentType = resolveResponseContentType(upstreamCt, head);
  let totalStreamed = initialBytes;
  let initialFlushed = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      if (!initialFlushed) {
        initialFlushed = true;
        for (const chunk of initialChunks) {
          streamController.enqueue(chunk);
        }
        if (reachedEof) {
          clearTimeout(timeoutTimer);
          streamController.close();
        }
        return;
      }

      try {
        const { value, done } = await reader.read();
        if (done) {
          clearTimeout(timeoutTimer);
          streamController.close();
          return;
        }
        if (value && value.byteLength > 0) {
          totalStreamed += value.byteLength;
          if (totalStreamed > MAX_IMAGE_BYTES) {
            clearTimeout(timeoutTimer);
            await reader.cancel().catch(() => {});
            controller.abort(new Error("Image exceeded streaming size cap"));
            streamController.error(new Error("Image exceeded maximum size limit"));
            return;
          }
          streamController.enqueue(value);
        }
      } catch (err) {
        clearTimeout(timeoutTimer);
        streamController.error(err);
      }
    },
    async cancel() {
      clearTimeout(timeoutTimer);
      await reader.cancel().catch(() => {});
      controller.abort();
    },
  });

  const allowPublicCache =
    PUBLIC_CACHE_PROXY_HOSTS.has(check.url.hostname.toLowerCase()) &&
    PUBLIC_CACHE_PROXY_HOSTS.has(finalUpstreamUrl.hostname.toLowerCase());

  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": allowPublicCache
      ? "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400"
      : "private, no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  });

  if (validatedOrigin) {
    headers.set("Access-Control-Allow-Origin", validatedOrigin);
  }

  if (parsedContentLength !== null && !upstreamRes.headers.get("content-encoding")) {
    headers.set("Content-Length", String(parsedContentLength));
  }

  return new Response(stream, { status: 200, headers });
}
