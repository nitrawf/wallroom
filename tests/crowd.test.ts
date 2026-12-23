import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  evaluateCrowdConsensus,
  wilsonLowerBound95,
} from "@/lib/crowd/consensus";
import {
  DEFAULT_POW_DIFFICULTY_BITS,
  buildPowChallenge,
  countLeadingZeroBits,
  solvePowChallenge,
  verifyPowSolution,
} from "@/lib/crowd/pow";
import {
  computeDailyHmacHash,
  createDisabledCrowdStore,
  createMemoryCrowdStore,
  createUpstashCrowdStore,
  extractSubnetBucket,
  getConfiguredCrowdStore,
  isCrowdBackendConfigured,
  mirrorConsensusToTurso,
  setCrowdStoreForTesting,
} from "@/lib/crowd/store";
import {
  CROWD_SHIELD_STORAGE_KEY,
  fetchCrowdConsensusBatch,
  fetchCrowdStatus,
  isCrowdShieldEnabled,
  resetCrowdClientCacheForTesting,
  setCrowdShieldEnabled,
  submitCrowdTechnicalVote,
} from "@/lib/crowd/crowdClient";
import { GET as crowdGet, POST as crowdPost } from "@/app/api/crowd/route";

// ---------------------------------------------------------------------------
// 1. Wilson Score 95% Lower Bound
// ---------------------------------------------------------------------------
describe("crowd consensus: wilsonLowerBound95", () => {
  it("handles edge cases (zero/negative total, zero positives, out-of-range inputs)", () => {
    expect(wilsonLowerBound95(0, 0)).toBe(0);
    expect(wilsonLowerBound95(5, 0)).toBe(0);
    expect(wilsonLowerBound95(3, -10)).toBe(0);
    expect(wilsonLowerBound95(0, 10)).toBe(0);
    expect(wilsonLowerBound95(-5, 10)).toBe(0);
    expect(wilsonLowerBound95(Number.NaN, 10)).toBe(0);
    expect(wilsonLowerBound95(5, Number.NaN)).toBe(0);

    // Positives exceeding total are clamped to total
    expect(wilsonLowerBound95(20, 10)).toBeCloseTo(wilsonLowerBound95(10, 10), 8);
  });

  it("matches exact statistical 95% Wilson lower bounds", () => {
    // Exact values for z = 1.959963984540054:
    // 5/5 -> 1 / (1 + z^2 / 5) = 0.565517...
    expect(wilsonLowerBound95(5, 5)).toBeCloseTo(0.565517, 5);
    // 4/5 -> 0.3755346...
    expect(wilsonLowerBound95(4, 5)).toBeCloseTo(0.375535, 5);
    // 8/8 -> 1 / (1 + z^2 / 8) = 0.675592...
    expect(wilsonLowerBound95(8, 8)).toBeCloseTo(0.675592, 5);
    // 10/10 -> 1 / (1 + z^2 / 10) = 0.722467...
    expect(wilsonLowerBound95(10, 10)).toBeCloseTo(0.722467, 5);
    // 50/100 -> 0.403831...
    expect(wilsonLowerBound95(50, 100)).toBeCloseTo(0.403831, 5);
  });
});

// ---------------------------------------------------------------------------
// 2. Consensus Quorums, Anti-Sybil Subnet Gating, Entity Cross-Day, Canary EXIF
// ---------------------------------------------------------------------------
describe("crowd consensus: evaluateCrowdConsensus", () => {
  it("does not trigger below base session quorum (4 sessions = no trigger)", () => {
    const sig = evaluateCrowdConsensus({
      key: "wh-small",
      aiVotes: 4,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 4,
      distinctSubnets: 4,
      distinctDays: 2,
    });
    expect(sig.totalVotes).toBe(4);
    expect(sig.crowdAutoFilter).toBe(false);
    expect(sig.crowdAutoCaution).toBe(false);
    expect(sig.label).toBeUndefined();
  });

  it("blocks Sybil attacks from a single subnet even with many sessions", () => {
    const sybil = evaluateCrowdConsensus({
      key: "wh-sybil",
      aiVotes: 12,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 12,
      distinctSubnets: 1,
      distinctDays: 3,
    });
    expect(sybil.wilsonAiLb95).toBeGreaterThan(0.75);
    expect(sybil.crowdAutoFilter).toBe(false);
    expect(sybil.crowdAutoCaution).toBe(false);
    expect(sybil.label).toBeUndefined();

    const twoSubnets = evaluateCrowdConsensus({
      key: "wh-sybil-2",
      aiVotes: 10,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 10,
      distinctSubnets: 2,
      distinctDays: 2,
    });
    expect(twoSubnets.crowdAutoFilter).toBe(false);
    expect(twoSubnets.crowdAutoCaution).toBe(false);
  });

  it("triggers auto-filter at 5 sessions & 3 subnets for unanimous AI consensus, and caution at 4/5", () => {
    const filterSig = evaluateCrowdConsensus({
      key: "wh-ai-5",
      aiVotes: 5,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 5,
      distinctSubnets: 3,
      distinctDays: 1,
    });
    expect(filterSig.wilsonAiLb95).toBeGreaterThanOrEqual(0.5);
    expect(filterSig.crowdAutoFilter).toBe(true);
    expect(filterSig.crowdAutoCaution).toBe(false);
    expect(filterSig.label).toBe("Community flagged as AI-generated");

    const cautionSig = evaluateCrowdConsensus({
      key: "wh-ai-4of5",
      aiVotes: 4,
      lowTechVotes: 0,
      cleanVotes: 1,
      distinctSessions: 5,
      distinctSubnets: 3,
      distinctDays: 1,
    });
    expect(cautionSig.wilsonAiLb95).toBeGreaterThanOrEqual(0.32);
    expect(cautionSig.wilsonAiLb95).toBeLessThan(0.5);
    expect(cautionSig.crowdAutoFilter).toBe(false);
    expect(cautionSig.crowdAutoCaution).toBe(true);
    expect(cautionSig.label).toBe("Community caution — possible AI");
  });

  it("labels non-AI technical quality defects accurately", () => {
    const qualityCaution = evaluateCrowdConsensus({
      key: "wh-blur-5",
      aiVotes: 0,
      lowTechVotes: 5,
      cleanVotes: 0,
      distinctSessions: 5,
      distinctSubnets: 3,
      distinctDays: 1,
    });
    // wilsonLowerBound95(5, 5) = 0.5655 -> >= 0.42 (caution) and < 0.62 (not filter)
    expect(qualityCaution.crowdAutoFilter).toBe(false);
    expect(qualityCaution.crowdAutoCaution).toBe(true);
    expect(qualityCaution.label).toBe("Community caution — possible quality issue");

    const qualityFilter = evaluateCrowdConsensus({
      key: "wh-blur-7",
      aiVotes: 0,
      lowTechVotes: 7,
      cleanVotes: 0,
      distinctSessions: 7,
      distinctSubnets: 3,
      distinctDays: 1,
    });
    // wilsonLowerBound95(7, 7) = 0.6457 >= 0.62 -> auto-filter
    expect(qualityFilter.crowdAutoFilter).toBe(true);
    expect(qualityFilter.crowdAutoCaution).toBe(false);
    expect(qualityFilter.label).toBe("Community flagged quality issue");
  });

  it("enforces cross-day quorum (distinctDays >= 2) for entity keys (uploader:*, tag:*, domain:*)", () => {
    for (const key of ["uploader:wallhaven:bot1", "tag:ai_slop", "domain:slop.example"]) {
      const sameDay = evaluateCrowdConsensus({
        key,
        aiVotes: 6,
        lowTechVotes: 0,
        cleanVotes: 0,
        distinctSessions: 6,
        distinctSubnets: 4,
        distinctDays: 1,
      });
      expect(sameDay.crowdAutoFilter).toBe(false);
      expect(sameDay.crowdAutoCaution).toBe(false);

      const multiDay = evaluateCrowdConsensus({
        key,
        aiVotes: 6,
        lowTechVotes: 0,
        cleanVotes: 0,
        distinctSessions: 6,
        distinctSubnets: 4,
        distinctDays: 2,
      });
      expect(multiDay.crowdAutoFilter).toBe(true);
      expect(multiDay.label).toBe("Community flagged as AI-generated");
    }
  });

  it("enforces stricter Canary EXIF protection (8 sessions, 4 subnets, 0.65 filter / 0.58 caution)", () => {
    // 5 sessions / 3 subnets triggers standard, but NOT Canary EXIF
    const exifTooSmall = evaluateCrowdConsensus({
      key: "wh-camera-1",
      aiVotes: 7,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 7,
      distinctSubnets: 4,
      distinctDays: 2,
      hasVerifiedExif: true,
    });
    expect(exifTooSmall.crowdAutoFilter).toBe(false);
    expect(exifTooSmall.crowdAutoCaution).toBe(false);

    // 8 sessions but only 3 subnets -> blocked
    const exifTooFewSubnets = evaluateCrowdConsensus({
      key: "wh-camera-2",
      aiVotes: 8,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 8,
      distinctSubnets: 3,
      distinctDays: 2,
      hasVerifiedExif: true,
    });
    expect(exifTooFewSubnets.crowdAutoFilter).toBe(false);
    expect(exifTooFewSubnets.crowdAutoCaution).toBe(false);

    // 10 sessions / 5 subnets, 9/10 AI -> wilsonLb95 = 0.5958 (< 0.65, >= 0.58) -> caution only
    const exifCaution = evaluateCrowdConsensus({
      key: "wh-camera-3",
      aiVotes: 9,
      lowTechVotes: 0,
      cleanVotes: 1,
      distinctSessions: 10,
      distinctSubnets: 5,
      distinctDays: 2,
      hasVerifiedExif: true,
    });
    expect(exifCaution.wilsonAiLb95).toBeGreaterThanOrEqual(0.58);
    expect(exifCaution.wilsonAiLb95).toBeLessThan(0.65);
    expect(exifCaution.crowdAutoFilter).toBe(false);
    expect(exifCaution.crowdAutoCaution).toBe(true);
    expect(exifCaution.label).toBe("Community caution — possible AI");

    // 8 sessions / 4 subnets, 8/8 AI -> wilsonLb95 = 0.6756 >= 0.65 -> auto-filter
    const exifFilter = evaluateCrowdConsensus({
      key: "wh-camera-4",
      aiVotes: 8,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 8,
      distinctSubnets: 4,
      distinctDays: 2,
      hasVerifiedExif: true,
    });
    expect(exifFilter.wilsonAiLb95).toBeGreaterThanOrEqual(0.65);
    expect(exifFilter.crowdAutoFilter).toBe(true);
    expect(exifFilter.crowdAutoCaution).toBe(false);
    expect(exifFilter.label).toBe("Community flagged as AI-generated");
  });
});

// ---------------------------------------------------------------------------
// 3. Lightweight SHA-256 Proof-of-Work
// ---------------------------------------------------------------------------
describe("crowd PoW: solvePowChallenge & verifyPowSolution", () => {
  it("counts leading zero bits accurately across byte boundaries", () => {
    expect(countLeadingZeroBits(new Uint8Array([0xff, 0x00]))).toBe(0);
    expect(countLeadingZeroBits(new Uint8Array([0x80, 0x00]))).toBe(0);
    expect(countLeadingZeroBits(new Uint8Array([0x40, 0x00]))).toBe(1);
    expect(countLeadingZeroBits(new Uint8Array([0x01, 0xff]))).toBe(7);
    expect(countLeadingZeroBits(new Uint8Array([0x00, 0x80]))).toBe(8);
    expect(countLeadingZeroBits(new Uint8Array([0x00, 0x03]))).toBe(14);
    expect(countLeadingZeroBits(new Uint8Array([0x00, 0x01]))).toBe(15);
    expect(countLeadingZeroBits(new Uint8Array([0x00, 0x00, 0x80]))).toBe(16);
    expect(countLeadingZeroBits(new Uint8Array([0x00, 0x00]))).toBe(16);
  });

  it("solves and verifies default 14-bit PoW, and rejects wrong nonce, expired timestamp, tampered uid, and low difficulty", async () => {
    const nowMs = 1_750_000_000_000;
    const sol = await solvePowChallenge("wh-abc123", "ai_slop", {
      timestamp: nowMs,
      difficultyBits: DEFAULT_POW_DIFFICULTY_BITS,
    });

    expect(sol.challenge).toBe(buildPowChallenge("wh-abc123", "ai_slop", nowMs));
    expect(sol.difficultyBits).toBe(14);
    expect(sol.nonce).toBeGreaterThanOrEqual(0);

    // Valid solution passes
    const valid = await verifyPowSolution("wh-abc123", "ai_slop", sol, { nowMs: nowMs + 10_000 });
    expect(valid.ok).toBe(true);

    // Wrong nonce fails (test adjacent nonces until hash doesn't accidentally meet 14 bits)
    let wrongNonce = sol.nonce + 1;
    let wrongRes = await verifyPowSolution(
      "wh-abc123",
      "ai_slop",
      { ...sol, nonce: wrongNonce },
      { nowMs },
    );
    if (wrongRes.ok) {
      wrongNonce += 1;
      wrongRes = await verifyPowSolution(
        "wh-abc123",
        "ai_slop",
        { ...sol, nonce: wrongNonce },
        { nowMs },
      );
    }
    expect(wrongRes.ok).toBe(false);

    // Expired timestamp (> 5 min past) fails
    const expired = await verifyPowSolution("wh-abc123", "ai_slop", sol, {
      nowMs: nowMs + 5 * 60_000 + 1,
    });
    expect(expired.ok).toBe(false);

    // Future timestamp (> 5 min ahead) fails
    const future = await verifyPowSolution("wh-abc123", "ai_slop", sol, {
      nowMs: nowMs - 5 * 60_000 - 1,
    });
    expect(future.ok).toBe(false);

    // Tampered UID fails
    const tamperedUid = await verifyPowSolution("wh-different", "ai_slop", sol, { nowMs });
    expect(tamperedUid.ok).toBe(false);

    // Tampered kind fails
    const tamperedKind = await verifyPowSolution("wh-abc123", "clean", sol, { nowMs });
    expect(tamperedKind.ok).toBe(false);

    // Difficulty below server minimum fails
    const lowDiffSol = await solvePowChallenge("wh-low", "clean", {
      timestamp: nowMs,
      difficultyBits: 6,
    });
    const lowDiffCheck = await verifyPowSolution("wh-low", "clean", lowDiffSol, {
      nowMs,
      minDifficultyBits: 14,
    });
    expect(lowDiffCheck.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Privacy Helpers: IPv4 /24, IPv6 /48, Daily-Rotating HMAC
// ---------------------------------------------------------------------------
describe("crowd store: privacy helpers (subnet bucketing & daily HMAC)", () => {
  it("truncates IPv4 to /24 and IPv6 to /48 before hashing", () => {
    expect(extractSubnetBucket("203.0.113.45")).toBe("203.0.113.0/24");
    expect(extractSubnetBucket("203.0.113.200")).toBe("203.0.113.0/24");
    expect(extractSubnetBucket("203.0.113.45:54321")).toBe("203.0.113.0/24");
    expect(extractSubnetBucket("203.0.113.45, 10.0.0.1")).toBe("203.0.113.0/24");
    expect(extractSubnetBucket("::ffff:203.0.113.77")).toBe("203.0.113.0/24");

    expect(extractSubnetBucket("2001:0db8:85a3:0000:0000:8a2e:0370:7334")).toBe(
      "2001:db8:85a3::/48",
    );
    expect(extractSubnetBucket("2001:db8:85a3:ffff::99")).toBe("2001:db8:85a3::/48");
    expect(extractSubnetBucket("[2001:0db8:85a3::42]:443")).toBe("2001:db8:85a3::/48");
    expect(extractSubnetBucket("2001:db8::1")).toBe("2001:db8:0::/48");
    expect(extractSubnetBucket("::1")).toBe("0:0:0::/48");

    expect(extractSubnetBucket("")).toBe("unknown/0");
    expect(extractSubnetBucket("not-an-ip")).toBe("unknown/0");
  });

  it("computes deterministic 24-hex-char daily-rotating HMAC-SHA256 hashes", async () => {
    const h1 = await computeDailyHmacHash("secret-key", "2026-12-23", "session", "tok-123");
    const h2 = await computeDailyHmacHash("secret-key", "2026-12-23", "session", "tok-123");
    const hNextDay = await computeDailyHmacHash("secret-key", "2026-12-24", "session", "tok-123");
    const hDiffNs = await computeDailyHmacHash("secret-key", "2026-12-23", "subnet", "tok-123");
    const hDiffSecret = await computeDailyHmacHash(
      "other-secret",
      "2026-12-23",
      "session",
      "tok-123",
    );

    expect(h1).toMatch(/^[0-9a-f]{24}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hNextDay);
    expect(h1).not.toBe(hDiffNs);
    expect(h1).not.toBe(hDiffSecret);
  });
});

// ---------------------------------------------------------------------------
// 5. Upstash Redis REST Pipeline & Turso Mirror Formatting
// ---------------------------------------------------------------------------
describe("crowd store: Upstash Redis REST adapter & Turso mirror", () => {
  it("formats Upstash /pipeline commands for deduped recordVote and batched getTallies", async () => {
    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "[]"));
      calls.push({ url, auth: headers.get("authorization"), body });

      // Call 1: dedup pipeline for uid + 1 entity -> uid newly added (1), entity already seen (0)
      if (calls.length === 1) {
        return new Response(
          JSON.stringify([{ result: 1 }, { result: 1 }, { result: 0 }, { result: 1 }]),
          { status: 200 },
        );
      }
      // Call 2: counter update pipeline (only for uid, NOT entity)
      if (calls.length === 2) {
        return new Response(
          JSON.stringify([{ result: 1 }, { result: 1 }, { result: 1 }, { result: 1 }]),
          { status: 200 },
        );
      }
      // Call 3: getTallies batch for 2 keys
      return new Response(
        JSON.stringify([
          { result: ["ai", "6", "low", "1", "clean", "2"] },
          { result: 9 },
          { result: 5 },
          { result: 2 },
          { result: [] },
          { result: 0 },
          { result: 0 },
          { result: 0 },
        ]),
        { status: 200 },
      );
    });

    const store = createUpstashCrowdStore({
      url: "https://example.upstash.io/",
      token: "upstash-secret-token",
      fetchImpl: mockFetch,
    });
    expect(store.mode).toBe("upstash");

    await store.recordVote({
      uid: "wh-100",
      entityKeys: ["uploader:wallhaven:spammer"],
      kind: "ai_slop",
      sessionHash: "sess_aaa",
      subnetHash: "net_bbb",
      utcDay: "2026-12-23",
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://example.upstash.io/pipeline");
    expect(calls[0].auth).toBe("Bearer upstash-secret-token");
    expect(calls[0].body).toEqual([
      ["SADD", "wr:v1:dedup:2026-12-23:uid:wh-100", "sess_aaa"],
      ["EXPIRE", "wr:v1:dedup:2026-12-23:uid:wh-100", 172_800],
      ["SADD", "wr:v1:dedup:2026-12-23:entity:uploader:wallhaven:spammer", "sess_aaa"],
      ["EXPIRE", "wr:v1:dedup:2026-12-23:entity:uploader:wallhaven:spammer", 172_800],
    ]);

    // Only uid:wh-100 should have been incremented since entity returned SADD=0
    expect(calls[1].body).toEqual([
      ["PFADD", "wr:v1:hll:sess:uid:wh-100", "sess_aaa"],
      ["PFADD", "wr:v1:hll:net:uid:wh-100", "net_bbb"],
      ["SADD", "wr:v1:days:uid:wh-100", "2026-12-23"],
      ["HINCRBY", "wr:v1:tally:uid:wh-100", "ai", 1],
    ]);

    const tallies = await store.getTallies([
      "uid:wh-100",
      "entity:uploader:wallhaven:spammer",
    ]);
    expect(calls).toHaveLength(3);
    expect(calls[2].body).toEqual([
      ["HGETALL", "wr:v1:tally:uid:wh-100"],
      ["PFCOUNT", "wr:v1:hll:sess:uid:wh-100"],
      ["PFCOUNT", "wr:v1:hll:net:uid:wh-100"],
      ["SCARD", "wr:v1:days:uid:wh-100"],
      ["HGETALL", "wr:v1:tally:entity:uploader:wallhaven:spammer"],
      ["PFCOUNT", "wr:v1:hll:sess:entity:uploader:wallhaven:spammer"],
      ["PFCOUNT", "wr:v1:hll:net:entity:uploader:wallhaven:spammer"],
      ["SCARD", "wr:v1:days:entity:uploader:wallhaven:spammer"],
    ]);

    expect(tallies.get("uid:wh-100")).toEqual({
      key: "uid:wh-100",
      aiVotes: 6,
      lowTechVotes: 1,
      cleanVotes: 2,
      distinctSessions: 9,
      distinctSubnets: 5,
      distinctDays: 2,
      isEntityKey: false,
    });
    expect(tallies.get("entity:uploader:wallhaven:spammer")).toEqual({
      key: "entity:uploader:wallhaven:spammer",
      aiVotes: 0,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 0,
      distinctSubnets: 0,
      distinctDays: 0,
      isEntityKey: true,
    });
  });

  it("mirrors evaluated consensus to Turso HTTP /v2/pipeline and fails silently on errors", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    const signal = evaluateCrowdConsensus({
      key: "wh-mirror",
      aiVotes: 6,
      lowTechVotes: 0,
      cleanVotes: 0,
      distinctSessions: 6,
      distinctSubnets: 4,
      distinctDays: 2,
    });

    const ok = await mirrorConsensusToTurso(signal, {
      databaseUrl: "libsql://wallroom-prod.turso.io",
      authToken: "turso-jwt",
      fetchImpl: mockFetch,
    });
    expect(ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://wallroom-prod.turso.io/v2/pipeline");

    // Network failure never throws
    const failFetch: typeof fetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const okOnFail = await mirrorConsensusToTurso(signal, {
      databaseUrl: "https://wallroom-prod.turso.io",
      authToken: "turso-jwt",
      fetchImpl: failFetch,
    });
    expect(okOnFail).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. /api/crowd GET & POST Route Handlers
// ---------------------------------------------------------------------------
describe("API /api/crowd GET & POST", () => {
  beforeEach(() => {
    setCrowdStoreForTesting(createMemoryCrowdStore());
  });

  afterEach(() => {
    setCrowdStoreForTesting(null);
  });

  async function makeSignedVoteRequest(opts: {
    uid: string;
    kind: "ai_slop" | "blurry_upscaled" | "compression_artifacts" | "clean";
    entityKeys?: string[];
    hasVerifiedExif?: boolean;
    ip: string;
    sessionToken: string;
    headers?: Record<string, string>;
  }): Promise<NextRequest> {
    const pow = await solvePowChallenge(opts.uid, opts.kind);
    return new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://wallroom.app",
        "sec-fetch-site": "same-origin",
        "x-forwarded-for": opts.ip,
        "x-wallroom-session": opts.sessionToken,
        ...(opts.headers ?? {}),
      },
      body: JSON.stringify({
        uid: opts.uid,
        kind: opts.kind,
        entityKeys: opts.entityKeys ?? [],
        hasVerifiedExif: opts.hasVerifiedExif ?? false,
        pow,
      }),
    });
  }

  it("handles disabled mode cleanly for health, GET batch, and POST", async () => {
    setCrowdStoreForTesting(createDisabledCrowdStore());
    expect(isCrowdBackendConfigured()).toBe(false);
    expect(getConfiguredCrowdStore().mode).toBe("disabled");

    const healthRes = await crowdGet(new NextRequest("https://wallroom.app/api/crowd?health=1"));
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ enabled: false, mode: "disabled" });

    const getRes = await crowdGet(
      new NextRequest("https://wallroom.app/api/crowd?uids=wh-1,wh-2"),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("public, s-maxage=300");
    expect(await getRes.json()).toEqual({ enabled: false, signals: {} });

    const postReq = await makeSignedVoteRequest({
      uid: "wh-1",
      kind: "ai_slop",
      ip: "203.0.113.10",
      sessionToken: "session-disabled-01",
    });
    const postRes = await crowdPost(postReq);
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ enabled: false, recorded: false });
  });

  it("rejects personal taste reasons with 400", async () => {
    for (const badKind of ["not_my_taste", "off_topic", "cluttered_wallpaper", "great_wallpaper"]) {
      const req = new NextRequest("https://wallroom.app/api/crowd", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://wallroom.app",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          uid: "wh-taste-check",
          kind: badKind,
          pow: { challenge: "x", timestamp: Date.now(), nonce: 0, difficultyBits: 14 },
        }),
      });
      const res = await crowdPost(req);
      expect(res.status).toBe(400);
    }
  });

  it("blocks cross-site Sec-Fetch-Site and cross-origin Origin/Referer with 403", async () => {
    const pow = await solvePowChallenge("wh-csrf", "ai_slop");

    const crossSiteReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ uid: "wh-csrf", kind: "ai_slop", pow }),
    });
    expect((await crowdPost(crossSiteReq)).status).toBe(403);

    const crossOriginReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ uid: "wh-csrf", kind: "ai_slop", pow }),
    });
    expect((await crowdPost(crossOriginReq)).status).toBe(403);

    const crossRefererReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        referer: "https://evil.example/attack",
      },
      body: JSON.stringify({ uid: "wh-csrf", kind: "ai_slop", pow }),
    });
    expect((await crowdPost(crossRefererReq)).status).toBe(403);
  });

  it("rejects missing, invalid, or expired PoW with 403", async () => {
    // Missing PoW
    const missingPowReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ uid: "wh-pow", kind: "ai_slop" }),
    });
    expect((await crowdPost(missingPowReq)).status).toBe(403);

    // Invalid PoW nonce / challenge
    const badPowReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({
        uid: "wh-pow",
        kind: "ai_slop",
        pow: {
          challenge: buildPowChallenge("wh-pow", "ai_slop", Date.now()),
          timestamp: Date.now(),
          nonce: 0,
          difficultyBits: 14,
        },
      }),
    });
    expect((await crowdPost(badPowReq)).status).toBe(403);

    // Expired PoW (10 minutes old)
    const oldTs = Date.now() - 10 * 60_000;
    const expiredPow = await solvePowChallenge("wh-pow-exp", "ai_slop", { timestamp: oldTs });
    const expiredReq = new NextRequest("https://wallroom.app/api/crowd", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({
        uid: "wh-pow-exp",
        kind: "ai_slop",
        pow: expiredPow,
      }),
    });
    expect((await crowdPost(expiredReq)).status).toBe(403);
  });

  it("deduplicates same-day double votes from the same session", async () => {
    const req1 = await makeSignedVoteRequest({
      uid: "wh-dedup",
      kind: "ai_slop",
      ip: "198.51.100.12",
      sessionToken: "session-same-user-1",
    });
    const res1 = await crowdPost(req1);
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.enabled).toBe(true);
    expect(body1.recorded).toBe(true);
    expect(body1.signal.aiVotes).toBe(1);
    expect(body1.signal.distinctSessions).toBe(1);

    // Second vote from same session on same day must NOT increment tallies
    const req2 = await makeSignedVoteRequest({
      uid: "wh-dedup",
      kind: "ai_slop",
      ip: "198.51.100.12",
      sessionToken: "session-same-user-1",
    });
    const res2 = await crowdPost(req2);
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.signal.aiVotes).toBe(1);
    expect(body2.signal.totalVotes).toBe(1);
    expect(body2.signal.distinctSessions).toBe(1);
  });

  it("aggregates multi-session/multi-subnet votes into Wilson LB95 consensus, respects Canary EXIF, and gates entity keys", async () => {
    const voters = [
      { ip: "198.51.100.10", sess: "sess-alpha-001" },
      { ip: "198.51.100.20", sess: "sess-alpha-002" }, // same /24 subnet as #1
      { ip: "203.0.113.15", sess: "sess-beta-003" },
      { ip: "203.0.113.99", sess: "sess-beta-004" }, // same /24 subnet as #3
      { ip: "192.0.2.42", sess: "sess-gamma-005" }, // 3rd distinct /24 subnet!
    ];

    let lastBody: { signal: { crowdAutoFilter: boolean; wilsonAiLb95: number } } | null = null;
    for (const v of voters) {
      const req = await makeSignedVoteRequest({
        uid: "wh-slop-consensus",
        kind: "ai_slop",
        entityKeys: ["uploader:wallhaven:ai_bot", "domain:slop.art", "tag:should_be_ignored"],
        ip: v.ip,
        sessionToken: v.sess,
      });
      const res = await crowdPost(req);
      expect(res.status).toBe(200);
      lastBody = await res.json();
    }

    expect(lastBody?.signal.crowdAutoFilter).toBe(true);
    expect(lastBody?.signal.wilsonAiLb95).toBeCloseTo(wilsonLowerBound95(5, 5), 5);

    // GET /api/crowd without exifUids -> auto-filtered!
    const getNormal = await crowdGet(
      new NextRequest(
        "https://wallroom.app/api/crowd?uids=wh-slop-consensus&entities=uploader:wallhaven:ai_bot,domain:slop.art,tag:should_be_ignored",
      ),
    );
    expect(getNormal.status).toBe(200);
    expect(getNormal.headers.get("cache-control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=600",
    );
    const dataNormal = await getNormal.json();
    expect(dataNormal.enabled).toBe(true);
    expect(dataNormal.mode).toBe("memory");
    expect(dataNormal.signals["wh-slop-consensus"].crowdAutoFilter).toBe(true);
    expect(dataNormal.signals["wh-slop-consensus"].distinctSessions).toBe(5);
    expect(dataNormal.signals["wh-slop-consensus"].distinctSubnets).toBe(3);

    // Entity keys recorded across only 1 day must NOT trigger auto-filter yet
    expect(dataNormal.signals["uploader:wallhaven:ai_bot"].aiVotes).toBe(5);
    expect(dataNormal.signals["uploader:wallhaven:ai_bot"].distinctDays).toBe(1);
    expect(dataNormal.signals["uploader:wallhaven:ai_bot"].crowdAutoFilter).toBe(false);
    expect(dataNormal.signals["domain:slop.art"].aiVotes).toBe(5);
    // tag:* is ignored on POST entityKeys
    expect(dataNormal.signals["tag:should_be_ignored"]).toBeUndefined();

    // GET /api/crowd WITH exifUids -> Canary EXIF protection blocks auto-filter at only 5 sessions!
    const getExif = await crowdGet(
      new NextRequest(
        "https://wallroom.app/api/crowd?uids=wh-slop-consensus&exifUids=wh-slop-consensus",
      ),
    );
    const dataExif = await getExif.json();
    expect(dataExif.signals["wh-slop-consensus"].crowdAutoFilter).toBe(false);
    expect(dataExif.signals["wh-slop-consensus"].crowdAutoCaution).toBe(false);
  });

  it("blocks single-/24-subnet Sybil attack even with 5 distinct sessions over POST /api/crowd", async () => {
    let lastSignal: { distinctSessions: number; distinctSubnets: number; crowdAutoFilter: boolean; crowdAutoCaution: boolean } | null = null;
    for (let i = 1; i <= 5; i++) {
      const req = await makeSignedVoteRequest({
        uid: "wh-sybil-post",
        kind: "ai_slop",
        ip: `203.0.113.${10 + i}`, // all in 203.0.113.0/24!
        sessionToken: `sybil-session-000${i}`,
      });
      const res = await crowdPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      lastSignal = body.signal;
    }

    expect(lastSignal?.distinctSessions).toBe(5);
    expect(lastSignal?.distinctSubnets).toBe(1);
    expect(lastSignal?.crowdAutoFilter).toBe(false);
    expect(lastSignal?.crowdAutoCaution).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 7. Browser Client Helpers (crowdClient.ts)
// ---------------------------------------------------------------------------
describe("crowdClient: opt-in storage pref & zero-overhead disabled mode", () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  function installMockBrowserStorage(): Map<string, string> {
    const localMap = new Map<string, string>();
    const sessionMap = new Map<string, string>();
    const makeStorage = (map: Map<string, string>) => ({
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, String(v));
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => map.clear(),
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size;
      },
    });
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: makeStorage(localMap),
        sessionStorage: makeStorage(sessionMap),
      },
      configurable: true,
      writable: true,
    });
    return localMap;
  }

  beforeEach(() => {
    resetCrowdClientCacheForTesting();
    installMockBrowserStorage();
  });

  afterEach(() => {
    resetCrowdClientCacheForTesting();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  });

  it("defaults strictly to opt-out (false) and makes zero network requests when disabled", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    expect(isCrowdShieldEnabled()).toBe(false);
    expect(await fetchCrowdConsensusBatch({ uids: ["wh-1"] })).toEqual({});
    expect(
      await submitCrowdTechnicalVote({ uid: "wh-1", kind: "ai_slop" }),
    ).toEqual({ submitted: false });
    expect(fetchSpy).not.toHaveBeenCalled();

    setCrowdShieldEnabled(true);
    expect(isCrowdShieldEnabled()).toBe(true);
    expect(window.localStorage.getItem(CROWD_SHIELD_STORAGE_KEY)).toBe("1");
  });

  it("caches /api/crowd?health=1 per session so unconfigured deployments make at most 1 probe", async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(JSON.stringify({ enabled: false, mode: "disabled" }), {
        status: 200,
      });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    setCrowdShieldEnabled(true);

    const status1 = await fetchCrowdStatus();
    const status2 = await fetchCrowdStatus();
    const batch = await fetchCrowdConsensusBatch({ uids: ["wh-1", "wh-2"] });
    const submit = await submitCrowdTechnicalVote({ uid: "wh-1", kind: "ai_slop" });

    expect(status1).toEqual({ enabled: false, mode: "disabled" });
    expect(status2).toEqual({ enabled: false, mode: "disabled" });
    expect(batch).toEqual({});
    expect(submit).toEqual({ submitted: false });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/crowd?health=1");
  });

  it("solves PoW and submits vote / fetches batch when opted in and backend enabled", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/crowd?health=1") {
        return new Response(JSON.stringify({ enabled: true, mode: "upstash" }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/crowd?")) {
        return new Response(
          JSON.stringify({
            enabled: true,
            mode: "upstash",
            signals: {
              "wh-42": evaluateCrowdConsensus({
                key: "wh-42",
                aiVotes: 5,
                lowTechVotes: 0,
                cleanVotes: 0,
                distinctSessions: 5,
                distinctSubnets: 3,
                distinctDays: 1,
              }),
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/crowd" && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body));
        const powOk = await verifyPowSolution(parsed.uid, parsed.kind, parsed.pow);
        expect(powOk.ok).toBe(true);
        return new Response(
          JSON.stringify({
            enabled: true,
            recorded: true,
            signal: evaluateCrowdConsensus({
              key: parsed.uid,
              aiVotes: 1,
              lowTechVotes: 0,
              cleanVotes: 0,
              distinctSessions: 1,
              distinctSubnets: 1,
              distinctDays: 1,
            }),
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    setCrowdShieldEnabled(true);

    const signals = await fetchCrowdConsensusBatch({
      uids: ["wh-42"],
      entities: ["uploader:wallhaven:bot"],
    });
    expect(signals["wh-42"]?.crowdAutoFilter).toBe(true);

    const submitRes = await submitCrowdTechnicalVote({
      uid: "wh-42",
      entityKeys: ["uploader:wallhaven:bot", "tag:dropped_client_side"],
      kind: "ai_slop",
    });
    expect(submitRes.submitted).toBe(true);
    expect(submitRes.signal?.aiVotes).toBe(1);
  });
});
