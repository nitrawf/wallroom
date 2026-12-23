/**
 * Canonical direct-CORS image host allowlist and smart fetch helper.
 *
 * All hosts below have been empirically verified to serve `Access-Control-Allow-Origin: *`
 * on full-resolution image assets even with browser `Origin` + `Referer` headers, allowing
 * the client to audit, preview, crop, and download native pixels directly from upstream CDNs
 * with ZERO Vercel Serverless Function / Fast Origin Transfer bandwidth.
 *
 * Non-CORS / referer-gated hosts (`w.wallhaven.cc`, `konachan.net`, `konachan.com`,
 * `openaccess-cdn.clevelandart.org`) are intentionally excluded so the browser does not waste
 * failing CORS/403 requests before calling `/api/proxy` (`w.wallhaven.cc` origin nginx returns
 * HTTP 403 Forbidden on third-party browser `Referer` on cache misses).
 */
export const DIRECT_CORS_HOSTS: ReadonlySet<string> = new Set([
  "upload.wikimedia.org",
  "images-assets.nasa.gov",
  "images.unsplash.com",
  "images.pexels.com",
  "cdn.esawebb.org",
  "cdn.esahubble.org",
  "cdn.eso.org",
  "blenderartists.org",
  "cdn.pixabay.com",
  "pixabay.com",
  "live.staticflickr.com",
]);

export function isDirectCorsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    return DIRECT_CORS_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

class DirectHttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`Upstream returned HTTP ${status}`);
    this.name = "DirectHttpError";
    this.status = status;
  }
}

/**
 * Fetch an image Blob directly via browser CORS when supported (0 Vercel origin bytes),
 * falling back to `/api/proxy` ONLY for non-CORS hosts or genuine network/CORS TypeErrors.
 *
 * Crucially, if a direct-CORS upstream explicitly responds with an HTTP error (e.g. 404 or 429),
 * we do NOT retry through `/api/proxy` so Vercel origin transfer and IP reputation are never wasted.
 */
export async function fetchImageBlobDirectOrProxy(
  url: string,
  signal?: AbortSignal,
): Promise<Blob> {
  if (isDirectCorsUrl(url)) {
    try {
      const directRes = await fetch(url, { mode: "cors", signal });
      if (directRes.ok) {
        return await directRes.blob();
      }
      throw new DirectHttpError(directRes.status);
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof DirectHttpError) throw err;
      // Only fall back to /api/proxy on genuine CORS/network TypeError
    }
  }

  const proxyRes = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`, {
    signal,
  });
  if (!proxyRes.ok) {
    throw new Error(`Fetch returned HTTP ${proxyRes.status}`);
  }
  return await proxyRes.blob();
}
