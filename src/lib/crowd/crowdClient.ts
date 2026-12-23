import type { CrowdSignalSummary, CrowdVoteKind } from "@/lib/types";
import { solvePowChallenge } from "./pow";

export const CROWD_SHIELD_STORAGE_KEY = "wallroom:crowd_shield_v1";

const CROWD_SESSION_STORAGE_KEY = "wallroom:crowd_ephemeral_sess_v1";
const MAX_BATCH_UIDS = 50;
const MAX_BATCH_ENTITIES = 30;
const MAX_SUBMIT_ENTITIES = 6;
const CLIENT_TIMEOUT_MS = 4_500;

const VALID_VOTE_KINDS: ReadonlySet<CrowdVoteKind> = new Set<CrowdVoteKind>([
  "ai_slop",
  "blurry_upscaled",
  "compression_artifacts",
  "clean",
]);

export interface CrowdStatus {
  enabled: boolean;
  mode: string;
}

export interface CrowdConsensusBatchParams {
  uids?: string[];
  entities?: string[];
  exifUids?: string[];
}

export interface SubmitCrowdVoteParams {
  uid: string;
  entityKeys?: string[];
  kind: CrowdVoteKind;
  hasVerifiedExif?: boolean;
}

export interface SubmitCrowdVoteResult {
  submitted: boolean;
  signal?: CrowdSignalSummary;
}

let cachedStatusPromise: Promise<CrowdStatus> | null = null;
let fallbackMemorySessionToken: string | null = null;

/**
 * Strictly opt-in local preference (`wallroom:crowd_shield_v1`, default `false`).
 */
export function isCrowdShieldEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(CROWD_SHIELD_STORAGE_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function setCrowdShieldEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CROWD_SHIELD_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Storage quota or private browsing restriction
  }
}

/**
 * Clears cached crowd status probe (useful for unit tests).
 */
export function resetCrowdClientCacheForTesting(): void {
  cachedStatusPromise = null;
  fallbackMemorySessionToken = null;
}

function getOrCreateEphemeralSessionToken(): string {
  const generateToken = (): string => {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  };

  if (typeof window !== "undefined") {
    try {
      const existing = window.sessionStorage.getItem(CROWD_SESSION_STORAGE_KEY);
      if (existing && existing.length >= 8) {
        return existing;
      }
      const created = generateToken();
      window.sessionStorage.setItem(CROWD_SESSION_STORAGE_KEY, created);
      return created;
    } catch {
      // Fall through to in-memory ephemeral token
    }
  }

  if (!fallbackMemorySessionToken) {
    fallbackMemorySessionToken = generateToken();
  }
  return fallbackMemorySessionToken;
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs: number = CLIENT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes `/api/crowd?health=1` at most once per browser session so unconfigured
 * deployments incur zero repeated network overhead.
 */
export function fetchCrowdStatus(): Promise<CrowdStatus> {
  if (cachedStatusPromise) {
    return cachedStatusPromise;
  }

  cachedStatusPromise = (async (): Promise<CrowdStatus> => {
    try {
      const res = await fetchWithTimeout("/api/crowd?health=1", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        return { enabled: false, mode: "disabled" };
      }
      const data = (await res.json()) as { enabled?: unknown; mode?: unknown };
      return {
        enabled: data?.enabled === true,
        mode: typeof data?.mode === "string" ? data.mode : "disabled",
      };
    } catch {
      return { enabled: false, mode: "disabled" };
    }
  })();

  return cachedStatusPromise;
}

function dedupeAndClamp(items: string[] | undefined, max: number): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Fetches anonymized crowd consensus summaries for a batch of wallpaper UIDs and entity keys.
 * Returns `{}` immediately if Crowd Shield is disabled locally or backend is unconfigured.
 */
export async function fetchCrowdConsensusBatch(
  params: CrowdConsensusBatchParams,
): Promise<Record<string, CrowdSignalSummary>> {
  if (!isCrowdShieldEnabled()) {
    return {};
  }

  const uids = dedupeAndClamp(params.uids, MAX_BATCH_UIDS);
  const entities = dedupeAndClamp(params.entities, MAX_BATCH_ENTITIES);
  if (uids.length === 0 && entities.length === 0) {
    return {};
  }

  const status = await fetchCrowdStatus();
  if (!status.enabled) {
    return {};
  }

  const exifUids = dedupeAndClamp(params.exifUids, MAX_BATCH_UIDS);
  const qs = new URLSearchParams();
  if (uids.length > 0) qs.set("uids", uids.join(","));
  if (entities.length > 0) qs.set("entities", entities.join(","));
  if (exifUids.length > 0) qs.set("exifUids", exifUids.join(","));

  try {
    const res = await fetchWithTimeout(`/api/crowd?${qs.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return {};
    const data = (await res.json()) as {
      enabled?: boolean;
      signals?: Record<string, CrowdSignalSummary>;
    };
    if (!data?.enabled || !data.signals || typeof data.signals !== "object") {
      return {};
    }
    return data.signals;
  } catch {
    return {};
  }
}

/**
 * Solves a lightweight 14-bit SHA-256 Proof-of-Work challenge in Web Crypto and
 * submits an objective technical vote to `/api/crowd`.
 * No-op if Crowd Shield is disabled locally or backend is unconfigured.
 */
export async function submitCrowdTechnicalVote(
  params: SubmitCrowdVoteParams,
): Promise<SubmitCrowdVoteResult> {
  if (!isCrowdShieldEnabled()) {
    return { submitted: false };
  }

  const uid = typeof params.uid === "string" ? params.uid.trim() : "";
  if (!uid || !VALID_VOTE_KINDS.has(params.kind)) {
    return { submitted: false };
  }

  const status = await fetchCrowdStatus();
  if (!status.enabled) {
    return { submitted: false };
  }

  const entityKeys = dedupeAndClamp(params.entityKeys, MAX_SUBMIT_ENTITIES).filter((k) =>
    /^(?:uploader|domain):/i.test(k),
  );

  try {
    const pow = await solvePowChallenge(uid, params.kind);
    const sessionToken = getOrCreateEphemeralSessionToken();
    const res = await fetchWithTimeout("/api/crowd", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Wallroom-Session": sessionToken,
      },
      body: JSON.stringify({
        uid,
        entityKeys,
        kind: params.kind,
        hasVerifiedExif: params.hasVerifiedExif === true,
        pow,
      }),
    });
    if (!res.ok) {
      return { submitted: false };
    }
    const data = (await res.json()) as {
      recorded?: boolean;
      signal?: CrowdSignalSummary;
    };
    return {
      submitted: data?.recorded === true,
      signal: data?.signal,
    };
  } catch {
    return { submitted: false };
  }
}
