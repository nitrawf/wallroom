"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Loader2, RotateCcw, X } from "lucide-react";
import {
  DiscoveryNav,
  type ActiveFilterChip,
} from "@/components/DiscoveryNav";
import {
  WallpaperCard,
  aspectCardClass,
} from "@/components/WallpaperCard";
import {
  WallpaperLightbox,
  type CuratedCardItem,
} from "@/components/WallpaperLightbox";
import {
  buildCanonicalDiscoverUrl,
  getCachedDiscoverResponse,
  getRecentlySeenUids,
  loadRecentSearches,
  markUidsSeen,
  pushRecentSearch,
  setCachedDiscoverResponse,
} from "@/lib/discovery/clientCache";
import {
  buildForYouMixPlan,
  buildMoreLikeThisRecipe,
  getCollectionById,
  getCollectionsForTab,
  getDailySeed,
  getDefaultCollectionForTab,
  INTEREST_TABS,
  seededShuffle,
  type CuratedCollection,
  type ForYouMixSlot,
  type InterestTabId,
  type MoreLikeThisRecipe,
} from "@/lib/discovery/collections";
import {
  evaluateCandidateWithLearning,
  getLearnedThresholdsForProfile,
  getLearningSummary,
  recordExplicitFeedback,
  recordImplicitFeedback,
  recordSessionPairwise,
  upgradeFeedbackReason,
} from "@/lib/learning/engine";
import {
  buildFallbackSnapshot,
  buildKnnPrototypeVector,
  extractFeedbackSnapshot,
} from "@/lib/learning/features";
import {
  computeEntityRisk,
  extractEntityKeysFromCandidate,
} from "@/lib/learning/reputation";
import {
  hammingDistance,
  isEntryBlocked,
  loadCachedAuditReport,
  loadDisplayPrefs,
  loadEntityReputations,
  loadPins,
  saveCachedAuditReport,
  saveDisplayPrefs,
} from "@/lib/storage";
import { auditBlobInWorker } from "@/lib/workerClient";
import type {
  AspectRatioId,
  BlocklistState,
  DiscoverQueryPayload,
  DiscoverResponse,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  MediaProfile,
  MediaProfileFilter,
  PinnedRecord,
  ProviderId,
  QualityReport,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";

export type DiscoveryExternalCommand =
  | { seq: number; kind: "search"; query: string }
  | { seq: number; kind: "color"; hex: string }
  | { seq: number; kind: "mood"; collectionId: string }
  | { seq: number; kind: "reset_home" };

interface CuratorViewProps {
  isActive: boolean;
  learningRevision: number;
  pinnedUids: Set<string>;
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  externalCommand?: DiscoveryExternalCommand | null;
  onActiveSearchChange?: (query: string) => void;
  onRecentSearchesChange?: (searches: string[]) => void;
  onTogglePin: (
    candidate: DiscoveryCandidate,
    score?: number,
    dhash?: string,
    mediaProfile?: MediaProfile
  ) => void;
  onBlock: (
    candidate: DiscoveryCandidate,
    opts?: {
      dhash?: string;
      reason?: ExplicitFeedbackReason;
      feedbackEventId?: string;
      onUpgradeReason?: (reason: ExplicitFeedbackReason) => void;
    }
  ) => void;
  onOpenInDarkroom: (
    candidate: DiscoveryCandidate,
    cachedBlob?: Blob
  ) => void;
  onFeedbackRecorded: () => void;
  onNotify: (message: string) => void;
}

interface PriorGallerySnapshot {
  tab: InterestTabId;
  collectionId: string;
  label: string;
  viewMode: "collection" | "search";
  searchQuery: string;
  toneOverride: ToneFilter | null;
  colorOverride: string;
  sourceFilter: ProviderId | "all";
}

interface SimilarContextState {
  recipe: MoreLikeThisRecipe;
  seedUid: string;
  seedTitle: string;
  seedKnnVec: number[];
  prior: PriorGallerySnapshot;
}

const VALID_TABS = new Set<InterestTabId>(INTEREST_TABS.map((t) => t.id));
const VALID_ASPECTS = new Set<AspectRatioId>(["16:9", "16:10", "21:9", "9:19.5"]);
const VALID_RESOLUTIONS = new Set<ResolutionTier>(["4k", "2k"]);
const VALID_TONES = new Set<ToneFilter>(["any", "dark", "oled", "light"]);

const RESOLUTION_MIN_DIMS: Record<
  ResolutionTier,
  Record<AspectRatioId, { minWidth: number; minHeight: number }>
> = {
  "4k": {
    "16:9": { minWidth: 3840, minHeight: 2160 },
    "16:10": { minWidth: 3840, minHeight: 2160 },
    "21:9": { minWidth: 3440, minHeight: 1440 },
    "9:19.5": { minWidth: 1440, minHeight: 2560 },
  },
  "2k": {
    "16:9": { minWidth: 2560, minHeight: 1440 },
    "16:10": { minWidth: 2560, minHeight: 1600 },
    "21:9": { minWidth: 2560, minHeight: 1080 },
    "9:19.5": { minWidth: 1080, minHeight: 1920 },
  },
};

const DIRECT_CORS_HOSTS = new Set([
  "upload.wikimedia.org",
  "images-assets.nasa.gov",
  "images.unsplash.com",
  "images.pexels.com",
  "openaccess-cdn.clevelandart.org",
]);

const TONE_LABELS: Record<ToneFilter, string> = {
  any: "Any Tone",
  dark: "Dark",
  oled: "OLED Black",
  light: "Light",
};

const PROVIDER_LABELS: Record<ProviderId, string> = {
  wallhaven: "Wallhaven",
  wikimedia: "Wikimedia",
  nasa: "NASA",
  pexels: "Pexels",
  unsplash: "Unsplash",
  cleveland: "Cleveland Museum",
  konachan: "Konachan",
};

const MAX_BLOB_LRU = 5;
const MAX_TOTAL_WORKERS = 3;
const MAX_PROXY_WORKERS = 2;
const INITIAL_VERIFY_BATCH = 9;
const INITIAL_FEED_LIMIT = 42;
const APPEND_FEED_LIMIT = 36;
const MAX_AUTO_PREFETCH_WAVES = 2;
const AUTO_PREFETCH_COOLDOWN_MS = 2500;
const SHUFFLE_DEBOUNCE_MS = 1200;

function gridColsClass(aspect: AspectRatioId): string {
  if (aspect === "9:19.5") {
    return "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";
  }
  if (aspect === "21:9") {
    return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
  }
  return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4";
}

function isDirectCorsUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return DIRECT_CORS_HOSTS.has(host);
  } catch {
    return false;
  }
}

function detectUserScreenProfile(): { aspect: AspectRatioId; res: ResolutionTier } {
  if (typeof window === "undefined") return { aspect: "16:9", res: "4k" };
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(window.screen.width * dpr);
  const h = Math.round(window.screen.height * dpr);
  const ratio = w / Math.max(1, h);
  let aspect: AspectRatioId = "16:9";
  if (ratio < 0.8) aspect = "9:19.5";
  else if (ratio >= 2.15) aspect = "21:9";
  else if (ratio >= 1.52 && ratio <= 1.66) aspect = "16:10";
  const res: ResolutionTier = Math.max(w, h) >= 3200 ? "4k" : "2k";
  return { aspect, res };
}

async function fetchCandidateBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  if (isDirectCorsUrl(url)) {
    try {
      const directRes = await fetch(url, { mode: "cors", signal });
      if (directRes.ok) {
        return await directRes.blob();
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  const proxyRes = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`, { signal });
  if (!proxyRes.ok) {
    throw new Error(`Fetch returned HTTP ${proxyRes.status}`);
  }
  return await proxyRes.blob();
}

function fireUnsplashTrack(downloadLocation?: string): void {
  if (!downloadLocation) return;
  void fetch("/api/track-download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trackUrl: downloadLocation }),
  }).catch(() => {});
}

function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function cropBlobToAspect(blob: Blob, aspect: AspectRatioId): Promise<Blob> {
  const ratios: Record<AspectRatioId, number> = {
    "16:9": 16 / 9,
    "16:10": 16 / 10,
    "21:9": 21 / 9,
    "9:19.5": 9 / 19.5,
  };
  const targetRatio = ratios[aspect];
  const bitmap = await createImageBitmap(blob);
  try {
    const sw = bitmap.width;
    const sh = bitmap.height;
    const srcRatio = sw / Math.max(1, sh);
    let cw = sw;
    let ch = sh;
    let sx = 0;
    let sy = 0;
    if (srcRatio > targetRatio) {
      cw = Math.round(sh * targetRatio);
      sx = Math.round((sw - cw) / 2);
    } else {
      ch = Math.round(sw / targetRatio);
      sy = Math.round((sh - ch) / 2);
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, cw);
    canvas.height = Math.max(1, ch);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable");
    ctx.drawImage(bitmap, sx, sy, cw, ch, 0, 0, cw, ch);
    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    canvas.width = 0;
    canvas.height = 0;
    if (!out) throw new Error("Crop encoding failed");
    return out;
  } finally {
    bitmap.close();
  }
}

/**
 * L1a-backed canonical `/api/discover` fetcher (0 network calls on warm hits).
 */
async function fetchDiscoverWithL1a(
  payload: DiscoverQueryPayload,
  signal?: AbortSignal
): Promise<{ data: DiscoverResponse; fromCache: boolean; url: string }> {
  const url = buildCanonicalDiscoverUrl(payload);
  const cached = getCachedDiscoverResponse(url);
  if (cached) {
    return { data: cached, fromCache: true, url };
  }
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Discovery request failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as DiscoverResponse;
  setCachedDiscoverResponse(url, data);
  return { data, fromCache: false, url };
}

/**
 * Smooth weighted interleave across 2-3 For You mix slots (deficit round-robin).
 */
function interleaveWeightedSlots(
  slotStreams: Array<{ weight: number; candidates: DiscoveryCandidate[] }>
): DiscoveryCandidate[] {
  const streams = slotStreams
    .filter((s) => s.candidates.length > 0 && s.weight > 0)
    .map((s) => ({
      weight: s.weight,
      items: s.candidates,
      idx: 0,
      credit: 0,
    }));
  if (streams.length === 0) return [];

  const out: DiscoveryCandidate[] = [];
  const seen = new Set<string>();

  while (true) {
    let activeWeightSum = 0;
    for (const st of streams) {
      if (st.idx < st.items.length) activeWeightSum += st.weight;
    }
    if (activeWeightSum <= 0) break;

    let best: (typeof streams)[number] | null = null;
    for (const st of streams) {
      if (st.idx >= st.items.length) continue;
      st.credit += st.weight;
      if (!best || st.credit > best.credit) {
        best = st;
      }
    }
    if (!best) break;
    best.credit -= activeWeightSum;

    while (best.idx < best.items.length) {
      const cand = best.items[best.idx++];
      if (!seen.has(cand.uid)) {
        seen.add(cand.uid);
        out.push(cand);
        break;
      }
    }
  }
  return out;
}

function deprioritizeRecentlySeen(
  candidates: DiscoveryCandidate[],
  seenSet: Set<string>
): DiscoveryCandidate[] {
  if (seenSet.size === 0 || candidates.length <= 1) return candidates;
  const fresh: DiscoveryCandidate[] = [];
  const seen: DiscoveryCandidate[] = [];
  for (const c of candidates) {
    if (seenSet.has(c.uid)) seen.push(c);
    else fresh.push(c);
  }
  return [...fresh, ...seen];
}

function computeRbfSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let distSq = 0;
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    distSq += d * d;
  }
  const sigma = 0.65;
  return Math.exp(-distSq / (2 * sigma * sigma));
}

function isContextDependentRejection(report: QualityReport): boolean {
  return Boolean(
    report.rejected &&
      (report.rejectedByGate === "tone" || report.rejectedByGate === "resolution")
  );
}

function checkCachedReportAgainstConstraints(
  report: QualityReport,
  constraints: {
    minWidth: number;
    minHeight: number;
    tone: ToneFilter;
  }
): { ok: boolean; reason?: string } {
  if (report.rejected || report.verdict === "rejected") {
    return {
      ok: false,
      reason: report.rejectReason || "Did not pass quality verification",
    };
  }
  if (
    report.width > 0 &&
    report.height > 0 &&
    (report.width < constraints.minWidth || report.height < constraints.minHeight)
  ) {
    return {
      ok: false,
      reason: `Resolution ${report.width}×${report.height} below selected target`,
    };
  }
  if (
    constraints.tone === "oled" &&
    report.pureBlackPct < 12 &&
    report.darkRatio < 0.35
  ) {
    return {
      ok: false,
      reason: "Does not meet OLED true-black threshold",
    };
  }
  if (constraints.tone === "dark" && report.meanLuma > 0.58) {
    return {
      ok: false,
      reason: "Too bright for Dark tone filter",
    };
  }
  if (constraints.tone === "light" && report.meanLuma < 0.42) {
    return {
      ok: false,
      reason: "Too dark for Light tone filter",
    };
  }
  return { ok: true };
}

export function CuratorView({
  isActive,
  learningRevision,
  pinnedUids,
  pins,
  blocklist,
  externalCommand,
  onActiveSearchChange,
  onRecentSearchesChange,
  onTogglePin,
  onBlock,
  onOpenInDarkroom,
  onFeedbackRecorded,
  onNotify,
}: CuratorViewProps) {
  // Discovery taxonomy & view mode state
  const [activeTab, setActiveTab] = useState<InterestTabId>("for-you");
  const [activeCollectionId, setActiveCollectionId] = useState<string>("for-you-mix");
  const [viewMode, setViewMode] = useState<"collection" | "search" | "similar">(
    "collection"
  );
  const [activeSearchQuery, setActiveSearchQuery] = useState("");
  const [searchPrior, setSearchPrior] = useState<PriorGallerySnapshot | null>(null);
  const [similarCtx, setSimilarCtx] = useState<SimilarContextState | null>(null);
  const [resolvedProfile, setResolvedProfile] = useState<MediaProfile>("photo");

  // Display prefs & filter overrides
  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>("16:9");
  const [minResolution, setMinResolution] = useState<ResolutionTier>("4k");
  const [toneOverride, setToneOverride] = useState<ToneFilter | null>(null);
  const [colorOverride, setColorOverride] = useState<string>("");
  const [sourceFilter, setSourceFilter] = useState<ProviderId | "all">("all");
  const [strictVerify, setStrictVerify] = useState(true);
  const [allowSketchy, setAllowSketchy] = useState(false);

  // Feed & pagination state
  const [cards, setCards] = useState<CuratedCardItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [shuffling, setShuffling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyedAvailable, setKeyedAvailable] = useState({
    wallhavenKey: false,
    pexels: false,
    unsplash: false,
  });

  // UI overlays
  const [showSkippedDrawer, setShowSkippedDrawer] = useState(false);
  const [lightboxUid, setLightboxUid] = useState<string | null>(null);
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);

  // Stable refs for async workers & observers
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const searchGenRef = useRef(0);
  const sessionIdRef = useRef(`sess-${Date.now()}`);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const resolvedProfileRef = useRef<MediaProfile>(resolvedProfile);
  resolvedProfileRef.current = resolvedProfile;
  const pinsRef = useRef<PinnedRecord[]>(pins);
  pinsRef.current = pins;
  const blocklistRef = useRef(blocklist);
  blocklistRef.current = blocklist;
  const cardsRef = useRef<CuratedCardItem[]>([]);
  cardsRef.current = cards;
  const similarKnnRef = useRef<number[] | null>(null);
  similarKnnRef.current = similarCtx?.seedKnnVec ?? null;

  // Pre-download auto-filtered entity keys (uploader/domain/tag)
  const autoFilteredEntitiesRef = useRef<Set<string>>(new Set());

  // For You & Shuffle pool buffers
  const activeMixSlotsRef = useRef<ForYouMixSlot[]>([]);
  const mixShuffleOffsetRef = useRef(0);
  const mixNetworkPageOffsetRef = useRef(0);
  const poolBufferRef = useRef<DiscoveryCandidate[]>([]);
  const localShufflesSinceFetchRef = useRef(0);
  const lastShuffleAtRef = useRef(0);

  // Bounded 2-wave auto-prefetch guardrails
  const autoWavesUsedRef = useRef(0);
  const lastPrefetchAtRef = useRef(0);
  const prefetchInFlightRef = useRef(false);

  // Strict 5-entry LRU for verified Blobs + Object URLs
  const blobLruRef = useRef<Map<string, { blob: Blob; objectUrl: string }>>(new Map());
  const seenDhashesRef = useRef<Array<{ uid: string; dhash: string }>>([]);

  // Viewport-gated priority queue (concurrency: 2 proxy / 3 total) + Impression tracker
  const pendingQueueRef = useRef<string[]>([]);
  const inFlightSetRef = useRef<Set<string>>(new Set());
  const activeWorkersRef = useRef(0);
  const activeProxyWorkersRef = useRef(0);
  const impressedUidsRef = useRef<Set<string>>(new Set());
  const lightboxClosedUidsRef = useRef<Set<string>>(new Set());
  const impressionTimersRef = useRef<Map<string, number>>(new Map());
  const highestViewedIndexRef = useRef(-1);
  const aboveFoldLockedRef = useRef<Set<string>>(new Set());
  const prefetchObserverRef = useRef<IntersectionObserver | null>(null);
  const impressionObserverRef = useRef<IntersectionObserver | null>(null);
  const cardNodeMapRef = useRef<Map<string, HTMLElement>>(new Map());
  const cardRefCallbacksRef = useRef<Map<string, (el: HTMLElement | null) => void>>(
    new Map()
  );
  const rerankTimerRef = useRef<number | null>(null);

  const verifyParamsRef = useRef<{
    gen: number;
    tone: ToneFilter;
    minResolution: ResolutionTier;
    aspectRatio: AspectRatioId;
    mediaProfile: MediaProfileFilter;
    query: string;
    strict: boolean;
  }>({
    gen: 0,
    tone: "any",
    minResolution: "4k",
    aspectRatio: "16:9",
    mediaProfile: "photo",
    query: "",
    strict: true,
  });

  // Active collection metadata
  const tabCollections = useMemo(
    () => getCollectionsForTab(activeTab),
    [activeTab]
  );

  const activeCollection: CuratedCollection = useMemo(() => {
    return (
      getCollectionById(activeCollectionId) ?? getDefaultCollectionForTab(activeTab)
    );
  }, [activeCollectionId, activeTab]);

  // Effective tone shown in Filters popover
  const effectiveTone: ToneFilter = useMemo(() => {
    if (toneOverride !== null) return toneOverride;
    if (viewMode === "similar" && similarCtx) return similarCtx.recipe.tone;
    if (viewMode === "search") return "any";
    if (activeCollection.isYourMix) return "any";
    return activeCollection.recipe.tone;
  }, [activeCollection, similarCtx, toneOverride, viewMode]);

  // Refresh auto-filtered entities from local reputation store
  const refreshAutoFilteredEntities = useCallback(async () => {
    try {
      const records = await loadEntityReputations();
      const blocked = new Set<string>();
      const now = Date.now();
      for (const rec of records) {
        if (computeEntityRisk(rec, now).shouldAutoFilter) {
          blocked.add(rec.entityKey);
        }
      }
      autoFilteredEntitiesRef.current = blocked;
    } catch {
      // ignore
    }
  }, []);

  const isCandidatePreBlocked = useCallback((c: DiscoveryCandidate): boolean => {
    if (isEntryBlocked(blocklistRef.current, { uid: c.uid })) return true;
    const autoFiltered = autoFilteredEntitiesRef.current;
    if (autoFiltered.size === 0) return false;
    const keys = extractEntityKeysFromCandidate(c);
    for (const k of keys) {
      if (autoFiltered.has(k.entityKey)) return true;
    }
    return false;
  }, []);

  const putBlobInLru = useCallback((uid: string, blob: Blob): string => {
    const map = blobLruRef.current;
    const existing = map.get(uid);
    if (existing) {
      map.delete(uid);
      map.set(uid, existing);
      return existing.objectUrl;
    }
    const objectUrl = URL.createObjectURL(blob);
    if (map.size >= MAX_BLOB_LRU) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        const old = map.get(oldestKey);
        if (old) URL.revokeObjectURL(old.objectUrl);
        map.delete(oldestKey);
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === oldestKey ? { ...c, objectUrl: undefined } : c
          )
        );
      }
    }
    map.set(uid, { blob, objectUrl });
    return objectUrl;
  }, []);

  const clearBlobLru = useCallback(() => {
    for (const entry of blobLruRef.current.values()) {
      URL.revokeObjectURL(entry.objectUrl);
    }
    blobLruRef.current.clear();
  }, []);

  useEffect(() => {
    void refreshAutoFilteredEntities();
    return () => {
      verifyAbortRef.current?.abort();
      clearBlobLru();
      prefetchObserverRef.current?.disconnect();
      impressionObserverRef.current?.disconnect();
      if (rerankTimerRef.current !== null) {
        window.clearTimeout(rerankTimerRef.current);
      }
      for (const t of impressionTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      impressionTimersRef.current.clear();
    };
  }, [clearBlobLru, refreshAutoFilteredEntities]);

  // Below-the-fold-only reranking (zero live teleportation of visible cards!)
  const scheduleBelowFoldRerank = useCallback(() => {
    if (rerankTimerRef.current !== null) return;
    rerankTimerRef.current = window.setTimeout(() => {
      rerankTimerRef.current = null;
      const seedVec = similarKnnRef.current;
      const freezeBoundary = Math.max(INITIAL_VERIFY_BATCH, highestViewedIndexRef.current + 1);

      setCards((prev) => {
        if (prev.length <= freezeBoundary + 1) return prev;
        const head = prev.slice(0, freezeBoundary);
        const tail = prev.slice(freezeBoundary);

        const scoredIndices: number[] = [];
        const scoredItems: Array<{ item: CuratedCardItem; score: number }> = [];

        for (let i = 0; i < tail.length; i++) {
          const item = tail[i];
          if (
            (item.status === "verified" || item.status === "caution") &&
            item.report
          ) {
            const baseRank =
              item.learningAdj?.finalRankScore ??
              item.report.humanQualityScore ??
              item.report.totalScore ??
              50;
            let score = baseRank;
            if (seedVec) {
              const snap = extractFeedbackSnapshot(item.report, item.candidate);
              const vec = buildKnnPrototypeVector(snap);
              const sim = computeRbfSimilarity(seedVec, vec);
              score = 0.65 * (sim * 100) + 0.35 * baseRank;
            }
            scoredIndices.push(i);
            scoredItems.push({ item, score });
          }
        }

        if (scoredItems.length < 2) return prev;
        const sorted = [...scoredItems].sort((a, b) => b.score - a.score);
        let changed = false;
        const nextTail = [...tail];
        for (let k = 0; k < scoredIndices.length; k++) {
          const targetIdx = scoredIndices[k];
          if (nextTail[targetIdx].candidate.uid !== sorted[k].item.candidate.uid) {
            changed = true;
          }
          nextTail[targetIdx] = sorted[k].item;
        }
        return changed ? [...head, ...nextTail] : prev;
      });
    }, 320);
  }, []);

  // Apply a verified/cached QualityReport cleanly (handles blocklist dHash, dupes, learning)
  const applyQualityReportToCard = useCallback(
    async (
      uid: string,
      cand: DiscoveryCandidate,
      report: QualityReport,
      gen: number,
      vp: typeof verifyParamsRef.current,
      blob?: Blob
    ) => {
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted || searchGenRef.current !== gen) return;

      // 1. Constraint check (resolution + tone + report verdict)
      const minDims = RESOLUTION_MIN_DIMS[vp.minResolution][vp.aspectRatio];
      const constraint = checkCachedReportAgainstConstraints(report, {
        minWidth: minDims.minWidth,
        minHeight: minDims.minHeight,
        tone: vp.tone,
      });

      // 2. Persistent blocklist check by perceptual dHash
      if (isEntryBlocked(blocklistRef.current, { uid: cand.uid, dhash: report.dhash })) {
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === uid
              ? {
                  ...c,
                  status: "rejected",
                  report,
                  rejectReason: "Matches a previously hidden wallpaper",
                }
              : c
          )
        );
        return;
      }

      // 3. Session perceptual duplicate check (Hamming <= 8)
      if (report.dhash && report.dhash !== "0000000000000000") {
        const dup = seenDhashesRef.current.find(
          (e) => e.uid !== uid && hammingDistance(e.dhash, report.dhash) <= 8
        );
        if (dup) {
          setCards((prev) =>
            prev.map((c) =>
              c.candidate.uid === uid
                ? {
                    ...c,
                    status: "rejected",
                    report,
                    rejectReason: "Near-duplicate of another result",
                  }
                : c
            )
          );
          return;
        }
      }

      // 4. Self-learning entity reputation + personal taste evaluation
      const learningAdj = await evaluateCandidateWithLearning(cand, report);
      if (signal.aborted || searchGenRef.current !== gen) return;

      if (!constraint.ok || learningAdj.entityAutoReject) {
        // Prevent mid-scroll horizontal row re-wrapping if a card scrolled above viewport finishes late
        const container = scrollContainerRef.current;
        const el = cardNodeMapRef.current.get(uid);
        if (container && el && container.scrollTop > 120) {
          const elRect = el.getBoundingClientRect();
          const cRect = container.getBoundingClientRect();
          if (elRect.bottom < cRect.top + 8) {
            aboveFoldLockedRef.current.add(uid);
          }
        }
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === uid
              ? {
                  ...c,
                  status: "rejected",
                  report,
                  learningAdj,
                  rejectReason: learningAdj.entityAutoReject
                    ? learningAdj.entityCautionNote ||
                      "Blocked by learned uploader reputation"
                    : constraint.reason || "Did not pass quality verification",
                }
              : c
          )
        );
        return;
      }

      if (report.dhash && report.dhash !== "0000000000000000") {
        seenDhashesRef.current.push({ uid, dhash: report.dhash });
      }

      const objectUrl = blob ? putBlobInLru(uid, blob) : undefined;
      const nextStatus =
        report.verdict === "caution" || Boolean(learningAdj.entityCautionNote)
          ? "caution"
          : "verified";

      setCards((prev) =>
        prev.map((c) =>
          c.candidate.uid === uid
            ? {
                ...c,
                status: nextStatus,
                report,
                learningAdj,
                ...(objectUrl ? { objectUrl } : {}),
                rejectReason: undefined,
              }
            : c
        )
      );
      scheduleBelowFoldRerank();
    },
    [putBlobInLru, scheduleBelowFoldRerank]
  );

  // Verify a single wallpaper: checks L1b IndexedDB audit_cache first (0 bytes!), else Web Worker 1:1 audit
  const verifyUid = useCallback(
    async (uid: string) => {
      const vp = verifyParamsRef.current;
      const gen = vp.gen;
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted || searchGenRef.current !== gen) return;

      const card = cardsRef.current.find((c) => c.candidate.uid === uid);
      if (!card || card.status !== "pending") return;

      const cand = card.candidate;
      setCards((prev) =>
        prev.map((c) =>
          c.candidate.uid === uid
            ? { ...c, status: "verifying", rejectReason: undefined }
            : c
        )
      );

      try {
        // L1b IndexedDB audit_cache fast-path (skips full-res download; ignores context-dependent tone/resolution rejections)
        const cachedReport = await loadCachedAuditReport(cand.uid);
        if (signal.aborted || searchGenRef.current !== gen) return;
        if (cachedReport && !isContextDependentRejection(cachedReport)) {
          await applyQualityReportToCard(uid, cand, cachedReport, gen, vp);
          return;
        }

        const blob = await fetchCandidateBlob(cand.url, signal);
        if (signal.aborted || searchGenRef.current !== gen) return;

        const minDims = RESOLUTION_MIN_DIMS[vp.minResolution][vp.aspectRatio];
        const targetProf: MediaProfile =
          vp.mediaProfile !== "auto"
            ? vp.mediaProfile
            : cand.provenance?.detectedProfile ?? resolvedProfileRef.current;
        const learnedThresholds = await getLearnedThresholdsForProfile(targetProf);

        const report = await auditBlobInWorker(blob, {
          tone: vp.tone,
          strict: vp.strict,
          mediaProfile: vp.mediaProfile,
          query: vp.query,
          provenance: cand.provenance,
          minWidth: minDims.minWidth,
          minHeight: minDims.minHeight,
          learnedThresholds,
        });

        if (signal.aborted || searchGenRef.current !== gen) return;

        // Persist JSON QualityReport ONLY (never Blobs, and never context-dependent tone/resolution rejections!)
        if (!isContextDependentRejection(report)) {
          void saveCachedAuditReport(cand.uid, report);
        }

        await applyQualityReportToCard(uid, cand, report, gen, vp, blob);
      } catch (err) {
        if (signal.aborted || searchGenRef.current !== gen) return;
        const msg = err instanceof Error ? err.message : "Could not verify image";
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === uid
              ? { ...c, status: "error", rejectReason: msg }
              : c
          )
        );
      }
    },
    [applyQualityReportToCard]
  );

  // Viewport-prioritized worker queue: max 2 proxy / max 3 total concurrency
  const pumpQueue = useCallback(() => {
    if (!isActiveRef.current) return;
    const signal = verifyAbortRef.current?.signal;
    if (!signal || signal.aborted) return;

    while (
      activeWorkersRef.current < MAX_TOTAL_WORKERS &&
      pendingQueueRef.current.length > 0
    ) {
      let pickedIdx = -1;
      let pickedIsProxy = false;

      for (let i = 0; i < pendingQueueRef.current.length; i++) {
        const uid = pendingQueueRef.current[i];
        if (inFlightSetRef.current.has(uid)) {
          pendingQueueRef.current.splice(i, 1);
          i--;
          continue;
        }
        const card = cardsRef.current.find((c) => c.candidate.uid === uid);
        if (!card || card.status !== "pending") {
          pendingQueueRef.current.splice(i, 1);
          i--;
          continue;
        }
        const needsProxy = !isDirectCorsUrl(card.candidate.url);
        if (needsProxy && activeProxyWorkersRef.current >= MAX_PROXY_WORKERS) {
          continue;
        }
        pickedIdx = i;
        pickedIsProxy = needsProxy;
        break;
      }

      if (pickedIdx === -1) break;

      const [nextUid] = pendingQueueRef.current.splice(pickedIdx, 1);
      inFlightSetRef.current.add(nextUid);
      activeWorkersRef.current++;
      if (pickedIsProxy) activeProxyWorkersRef.current++;

      void verifyUid(nextUid).finally(() => {
        inFlightSetRef.current.delete(nextUid);
        activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
        if (pickedIsProxy) {
          activeProxyWorkersRef.current = Math.max(
            0,
            activeProxyWorkersRef.current - 1
          );
        }
        pumpQueue();
      });
    }
  }, [verifyUid]);

  const enqueueUid = useCallback(
    (uid: string, priority = false) => {
      if (inFlightSetRef.current.has(uid)) return;
      const q = pendingQueueRef.current;
      const existingIdx = q.indexOf(uid);
      if (existingIdx >= 0) {
        if (priority && existingIdx > 0) {
          q.splice(existingIdx, 1);
          q.unshift(uid);
        }
        return;
      }
      if (priority) q.unshift(uid);
      else q.push(uid);
      pumpQueue();
    },
    [pumpQueue]
  );

  // Batch hydrate freshly loaded candidates against L1b IndexedDB audit_cache (0 bytes!)
  const hydrateAndQueueBatch = useCallback(
    async (
      candidates: DiscoveryCandidate[],
      gen: number,
      vp: typeof verifyParamsRef.current
    ) => {
      if (!vp.strict || candidates.length === 0) return;

      const lookupResults = await Promise.all(
        candidates.map(async (cand) => ({
          cand,
          cachedReport: await loadCachedAuditReport(cand.uid),
        }))
      );

      if (searchGenRef.current !== gen) return;

      // Preserve exact visual candidate order when identifying uncached top-9 cards
      const uncachedUids: string[] = [];
      const applyPromises: Array<Promise<void>> = [];

      for (const { cand, cachedReport } of lookupResults) {
        if (cachedReport && !isContextDependentRejection(cachedReport)) {
          applyPromises.push(
            applyQualityReportToCard(cand.uid, cand, cachedReport, gen, vp)
          );
        } else {
          uncachedUids.push(cand.uid);
        }
      }

      if (applyPromises.length > 0) {
        await Promise.all(applyPromises);
      }

      if (searchGenRef.current !== gen) return;

      // Queue only the top 9 above-the-fold uncached cards immediately in visual order; rest queue via IntersectionObserver
      const initialSlice = uncachedUids.slice(0, INITIAL_VERIFY_BATCH);
      for (const uid of initialSlice) {
        if (!pendingQueueRef.current.includes(uid) && !inFlightSetRef.current.has(uid)) {
          pendingQueueRef.current.push(uid);
        }
      }
      window.setTimeout(() => pumpQueue(), 16);
    },
    [applyQualityReportToCard, pumpQueue]
  );

  // Resume queue automatically when returning to Discover view
  useEffect(() => {
    if (isActive) pumpQueue();
  }, [isActive, pumpQueue]);

  // Re-evaluate scores & auto-filter set when learning model is updated in Your Taste drawer
  useEffect(() => {
    if (learningRevision === 0) return;
    let alive = true;
    void (async () => {
      await refreshAutoFilteredEntities();
      const updated = await Promise.all(
        cardsRef.current.map(async (c) => {
          if (!c.report) return c;
          const adj = await evaluateCandidateWithLearning(c.candidate, c.report);
          return { ...c, learningAdj: adj };
        })
      );
      if (alive) {
        setCards(updated);
        scheduleBelowFoldRerank();
      }
    })();
    return () => {
      alive = false;
    };
  }, [learningRevision, refreshAutoFilteredEntities, scheduleBelowFoldRerank]);

  // Dual IntersectionObservers:
  // 1) Pre-verify ~2 rows ahead (rootMargin: "500px 0px")
  // 2) Promote visible cards + track >=1s viewport impressions & highest viewed index
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const rootEl = scrollContainerRef.current;

    const prefetchObs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const uid = (entry.target as HTMLElement).dataset.uid;
          if (!uid) continue;
          if (verifyParamsRef.current.strict) {
            enqueueUid(uid, false);
          }
        }
      },
      { root: rootEl, rootMargin: "500px 0px", threshold: 0.01 }
    );

    const impressionObs = new IntersectionObserver(
      (entries) => {
        const newlySeen: string[] = [];
        for (const entry of entries) {
          const uid = (entry.target as HTMLElement).dataset.uid;
          if (!uid) continue;
          if (entry.isIntersecting) {
            // Promote visible card to front of verification queue on fast scroll
            if (verifyParamsRef.current.strict) {
              enqueueUid(uid, true);
            }
            const idx = cardsRef.current.findIndex((c) => c.candidate.uid === uid);
            if (idx > highestViewedIndexRef.current) {
              highestViewedIndexRef.current = idx;
            }
            newlySeen.push(uid);

            if (
              !impressedUidsRef.current.has(uid) &&
              !impressionTimersRef.current.has(uid)
            ) {
              const t = window.setTimeout(() => {
                impressedUidsRef.current.add(uid);
                impressionTimersRef.current.delete(uid);
              }, 1000);
              impressionTimersRef.current.set(uid, t);
            }
          } else {
            const pendingTimer = impressionTimersRef.current.get(uid);
            if (pendingTimer !== undefined) {
              window.clearTimeout(pendingTimer);
              impressionTimersRef.current.delete(uid);
            }
          }
        }
        if (newlySeen.length > 0) {
          markUidsSeen(newlySeen);
        }
      },
      { root: rootEl, rootMargin: "0px", threshold: 0.25 }
    );

    prefetchObserverRef.current = prefetchObs;
    impressionObserverRef.current = impressionObs;

    for (const el of cardNodeMapRef.current.values()) {
      prefetchObs.observe(el);
      impressionObs.observe(el);
    }

    return () => {
      prefetchObs.disconnect();
      impressionObs.disconnect();
    };
  }, [enqueueUid]);

  const getCardRefCallback = useCallback((uid: string) => {
    const existing = cardRefCallbacksRef.current.get(uid);
    if (existing) return existing;
    const cb = (el: HTMLElement | null) => {
      const prev = cardNodeMapRef.current.get(uid);
      if (prev && prev !== el) {
        prefetchObserverRef.current?.unobserve(prev);
        impressionObserverRef.current?.unobserve(prev);
        cardNodeMapRef.current.delete(uid);
      }
      if (el) {
        cardNodeMapRef.current.set(uid, el);
        prefetchObserverRef.current?.observe(el);
        impressionObserverRef.current?.observe(el);
      }
    };
    cardRefCallbacksRef.current.set(uid, cb);
    return cb;
  }, []);

  // Sync clean shareable URL params (never writes user-private data!)
  const syncUrlParams = useCallback(
    (p: {
      mode: "collection" | "search" | "similar";
      tab: InterestTabId;
      collectionId: string;
      searchQuery: string;
      aspect: AspectRatioId;
      minRes: ResolutionTier;
      tone: ToneFilter | null;
      color: string;
    }) => {
      if (typeof window === "undefined") return;
      const sp = new URLSearchParams();
      if (p.mode === "search" && p.searchQuery.trim()) {
        sp.set("q", p.searchQuery.trim());
      } else if (p.mode === "collection") {
        if (p.tab !== "for-you") sp.set("tab", p.tab);
        const defCol = getDefaultCollectionForTab(p.tab);
        if (p.collectionId !== defCol.id) {
          sp.set("mood", p.collectionId);
        }
      }
      if (p.aspect !== "16:9") sp.set("aspect", p.aspect);
      if (p.minRes !== "4k") sp.set("res", p.minRes);
      if (p.tone && p.tone !== "any") sp.set("tone", p.tone);
      if (p.color) sp.set("color", p.color.replace(/^#/, ""));
      const qs = sp.toString();
      const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      window.history.replaceState(null, "", nextUrl);
    },
    []
  );

  // Unified discovery feed loader supporting:
  // 1) For You 3-stage local mix (2-3 Edge-cached curated slots)
  // 2) Single curated mood (intent="curated", limit=42)
  // 3) Free-text search (intent="search", mediaProfile="auto", limit=42)
  // 4) Multi-provider More Like This (intent="curated", RBF-kNN rerank)
  const executeFeedLoad = useCallback(
    async (opts: {
      mode: "collection" | "search" | "similar";
      tab: InterestTabId;
      collectionId: string;
      searchQuery: string;
      similar: SimilarContextState | null;
      aspect: AspectRatioId;
      minRes: ResolutionTier;
      toneOvr: ToneFilter | null;
      colorOvr: string;
      source: ProviderId | "all";
      strict: boolean;
      sketchy: boolean;
      targetPage: number;
      append: boolean;
      mixShuffleOffset?: number;
    }) => {
      const gen = opts.append ? searchGenRef.current : ++searchGenRef.current;

      if (!opts.append) {
        verifyAbortRef.current?.abort();
        verifyAbortRef.current = new AbortController();
        pendingQueueRef.current = [];
        inFlightSetRef.current.clear();
        activeWorkersRef.current = 0;
        activeProxyWorkersRef.current = 0;
        seenDhashesRef.current = [];
        impressedUidsRef.current.clear();
        lightboxClosedUidsRef.current.clear();
        highestViewedIndexRef.current = -1;
        aboveFoldLockedRef.current.clear();
        poolBufferRef.current = [];
        mixNetworkPageOffsetRef.current = 0;
        localShufflesSinceFetchRef.current = 0;
        autoWavesUsedRef.current = 0;
        prefetchInFlightRef.current = false;
        sessionIdRef.current = `sess-${Date.now()}-${gen}`;
        clearBlobLru();
        setLoading(true);
        setShowSkippedDrawer(false);
        scrollContainerRef.current?.scrollTo({ top: 0 });

        syncUrlParams({
          mode: opts.mode,
          tab: opts.tab,
          collectionId: opts.collectionId,
          searchQuery: opts.searchQuery,
          aspect: opts.aspect,
          minRes: opts.minRes,
          tone: opts.toneOvr,
          color: opts.colorOvr,
        });
      } else {
        if (!verifyAbortRef.current || verifyAbortRef.current.signal.aborted) {
          verifyAbortRef.current = new AbortController();
        }
        setLoadingMore(true);
      }

      const signal = verifyAbortRef.current.signal;
      setError(null);

      const collection =
        getCollectionById(opts.collectionId) ??
        getDefaultCollectionForTab(opts.tab);

      const isYourMix = opts.mode === "collection" && Boolean(collection.isYourMix);

      // Determine verification parameters
      const resolvedToneForVerify: ToneFilter =
        opts.toneOvr ??
        (opts.mode === "similar" && opts.similar
          ? opts.similar.recipe.tone
          : opts.mode === "search"
            ? "any"
            : isYourMix
              ? "any"
              : collection.recipe.tone);

      const resolvedProfileForVerify: MediaProfileFilter =
        opts.mode === "similar" && opts.similar
          ? opts.similar.recipe.profile
          : opts.mode === "search"
            ? "auto"
            : isYourMix
              ? "auto"
              : collection.recipe.profile;

      const vp = {
        gen,
        tone: resolvedToneForVerify,
        minResolution: opts.minRes,
        aspectRatio: opts.aspect,
        mediaProfile: resolvedProfileForVerify,
        query:
          opts.mode === "search"
            ? opts.searchQuery.trim()
            : opts.mode === "similar" && opts.similar
              ? opts.similar.recipe.query
              : isYourMix
                ? ""
                : collection.recipe.query,
        strict: opts.strict,
      };
      verifyParamsRef.current = vp;

      try {
        const existingUids = opts.append
          ? new Set(cardsRef.current.map((x) => x.candidate.uid))
          : new Set<string>();
        const recentlySeenSet = new Set(getRecentlySeenUids());

        let mergedCandidates: DiscoveryCandidate[] = [];
        let nextHasMore = false;
        let nextKeyed: DiscoverResponse["keyedProvidersAvailable"] | null = null;
        let nextResolvedProfile: MediaProfile | undefined;

        if (isYourMix) {
          // ---- Stage 1: Build local 2-or-3 slot For You plan (0 user data in URLs) ----
          let slots = activeMixSlotsRef.current;
          if (!opts.append || slots.length === 0) {
            const [summary, latestPins] = await Promise.all([
              getLearningSummary().catch(() => null),
              pinsRef.current.length > 0
                ? Promise.resolve(pinsRef.current)
                : loadPins().catch(() => []),
            ]);
            if (searchGenRef.current !== gen) return;
            slots = buildForYouMixPlan({
              summary,
              pins: latestPins,
              daySeed: getDailySeed(),
              shuffleOffset: opts.mixShuffleOffset ?? mixShuffleOffsetRef.current,
            });
            activeMixSlotsRef.current = slots;
          }

          // If appending and we have buffered surplus candidates from the initial merge, drain them first without advancing server page offset!
          if (opts.append && poolBufferRef.current.length >= 12) {
            const drained = poolBufferRef.current.splice(0, APPEND_FEED_LIMIT);
            mergedCandidates = drained.filter(
              (c) => !existingUids.has(c.uid) && !isCandidatePreBlocked(c)
            );
            nextHasMore = true;
          } else {
            const pageOffset = opts.append ? mixNetworkPageOffsetRef.current + 1 : 0;
            const perSlotLimit = slots.length === 2 ? 28 : 24;

            const slotResponses = await Promise.allSettled(
              slots.map((slot) => {
                const slotPage = Math.min(10, slot.page + pageOffset);
                const payload: DiscoverQueryPayload = slot.likeWallhavenId
                  ? {
                      likeWallhavenId: slot.likeWallhavenId,
                      mediaProfile: slot.collection.recipe.profile,
                      aspectRatio: opts.aspect,
                      minResolution: opts.minRes,
                      tone: opts.toneOvr ?? "any",
                      colorHex: opts.colorOvr || undefined,
                      sources:
                        opts.source !== "all" ? [opts.source] : ["wallhaven"],
                      allowSketchy: opts.sketchy,
                      strictAiFilter: true,
                      intent: "curated",
                      page: slotPage,
                      limit: perSlotLimit,
                    }
                  : {
                      query: slot.collection.recipe.query,
                      mediaProfile: slot.collection.recipe.profile,
                      aspectRatio: opts.aspect,
                      minResolution: opts.minRes,
                      tone: opts.toneOvr ?? slot.collection.recipe.tone,
                      colorHex:
                        opts.colorOvr || slot.collection.recipe.colorHex || undefined,
                      sources:
                        opts.source !== "all"
                          ? [opts.source]
                          : slot.collection.recipe.sources,
                      allowSketchy: opts.sketchy,
                      strictAiFilter: true,
                      intent: "curated",
                      page: slotPage,
                      limit: perSlotLimit,
                    };
                return fetchDiscoverWithL1a(payload, signal).then((r) => ({
                  weight: slot.weight,
                  data: r.data,
                }));
              })
            );

            if (searchGenRef.current !== gen) return;

            const streams: Array<{
              weight: number;
              candidates: DiscoveryCandidate[];
            }> = [];

            for (const res of slotResponses) {
              if (res.status !== "fulfilled") continue;
              const { weight, data } = res.value;
              if (data.keyedProvidersAvailable) {
                nextKeyed = data.keyedProvidersAvailable;
              }
              if (data.hasMore) nextHasMore = true;
              if (data.resolvedMediaProfile && !nextResolvedProfile) {
                nextResolvedProfile = data.resolvedMediaProfile;
              }
              streams.push({ weight, candidates: data.candidates || [] });
            }

            if (streams.length === 0) {
              throw new Error("Could not load curated mix right now.");
            }
            mixNetworkPageOffsetRef.current = pageOffset;

            const remainingBuffered = opts.append ? poolBufferRef.current.splice(0) : [];
            const interleaved = [
              ...remainingBuffered,
              ...interleaveWeightedSlots(streams),
            ].filter(
              (c, idx, arr) =>
                arr.findIndex((x) => x.uid === c.uid) === idx &&
                !existingUids.has(c.uid) &&
                !isCandidatePreBlocked(c)
            );

            const ordered = opts.append
              ? interleaved
              : deprioritizeRecentlySeen(interleaved, recentlySeenSet);

            const takeCap = opts.append ? APPEND_FEED_LIMIT : INITIAL_FEED_LIMIT;
            mergedCandidates = ordered.slice(0, takeCap);
            if (ordered.length > takeCap) {
              poolBufferRef.current = [
                ...poolBufferRef.current,
                ...ordered.slice(takeCap),
              ];
              nextHasMore = true;
            }
          }
        } else {
          // ---- Single canonical request: Curated Mood, Free-text Search, or More Like This ----
          let payload: DiscoverQueryPayload;

          if (opts.mode === "similar" && opts.similar) {
            const r = opts.similar.recipe;
            payload = {
              query: r.query || undefined,
              likeWallhavenId: r.likeWallhavenId,
              mediaProfile: r.profile,
              aspectRatio: opts.aspect,
              minResolution: opts.minRes,
              tone: opts.toneOvr ?? r.tone,
              colorHex: opts.colorOvr || r.colorHex || undefined,
              sources: opts.source !== "all" ? [opts.source] : r.sources,
              allowSketchy: opts.sketchy,
              strictAiFilter: true,
              intent: "curated",
              page: opts.targetPage,
              limit: opts.append ? APPEND_FEED_LIMIT : r.limit,
            };
          } else if (opts.mode === "search") {
            payload = {
              query: opts.searchQuery.trim() || undefined,
              mediaProfile: "auto",
              aspectRatio: opts.aspect,
              minResolution: opts.minRes,
              tone: opts.toneOvr ?? "any",
              colorHex: opts.colorOvr || undefined,
              sources: opts.source !== "all" ? [opts.source] : undefined,
              allowSketchy: opts.sketchy,
              strictAiFilter: true,
              intent: "search",
              page: opts.targetPage,
              limit: opts.append ? APPEND_FEED_LIMIT : INITIAL_FEED_LIMIT,
            };
          } else {
            const r = collection.recipe;
            payload = {
              query: r.query,
              mediaProfile: r.profile,
              aspectRatio: opts.aspect,
              minResolution: opts.minRes,
              tone: opts.toneOvr ?? r.tone,
              colorHex: opts.colorOvr || r.colorHex || undefined,
              sources: opts.source !== "all" ? [opts.source] : r.sources,
              allowSketchy: opts.sketchy,
              strictAiFilter: true,
              intent: "curated",
              page: opts.targetPage,
              limit: opts.append ? APPEND_FEED_LIMIT : INITIAL_FEED_LIMIT,
            };
          }

          const { data } = await fetchDiscoverWithL1a(payload, signal);
          if (searchGenRef.current !== gen) return;

          nextKeyed = data.keyedProvidersAvailable;
          nextHasMore = Boolean(data.hasMore);
          nextResolvedProfile = data.resolvedMediaProfile;

          const excludeSeedUid =
            opts.mode === "similar" && opts.similar ? opts.similar.seedUid : null;

          const filtered = (data.candidates || []).filter(
            (c) =>
              c.uid !== excludeSeedUid &&
              !existingUids.has(c.uid) &&
              !isCandidatePreBlocked(c)
          );

          mergedCandidates = opts.append
            ? filtered
            : deprioritizeRecentlySeen(filtered, recentlySeenSet);
        }

        if (searchGenRef.current !== gen) return;

        if (nextKeyed) setKeyedAvailable(nextKeyed);
        setHasMore(nextHasMore);
        setPage(opts.targetPage);
        if (nextResolvedProfile) {
          setResolvedProfile(nextResolvedProfile);
        }

        const freshItems: CuratedCardItem[] = mergedCandidates.map((candidate) => ({
          candidate,
          status: "pending",
        }));

        if (opts.append) {
          setCards((prev) => [...prev, ...freshItems]);
        } else {
          setCards(freshItems);
        }

        // Hydrate from L1b audit_cache immediately & queue top 9 unverified cards
        if (opts.strict && mergedCandidates.length > 0) {
          void hydrateAndQueueBatch(mergedCandidates, gen, vp);
        }
      } catch (err) {
        if (signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "Could not load wallpapers right now."
        );
      } finally {
        if (searchGenRef.current === gen) {
          setLoading(false);
          setLoadingMore(false);
          setShuffling(false);
          prefetchInFlightRef.current = false;
        }
      }
    },
    [
      clearBlobLru,
      hydrateAndQueueBatch,
      isCandidatePreBlocked,
      syncUrlParams,
    ]
  );

  // Helper to capture current gallery state for Are.na back-breadcrumbs
  const captureCurrentSnapshot = useCallback((): PriorGallerySnapshot => {
    if (viewMode === "search") {
      return {
        tab: activeTab,
        collectionId: activeCollectionId,
        label: activeSearchQuery ? `“${activeSearchQuery}”` : "Search",
        viewMode: "search",
        searchQuery: activeSearchQuery,
        toneOverride,
        colorOverride,
        sourceFilter,
      };
    }
    return {
      tab: activeTab,
      collectionId: activeCollection.id,
      label: activeCollection.label,
      viewMode: "collection",
      searchQuery: "",
      toneOverride,
      colorOverride,
      sourceFilter,
    };
  }, [
    activeCollection.id,
    activeCollection.label,
    activeCollectionId,
    activeSearchQuery,
    activeTab,
    colorOverride,
    sourceFilter,
    toneOverride,
    viewMode,
  ]);

  // Initial mount: hydrate DisplayPrefs (or auto-detect on first visit) + URL query sync
  // StrictMode-safe: resets bootedRef on cleanup so Mount #2 re-runs after synthetic unmount abort.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    let cancelled = false;

    const sp = new URLSearchParams(window.location.search);
    const urlQ = (sp.get("q") || "").trim();
    const urlTabRaw = sp.get("tab") as InterestTabId | null;
    const urlMood = sp.get("mood") || "";
    const urlType = sp.get("type") as MediaProfileFilter | null;
    const rawAspect = sp.get("aspect");
    const urlAspect =
      rawAspect && VALID_ASPECTS.has(rawAspect as AspectRatioId)
        ? (rawAspect as AspectRatioId)
        : null;
    const rawRes = sp.get("res");
    const urlRes =
      rawRes && VALID_RESOLUTIONS.has(rawRes as ResolutionTier)
        ? (rawRes as ResolutionTier)
        : null;
    const rawTone = sp.get("tone");
    const urlTone =
      rawTone && VALID_TONES.has(rawTone as ToneFilter)
        ? (rawTone as ToneFilter)
        : null;
    const rawColor = (sp.get("color") || "").trim().replace(/^#/, "").toLowerCase();
    const urlColor = /^[0-9a-f]{6}$/.test(rawColor) ? `#${rawColor}` : "";

    // Display prefs: URL param -> saved localStorage -> auto-detect screen on first visit!
    const savedPrefs = loadDisplayPrefs();
    let bootAspect: AspectRatioId;
    let bootRes: ResolutionTier;
    if (urlAspect || urlRes) {
      bootAspect = urlAspect || savedPrefs?.aspectRatio || "16:9";
      bootRes = urlRes || savedPrefs?.minResolution || "4k";
    } else if (savedPrefs) {
      bootAspect = savedPrefs.aspectRatio;
      bootRes = savedPrefs.minResolution;
    } else {
      const detected = detectUserScreenProfile();
      bootAspect = detected.aspect;
      bootRes = detected.res;
      saveDisplayPrefs({
        aspectRatio: detected.aspect,
        minResolution: detected.res,
        autoDetected: true,
      });
    }

    // Resolve initial tab & collection
    let bootTab: InterestTabId = "for-you";
    let bootCollectionId = "for-you-mix";
    let bootMode: "collection" | "search" = "collection";
    let bootToneOverride: ToneFilter | null = null;

    if (urlQ) {
      bootMode = "search";
      bootToneOverride = urlTone && urlTone !== "any" ? urlTone : null;
      onActiveSearchChange?.(urlQ);
    } else {
      if (urlMood) {
        const foundCol = getCollectionById(urlMood);
        if (foundCol) {
          bootTab = foundCol.tab;
          bootCollectionId = foundCol.id;
        }
      } else if (urlTabRaw && VALID_TABS.has(urlTabRaw)) {
        bootTab = urlTabRaw;
        bootCollectionId = getDefaultCollectionForTab(urlTabRaw).id;
      } else if (urlType && urlType !== "auto") {
        const mappedTab: InterestTabId = urlType;
        if (VALID_TABS.has(mappedTab)) {
          bootTab = mappedTab;
          bootCollectionId = getDefaultCollectionForTab(mappedTab).id;
        }
      } else if (urlTone === "oled") {
        bootTab = "oled";
        bootCollectionId = getDefaultCollectionForTab("oled").id;
      }
      if (urlTone && urlTone !== "any" && bootTab !== "oled") {
        bootToneOverride = urlTone;
      }
    }

    setAspectRatio(bootAspect);
    setMinResolution(bootRes);
    setActiveTab(bootTab);
    setActiveCollectionId(bootCollectionId);
    setViewMode(bootMode);
    setActiveSearchQuery(urlQ);
    setToneOverride(bootToneOverride);
    setColorOverride(urlColor);

    void refreshAutoFilteredEntities().then(() => {
      if (cancelled) return;
      void executeFeedLoad({
        mode: bootMode,
        tab: bootTab,
        collectionId: bootCollectionId,
        searchQuery: urlQ,
        similar: null,
        aspect: bootAspect,
        minRes: bootRes,
        toneOvr: bootToneOverride,
        colorOvr: urlColor,
        source: "all",
        strict: true,
        sketchy: false,
        targetPage: 1,
        append: false,
      });
    });

    return () => {
      cancelled = true;
      bootedRef.current = false;
    };
  }, [executeFeedLoad, onActiveSearchChange, refreshAutoFilteredEntities]);

  // Helper to reload current view with selective state overrides
  const reloadWithOverrides = useCallback(
    (overrides?: {
      mode?: "collection" | "search" | "similar";
      tab?: InterestTabId;
      collectionId?: string;
      searchQuery?: string;
      similar?: SimilarContextState | null;
      aspect?: AspectRatioId;
      minRes?: ResolutionTier;
      toneOvr?: ToneFilter | null;
      colorOvr?: string;
      source?: ProviderId | "all";
      strict?: boolean;
      sketchy?: boolean;
      targetPage?: number;
      mixShuffleOffset?: number;
    }) => {
      const nextMode = overrides?.mode ?? viewMode;
      const nextTab = overrides?.tab ?? activeTab;
      const nextColId = overrides?.collectionId ?? activeCollectionId;
      const nextQ = overrides?.searchQuery !== undefined ? overrides.searchQuery : activeSearchQuery;
      const nextSimilar = overrides?.similar !== undefined ? overrides.similar : similarCtx;
      const nextAspect = overrides?.aspect ?? aspectRatio;
      const nextMinRes = overrides?.minRes ?? minResolution;
      const nextTone = overrides?.toneOvr !== undefined ? overrides.toneOvr : toneOverride;
      const nextColor = overrides?.colorOvr !== undefined ? overrides.colorOvr : colorOverride;
      const nextSource = overrides?.source ?? sourceFilter;
      const nextStrict = overrides?.strict !== undefined ? overrides.strict : strictVerify;
      const nextSketchy = overrides?.sketchy !== undefined ? overrides.sketchy : allowSketchy;

      void executeFeedLoad({
        mode: nextMode,
        tab: nextTab,
        collectionId: nextColId,
        searchQuery: nextQ,
        similar: nextSimilar,
        aspect: nextAspect,
        minRes: nextMinRes,
        toneOvr: nextTone,
        colorOvr: nextColor,
        source: nextSource,
        strict: nextStrict,
        sketchy: nextSketchy,
        targetPage: overrides?.targetPage ?? 1,
        append: false,
        mixShuffleOffset: overrides?.mixShuffleOffset,
      });
    },
    [
      activeCollectionId,
      activeSearchQuery,
      activeTab,
      allowSketchy,
      aspectRatio,
      colorOverride,
      executeFeedLoad,
      minResolution,
      similarCtx,
      sourceFilter,
      strictVerify,
      toneOverride,
      viewMode,
    ]
  );

  // Navigation Handlers
  const handleSelectTab = useCallback(
    (tab: InterestTabId) => {
      const defCol = getDefaultCollectionForTab(tab);
      setActiveTab(tab);
      setActiveCollectionId(defCol.id);
      setViewMode("collection");
      setActiveSearchQuery("");
      setSearchPrior(null);
      setSimilarCtx(null);
      setToneOverride(null);
      setColorOverride("");
      setSourceFilter("all");
      onActiveSearchChange?.("");
      reloadWithOverrides({
        mode: "collection",
        tab,
        collectionId: defCol.id,
        searchQuery: "",
        similar: null,
        toneOvr: null,
        colorOvr: "",
        source: "all",
      });
    },
    [onActiveSearchChange, reloadWithOverrides]
  );

  const handleSelectCollection = useCallback(
    (col: CuratedCollection) => {
      setActiveTab(col.tab);
      setActiveCollectionId(col.id);
      setViewMode("collection");
      setActiveSearchQuery("");
      setSearchPrior(null);
      setSimilarCtx(null);
      setToneOverride(null);
      setColorOverride("");
      onActiveSearchChange?.("");
      reloadWithOverrides({
        mode: "collection",
        tab: col.tab,
        collectionId: col.id,
        searchQuery: "",
        similar: null,
        toneOvr: null,
        colorOvr: "",
      });
    },
    [onActiveSearchChange, reloadWithOverrides]
  );

  const handleSubmitSearch = useCallback(
    (rawQuery: string) => {
      const cleaned = rawQuery.trim();
      if (!cleaned) {
        handleSelectTab("for-you");
        return;
      }
      if (viewMode === "collection") {
        setSearchPrior(captureCurrentSnapshot());
      }
      const nextRecents = pushRecentSearch(cleaned);
      onRecentSearchesChange?.(nextRecents);
      onActiveSearchChange?.(cleaned);
      setViewMode("search");
      setActiveSearchQuery(cleaned);
      setSimilarCtx(null);
      reloadWithOverrides({
        mode: "search",
        searchQuery: cleaned,
        similar: null,
      });
    },
    [
      captureCurrentSnapshot,
      handleSelectTab,
      onActiveSearchChange,
      onRecentSearchesChange,
      reloadWithOverrides,
      viewMode,
    ]
  );

  const handleSelectColorFilter = useCallback(
    (hex: string) => {
      const clean = hex.trim();
      const normalized = clean.replace(/^#/, "").toLowerCase();
      const isBlackSwatch = normalized === "000000";

      // Avoid implicit collection tone (oled/light) conflicting with a chosen color swatch
      let nextToneOvr = toneOverride;
      if (clean && toneOverride === null) {
        if (effectiveTone === "oled" && !isBlackSwatch) {
          nextToneOvr = "any";
        } else if (effectiveTone === "light" && isBlackSwatch) {
          nextToneOvr = "dark";
        }
      }

      setColorOverride(clean);
      if (nextToneOvr !== toneOverride) {
        setToneOverride(nextToneOvr);
      }
      reloadWithOverrides({ colorOvr: clean, toneOvr: nextToneOvr });
    },
    [effectiveTone, reloadWithOverrides, toneOverride]
  );

  // Handle commands dispatched from TopBar (Search Sheet, Color Dot, Quick Mood, Wordmark Reset)
  const lastCmdSeqRef = useRef(-1);
  useEffect(() => {
    if (!externalCommand || externalCommand.seq === lastCmdSeqRef.current) return;
    lastCmdSeqRef.current = externalCommand.seq;

    switch (externalCommand.kind) {
      case "search":
        handleSubmitSearch(externalCommand.query);
        break;
      case "color":
        handleSelectColorFilter(externalCommand.hex);
        break;
      case "mood": {
        const col = getCollectionById(externalCommand.collectionId);
        if (col) {
          handleSelectCollection(col);
        }
        break;
      }
      case "reset_home":
        handleSelectTab("for-you");
        break;
    }
  }, [
    externalCommand,
    handleSelectCollection,
    handleSelectColorFilter,
    handleSelectTab,
    handleSubmitSearch,
  ]);

  // Multi-provider More Like This + Visual RBF-kNN Re-Rank + Are.na Back-Breadcrumb
  const handleMoreLikeThis = useCallback(
    (item: CuratedCardItem) => {
      setLightboxUid(null);
      const prior =
        viewMode === "similar" && similarCtx
          ? similarCtx.prior
          : captureCurrentSnapshot();
      const recipe = buildMoreLikeThisRecipe({
        candidate: item.candidate,
        report: item.report,
      });
      const snap = item.report
        ? extractFeedbackSnapshot(item.report, item.candidate)
        : buildFallbackSnapshot(item.candidate);
      const seedKnnVec = buildKnnPrototypeVector(snap);

      const nextCtx: SimilarContextState = {
        recipe,
        seedUid: item.candidate.uid,
        seedTitle: item.candidate.title,
        seedKnnVec,
        prior,
      };

      setSimilarCtx(nextCtx);
      setViewMode("similar");
      setToneOverride(null);
      setColorOverride("");
      setSourceFilter("all");
      onActiveSearchChange?.("");

      reloadWithOverrides({
        mode: "similar",
        similar: nextCtx,
        toneOvr: null,
        colorOvr: "",
        source: "all",
      });
    },
    [
      captureCurrentSnapshot,
      onActiveSearchChange,
      reloadWithOverrides,
      similarCtx,
      viewMode,
    ]
  );

  // Restore prior view instantaneously from L1a cache (0ms, 0 network requests)
  const handleBreadcrumbBack = useCallback(() => {
    const target =
      viewMode === "similar"
        ? similarCtx?.prior ?? null
        : viewMode === "search"
          ? searchPrior
          : null;

    if (!target) {
      handleSelectTab("for-you");
      return;
    }

    setActiveTab(target.tab);
    setActiveCollectionId(target.collectionId);
    setViewMode(target.viewMode);
    setActiveSearchQuery(target.searchQuery);
    setSimilarCtx(null);
    setSearchPrior(null);
    setToneOverride(target.toneOverride);
    setColorOverride(target.colorOverride);
    setSourceFilter(target.sourceFilter);
    onActiveSearchChange?.(target.searchQuery);

    reloadWithOverrides({
      mode: target.viewMode,
      tab: target.tab,
      collectionId: target.collectionId,
      searchQuery: target.searchQuery,
      similar: null,
      toneOvr: target.toneOverride,
      colorOvr: target.colorOverride,
      source: target.sourceFilter,
    });
  }, [
    handleSelectTab,
    onActiveSearchChange,
    reloadWithOverrides,
    searchPrior,
    similarCtx,
    viewMode,
  ]);

  // Zero-Burn Shuffle: instant local seeded Fisher-Yates first (0 API calls), finite page step on exhaustion
  const handleShuffle = useCallback(() => {
    const now = Date.now();
    if (now - lastShuffleAtRef.current < SHUFFLE_DEBOUNCE_MS) return;
    lastShuffleAtRef.current = now;

    const currentValid = cardsRef.current.filter(
      (c) =>
        c.status !== "rejected" &&
        !isEntryBlocked(blocklistRef.current, {
          uid: c.candidate.uid,
          dhash: c.report?.dhash,
        })
    );

    // Click 1: Zero-API-call local reshuffle over current pool + buffered surplus
    if (
      localShufflesSinceFetchRef.current === 0 &&
      currentValid.length + poolBufferRef.current.length >= 8
    ) {
      const existingByUid = new Map<string, CuratedCardItem>();
      for (const item of currentValid) {
        existingByUid.set(item.candidate.uid, item);
      }

      // Fold in buffered surplus candidates from For You merge
      const drainedSurplus = poolBufferRef.current.splice(0, 24);
      for (const cand of drainedSurplus) {
        if (!existingByUid.has(cand.uid) && !isCandidatePreBlocked(cand)) {
          existingByUid.set(cand.uid, { candidate: cand, status: "pending" });
        }
      }

      const allItems = Array.from(existingByUid.values());
      const seenSet = new Set<string>([
        ...getRecentlySeenUids(),
        ...impressedUidsRef.current,
      ]);

      const unseenItems = allItems.filter((it) => !seenSet.has(it.candidate.uid));
      const seenItems = allItems.filter((it) => seenSet.has(it.candidate.uid));

      const seed = (now ^ (getDailySeed() + allItems.length * 31)) >>> 0;
      const nextOrdered = [
        ...seededShuffle(unseenItems, seed),
        ...seededShuffle(seenItems, seed + 17),
      ];

      localShufflesSinceFetchRef.current = 1;
      highestViewedIndexRef.current = -1;
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      setCards(nextOrdered);

      // Hydrate/queue any newly surfaced pending cards from L1b cache
      const pendingNew = nextOrdered
        .filter((it) => it.status === "pending")
        .map((it) => it.candidate);
      if (strictVerify && pendingNew.length > 0) {
        void hydrateAndQueueBatch(
          pendingNew,
          searchGenRef.current,
          verifyParamsRef.current
        );
      }
      return;
    }

    // Subsequent shuffle: step to next Edge-cacheable mix offset / finite page (never random!)
    localShufflesSinceFetchRef.current = 0;
    setShuffling(true);

    if (viewMode === "collection" && activeCollection.isYourMix) {
      mixShuffleOffsetRef.current += 1;
      reloadWithOverrides({
        mixShuffleOffset: mixShuffleOffsetRef.current,
        targetPage: 1,
      });
      return;
    }

    if (hasMore && page < 5) {
      reloadWithOverrides({ targetPage: page + 1 });
      return;
    }

    if (viewMode === "collection") {
      const moodList = getCollectionsForTab(activeTab).filter((c) => !c.isYourMix);
      if (moodList.length > 1) {
        const curIdx = moodList.findIndex((c) => c.id === activeCollection.id);
        const nextCol = moodList[(curIdx + 1) % moodList.length];
        handleSelectCollection(nextCol);
        return;
      }
    }

    // Fallback: fresh local reshuffle with new seed
    const seed = (now ^ 0x9e3779b9) >>> 0;
    setCards((prev) => seededShuffle(prev, seed));
    setShuffling(false);
  }, [
    activeCollection.id,
    activeCollection.isYourMix,
    activeTab,
    handleSelectCollection,
    hasMore,
    hydrateAndQueueBatch,
    isCandidatePreBlocked,
    page,
    reloadWithOverrides,
    strictVerify,
    viewMode,
  ]);

  // Load more handler (used both by bounded 2-wave auto-prefetch and calm footer button)
  const handleLoadMore = useCallback(() => {
    if (loading || loadingMore) return;
    void executeFeedLoad({
      mode: viewMode,
      tab: activeTab,
      collectionId: activeCollectionId,
      searchQuery: activeSearchQuery,
      similar: similarCtx,
      aspect: aspectRatio,
      minRes: minResolution,
      toneOvr: toneOverride,
      colorOvr: colorOverride,
      source: sourceFilter,
      strict: strictVerify,
      sketchy: allowSketchy,
      targetPage: page + 1,
      append: true,
    });
  }, [
    activeCollectionId,
    activeSearchQuery,
    activeTab,
    allowSketchy,
    aspectRatio,
    colorOverride,
    executeFeedLoad,
    loading,
    loadingMore,
    minResolution,
    page,
    similarCtx,
    sourceFilter,
    strictVerify,
    toneOverride,
    viewMode,
  ]);

  // Bounded 2-wave IntersectionObserver auto-prefetch (rootMargin: 700px, 2.5s cooldown, in-flight lock, pauses when hidden)
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        if (!isActiveRef.current) return;
        if (typeof document !== "undefined" && document.visibilityState !== "visible") {
          return;
        }
        if (loading || loadingMore || prefetchInFlightRef.current) return;
        if (!hasMore) return;
        if (autoWavesUsedRef.current >= MAX_AUTO_PREFETCH_WAVES) return;

        const now = Date.now();
        if (now - lastPrefetchAtRef.current < AUTO_PREFETCH_COOLDOWN_MS) return;

        autoWavesUsedRef.current += 1;
        lastPrefetchAtRef.current = now;
        prefetchInFlightRef.current = true;
        handleLoadMore();
      },
      { root: scrollContainerRef.current, rootMargin: "700px 0px", threshold: 0.01 }
    );

    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [handleLoadMore, hasMore, loading, loadingMore, cards.length]);

  // Display preference handlers (persisted cleanly in localStorage)
  const handleChangeAspectRatio = useCallback(
    (next: AspectRatioId) => {
      setAspectRatio(next);
      saveDisplayPrefs({
        aspectRatio: next,
        minResolution,
        autoDetected: false,
      });
      reloadWithOverrides({ aspect: next });
    },
    [minResolution, reloadWithOverrides]
  );

  const handleChangeMinResolution = useCallback(
    (next: ResolutionTier) => {
      setMinResolution(next);
      saveDisplayPrefs({
        aspectRatio,
        minResolution: next,
        autoDetected: false,
      });
      reloadWithOverrides({ minRes: next });
    },
    [aspectRatio, reloadWithOverrides]
  );

  const handleMatchMyScreen = useCallback(() => {
    const detected = detectUserScreenProfile();
    setAspectRatio(detected.aspect);
    setMinResolution(detected.res);
    saveDisplayPrefs({
      aspectRatio: detected.aspect,
      minResolution: detected.res,
      autoDetected: true,
    });
    reloadWithOverrides({ aspect: detected.aspect, minRes: detected.res });
    onNotify(
      `Matched display · ${detected.aspect === "9:19.5" ? "Phone" : detected.aspect} ${detected.res.toUpperCase()}`
    );
  }, [onNotify, reloadWithOverrides]);

  const handleResetFilterOverrides = useCallback(() => {
    setToneOverride(null);
    setColorOverride("");
    setSourceFilter("all");
    setAllowSketchy(false);
    setStrictVerify(true);
    reloadWithOverrides({
      toneOvr: null,
      colorOvr: "",
      source: "all",
      sketchy: false,
      strict: true,
    });
  }, [reloadWithOverrides]);

  // Joachims position-bias-safe pairwise preference recording
  const emitPairwiseForWinner = useCallback(
    (winner: CuratedCardItem) => {
      if (!winner.report) return;
      const prof = winner.report.mediaProfile ?? resolvedProfile;
      const allVis = cardsRef.current.filter(
        (c) =>
          (c.status === "verified" || c.status === "caution") &&
          Boolean(c.report) &&
          c.candidate.uid !== winner.candidate.uid
      );
      const winnerIdx = cardsRef.current.findIndex(
        (c) => c.candidate.uid === winner.candidate.uid
      );

      const losers: Array<{
        uid: string;
        report: QualityReport;
        candidate: DiscoveryCandidate;
        fromLightbox?: boolean;
      }> = [];

      for (const c of allVis) {
        if (lightboxClosedUidsRef.current.has(c.candidate.uid) && c.report) {
          losers.push({
            uid: c.candidate.uid,
            report: c.report,
            candidate: c.candidate,
            fromLightbox: true,
          });
        }
      }
      for (let i = 0; i < cardsRef.current.length && losers.length < 4; i++) {
        if (i >= winnerIdx) break;
        const c = cardsRef.current[i];
        if (
          c.candidate.uid !== winner.candidate.uid &&
          (c.status === "verified" || c.status === "caution") &&
          c.report &&
          impressedUidsRef.current.has(c.candidate.uid) &&
          !losers.some((l) => l.uid === c.candidate.uid)
        ) {
          losers.push({
            uid: c.candidate.uid,
            report: c.report,
            candidate: c.candidate,
            fromLightbox: false,
          });
        }
      }

      if (losers.length > 0) {
        void recordSessionPairwise({
          sessionId: sessionIdRef.current,
          mediaProfile: prof,
          winner: {
            uid: winner.candidate.uid,
            report: winner.report,
            candidate: winner.candidate,
          },
          losers: losers.slice(0, 4),
        }).then(onFeedbackRecorded);
      }
    },
    [onFeedbackRecorded, resolvedProfile]
  );

  const handleDownloadCard = useCallback(
    async (item: CuratedCardItem, zoom1to1Ms?: number) => {
      const { candidate } = item;
      setDownloadingUid(candidate.uid);
      try {
        fireUnsplashTrack(candidate.downloadLocation);
        const cached = blobLruRef.current.get(candidate.uid)?.blob;
        const blob = cached ?? (await fetchCandidateBlob(candidate.url));
        triggerFileDownload(blob, candidate.filename);
        onNotify(`Downloaded ${candidate.title}`);

        void recordImplicitFeedback({
          candidate,
          report: item.report,
          signalKind:
            zoom1to1Ms && zoom1to1Ms >= 2000 ? "zoom_1to1_confirm" : "download",
          zoom1to1Ms,
        }).then(onFeedbackRecorded);
        emitPairwiseForWinner(item);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "Download failed");
      } finally {
        setDownloadingUid(null);
      }
    },
    [emitPairwiseForWinner, onFeedbackRecorded, onNotify]
  );

  const handleDownloadCropped = useCallback(
    async (
      item: CuratedCardItem,
      targetAspect: AspectRatioId,
      zoom1to1Ms?: number
    ) => {
      const { candidate } = item;
      setDownloadingUid(candidate.uid);
      try {
        fireUnsplashTrack(candidate.downloadLocation);
        const cached = blobLruRef.current.get(candidate.uid)?.blob;
        const rawBlob = cached ?? (await fetchCandidateBlob(candidate.url));
        const cropped = await cropBlobToAspect(rawBlob, targetAspect);
        const stem = candidate.filename.replace(/\.[^.]+$/, "");
        const tag = targetAspect.replace(":", "x");
        triggerFileDownload(cropped, `${stem}--${tag}.png`);
        onNotify(`Downloaded ${targetAspect} crop`);

        void recordImplicitFeedback({
          candidate,
          report: item.report,
          signalKind: "download",
          zoom1to1Ms,
        }).then(onFeedbackRecorded);
        emitPairwiseForWinner(item);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "Crop download failed");
      } finally {
        setDownloadingUid(null);
      }
    },
    [emitPairwiseForWinner, onFeedbackRecorded, onNotify]
  );

  const handleSaveCard = useCallback(
    (item: CuratedCardItem, zoom1to1Ms?: number) => {
      const alreadyPinned = pinnedUids.has(item.candidate.uid);
      const score =
        item.learningAdj?.calibratedTechScore ??
        item.report?.humanQualityScore ??
        item.report?.totalScore;
      onTogglePin(
        item.candidate,
        score,
        item.report?.dhash,
        item.report?.mediaProfile ?? resolvedProfile
      );
      if (!alreadyPinned) {
        void recordImplicitFeedback({
          candidate: item.candidate,
          report: item.report,
          signalKind: "save_pin",
          zoom1to1Ms,
        }).then(onFeedbackRecorded);
        emitPairwiseForWinner(item);
      }
    },
    [
      emitPairwiseForWinner,
      onFeedbackRecorded,
      onTogglePin,
      pinnedUids,
      resolvedProfile,
    ]
  );

  const handleGreatCard = useCallback(
    (item: CuratedCardItem, zoom1to1Ms?: number) => {
      void recordExplicitFeedback({
        candidate: item.candidate,
        report: item.report,
        reason: "great_wallpaper",
        zoom1to1Ms,
        query: activeSearchQuery,
      }).then(() => {
        onFeedbackRecorded();
        onNotify("Saved to your taste profile");
      });
      emitPairwiseForWinner(item);
    },
    [activeSearchQuery, emitPairwiseForWinner, onFeedbackRecorded, onNotify]
  );

  const handleRestoreRejected = useCallback(
    (rc: CuratedCardItem) => {
      setCards((prev) =>
        prev.map((c) =>
          c.candidate.uid === rc.candidate.uid
            ? { ...c, status: "caution", userRestored: true }
            : c
        )
      );
      void recordImplicitFeedback({
        candidate: rc.candidate,
        report: rc.report,
        signalKind: "keep_anyway",
      }).then(() => {
        onFeedbackRecorded();
        onNotify("Restored to gallery");
      });
    },
    [onFeedbackRecorded, onNotify]
  );

  // Split visible vs skipped cards silently (zero live teleportation!)
  const { visibleCards, rejectedCards } = useMemo(() => {
    const visible: CuratedCardItem[] = [];
    const rejected: CuratedCardItem[] = [];

    for (const c of cards) {
      if (isEntryBlocked(blocklist, { uid: c.candidate.uid, dhash: c.report?.dhash })) {
        continue;
      }
      if (
        c.status === "rejected" &&
        !c.userRestored &&
        !aboveFoldLockedRef.current.has(c.candidate.uid)
      ) {
        rejected.push(c);
        continue;
      }
      visible.push(c);
    }

    return { visibleCards: visible, rejectedCards: rejected };
  }, [blocklist, cards]);

  const handleBlockWithReason = useCallback(
    (
      item: CuratedCardItem,
      reason: ExplicitFeedbackReason,
      zoom1to1Ms?: number,
      autoAdvanceLightbox = false
    ) => {
      const curVisIdx = visibleCards.findIndex(
        (c) => c.candidate.uid === item.candidate.uid
      );
      const nextLightboxUid =
        autoAdvanceLightbox && curVisIdx >= 0
          ? visibleCards[curVisIdx + 1]?.candidate.uid ??
            visibleCards[curVisIdx - 1]?.candidate.uid ??
            null
          : null;

      if (autoAdvanceLightbox) {
        setLightboxUid(nextLightboxUid);
      }

      void recordExplicitFeedback({
        candidate: item.candidate,
        report: item.report,
        reason,
        zoom1to1Ms,
        query: activeSearchQuery,
      }).then((ev) => {
        onFeedbackRecorded();
        onBlock(item.candidate, {
          dhash: item.report?.dhash,
          reason,
          feedbackEventId: ev.id,
          onUpgradeReason: (upgradedReason) => {
            void upgradeFeedbackReason(ev.id, upgradedReason).then(() => {
              onFeedbackRecorded();
              onNotify("Taste filter updated");
            });
          },
        });
      });
    },
    [activeSearchQuery, onBlock, onFeedbackRecorded, onNotify, visibleCards]
  );

  const handleHideFromCard = useCallback(
    (item: CuratedCardItem) => {
      handleBlockWithReason(item, "not_my_taste", undefined, false);
    },
    [handleBlockWithReason]
  );

  const handleDownloadFromCard = useCallback(
    (item: CuratedCardItem) => {
      void handleDownloadCard(item);
    },
    [handleDownloadCard]
  );

  const openCardLightbox = useCallback(
    (item: CuratedCardItem) => {
      setLightboxUid(item.candidate.uid);
      if (item.status === "pending") {
        enqueueUid(item.candidate.uid, true);
      }
    },
    [enqueueUid]
  );

  const closeCardLightbox = useCallback(() => {
    if (lightboxUid) {
      lightboxClosedUidsRef.current.add(lightboxUid);
    }
    setLightboxUid(null);
  }, [lightboxUid]);

  const lightboxIdx = useMemo(
    () =>
      lightboxUid
        ? visibleCards.findIndex((c) => c.candidate.uid === lightboxUid)
        : -1,
    [lightboxUid, visibleCards]
  );
  const lightboxItem = lightboxIdx >= 0 ? visibleCards[lightboxIdx] : null;

  // Baymard removable active-filter chips & brass indicator dot state
  const activeFilterChips: ActiveFilterChip[] = useMemo(() => {
    const chips: ActiveFilterChip[] = [];
    if (toneOverride !== null) {
      chips.push({
        id: "tone",
        label: TONE_LABELS[toneOverride],
        onRemove: () => {
          setToneOverride(null);
          reloadWithOverrides({ toneOvr: null });
        },
      });
    }
    if (colorOverride) {
      chips.push({
        id: "color",
        label: colorOverride.toLowerCase(),
        swatchHex: colorOverride,
        onRemove: () => {
          setColorOverride("");
          reloadWithOverrides({ colorOvr: "" });
        },
      });
    }
    if (sourceFilter !== "all") {
      chips.push({
        id: "source",
        label: PROVIDER_LABELS[sourceFilter] || sourceFilter,
        onRemove: () => {
          setSourceFilter("all");
          reloadWithOverrides({ source: "all" });
        },
      });
    }
    if (allowSketchy) {
      chips.push({
        id: "purity",
        label: "Relaxed",
        onRemove: () => {
          setAllowSketchy(false);
          reloadWithOverrides({ sketchy: false });
        },
      });
    }
    if (!strictVerify) {
      chips.push({
        id: "verify",
        label: "1:1 check off",
        onRemove: () => {
          setStrictVerify(true);
          reloadWithOverrides({ strict: true });
        },
      });
    }
    return chips;
  }, [
    allowSketchy,
    colorOverride,
    reloadWithOverrides,
    sourceFilter,
    strictVerify,
    toneOverride,
  ]);

  const hasNonDefaultFilters = activeFilterChips.length > 0;

  // Are.na Breadcrumb labels
  const breadcrumbBackLabel = useMemo(() => {
    if (viewMode === "similar" && similarCtx) return similarCtx.prior.label;
    if (viewMode === "search" && searchPrior) return searchPrior.label;
    return undefined;
  }, [searchPrior, similarCtx, viewMode]);

  const breadcrumbCurrentLabel = useMemo(() => {
    if (viewMode === "similar" && similarCtx) return similarCtx.recipe.label;
    if (viewMode === "search" && activeSearchQuery) {
      return `Results for “${activeSearchQuery}”`;
    }
    return undefined;
  }, [activeSearchQuery, similarCtx, viewMode]);

  // Sync recent searches to parent once on mount
  useEffect(() => {
    onRecentSearchesChange?.(loadRecentSearches());
  }, [onRecentSearchesChange]);

  return (
    <div
      ref={scrollContainerRef}
      className="flex min-w-0 w-full flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[#11100F]"
    >
      {/* Discovery-First Typographic Navigation (Interest Bar + Mood Strip + Conditional Breadcrumb/Chips) */}
      <DiscoveryNav
        activeTab={activeTab}
        activeCollectionId={activeCollection.id}
        collections={tabCollections}
        viewMode={viewMode}
        breadcrumbBackLabel={breadcrumbBackLabel}
        breadcrumbCurrentLabel={breadcrumbCurrentLabel}
        onBreadcrumbBack={handleBreadcrumbBack}
        activeFilterChips={activeFilterChips}
        onResetFilters={handleResetFilterOverrides}
        aspectRatio={aspectRatio}
        minResolution={minResolution}
        onChangeAspectRatio={handleChangeAspectRatio}
        onChangeMinResolution={handleChangeMinResolution}
        onMatchMyScreen={handleMatchMyScreen}
        effectiveTone={effectiveTone}
        toneOverride={toneOverride}
        colorOverride={colorOverride}
        sourceFilter={sourceFilter}
        allowSketchy={allowSketchy}
        strictVerify={strictVerify}
        hasNonDefaultFilters={hasNonDefaultFilters}
        keyedAvailable={keyedAvailable}
        skippedCount={rejectedCards.length}
        showSkippedDrawer={showSkippedDrawer}
        onChangeTone={(nextTone) => {
          setToneOverride(nextTone);
          reloadWithOverrides({ toneOvr: nextTone });
        }}
        onChangeColor={handleSelectColorFilter}
        onChangeSource={(nextSrc) => {
          setSourceFilter(nextSrc);
          reloadWithOverrides({ source: nextSrc });
        }}
        onToggleSketchy={(next) => {
          setAllowSketchy(next);
          reloadWithOverrides({ sketchy: next });
        }}
        onToggleStrictVerify={(next) => {
          setStrictVerify(next);
          reloadWithOverrides({ strict: next });
        }}
        onToggleSkippedDrawer={() => setShowSkippedDrawer((v) => !v)}
        onSelectTab={handleSelectTab}
        onSelectCollection={handleSelectCollection}
        onShuffle={handleShuffle}
        shuffling={shuffling}
      />

      {/* Main Exhibition Wall (Row 1 starts ~160px from top on desktop, <140px on mobile!) */}
      <main className="mx-auto w-full min-w-0 max-w-[1600px] flex-1 px-4 pt-3 pb-10 sm:px-6 sm:pt-4 lg:px-10">
        {/* Quiet Skipped Review Drawer (hidden unless opened from Filters or Footer) */}
        {showSkippedDrawer && rejectedCards.length > 0 && (
          <section
            aria-label="Skipped wallpapers"
            className="mb-5 space-y-3 rounded-[8px] border border-[rgba(243,239,234,0.12)] bg-[#181614] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-[13px] font-medium text-[#F3EFEA]">
                  Skipped during 1:1 verification ({rejectedCards.length})
                </h2>
                <p className="text-[12px] text-[#847D74]">
                  Restore any wallpaper to keep it and gently calibrate your filter.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close skipped review"
                onClick={() => setShowSkippedDrawer(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#847D74] transition-colors hover:bg-[#211F1C] hover:text-[#F3EFEA]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {rejectedCards.map((rc) => (
                <div
                  key={rc.candidate.uid}
                  className="flex min-w-0 items-center gap-3 rounded-[5px] border border-[rgba(243,239,234,0.07)] bg-[#141312] p-2"
                >
                  <div className="h-14 w-24 shrink-0 overflow-hidden rounded-[3px] bg-[#090908] opacity-70">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={rc.candidate.thumbUrl || rc.candidate.url}
                      alt={rc.candidate.title}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate text-[12px] font-medium text-[#F3EFEA]">
                      {rc.candidate.title}
                    </div>
                    <div className="line-clamp-2 text-[11px] text-[#A69F95]">
                      {rc.rejectReason || "Did not meet 1:1 quality standard"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestoreRejected(rc)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[rgba(243,239,234,0.12)] bg-[#181614] px-2.5 py-1 text-[11px] text-[#F3EFEA] transition-colors hover:border-[rgba(243,239,234,0.28)] hover:bg-[#211F1C]"
                    title="Restore to gallery"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Keep</span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Quiet Error Notice */}
        {error && (
          <div className="mb-4 flex min-w-0 items-center gap-2.5 rounded-[6px] border border-[#C76B62]/30 bg-[#C76B62]/10 px-3.5 py-2.5 text-[12.5px] text-[#E3A6A0]">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#C76B62]" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {/* Loading Skeletons */}
        {loading ? (
          <div
            className={`grid w-full min-w-0 ${
              aspectRatio === "9:19.5" ? "gap-3 sm:gap-5" : "gap-4 sm:gap-5"
            } ${gridColsClass(aspectRatio)}`}
          >
            {Array.from({ length: 9 }).map((_, idx) => (
              <div
                key={idx}
                className="min-w-0 overflow-hidden rounded-[4px] bg-[#181614] ring-1 ring-inset ring-white/[0.04]"
              >
                <div
                  className={`${aspectCardClass(aspectRatio)} animate-pulse bg-[#1B1917]`}
                />
              </div>
            ))}
          </div>
        ) : visibleCards.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 py-24 text-center">
            <div className="space-y-1.5">
              <h2 className="font-serif text-[22px] font-normal text-[#F3EFEA]">
                Nothing met the {minResolution.toUpperCase()} standard here.
              </h2>
              <p className="mx-auto max-w-md text-[13px] text-[#A69F95]">
                {minResolution === "4k"
                  ? "Try a broader phrase, switch moods, or include 2K+."
                  : "Try a broader phrase or switch moods."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {minResolution === "4k" && (
                <button
                  type="button"
                  onClick={() => handleChangeMinResolution("2k")}
                  className="rounded-[5px] bg-[#F3EFEA] px-4 py-2 text-[12.5px] font-medium text-[#11100F] transition-opacity hover:opacity-90"
                >
                  Include 2K+
                </button>
              )}
              {hasNonDefaultFilters && (
                <button
                  type="button"
                  onClick={handleResetFilterOverrides}
                  className="rounded-[5px] border border-[rgba(243,239,234,0.14)] bg-[#181614] px-3.5 py-2 text-[12.5px] text-[#F3EFEA] transition-colors hover:bg-[#211F1C]"
                >
                  Reset filters
                </button>
              )}
              {rejectedCards.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSkippedDrawer(true)}
                  className="rounded-[5px] border border-[rgba(243,239,234,0.1)] px-3.5 py-2 text-[12.5px] text-[#A69F95] transition-colors hover:border-[rgba(243,239,234,0.2)] hover:text-[#F3EFEA]"
                >
                  Review skipped ({rejectedCards.length})
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Zero-Chrome Uniform Aspect-Locked Gallery Grid */}
            <div
              className={`grid w-full min-w-0 ${
                aspectRatio === "9:19.5" ? "gap-3 sm:gap-5" : "gap-4 sm:gap-5"
              } ${gridColsClass(aspectRatio)}`}
            >
              {visibleCards.map((item, idx) => (
                <WallpaperCard
                  key={item.candidate.uid}
                  item={item}
                  aspectRatio={aspectRatio}
                  isPinned={pinnedUids.has(item.candidate.uid)}
                  isDownloading={downloadingUid === item.candidate.uid}
                  eager={idx < 6}
                  cardRef={getCardRefCallback(item.candidate.uid)}
                  onOpen={openCardLightbox}
                  onSave={handleSaveCard}
                  onDownload={handleDownloadFromCard}
                  onSimilar={handleMoreLikeThis}
                  onHide={handleHideFromCard}
                />
              ))}
            </div>

            {/* Invisible Bounded Auto-Prefetch Sentinel (~2 rows before bottom via 700px rootMargin) */}
            <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

            {/* Calm Gallery Footer: Load More + Whisper-Quiet Skipped Review */}
            {(hasMore || loadingMore || rejectedCards.length > 0) && (
              <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pt-8 pb-4 text-[12.5px] text-[#847D74]">
                {loadingMore ? (
                  <span className="inline-flex items-center gap-2 text-[#A69F95]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Loading more…</span>
                  </span>
                ) : hasMore ? (
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    className="rounded-[5px] border border-[rgba(243,239,234,0.14)] bg-[#181614] px-5 py-2 text-[12.5px] font-medium text-[#F3EFEA] transition-colors hover:border-[rgba(243,239,234,0.26)] hover:bg-[#211F1C]"
                  >
                    Load more wallpapers
                  </button>
                ) : null}

                {(hasMore || loadingMore) && rejectedCards.length > 0 && (
                  <span aria-hidden="true" className="text-[#5C5750]">
                    ·
                  </span>
                )}

                {rejectedCards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowSkippedDrawer((prev) => {
                        const next = !prev;
                        if (next) {
                          scrollContainerRef.current?.scrollTo({
                            top: 0,
                            behavior: "smooth",
                          });
                        }
                        return next;
                      });
                    }}
                    className="text-[12px] text-[#847D74] transition-colors hover:text-[#F3EFEA]"
                  >
                    <span className="font-mono-tabular">{rejectedCards.length}</span>{" "}
                    skipped · Review
                  </button>
                )}
              </footer>
            )}
          </>
        )}
      </main>

      {/* Full-Screen Viewing Room Lightbox */}
      {lightboxItem && (
        <WallpaperLightbox
          item={lightboxItem}
          isPinned={pinnedUids.has(lightboxItem.candidate.uid)}
          downloading={downloadingUid === lightboxItem.candidate.uid}
          hasPrev={lightboxIdx > 0}
          hasNext={lightboxIdx >= 0 && lightboxIdx < visibleCards.length - 1}
          onPrev={() => {
            if (lightboxIdx > 0) {
              lightboxClosedUidsRef.current.add(lightboxItem.candidate.uid);
              const prevItem = visibleCards[lightboxIdx - 1];
              setLightboxUid(prevItem.candidate.uid);
              if (prevItem.status === "pending") {
                enqueueUid(prevItem.candidate.uid, true);
              }
            }
          }}
          onNext={() => {
            if (lightboxIdx >= 0 && lightboxIdx < visibleCards.length - 1) {
              lightboxClosedUidsRef.current.add(lightboxItem.candidate.uid);
              const nextItem = visibleCards[lightboxIdx + 1];
              setLightboxUid(nextItem.candidate.uid);
              if (nextItem.status === "pending") {
                enqueueUid(nextItem.candidate.uid, true);
              }
            }
          }}
          onClose={closeCardLightbox}
          onDownload={(it, zoomMs) => void handleDownloadCard(it, zoomMs)}
          onDownloadCropped={(it, ar, zoomMs) =>
            void handleDownloadCropped(it, ar, zoomMs)
          }
          onTogglePin={(it, zoomMs) => handleSaveCard(it, zoomMs)}
          onBlockWithReason={(it, reason, zoomMs, autoAdv) =>
            handleBlockWithReason(it, reason, zoomMs, autoAdv)
          }
          onGreatWallpaper={(it, zoomMs) => handleGreatCard(it, zoomMs)}
          onVerifyNow={(it) => {
            setCards((prev) =>
              prev.map((c) =>
                c.candidate.uid === it.candidate.uid
                  ? { ...c, status: "pending" }
                  : c
              )
            );
            window.setTimeout(() => enqueueUid(it.candidate.uid, true), 10);
          }}
          onMoreLikeThis={handleMoreLikeThis}
          onClickTag={(tag) => {
            setLightboxUid(null);
            handleSubmitSearch(tag);
          }}
          onClickColor={(hex) => {
            setLightboxUid(null);
            handleSelectColorFilter(hex);
          }}
          onOpenInDarkroom={(it) => {
            void recordImplicitFeedback({
              candidate: it.candidate,
              report: it.report,
              signalKind: "open_darkroom",
            }).then(onFeedbackRecorded);
            onOpenInDarkroom(
              it.candidate,
              blobLruRef.current.get(it.candidate.uid)?.blob
            );
          }}
        />
      )}
    </div>
  );
}
