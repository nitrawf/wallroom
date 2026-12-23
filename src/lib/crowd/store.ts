import type { CrowdSignalSummary, CrowdVoteKind } from "@/lib/types";
import type { RawCrowdTally } from "./consensus";

export interface CrowdVoteRecordInput {
  uid: string;
  entityKeys: string[];
  kind: CrowdVoteKind;
  sessionHash: string;
  subnetHash: string;
  utcDay: string;
}

export interface CrowdStoreAdapter {
  readonly mode: "upstash" | "memory" | "disabled";
  recordVote(input: CrowdVoteRecordInput): Promise<void>;
  getTallies(keys: string[]): Promise<Map<string, RawCrowdTally>>;
}

export interface UpstashStoreOptions {
  url?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface TursoMirrorOptions {
  databaseUrl?: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEDUP_TTL_SECONDS = 172_800; // 48 hours
const DEFAULT_UPSTREAM_TIMEOUT_MS = 5_000;
const FALLBACK_HMAC_SECRET = "wallroom-crowd-v1-default-hmac-key";
const ENTITY_RAW_PREFIX_RE = /^(?:uploader|tag|domain):/i;

const textEncoder = new TextEncoder();

export function toUidStoreKey(uid: string): string {
  return `uid:${uid}`;
}

export function toEntityStoreKey(entityKey: string): string {
  return `entity:${entityKey}`;
}

function normalizeStoreKey(key: string): string {
  if (key.startsWith("uid:") || key.startsWith("entity:")) {
    return key;
  }
  if (ENTITY_RAW_PREFIX_RE.test(key)) {
    return toEntityStoreKey(key);
  }
  return toUidStoreKey(key);
}

export function getUtcDayString(nowMs: number = Date.now()): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(safeMs).toISOString().slice(0, 10);
}

function voteKindToBucket(kind: CrowdVoteKind): "ai" | "low" | "clean" {
  switch (kind) {
    case "ai_slop":
      return "ai";
    case "blurry_upscaled":
    case "compression_artifacts":
      return "low";
    case "clean":
      return "clean";
  }
}

/**
 * Computes a daily-rotating 24-hex-char (96-bit) HMAC-SHA256 hash using Web Crypto.
 * Raw IPs and stable user identifiers are never stored anywhere.
 */
export async function computeDailyHmacHash(
  secret: string,
  utcDay: string,
  namespace: "session" | "subnet",
  rawValue: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is unavailable in this environment");
  }

  const keyMaterial = textEncoder.encode(secret.length > 0 ? secret : FALLBACK_HMAC_SECRET);
  const cryptoKey = await subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = textEncoder.encode(`${utcDay}:${namespace}:${rawValue}`);
  const signature = await subtle.sign("HMAC", cryptoKey, message);
  const bytes = new Uint8Array(signature);

  let hex = "";
  for (let i = 0; i < 12; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function parseIpv4Octets(raw: string): [number, number, number, number] | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function expandIpv6Hextets(raw: string): number[] | null {
  let working = raw.toLowerCase();
  const zoneIdx = working.indexOf("%");
  if (zoneIdx !== -1) {
    working = working.slice(0, zoneIdx);
  }

  // Handle embedded dotted-quad IPv4 suffix (e.g. ::ffff:192.0.2.128)
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4Octets(working.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (segment === "") return [];
    const groups = segment.split(":");
    const parsed: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      parsed.push(Number.parseInt(g, 16));
    }
    return parsed;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroups(doubleColonParts[0]);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseGroups(doubleColonParts[0]);
  const right = parseGroups(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Truncates IPv4 addresses to `/24` (`a.b.c.0/24`) and IPv6 addresses to `/48`
 * (first 3 canonical hextets, e.g. `2001:db8:85a3::/48`) BEFORE hashing.
 */
export function extractSubnetBucket(ip: string): string {
  if (typeof ip !== "string") return "unknown/0";
  // Take first hop when handed a raw X-Forwarded-For chain
  let cleaned = ip.split(",")[0].trim();
  if (!cleaned) return "unknown/0";

  // Strip bracketed IPv6 with optional port: [2001:db8::1]:443
  if (cleaned.startsWith("[")) {
    const closeIdx = cleaned.indexOf("]");
    if (closeIdx > 1) {
      cleaned = cleaned.slice(1, closeIdx);
    }
  } else if (cleaned.includes(".") && cleaned.includes(":") && !cleaned.includes("::")) {
    // Strip IPv4:port unless it's an IPv4-mapped IPv6 address
    const colonCount = cleaned.split(":").length - 1;
    if (colonCount === 1) {
      cleaned = cleaned.slice(0, cleaned.indexOf(":"));
    }
  }

  const ipv4 = parseIpv4Octets(cleaned);
  if (ipv4) {
    return `${ipv4[0]}.${ipv4[1]}.${ipv4[2]}.0/24`;
  }

  if (cleaned.includes(":")) {
    const hextets = expandIpv6Hextets(cleaned);
    if (hextets) {
      // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) to IPv4 /24 bucket
      const isIpv4Mapped =
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0xffff;
      if (isIpv4Mapped) {
        const a = (hextets[6] >> 8) & 0xff;
        const b = hextets[6] & 0xff;
        const c = (hextets[7] >> 8) & 0xff;
        return `${a}.${b}.${c}.0/24`;
      }
      return `${hextets[0].toString(16)}:${hextets[1].toString(16)}:${hextets[2].toString(16)}::/48`;
    }
  }

  return "unknown/0";
}

function collectVoteStoreKeys(uid: string, entityKeys: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const uidKey = toUidStoreKey(uid);
  seen.add(uidKey);
  out.push(uidKey);

  for (const rawEntity of entityKeys) {
    const trimmed = rawEntity.trim();
    if (!trimmed) continue;
    const entKey = trimmed.startsWith("entity:") ? trimmed : toEntityStoreKey(trimmed);
    if (!seen.has(entKey)) {
      seen.add(entKey);
      out.push(entKey);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Upstash Redis REST Adapter
// ---------------------------------------------------------------------------

interface UpstashPipelineEntry {
  result?: unknown;
  error?: string;
}

function parseRedisHashMap(raw: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      map[String(raw[i])] = String(raw[i + 1]);
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      map[k] = String(v ?? "");
    }
  }
  return map;
}

function parseRedisCount(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? "0"), 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

export function createUpstashCrowdStore(opts?: UpstashStoreOptions): CrowdStoreAdapter {
  const rawUrl = (opts?.url ?? process.env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const token = (opts?.token ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  if (!baseUrl || !token) {
    throw new Error("Upstash crowd store requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN");
  }

  async function runPipeline(
    commands: Array<Array<string | number>>,
  ): Promise<UpstashPipelineEntry[]> {
    const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${baseUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(commands),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(`Upstash Redis REST pipeline failed with HTTP ${res.status}`);
      }
      const data = (await res.json()) as unknown;
      if (!Array.isArray(data)) {
        throw new Error("Unexpected non-array response from Upstash pipeline");
      }
      const entries = data as UpstashPipelineEntry[];
      for (const entry of entries) {
        if (entry && typeof entry.error === "string" && entry.error.length > 0) {
          throw new Error(`Upstash Redis pipeline command error: ${entry.error}`);
        }
      }
      return entries;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    mode: "upstash",

    async recordVote(input: CrowdVoteRecordInput): Promise<void> {
      const storeKeys = collectVoteStoreKeys(input.uid, input.entityKeys);
      const bucket = voteKindToBucket(input.kind);

      // Step 1: Per-key per-day session deduplication with 48h TTL
      const dedupCommands: Array<Array<string | number>> = [];
      for (const key of storeKeys) {
        const dedupKey = `wr:v1:dedup:${input.utcDay}:${key}`;
        dedupCommands.push(["SADD", dedupKey, input.sessionHash]);
        dedupCommands.push(["EXPIRE", dedupKey, DEDUP_TTL_SECONDS]);
      }

      const dedupResults = await runPipeline(dedupCommands);

      // Step 2: Increment counters only for keys where this session has not voted today
      const updateCommands: Array<Array<string | number>> = [];
      for (let i = 0; i < storeKeys.length; i++) {
        const added = parseRedisCount(dedupResults[i * 2]?.result);
        if (added !== 1) continue;

        const key = storeKeys[i];
        updateCommands.push(["PFADD", `wr:v1:hll:sess:${key}`, input.sessionHash]);
        updateCommands.push(["PFADD", `wr:v1:hll:net:${key}`, input.subnetHash]);
        updateCommands.push(["SADD", `wr:v1:days:${key}`, input.utcDay]);
        updateCommands.push(["HINCRBY", `wr:v1:tally:${key}`, bucket, 1]);
      }

      if (updateCommands.length > 0) {
        await runPipeline(updateCommands);
      }
    },

    async getTallies(keys: string[]): Promise<Map<string, RawCrowdTally>> {
      const out = new Map<string, RawCrowdTally>();
      if (keys.length === 0) return out;

      const normalized = keys.map((k) => ({
        requestedKey: k,
        storeKey: normalizeStoreKey(k),
      }));

      const commands: Array<Array<string | number>> = [];
      for (const { storeKey } of normalized) {
        commands.push(["HGETALL", `wr:v1:tally:${storeKey}`]);
        commands.push(["PFCOUNT", `wr:v1:hll:sess:${storeKey}`]);
        commands.push(["PFCOUNT", `wr:v1:hll:net:${storeKey}`]);
        commands.push(["SCARD", `wr:v1:days:${storeKey}`]);
      }

      const results = await runPipeline(commands);
      for (let i = 0; i < normalized.length; i++) {
        const { requestedKey, storeKey } = normalized[i];
        const base = i * 4;
        const hash = parseRedisHashMap(results[base]?.result);
        const distinctSessions = parseRedisCount(results[base + 1]?.result);
        const distinctSubnets = parseRedisCount(results[base + 2]?.result);
        const distinctDays = parseRedisCount(results[base + 3]?.result);

        out.set(requestedKey, {
          key: requestedKey,
          aiVotes: parseRedisCount(hash.ai),
          lowTechVotes: parseRedisCount(hash.low),
          cleanVotes: parseRedisCount(hash.clean),
          distinctSessions,
          distinctSubnets,
          distinctDays,
          isEntityKey: storeKey.startsWith("entity:"),
        });
      }

      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Optional Turso HTTP SQL Mirror (/v2/pipeline)
// ---------------------------------------------------------------------------

export function isTursoMirrorConfigured(): boolean {
  const url = (process.env.TURSO_DATABASE_URL ?? "").trim();
  const token = (process.env.TURSO_AUTH_TOKEN ?? "").trim();
  return Boolean(url && token);
}

function normalizeTursoHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("libsql://")) {
    return `https://${trimmed.slice("libsql://".length)}`;
  }
  return trimmed;
}

/**
 * Best-effort async mirror of evaluated crowd consensus into Turso via HTTP SQL `/v2/pipeline`.
 * Never throws; returns `false` silently when unconfigured or on transient failure.
 */
export async function mirrorConsensusToTurso(
  signal: CrowdSignalSummary,
  opts?: TursoMirrorOptions,
): Promise<boolean> {
  const rawUrl = (opts?.databaseUrl ?? process.env.TURSO_DATABASE_URL ?? "").trim();
  const authToken = (opts?.authToken ?? process.env.TURSO_AUTH_TOKEN ?? "").trim();
  if (!rawUrl || !authToken) {
    return false;
  }

  const endpoint = `${normalizeTursoHttpUrl(rawUrl)}/v2/pipeline`;
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const updatedAt = Date.now();

  const sql = `INSERT INTO crowd_consensus (
  key, ai_votes, low_tech_votes, clean_votes, total_votes,
  distinct_sessions, distinct_subnets, distinct_days,
  wilson_ai_lb95, wilson_defect_lb95,
  crowd_auto_caution, crowd_auto_filter, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  ai_votes = excluded.ai_votes,
  low_tech_votes = excluded.low_tech_votes,
  clean_votes = excluded.clean_votes,
  total_votes = excluded.total_votes,
  distinct_sessions = excluded.distinct_sessions,
  distinct_subnets = excluded.distinct_subnets,
  distinct_days = excluded.distinct_days,
  wilson_ai_lb95 = excluded.wilson_ai_lb95,
  wilson_defect_lb95 = excluded.wilson_defect_lb95,
  crowd_auto_caution = excluded.crowd_auto_caution,
  crowd_auto_filter = excluded.crowd_auto_filter,
  updated_at = excluded.updated_at`;

  const body = {
    requests: [
      {
        type: "execute",
        stmt: {
          sql,
          args: [
            { type: "text", value: signal.key },
            { type: "integer", value: String(signal.aiVotes) },
            { type: "integer", value: String(signal.lowTechVotes) },
            { type: "integer", value: String(signal.cleanVotes) },
            { type: "integer", value: String(signal.totalVotes) },
            { type: "integer", value: String(signal.distinctSessions) },
            { type: "integer", value: String(signal.distinctSubnets) },
            { type: "integer", value: String(signal.distinctDays) },
            { type: "float", value: signal.wilsonAiLb95 },
            { type: "float", value: signal.wilsonDefectLb95 },
            { type: "integer", value: signal.crowdAutoCaution ? "1" : "0" },
            { type: "integer", value: signal.crowdAutoFilter ? "1" : "0" },
            { type: "integer", value: String(updatedAt) },
          ],
        },
      },
      { type: "close" },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// In-Memory Deterministic Adapter (for unit tests)
// ---------------------------------------------------------------------------

interface MemoryBucketEntry {
  aiVotes: number;
  lowTechVotes: number;
  cleanVotes: number;
  sessions: Set<string>;
  subnets: Set<string>;
  days: Set<string>;
}

export function createMemoryCrowdStore(): CrowdStoreAdapter {
  const dedupByDayKey = new Map<string, Set<string>>();
  const entries = new Map<string, MemoryBucketEntry>();

  return {
    mode: "memory",

    async recordVote(input: CrowdVoteRecordInput): Promise<void> {
      const storeKeys = collectVoteStoreKeys(input.uid, input.entityKeys);
      const bucket = voteKindToBucket(input.kind);

      for (const key of storeKeys) {
        const dedupKey = `${input.utcDay}:${key}`;
        let seenSessions = dedupByDayKey.get(dedupKey);
        if (!seenSessions) {
          seenSessions = new Set<string>();
          dedupByDayKey.set(dedupKey, seenSessions);
        }
        if (seenSessions.has(input.sessionHash)) {
          continue;
        }
        seenSessions.add(input.sessionHash);

        let entry = entries.get(key);
        if (!entry) {
          entry = {
            aiVotes: 0,
            lowTechVotes: 0,
            cleanVotes: 0,
            sessions: new Set<string>(),
            subnets: new Set<string>(),
            days: new Set<string>(),
          };
          entries.set(key, entry);
        }

        if (bucket === "ai") entry.aiVotes += 1;
        else if (bucket === "low") entry.lowTechVotes += 1;
        else entry.cleanVotes += 1;

        entry.sessions.add(input.sessionHash);
        entry.subnets.add(input.subnetHash);
        entry.days.add(input.utcDay);
      }
    },

    async getTallies(keys: string[]): Promise<Map<string, RawCrowdTally>> {
      const out = new Map<string, RawCrowdTally>();
      for (const requestedKey of keys) {
        const storeKey = normalizeStoreKey(requestedKey);
        const entry = entries.get(storeKey);
        out.set(requestedKey, {
          key: requestedKey,
          aiVotes: entry?.aiVotes ?? 0,
          lowTechVotes: entry?.lowTechVotes ?? 0,
          cleanVotes: entry?.cleanVotes ?? 0,
          distinctSessions: entry?.sessions.size ?? 0,
          distinctSubnets: entry?.subnets.size ?? 0,
          distinctDays: entry?.days.size ?? 0,
          isEntityKey: storeKey.startsWith("entity:"),
        });
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Disabled Adapter & Global Store Registry
// ---------------------------------------------------------------------------

export function createDisabledCrowdStore(): CrowdStoreAdapter {
  return {
    mode: "disabled",
    async recordVote(): Promise<void> {
      // Zero-overhead disabled mode
    },
    async getTallies(): Promise<Map<string, RawCrowdTally>> {
      return new Map();
    },
  };
}

const DISABLED_STORE = createDisabledCrowdStore();

let testStoreOverride: CrowdStoreAdapter | null = null;
let cachedUpstashKey = "";
let cachedUpstashStore: CrowdStoreAdapter | null = null;

export function setCrowdStoreForTesting(store: CrowdStoreAdapter | null): void {
  testStoreOverride = store;
}

export function isCrowdBackendConfigured(): boolean {
  if (testStoreOverride) {
    return testStoreOverride.mode !== "disabled";
  }
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  return Boolean(url && token);
}

export function getConfiguredCrowdStore(): CrowdStoreAdapter {
  if (testStoreOverride) {
    return testStoreOverride;
  }
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  if (!url || !token) {
    return DISABLED_STORE;
  }
  const cacheKey = `${url}\0${token}`;
  if (!cachedUpstashStore || cachedUpstashKey !== cacheKey) {
    cachedUpstashKey = cacheKey;
    cachedUpstashStore = createUpstashCrowdStore({ url, token });
  }
  return cachedUpstashStore;
}
