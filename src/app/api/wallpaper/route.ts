import { NextRequest, NextResponse } from "next/server";
import { sanitizeWallpaperUid } from "@/lib/navigationHistory";
import { resolveWallpaperByUid } from "@/lib/discovery/resolveWallpaper";

export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const rawUid = req.nextUrl.searchParams.get("uid");
  const uid = sanitizeWallpaperUid(rawUid);

  if (!uid) {
    return NextResponse.json(
      { error: "Invalid wallpaper id" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const wf = req.nextUrl.searchParams.get("wf");
  const candidate = await resolveWallpaperByUid(uid, {
    wf,
    signal: req.signal,
  });

  if (!candidate) {
    return NextResponse.json(
      { error: "Wallpaper not found" },
      { status: 404, headers: { "Cache-Control": "public, max-age=60" } },
    );
  }

  return NextResponse.json(
    { candidate },
    {
      status: 200,
      headers: {
        "Cache-Control":
          "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
