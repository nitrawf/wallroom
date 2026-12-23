import { NextRequest, NextResponse, after } from "next/server";
import type { CrowdSignalSummary, CrowdVoteKind } from "@/lib/types";
import { validateSameOriginHeader } from "@/lib/discovery/filters";
import { evaluateCrowdConsensus } from "@/lib/crowd/consensus";
import { verifyPowSolution, type PowSolution } from "@/lib/crowd/pow";
import {
  computeDailyHmacHash,
  extractSubnetBucket,
  getConfiguredCrowdStore,
  getUtcDayString,
  isTursoMirrorConfigured,
  mirrorConsensusToTurso,
  toEntityStoreKey,
  toUidStoreKey,
} from "@/lib/crowd/store";

export const runtime = "nodejs";

const MAX_GET_UIDS = 50;
const MAX_GET_ENTITIES = 30;
const MAX_POST_ENTITIES = 6;
const MAX_KEY_LEN = 120;

const VALID_VOTE_KINDS: ReadonlySet<CrowdVoteKind> = new Set<CrowdVoteKind>([
  "ai_slop",
  "blurry_upscaled",
  "compression_artifacts",
  "clean",
]);

const DISABLED_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=300",
};

const ENABLED_GET_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
};

function sanitizeUid(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/[\x00-\x1f\x7f]/g, "");
  if (!cleaned || cleaned.length > MAX_KEY_LEN) return null;
  return cleaned;
}

function sanitizeEntityKey(raw: unknown, allowTags: boolean): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/[\x00-\x1f\x7f]/g, "").toLowerCase();
  if (!cleaned || cleaned.length > MAX_KEY_LEN) return null;

  const prefixPattern = allowTags ? /^(?:uploader|tag|domain):/ : /^(?:uploader|domain):/;
  if (!prefixPattern.test(cleaned)) return null;

  const colonIdx = cleaned.indexOf(":");
  const rest = cleaned.slice(colonIdx + 1).trim();
  if (!rest) return null;
  return `${cleaned.slice(0, colonIdx)}:${rest}`;
}

function parseCsvList(
  raw: string | null,
  maxItems: number,
  sanitizer: (val: string) => string | null,
): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const clean = sanitizer(part);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function extractClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  const realIp = req.headers.get("x-real-ip") ?? req.headers.get("cf-connecting-ip");
  if (realIp && realIp.trim()) {
    return realIp.trim();
  }
  return "0.0.0.0";
}

function extractSessionToken(req: NextRequest, bodyObj: Record<string, unknown>): string | null {
  const headerToken = req.headers.get("x-wallroom-session");
  const candidate =
    typeof headerToken === "string" && headerToken.trim()
      ? headerToken
      : typeof bodyObj.sessionToken === "string"
        ? bodyObj.sessionToken
        : null;
  if (!candidate) return null;
  const cleaned = candidate.trim().replace(/[\x00-\x1f\x7f]/g, "");
  if (cleaned.length < 8 || cleaned.length > 128) return null;
  return cleaned;
}

function scheduleTursoMirror(signal: CrowdSignalSummary): void {
  if (!isTursoMirrorConfigured()) return;
  const runMirror = () =>
    mirrorConsensusToTurso(signal).catch(() => {
      // Best-effort non-blocking mirror
    });
  try {
    after(runMirror);
  } catch {
    // Outside Next.js request scope (e.g. unit tests) -> fire-and-forget
    void runMirror();
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(req.url);
  const store = getConfiguredCrowdStore();
  const enabled = store.mode !== "disabled";

  if (searchParams.get("health") === "1" || searchParams.get("health") === "true") {
    return NextResponse.json(
      { enabled, mode: store.mode },
      { status: 200, headers: DISABLED_CACHE_HEADERS },
    );
  }

  if (!enabled) {
    return NextResponse.json(
      { enabled: false, signals: {} },
      { status: 200, headers: DISABLED_CACHE_HEADERS },
    );
  }

  const uids = parseCsvList(searchParams.get("uids"), MAX_GET_UIDS, sanitizeUid);
  const entities = parseCsvList(searchParams.get("entities"), MAX_GET_ENTITIES, (v) =>
    sanitizeEntityKey(v, true),
  );
  const exifUids = new Set(
    parseCsvList(searchParams.get("exifUids"), MAX_GET_UIDS, sanitizeUid),
  );

  if (uids.length === 0 && entities.length === 0) {
    return NextResponse.json(
      { enabled: true, mode: store.mode, signals: {} },
      { status: 200, headers: ENABLED_GET_CACHE_HEADERS },
    );
  }

  const storeKeys: string[] = [
    ...uids.map((u) => toUidStoreKey(u)),
    ...entities.map((e) => toEntityStoreKey(e)),
  ];

  try {
    const tallies = await store.getTallies(storeKeys);
    const signals: Record<string, CrowdSignalSummary> = {};

    for (const uid of uids) {
      const tally = tallies.get(toUidStoreKey(uid));
      if (!tally) continue;
      const total = tally.aiVotes + tally.lowTechVotes + tally.cleanVotes;
      if (total <= 0) continue;
      signals[uid] = evaluateCrowdConsensus({
        ...tally,
        key: uid,
        hasVerifiedExif: exifUids.has(uid),
        isEntityKey: false,
      });
    }

    for (const entityKey of entities) {
      const tally = tallies.get(toEntityStoreKey(entityKey));
      if (!tally) continue;
      const total = tally.aiVotes + tally.lowTechVotes + tally.cleanVotes;
      if (total <= 0) continue;
      signals[entityKey] = evaluateCrowdConsensus({
        ...tally,
        key: entityKey,
        hasVerifiedExif: false,
        isEntityKey: true,
      });
    }

    return NextResponse.json(
      { enabled: true, mode: store.mode, signals },
      { status: 200, headers: ENABLED_GET_CACHE_HEADERS },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch crowd consensus";
    return NextResponse.json({ error: message }, { status: 502 });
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
        { error: "Cross-origin crowd vote requests are forbidden" },
        { status: 403 },
      );
    }
  }

  const refererHeader = req.headers.get("referer");
  if (refererHeader !== null && refererHeader.trim() !== "") {
    const refererCheck = validateSameOriginHeader(refererHeader, reqHost);
    if (!refererCheck.ok) {
      return NextResponse.json(
        { error: "Cross-site crowd vote requests are forbidden" },
        { status: 403 },
      );
    }
  }

  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite.trim() !== "") {
    const site = secFetchSite.trim().toLowerCase();
    if (site !== "same-origin" && site !== "same-site" && site !== "none") {
      return NextResponse.json(
        { error: "Cross-site crowd vote requests are forbidden" },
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

  const obj = rawBody as Record<string, unknown>;
  const uid = sanitizeUid(obj.uid);
  if (!uid) {
    return NextResponse.json(
      { error: "Missing or invalid 'uid' string (1..120 chars)" },
      { status: 400 },
    );
  }

  if (typeof obj.kind !== "string" || !VALID_VOTE_KINDS.has(obj.kind as CrowdVoteKind)) {
    return NextResponse.json(
      {
        error:
          "Invalid vote kind: only objective technical kinds (ai_slop, blurry_upscaled, compression_artifacts, clean) are accepted",
      },
      { status: 400 },
    );
  }
  const kind = obj.kind as CrowdVoteKind;

  if (obj.entityKeys !== undefined && !Array.isArray(obj.entityKeys)) {
    return NextResponse.json(
      { error: "Optional 'entityKeys' must be an array of strings" },
      { status: 400 },
    );
  }

  const entityKeys: string[] = [];
  if (Array.isArray(obj.entityKeys)) {
    const seen = new Set<string>();
    for (const item of obj.entityKeys) {
      const clean = sanitizeEntityKey(item, false);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        entityKeys.push(clean);
        if (entityKeys.length >= MAX_POST_ENTITIES) break;
      }
    }
  }

  const hasVerifiedExif = obj.hasVerifiedExif === true;
  const pow = obj.pow as PowSolution | undefined;
  const powCheck = await verifyPowSolution(uid, kind, pow as PowSolution);
  if (!powCheck.ok) {
    return NextResponse.json(
      { error: powCheck.reason ?? "Invalid or expired proof-of-work solution" },
      { status: 403 },
    );
  }

  const store = getConfiguredCrowdStore();
  if (store.mode === "disabled") {
    return NextResponse.json(
      { enabled: false, recorded: false },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const clientIp = extractClientIp(req);
  const subnetBucket = extractSubnetBucket(clientIp);
  const sessionToken = extractSessionToken(req, obj);
  const ua = (req.headers.get("user-agent") ?? "").trim().slice(0, 200);
  const sessionRaw = sessionToken ?? `${clientIp}|${ua}`;

  const hmacSecret = (
    process.env.CROWD_HASH_SECRET ??
    process.env.UPSTASH_REDIS_REST_TOKEN ??
    "wallroom-crowd-v1-local-secret"
  ).trim();
  const utcDay = getUtcDayString();

  try {
    const [sessionHash, subnetHash] = await Promise.all([
      computeDailyHmacHash(hmacSecret, utcDay, "session", sessionRaw),
      computeDailyHmacHash(hmacSecret, utcDay, "subnet", subnetBucket),
    ]);

    await store.recordVote({
      uid,
      entityKeys,
      kind,
      sessionHash,
      subnetHash,
      utcDay,
    });

    const uidStoreKey = toUidStoreKey(uid);
    const tallies = await store.getTallies([uidStoreKey]);
    const rawTally = tallies.get(uidStoreKey) ?? {
      key: uid,
      aiVotes: 0,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 0,
      distinctSubnets: 0,
      distinctDays: 0,
      isEntityKey: false,
    };

    const signal = evaluateCrowdConsensus({
      ...rawTally,
      key: uid,
      hasVerifiedExif,
      isEntityKey: false,
    });

    scheduleTursoMirror(signal);

    return NextResponse.json(
      { enabled: true, recorded: true, signal },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to record crowd vote";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
