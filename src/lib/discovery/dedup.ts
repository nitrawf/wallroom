import type { DiscoveryCandidate } from "@/lib/types";
import { hammingDistance } from "@/lib/analyzer";

export interface DualDhash {
  fullDhash: string;
  centerDhash: string;
}

/**
 * Counts set bits in a 16-char 64-bit hex hash.
 */
export function dhashPopcount(hex: string): number {
  if (!hex || hex.length !== 16) return 0;
  try {
    let x = BigInt("0x" + hex);
    let count = 0;
    while (x > 0n) {
      x &= x - 1n;
      count++;
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Guard against low-entropy hashes (e.g. two distinct pure-black #000000 OLED
 * minimalist wallpapers both producing near-zero gradients).
 */
export function isInformativeDhash(hex?: string): hex is string {
  if (!hex || hex.length !== 16 || hex === "0000000000000000") return false;
  const bits = dhashPopcount(hex);
  return bits >= 6 && bits <= 58;
}

/**
 * Pure perceptual near-duplicate check across full-frame and center-70% dHashes.
 * Catches:
 * 1) Exact re-uploads / recompressions / brightness tweaks (`full vs full <= 10`)
 * 2) Slightly reframed / shifted versions (`center vs center <= 8`)
 * 3) Tighter or looser crops of the same artwork (`center vs full <= 8` or `full vs center <= 8`)
 */
export function arePerceptualHashesDuplicate(
  a: { fullDhash?: string; centerDhash?: string },
  b: { fullDhash?: string; centerDhash?: string },
): boolean {
  const aFull = isInformativeDhash(a.fullDhash) ? a.fullDhash : null;
  const bFull = isInformativeDhash(b.fullDhash) ? b.fullDhash : null;
  const aCenter = isInformativeDhash(a.centerDhash) ? a.centerDhash : null;
  const bCenter = isInformativeDhash(b.centerDhash) ? b.centerDhash : null;

  if (aFull && bFull && hammingDistance(aFull, bFull) <= 10) {
    return true;
  }
  if (aCenter && bCenter && hammingDistance(aCenter, bCenter) <= 8) {
    return true;
  }
  if (aCenter && bFull && hammingDistance(aCenter, bFull) <= 8) {
    return true;
  }
  if (aFull && bCenter && hammingDistance(aFull, bCenter) <= 8) {
    return true;
  }
  return false;
}

/**
 * Computes a 64-bit horizontal difference hash from a 9x8 grayscale raw buffer.
 */
export function dhashFromGray9x8(gray: Uint8Array): string {
  if (gray.length < 72) return "0000000000000000";
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    const row = y * 9;
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (gray[row + x + 1] > gray[row + x] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

/**
 * Pure list deduplicator keeping the first (highest-ranked) candidate for any
 * exact or slightly cropped perceptual duplicate pair.
 */
export function deduplicateCandidatesPerceptually(
  candidates: DiscoveryCandidate[],
  existingHashes: Array<{ fullDhash?: string; centerDhash?: string }> = [],
): DiscoveryCandidate[] {
  if (candidates.length <= 1 && existingHashes.length === 0) return candidates;
  const kept: DiscoveryCandidate[] = [];
  const seen: Array<{ fullDhash?: string; centerDhash?: string }> = [...existingHashes];

  for (const cand of candidates) {
    const h = { fullDhash: cand.thumbDhash, centerDhash: cand.thumbCenterDhash };
    const hasAnyHash = isInformativeDhash(h.fullDhash) || isInformativeDhash(h.centerDhash);
    if (hasAnyHash && seen.some((prev) => arePerceptualHashesDuplicate(prev, h))) {
      continue;
    }
    kept.push(cand);
    if (hasAnyHash) {
      seen.push(h);
    }
  }
  return kept;
}
