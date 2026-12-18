import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

export const runtime = "nodejs";

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]{1,120}$/;

function isLocalWorkbenchAllowed(req: NextRequest): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  try {
    const host = new URL(req.url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function mimeFromExt(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "application/octet-stream";
}

export async function GET(req: NextRequest): Promise<Response> {
  if (!isLocalWorkbenchAllowed(req)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const runId = searchParams.get("runId")?.trim() ?? "";
  const file = searchParams.get("file")?.trim() ?? "";

  if (!SAFE_SEGMENT_RE.test(runId) || !SAFE_SEGMENT_RE.test(file)) {
    return NextResponse.json({ error: "Invalid asset path" }, { status: 400 });
  }

  const assetsRoot = path.resolve(process.cwd(), ".critic", "runs", runId, "assets");
  const fullPath = path.resolve(assetsRoot, file);
  if (!fullPath.startsWith(assetsRoot + path.sep) && fullPath !== assetsRoot) {
    return NextResponse.json({ error: "Forbidden path" }, { status: 403 });
  }

  if (!fs.existsSync(fullPath)) {
    return NextResponse.json({ error: "Asset not found" }, { status: 404 });
  }

  const buf = fs.readFileSync(fullPath);
  return new Response(buf, {
    status: 200,
    headers: {
      "Content-Type": mimeFromExt(file),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
