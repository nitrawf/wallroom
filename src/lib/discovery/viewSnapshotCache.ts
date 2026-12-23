import type { CuratedCardItem } from "@/components/WallpaperLightbox";
import { isEntryBlocked } from "../storage";
import type {
  AspectRatioId,
  BlocklistState,
  DiscoveryCandidate,
  MediaProfile,
  ProviderId,
  ResolutionTier,
  ToneFilter,
} from "../types";
import type { ForYouMixSlot, InterestTabId } from "./collections";

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

/** Maximum per-view snapshots kept in memory during a browser session. */
export const VIEW_SNAPSHOT_MAX_ENTRIES = 16;

export interface ViewSnapshotKeyParams {
  collectionId: string;
  aspectRatio: AspectRatioId;
  minResolution: ResolutionTier;
  toneOverride: ToneFilter | null;
  colorOverride: string;
  sourceFilter: ProviderId | "all";
  allowSketchy: boolean;
  strictVerify: boolean;
}

export interface ViewSnapshot {
  cards: CuratedCardItem[];
  revealedOrder: Array<[string, number]>;
  revealedSeqCounter: number;
  poolBuffer: DiscoveryCandidate[];
  activeMixSlots: ForYouMixSlot[];
  mixNetworkPageOffset: number;
  localShufflesSinceFetch: number;
  page: number;
  hasMore: boolean;
  resolvedProfile: MediaProfile;
  scrollTop: number;
  savedAt: number;
}

// ---------------------------------------------------------------------------
// Canonical Snapshot Key Builder
// ---------------------------------------------------------------------------

function normalizeColorOverride(raw: string): string {
  if (typeof raw !== "string") return "";
  const clean = raw.trim().replace(/^#/, "").toLowerCase();
  return /^[0-9a-f]{6}$/.test(clean) ? clean : "";
}

/**
 * Produces a deterministic canonical cache key covering every parameter that
 * defines a collection view's feed composition and verification mode.
 */
export function buildViewSnapshotKey(params: ViewSnapshotKeyParams): string {
  const collectionId = (params.collectionId ?? "").trim();
  const aspectRatio = params.aspectRatio;
  const minResolution = params.minResolution;
  const toneOverride = params.toneOverride === null ? "default" : params.toneOverride;
  const colorOverride = normalizeColorOverride(params.colorOverride);
  const sourceFilter = (params.sourceFilter || "all").trim().toLowerCase();
  const allowSketchy = params.allowSketchy ? "1" : "0";
  const strictVerify = params.strictVerify ? "1" : "0";

  return [
    `col=${encodeURIComponent(collectionId)}`,
    `ar=${aspectRatio}`,
    `res=${minResolution}`,
    `tone=${toneOverride}`,
    `color=${colorOverride}`,
    `src=${encodeURIComponent(sourceFilter)}`,
    `sketchy=${allowSketchy}`,
    `strict=${strictVerify}`,
  ].join("|");
}

// ---------------------------------------------------------------------------
// In-Memory Session LRU Snapshot Cache (Never persisted across page reloads)
// ---------------------------------------------------------------------------

const viewSnapshotCache = new Map<string, ViewSnapshot>();

function cloneSnapshot(snapshot: ViewSnapshot): ViewSnapshot {
  return {
    cards: [...snapshot.cards],
    revealedOrder: snapshot.revealedOrder.map(([uid, seq]) => [uid, seq]),
    revealedSeqCounter: snapshot.revealedSeqCounter,
    poolBuffer: [...snapshot.poolBuffer],
    activeMixSlots: [...snapshot.activeMixSlots],
    mixNetworkPageOffset: snapshot.mixNetworkPageOffset,
    localShufflesSinceFetch: snapshot.localShufflesSinceFetch,
    page: snapshot.page,
    hasMore: snapshot.hasMore,
    resolvedProfile: snapshot.resolvedProfile,
    scrollTop:
      Number.isFinite(snapshot.scrollTop) && snapshot.scrollTop > 0
        ? snapshot.scrollTop
        : 0,
    savedAt: Number.isFinite(snapshot.savedAt) ? snapshot.savedAt : Date.now(),
  };
}

/**
 * Retrieves a cached snapshot and refreshes its LRU recency.
 * Returns a defensive shallow copy so callers cannot mutate cached arrays in place.
 */
export function getViewSnapshot(key: string): ViewSnapshot | null {
  if (!key) return null;
  const existing = viewSnapshotCache.get(key);
  if (!existing) return null;

  // Refresh LRU recency by reinserting at tail
  viewSnapshotCache.delete(key);
  viewSnapshotCache.set(key, existing);
  return cloneSnapshot(existing);
}

/**
 * Stores or refreshes a snapshot in the in-memory session LRU cache (max 16 entries).
 */
export function setViewSnapshot(key: string, snapshot: ViewSnapshot): void {
  if (!key || !snapshot) return;

  viewSnapshotCache.delete(key);
  viewSnapshotCache.set(key, cloneSnapshot(snapshot));

  while (viewSnapshotCache.size > VIEW_SNAPSHOT_MAX_ENTRIES) {
    const oldestKey = viewSnapshotCache.keys().next().value;
    if (oldestKey === undefined) break;
    viewSnapshotCache.delete(oldestKey);
  }
}

/**
 * Removes a single snapshot entry (used when Shuffle explicitly requests a fresh deal).
 */
export function deleteViewSnapshot(key: string): boolean {
  if (!key) return false;
  return viewSnapshotCache.delete(key);
}

/**
 * Clears all in-memory session view snapshots.
 */
export function clearViewSnapshots(): void {
  viewSnapshotCache.clear();
}

/**
 * Returns the current number of cached view snapshots.
 */
export function getViewSnapshotCount(): number {
  return viewSnapshotCache.size;
}

// ---------------------------------------------------------------------------
// Blocklist Pruning Helper (UID + Perceptual dHash)
// ---------------------------------------------------------------------------

function isCandidateBlockedByList(
  candidate: DiscoveryCandidate,
  blocklist: BlocklistState,
  reportDhash?: string,
): boolean {
  if (
    isEntryBlocked(blocklist, {
      uid: candidate.uid,
      dhash: reportDhash ?? candidate.thumbDhash,
    })
  ) {
    return true;
  }
  if (
    reportDhash &&
    candidate.thumbDhash &&
    candidate.thumbDhash !== reportDhash &&
    isEntryBlocked(blocklist, { dhash: candidate.thumbDhash })
  ) {
    return true;
  }
  return false;
}

/**
 * Returns a new snapshot with any cards, revealedOrder entries, or buffered
 * candidates removed if their UID or perceptual dHash matches the blocklist.
 */
export function pruneSnapshotWithBlocklist(
  snapshot: ViewSnapshot,
  blocklist: BlocklistState,
): ViewSnapshot {
  const hasBlockEntries =
    Boolean(blocklist) &&
    (blocklist.uids.length > 0 || blocklist.dhashes.length > 0);

  if (!hasBlockEntries) {
    return cloneSnapshot(snapshot);
  }

  const keptCards = snapshot.cards.filter(
    (card) => !isCandidateBlockedByList(card.candidate, blocklist, card.report?.dhash),
  );
  const keptUids = new Set(keptCards.map((c) => c.candidate.uid));
  const keptRevealedOrder: Array<[string, number]> = snapshot.revealedOrder
    .filter(([uid]) => keptUids.has(uid))
    .map(([uid, seq]) => [uid, seq]);
  const keptPoolBuffer = snapshot.poolBuffer.filter(
    (cand) => !isCandidateBlockedByList(cand, blocklist),
  );

  return {
    ...cloneSnapshot(snapshot),
    cards: keptCards,
    revealedOrder: keptRevealedOrder,
    poolBuffer: keptPoolBuffer,
  };
}

// ---------------------------------------------------------------------------
// Per-Tab Last-Selected Collection Memory (In-Memory Session Only)
// ---------------------------------------------------------------------------

const lastCollectionByTab = new Map<InterestTabId, string>();

export function getLastCollectionForTab(tab: InterestTabId): string | null {
  return lastCollectionByTab.get(tab) ?? null;
}

export function setLastCollectionForTab(
  tab: InterestTabId,
  collectionId: string,
): void {
  const clean = (collectionId ?? "").trim();
  if (!clean) {
    lastCollectionByTab.delete(tab);
    return;
  }
  lastCollectionByTab.set(tab, clean);
}

export function clearLastCollectionMemory(): void {
  lastCollectionByTab.clear();
}
