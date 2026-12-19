import { NextRequest, NextResponse, after } from "next/server";
import {
  isAllowedUnsplashTrackUrl,
  validateSameOriginHeader,
} from "@/lib/discovery/filters";
import { WALLROOM_USER_AGENT } from "@/lib/discovery/providers";

export const runtime = "nodejs";

const TRACK_TIMEOUT_MS = 5_000;

function scheduleUnsplashDownloadPing(trackUrl: URL, accessKey: string): void {
  const runPing = () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TRACK_TIMEOUT_MS);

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

export async function POST(req: NextRequest): Promise<NextResponse> {
  const reqUrl = new URL(req.url);
  const reqHost = reqUrl.host;

  const originHeader = req.headers.get("origin");
  if (originHeader !== null && originHeader.trim() !== "") {
    const originCheck = validateSameOriginHeader(originHeader, reqHost);
    if (!originCheck.ok) {
      return NextResponse.json(
        { error: "Cross-origin download tracking requests are forbidden" },
        { status: 403 },
      );
    }
  }

  const refererHeader = req.headers.get("referer");
  if (refererHeader !== null && refererHeader.trim() !== "") {
    const refererCheck = validateSameOriginHeader(refererHeader, reqHost);
    if (!refererCheck.ok) {
      return NextResponse.json(
        { error: "Cross-site download tracking requests are forbidden" },
        { status: 403 },
      );
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  const rawTrackUrl = (rawBody as Record<string, unknown>).trackUrl;
  if (typeof rawTrackUrl !== "string" || !rawTrackUrl.trim()) {
    return NextResponse.json({ error: "Missing required 'trackUrl' string" }, { status: 400 });
  }

  const check = isAllowedUnsplashTrackUrl(rawTrackUrl);
  if (!check.ok || !check.url) {
    return NextResponse.json(
      { error: check.reason || "Disallowed track URL" },
      { status: 403 },
    );
  }

  const accessKey = (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
  if (accessKey) {
    scheduleUnsplashDownloadPing(check.url, accessKey);
  }

  return NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
