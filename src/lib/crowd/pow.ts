import type { CrowdVoteKind } from "@/lib/types";

export const DEFAULT_POW_DIFFICULTY_BITS = 14;
export const DEFAULT_POW_MAX_CLOCK_SKEW_MS = 5 * 60_000;

export interface PowSolution {
  challenge: string;
  timestamp: number;
  nonce: number;
  difficultyBits: number;
}

export interface SolvePowOptions {
  timestamp?: number;
  difficultyBits?: number;
  maxIterations?: number;
}

export interface VerifyPowOptions {
  nowMs?: number;
  maxClockSkewMs?: number;
  minDifficultyBits?: number;
}

export interface VerifyPowResult {
  ok: boolean;
  reason?: string;
}

const textEncoder = new TextEncoder();

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is unavailable in this environment");
  }
  return subtle;
}

/**
 * Deterministic challenge string bound to the wallpaper UID, vote kind, and timestamp.
 */
export function buildPowChallenge(
  uid: string,
  kind: CrowdVoteKind,
  timestamp: number,
): string {
  return `wallroom-crowd-v1:${uid}:${kind}:${timestamp}`;
}

/**
 * Counts leading zero bits in a big-endian byte array (e.g. a SHA-256 digest).
 */
export function countLeadingZeroBits(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) {
      count += 8;
      continue;
    }
    count += Math.clz32(b) - 24;
    return count;
  }
  return count;
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const encoded = textEncoder.encode(input);
  const digest = await subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

/**
 * Solves a lightweight SHA-256 Proof-of-Work challenge using Web Crypto.
 * At default 14-bit difficulty (~16k hashes avg), takes ~15–40 ms in browsers
 * and <0.1 ms to verify on the server.
 */
export async function solvePowChallenge(
  uid: string,
  kind: CrowdVoteKind,
  opts?: SolvePowOptions,
): Promise<PowSolution> {
  const timestamp = Math.floor(
    opts?.timestamp !== undefined && Number.isFinite(opts.timestamp)
      ? opts.timestamp
      : Date.now(),
  );
  const difficultyBits = Math.max(
    0,
    Math.min(
      32,
      Math.floor(
        opts?.difficultyBits !== undefined && Number.isFinite(opts.difficultyBits)
          ? opts.difficultyBits
          : DEFAULT_POW_DIFFICULTY_BITS,
      ),
    ),
  );
  const defaultMaxIter = Math.max(500_000, 1 << Math.min(24, difficultyBits + 6));
  const maxIterations = Math.max(
    1,
    Math.floor(
      opts?.maxIterations !== undefined && Number.isFinite(opts.maxIterations)
        ? opts.maxIterations
        : defaultMaxIter,
    ),
  );

  const challenge = buildPowChallenge(uid, kind, timestamp);
  const prefix = `${challenge}:`;
  const subtle = getSubtleCrypto();

  // Batch parallel subtle.digest calls in small chunks to minimize async microtask overhead
  // while strictly honoring maxIterations and returning the lowest valid nonce.
  const batchSize = Math.min(32, maxIterations);
  for (let base = 0; base < maxIterations; base += batchSize) {
    const count = Math.min(batchSize, maxIterations - base);
    const promises = new Array<Promise<ArrayBuffer>>(count);
    for (let i = 0; i < count; i++) {
      const encoded = textEncoder.encode(`${prefix}${base + i}`);
      promises[i] = subtle.digest("SHA-256", encoded);
    }
    const digests = await Promise.all(promises);
    for (let i = 0; i < count; i++) {
      const zeros = countLeadingZeroBits(new Uint8Array(digests[i]));
      if (zeros >= difficultyBits) {
        return {
          challenge,
          timestamp,
          nonce: base + i,
          difficultyBits,
        };
      }
    }
  }

  throw new Error(
    `Failed to solve ${difficultyBits}-bit PoW challenge within ${maxIterations} iterations`,
  );
}

/**
 * Verifies a client-submitted SHA-256 Proof-of-Work solution.
 */
export async function verifyPowSolution(
  uid: string,
  kind: CrowdVoteKind,
  sol: PowSolution,
  opts?: VerifyPowOptions,
): Promise<VerifyPowResult> {
  if (!sol || typeof sol !== "object") {
    return { ok: false, reason: "Missing proof-of-work solution" };
  }

  if (
    typeof sol.challenge !== "string" ||
    typeof sol.timestamp !== "number" ||
    !Number.isFinite(sol.timestamp) ||
    typeof sol.nonce !== "number" ||
    !Number.isInteger(sol.nonce) ||
    sol.nonce < 0 ||
    typeof sol.difficultyBits !== "number" ||
    !Number.isFinite(sol.difficultyBits)
  ) {
    return { ok: false, reason: "Malformed proof-of-work solution fields" };
  }

  const minDifficultyBits = Math.max(
    0,
    Math.min(
      32,
      Math.floor(
        opts?.minDifficultyBits !== undefined && Number.isFinite(opts.minDifficultyBits)
          ? opts.minDifficultyBits
          : DEFAULT_POW_DIFFICULTY_BITS,
      ),
    ),
  );
  const maxClockSkewMs =
    opts?.maxClockSkewMs !== undefined && Number.isFinite(opts.maxClockSkewMs)
      ? Math.max(0, opts.maxClockSkewMs)
      : DEFAULT_POW_MAX_CLOCK_SKEW_MS;
  const nowMs =
    opts?.nowMs !== undefined && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (sol.difficultyBits < minDifficultyBits) {
    return {
      ok: false,
      reason: `PoW difficulty ${sol.difficultyBits} is below required minimum ${minDifficultyBits}`,
    };
  }

  if (Math.abs(nowMs - sol.timestamp) > maxClockSkewMs) {
    return {
      ok: false,
      reason: "PoW challenge timestamp is expired or outside allowed clock skew window",
    };
  }

  const expectedChallenge = buildPowChallenge(uid, kind, sol.timestamp);
  if (sol.challenge !== expectedChallenge) {
    return { ok: false, reason: "PoW challenge does not match uid, vote kind, and timestamp" };
  }

  const digest = await sha256Bytes(`${sol.challenge}:${sol.nonce}`);
  const leadingZeros = countLeadingZeroBits(digest);
  if (leadingZeros < minDifficultyBits) {
    return {
      ok: false,
      reason: `PoW hash has ${leadingZeros} leading zero bits; required at least ${minDifficultyBits}`,
    };
  }

  return { ok: true };
}
