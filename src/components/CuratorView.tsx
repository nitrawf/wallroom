"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowUp, Loader2, RotateCcw, Shuffle, X } from "lucide-react";
import {
  DiscoveryNav,
  type ActiveFilterChip,
} from "@/components/DiscoveryNav";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import {
  WallpaperCard,
  aspectCardClass,
} from "@/components/WallpaperCard";
import {
  WallpaperLightbox,
  type CuratedCardItem,
} from "@/components/WallpaperLightbox";
import {
  advanceMoodStartPage,
  buildCanonicalDiscoverUrl,
  getCachedDiscoverResponse,
  getMoodStartPage,
  getRecentlySeenUids,
  loadRecentSearches,
  markUidsSeen,
  pushRecentSearch,
  setCachedDiscoverResponse,
  setMoodStartPage,
} from "@/lib/discovery/clientCache";
import {
  buildForYouMixPlan,
  buildMoreLikeThisRecipe,
  getCollectionById,
  getCollectionsForTab,
  getDailySeed,
  getDefaultCollectionForTab,
  getInterestTabLabel,
  seededShuffle,
  type CuratedCollection,
  type ForYouMixSlot,
  type InterestTabId,
  type MoreLikeThisRecipe,
} from "@/lib/discovery/collections";
import {
  buildViewSnapshotKey,
  deleteViewSnapshot,
  getLastCollectionForTab,
  getViewSnapshot,
  pruneSnapshotWithBlocklist,
  setLastCollectionForTab,
  setViewSnapshot,
} from "@/lib/discovery/viewSnapshotCache";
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
  fetchCrowdConsensusBatch,
  isCrowdShieldEnabled,
  submitCrowdTechnicalVote,
} from "@/lib/crowd/crowdClient";
import { deduplicateCandidatesPerceptually } from "@/lib/discovery/dedup";
import {
  classifyBlobWithMl,
  extractDinoEmbeddingFromBlob,
  loadMlPrefs,
} from "@/lib/ml/mlClient";
import { evaluateMlAiVerdict } from "@/lib/ml/scoring";
import {
  hammingDistance,
  isEntryBlocked,
  loadCachedAuditReport,
  loadDisplayPrefs,
  loadEntityReputations,
  loadPins,
  saveCachedAuditReport,
  saveDisplayPrefs,
  saveMlEmbedding,
} from "@/lib/storage";
import { getMinResolutionTierLabels } from "@/lib/resolution";
import {
  fetchImageBlobDirectOrProxy,
  isDirectCorsUrl,
} from "@/lib/directCors";
import {
  ASPECT_RATIO_BOUNDS,
  computeSmartCropRect,
} from "@/lib/smartCrop";
import {
  commitWallroomHistory,
  extractWikimediaShareFilename,
  getCurrentHistoryRoute,
  parseWallroomSearchParams,
  type WallroomRouteState,
} from "@/lib/navigationHistory";
import { auditBlobWithPreviewInWorker } from "@/lib/workerClient";
import type {
  AspectRatioId,
  BlocklistState,
  DiscoverQueryPayload,
  DiscoverResponse,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  LearningRankingAdjustment,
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

export interface CuratorDiscoveryRouteSnapshot {
  mode: "collection" | "search" | "similar";
  tab: InterestTabId;
  collectionId: string;
  searchQuery: string;
  searchProfile?: MediaProfileFilter | null;
  aspect: AspectRatioId;
  minRes: ResolutionTier;
  tone: ToneFilter | null;
  color: string;
  wp: string | null;
  wf: string | null;
  similarUid?: string | null;
}

export interface HistoryRouteEvent {
  state: WallroomRouteState;
  seq: number;
}

interface CuratorViewProps {
  isActive: boolean;
  learningRevision: number;
  pinnedUids: Set<string>;
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  externalCommand?: DiscoveryExternalCommand | null;
  historyRouteEvent?: HistoryRouteEvent | null;
  onDiscoveryRouteChange?: (route: CuratorDiscoveryRouteSnapshot) => void;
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
  searchProfile: MediaProfileFilter;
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
  fromLightbox?: boolean;
}

const VALID_PROVIDER_IDS = new Set<ProviderId>([
  "wallhaven",
  "wikimedia",
  "nasa",
  "pexels",
  "unsplash",
  "cleveland",
  "konachan",
  "esa",
  "blenderartists",
  "pixabay",
  "flickr",
]);

function getWikimediaShareFilenameForCandidate(
  cand: DiscoveryCandidate
): string | null {
  if (cand.provider !== "wikimedia") return null;
  return extractWikimediaShareFilename(cand.sourceUrl, cand.url);
}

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
  esa: "ESA / ESO",
  blenderartists: "Blender Artists",
  pixabay: "Pixabay",
  flickr: "Flickr",
};

const CATEGORY_AURORA_PALETTES: Record<InterestTabId, [string, string, string]> = {
  "for-you": ["#4E8BFF", "#9368FF", "#DF7BC7"],
  photo: ["#2B9EB3", "#4F7CAC", "#D4A373"],
  anime: ["#6366F1", "#C084FC", "#F472B6"],
  art: ["#C89B5E", "#B56B53", "#7C6A96"],
  digital: ["#3B82F6", "#06B6D4", "#A855F7"],
  oled: ["#1E293B", "#312E81", "#0F172A"],
};

const MAX_BLOB_LRU = 5;
const MAX_PREVIEW_LRU = 64;
const WALLHAVEN_PREVIEW_MAX_DIM = 680;
const MAX_TOTAL_WORKERS = 4;
const MAX_PROXY_WORKERS = 2;
const INITIAL_VERIFY_BATCH = 14;
const SCROLL_VERIFY_BATCH = 10;
const INITIAL_METADATA_REVEAL = 24;
const SCROLL_METADATA_REVEAL = 18;
const HEAD_START_DIRECT_COUNT = 6;
const HEAD_START_EARLY_PASS_TARGET = 4;
const HEAD_START_TIMEOUT_MS = 950;
const INITIAL_FEED_LIMIT = 42;
const APPEND_FEED_LIMIT = 36;
const MAX_AUTO_PREFETCH_WAVES = 1;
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

function getCandidateMinDims(
  cand: DiscoveryCandidate,
  minResolution: ResolutionTier,
  aspectRatio: AspectRatioId
): { minWidth: number; minHeight: number } {
  const base = RESOLUTION_MIN_DIMS[minResolution][aspectRatio];
  if (cand.provider === "cleveland") {
    // CMA archival print masters cap at ~3400px long edge (matches providers.ts museum bounds)
    if (aspectRatio === "9:19.5") {
      return {
        minWidth: Math.min(base.minWidth, 1080),
        minHeight: Math.min(base.minHeight, 2000),
      };
    }
    return {
      minWidth: Math.min(base.minWidth, 2400),
      minHeight: Math.min(base.minHeight, 1200),
    };
  }
  return base;
}

/**
 * Validates server-curated non-CORS candidates (`wallhaven`, `konachan`, `cleveland`)
 * using known resolution and aspect bounds so gallery browsing requires 0 `/api/proxy`
 * origin transfer; full 1:1 pixel verification runs automatically for direct-CORS hosts
 * and on demand via "Verify 1:1" in the Lightbox for non-CORS hosts.
 */
function checkMetadataPreScreen(
  cand: DiscoveryCandidate,
  vp: {
    minResolution: ResolutionTier;
    aspectRatio: AspectRatioId;
  }
): { ok: boolean; reason?: string } {
  const w = cand.width ?? 0;
  const h = cand.height ?? 0;
  if (w > 0 && h > 0) {
    const minDims = getCandidateMinDims(cand, vp.minResolution, vp.aspectRatio);
    if (w < minDims.minWidth || h < minDims.minHeight) {
      return {
        ok: false,
        reason: `Resolution ${w}×${h} below selected target`,
      };
    }
    const ratio = w / h;
    const bounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];
    if (ratio < bounds.minRatio || ratio > bounds.maxRatio) {
      return {
        ok: false,
        reason: `Orientation/aspect ${w}×${h} does not match selected screen`,
      };
    }
  }
  return { ok: true };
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

  const longEdge = Math.max(w, h);
  const shortEdge = Math.min(w, h);
  let res: ResolutionTier;
  if (aspect === "9:19.5") {
    res = shortEdge >= 1340 && longEdge >= 2560 ? "4k" : "2k";
  } else if (aspect === "21:9") {
    res = longEdge >= 3400 && shortEdge >= 1400 ? "4k" : "2k";
  } else {
    res = longEdge >= 3200 && shortEdge >= 1800 ? "4k" : "2k";
  }
  return { aspect, res };
}

async function fetchCandidateBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  return fetchImageBlobDirectOrProxy(url, signal);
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

    // Fast saliency-guided smart crop on a small ~160px working copy so off-center focal
    // subjects, faces, and skylines stay framed instead of being sliced by a blind center crop.
    const maxSample = 160;
    const sampleScale = Math.min(1, maxSample / Math.max(1, sw, sh));
    const sampleW = Math.max(8, Math.round(sw * sampleScale));
    const sampleH = Math.max(8, Math.round(sh * sampleScale));
    let rect = {
      sx: 0,
      sy: 0,
      cw: sw,
      ch: sh,
    };

    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = sampleW;
    sampleCanvas.height = sampleH;
    const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
    if (sampleCtx) {
      sampleCtx.drawImage(bitmap, 0, 0, sampleW, sampleH);
      const sampleRgba = sampleCtx.getImageData(0, 0, sampleW, sampleH).data;
      rect = computeSmartCropRect(sampleRgba, sampleW, sampleH, sw, sh, targetRatio);
    } else {
      const srcRatio = sw / Math.max(1, sh);
      if (srcRatio > targetRatio) {
        rect.cw = Math.round(sh * targetRatio);
        rect.sx = Math.round((sw - rect.cw) / 2);
      } else {
        rect.ch = Math.round(sw / targetRatio);
        rect.sy = Math.round((sh - rect.ch) * (targetRatio < 1 ? 0.34 : 0.5));
      }
    }
    sampleCanvas.width = 0;
    sampleCanvas.height = 0;

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, rect.cw);
    canvas.height = Math.max(1, rect.ch);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable");
    ctx.drawImage(
      bitmap,
      rect.sx,
      rect.sy,
      rect.cw,
      rect.ch,
      0,
      0,
      rect.cw,
      rect.ch
    );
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
    minRatio: number;
    maxRatio: number;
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
  if (report.width > 0 && report.height > 0) {
    const ratio = report.width / report.height;
    if (ratio < constraints.minRatio || ratio > constraints.maxRatio) {
      return {
        ok: false,
        reason: `Orientation/aspect ${report.width}×${report.height} does not match selected screen`,
      };
    }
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
  historyRouteEvent,
  onDiscoveryRouteChange,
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
  const [searchProfileOverride, setSearchProfileOverride] =
    useState<MediaProfileFilter>("auto");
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
  const [keyedAvailable, setKeyedAvailable] = useState<{
    wallhavenKey: boolean;
    pexels: boolean;
    unsplash: boolean;
    pixabay?: boolean;
    flickr?: boolean;
  }>({
    wallhavenKey: false,
    pexels: false,
    unsplash: false,
    pixabay: false,
    flickr: false,
  });

  // UI overlays & smooth curation wave state
  const [showSkippedDrawer, setShowSkippedDrawer] = useState(false);
  const [lightboxUid, setLightboxUid] = useState<string | null>(null);
  const [deepLinkItem, setDeepLinkItem] = useState<CuratedCardItem | null>(null);
  const [deepLinkLoading, setDeepLinkLoading] = useState(false);
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);
  const [mlScanningUid, setMlScanningUid] = useState<string | null>(null);
  const [isHydratingBatch, setIsHydratingBatch] = useState(false);
  const [waveVersion, setWaveVersion] = useState(0);
  const [hoveredAccentHex, setHoveredAccentHex] = useState<string | null>(null);
  const [heroAccentHex, setHeroAccentHex] = useState<string | null>(null);
  const [showScrollDock, setShowScrollDock] = useState(false);
  const [dockShuffleSpin, setDockShuffleSpin] = useState(false);
  const [shuffleSignal, setShuffleSignal] = useState(0);

  // Stable refs for async workers & observers
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const sentinelIntersectingRef = useRef(false);
  const searchGenRef = useRef(0);
  const sessionIdRef = useRef(`sess-${Date.now()}`);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const resolvedProfileRef = useRef<MediaProfile>(resolvedProfile);
  resolvedProfileRef.current = resolvedProfile;
  const activeTabRef = useRef<InterestTabId>(activeTab);
  activeTabRef.current = activeTab;
  const viewModeRef = useRef<"collection" | "search" | "similar">(viewMode);
  viewModeRef.current = viewMode;
  const activeCollectionIdRef = useRef<string>(activeCollectionId);
  activeCollectionIdRef.current = activeCollectionId;
  const activeSearchQueryRef = useRef<string>(activeSearchQuery);
  activeSearchQueryRef.current = activeSearchQuery;
  const searchProfileOverrideRef = useRef<MediaProfileFilter>(searchProfileOverride);
  searchProfileOverrideRef.current = searchProfileOverride;
  const lightboxUidRef = useRef<string | null>(lightboxUid);
  lightboxUidRef.current = lightboxUid;
  const deepLinkItemRef = useRef<CuratedCardItem | null>(deepLinkItem);
  deepLinkItemRef.current = deepLinkItem;
  const deepLinkAbortRef = useRef<AbortController | null>(null);
  const isApplyingPopStateRef = useRef(false);
  const similarCtxRef = useRef<SimilarContextState | null>(similarCtx);
  similarCtxRef.current = similarCtx;
  const similarCtxCacheRef = useRef<Map<string, SimilarContextState>>(new Map());
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const onDiscoveryRouteChangeRef = useRef(onDiscoveryRouteChange);
  onDiscoveryRouteChangeRef.current = onDiscoveryRouteChange;
  const onActiveSearchChangeRef = useRef(onActiveSearchChange);
  onActiveSearchChangeRef.current = onActiveSearchChange;
  const pageRef = useRef<number>(page);
  pageRef.current = page;
  const hasMoreRef = useRef<boolean>(hasMore);
  hasMoreRef.current = hasMore;
  const loadingRef = useRef<boolean>(loading);
  loadingRef.current = loading;
  const filterStateRef = useRef<{
    aspectRatio: AspectRatioId;
    minResolution: ResolutionTier;
    toneOverride: ToneFilter | null;
    colorOverride: string;
    sourceFilter: ProviderId | "all";
    allowSketchy: boolean;
    strictVerify: boolean;
  }>({
    aspectRatio,
    minResolution,
    toneOverride,
    colorOverride,
    sourceFilter,
    allowSketchy,
    strictVerify,
  });
  filterStateRef.current = {
    aspectRatio,
    minResolution,
    toneOverride,
    colorOverride,
    sourceFilter,
    allowSketchy,
    strictVerify,
  };
  const pendingScrollRestoreRef = useRef<{
    gen: number;
    targetScrollTop: number;
  } | null>(null);
  const pinsRef = useRef<PinnedRecord[]>(pins);
  pinsRef.current = pins;
  const blocklistRef = useRef(blocklist);
  blocklistRef.current = blocklist;
  const cardsRef = useRef<CuratedCardItem[]>([]);
  cardsRef.current = cards;
  const visibleCardsRef = useRef<CuratedCardItem[]>([]);
  const similarKnnRef = useRef<number[] | null>(null);
  similarKnnRef.current = similarCtx?.seedKnnVec ?? null;

  // Monotonic reveal sequence + active verification wave tracker (Gate-Before-Reveal)
  const revealedOrderRef = useRef<Map<string, number>>(new Map());
  const revealedSeqCounterRef = useRef(0);
  const waveUidsRef = useRef<Set<string>>(new Set());
  const hydratingCountRef = useRef(0);

  // Pre-download auto-filtered entity keys & learned taste affinities for queue ordering
  const autoFilteredEntitiesRef = useRef<Set<string>>(new Set());
  const entityAffinityRef = useRef<Map<string, number>>(new Map());
  const profileAffinityRef = useRef<Partial<Record<MediaProfile, number>>>({});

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

  // Strict 5-entry LRU for verified full-res Blobs + bounded 64-entry LRU for tiny (~30 KiB) Wallhaven previews
  const blobLruRef = useRef<Map<string, { blob: Blob; objectUrl: string }>>(new Map());
  const previewLruRef = useRef<Map<string, string>>(new Map());
  const seenDhashesRef = useRef<Array<{ uid: string; dhash: string }>>([]);

  // Priority worker queue (concurrency: 3 proxy / 4 total) + Impression tracker
  const pendingQueueRef = useRef<string[]>([]);
  const inFlightSetRef = useRef<Set<string>>(new Set());
  const activeWorkersRef = useRef(0);
  const activeProxyWorkersRef = useRef(0);
  const impressedUidsRef = useRef<Set<string>>(new Set());
  const lightboxClosedUidsRef = useRef<Set<string>>(new Set());
  const lightboxEngagedUidsRef = useRef<Set<string>>(new Set());
  const impressionTimersRef = useRef<Map<string, number>>(new Map());
  const highestViewedIndexRef = useRef(-1);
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

  // Refresh auto-filtered entities & learned entity/profile affinities for pre-audit queue prioritization
  const refreshAutoFilteredEntities = useCallback(async () => {
    try {
      const [records, summary] = await Promise.all([
        loadEntityReputations(),
        getLearningSummary().catch(() => null),
      ]);
      const blocked = new Set<string>();
      const entityAffinity = new Map<string, number>();
      const now = Date.now();

      for (const rec of records) {
        if (computeEntityRisk(rec, now).shouldAutoFilter) {
          blocked.add(rec.entityKey);
        }
        if (rec.userPinnedTrust === "trusted") {
          entityAffinity.set(rec.entityKey, 14);
        } else if (rec.userPinnedTrust === "muted") {
          entityAffinity.set(rec.entityKey, -20);
        } else {
          const pos = rec.tastePosWeight + 0.5 * rec.cleanWeight;
          const neg =
            rec.tasteNegWeight + 1.5 * rec.aiSlopWeight + 0.8 * rec.lowTechWeight;
          if (pos > 0 || neg > 0) {
            entityAffinity.set(
              rec.entityKey,
              ((pos - neg) / (pos + neg + 3)) * 16
            );
          }
        }
      }

      const profCounts: Record<MediaProfile, number> = {
        photo: 0,
        anime: 0,
        art: 0,
        digital: 0,
      };
      for (const pin of pinsRef.current) {
        if (pin.mediaProfile) {
          profCounts[pin.mediaProfile] += 1;
        }
      }
      if (summary?.profiles) {
        for (const prof of ["photo", "anime", "art", "digital"] as const) {
          const pInfo = summary.profiles[prof];
          if (pInfo) {
            profCounts[prof] += Math.min(8, pInfo.tasteEffectiveN * 0.5);
          }
        }
      }
      const maxProf = Math.max(
        0,
        profCounts.photo,
        profCounts.anime,
        profCounts.art,
        profCounts.digital
      );
      const profAffinity: Partial<Record<MediaProfile, number>> = {};
      if (maxProf > 0) {
        for (const prof of ["photo", "anime", "art", "digital"] as const) {
          profAffinity[prof] = (profCounts[prof] / maxProf) * 8;
        }
      }

      autoFilteredEntitiesRef.current = blocked;
      entityAffinityRef.current = entityAffinity;
      profileAffinityRef.current = profAffinity;
    } catch {
      // ignore
    }
  }, []);

  const isCandidatePreBlocked = useCallback((c: DiscoveryCandidate): boolean => {
    if (isEntryBlocked(blocklistRef.current, { uid: c.uid, dhash: c.thumbDhash })) {
      return true;
    }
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

  const putPreviewInLru = useCallback((uid: string, previewBlob: Blob): string => {
    const map = previewLruRef.current;
    const existing = map.get(uid);
    if (existing) {
      map.delete(uid);
      map.set(uid, existing);
      return existing;
    }
    const previewUrl = URL.createObjectURL(previewBlob);
    if (map.size >= MAX_PREVIEW_LRU) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        const oldUrl = map.get(oldestKey);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        map.delete(oldestKey);
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === oldestKey ? { ...c, previewUrl: undefined } : c
          )
        );
      }
    }
    map.set(uid, previewUrl);
    return previewUrl;
  }, []);

  const clearBlobLru = useCallback(() => {
    for (const entry of blobLruRef.current.values()) {
      URL.revokeObjectURL(entry.objectUrl);
    }
    blobLruRef.current.clear();
    for (const url of previewLruRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    previewLruRef.current.clear();
  }, []);

  const updateCardByUid = useCallback(
    (uid: string, updater: (card: CuratedCardItem) => CuratedCardItem) => {
      cardsRef.current = cardsRef.current.map((c) =>
        c.candidate.uid === uid ? updater(c) : c
      );
      setCards((prev) =>
        prev.map((c) => (c.candidate.uid === uid ? updater(c) : c))
      );
      if (deepLinkItemRef.current?.candidate.uid === uid) {
        const nextDeep = updater(deepLinkItemRef.current);
        deepLinkItemRef.current = nextDeep;
        setDeepLinkItem(nextDeep);
      }
    },
    []
  );

  const persistCollectionSnapshot = useCallback(
    (opts?: {
      key?: string;
      cards?: CuratedCardItem[];
      page?: number;
      hasMore?: boolean;
      resolvedProfile?: MediaProfile;
      scrollTop?: number;
    }) => {
      const sourceCards = opts?.cards ?? cardsRef.current;
      if (sourceCards.length === 0) return;

      const key =
        opts?.key ??
        (viewModeRef.current === "collection"
          ? buildViewSnapshotKey({
              collectionId: activeCollectionIdRef.current,
              aspectRatio: filterStateRef.current.aspectRatio,
              minResolution: filterStateRef.current.minResolution,
              toneOverride: filterStateRef.current.toneOverride,
              colorOverride: filterStateRef.current.colorOverride,
              sourceFilter: filterStateRef.current.sourceFilter,
              allowSketchy: filterStateRef.current.allowSketchy,
              strictVerify: filterStateRef.current.strictVerify,
            })
          : null);
      if (!key) return;

      // Strip ephemeral blob: URLs (managed by LRU) and revert mid-flight verifying cards to pending
      const sanitizedCards: CuratedCardItem[] = sourceCards.map((card) => {
        const nextStatus = card.status === "verifying" ? "pending" : card.status;
        if (
          nextStatus === card.status &&
          card.objectUrl === undefined &&
          card.previewUrl === undefined
        ) {
          return card;
        }
        const rest = { ...card, status: nextStatus };
        delete rest.objectUrl;
        delete rest.previewUrl;
        return rest;
      });

      const pendingRestore = pendingScrollRestoreRef.current;
      const rawScrollTop =
        opts?.scrollTop !== undefined
          ? opts.scrollTop
          : pendingRestore && pendingRestore.gen === searchGenRef.current
            ? pendingRestore.targetScrollTop
            : scrollContainerRef.current?.scrollTop ?? 0;

      const pruned = pruneSnapshotWithBlocklist(
        {
          cards: sanitizedCards,
          revealedOrder: Array.from(revealedOrderRef.current.entries()),
          revealedSeqCounter: revealedSeqCounterRef.current,
          poolBuffer: [...poolBufferRef.current],
          activeMixSlots: [...activeMixSlotsRef.current],
          mixNetworkPageOffset: mixNetworkPageOffsetRef.current,
          localShufflesSinceFetch: localShufflesSinceFetchRef.current,
          page: opts?.page ?? pageRef.current,
          hasMore: opts?.hasMore ?? hasMoreRef.current,
          resolvedProfile: opts?.resolvedProfile ?? resolvedProfileRef.current,
          scrollTop:
            Number.isFinite(rawScrollTop) && rawScrollTop > 0 ? rawScrollTop : 0,
          savedAt: Date.now(),
        },
        blocklistRef.current
      );

      if (pruned.cards.length === 0) {
        deleteViewSnapshot(key);
        return;
      }

      setViewSnapshot(key, pruned);
    },
    []
  );

  const saveCurrentViewSnapshotIfReady = useCallback(() => {
    if (
      viewModeRef.current !== "collection" ||
      loadingRef.current ||
      hydratingCountRef.current > 0 ||
      cardsRef.current.length === 0
    ) {
      return;
    }
    persistCollectionSnapshot();
  }, [persistCollectionSnapshot]);

  useEffect(() => {
    void refreshAutoFilteredEntities();
    return () => {
      verifyAbortRef.current?.abort();
      deepLinkAbortRef.current?.abort();
      clearBlobLru();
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

  // Score an unverified queued candidate using preScore + learned profile/tag/entity affinity (+ kNN in Similar mode)
  const scoreQueuedCandidate = useCallback(
    (cand: DiscoveryCandidate, originalIndex: number): number => {
      const base = Number.isFinite(cand.preScore) ? cand.preScore : 50;

      let entityDelta = 0;
      const entityMap = entityAffinityRef.current;
      if (entityMap.size > 0) {
        for (const k of extractEntityKeysFromCandidate(cand)) {
          entityDelta += entityMap.get(k.entityKey) ?? 0;
        }
        entityDelta = Math.max(-24, Math.min(24, entityDelta));
      }

      const detectedProf = cand.provenance?.detectedProfile;
      const profileBonus = detectedProf
        ? (profileAffinityRef.current[detectedProf] ?? 0)
        : 0;

      // Gentle position decay preserves freshness & For You mix balance on ties
      let score = base + entityDelta + profileBonus - originalIndex * 0.25;

      const seedVec = similarKnnRef.current;
      if (seedVec) {
        const snap = buildFallbackSnapshot(cand);
        const vec = buildKnnPrototypeVector(snap);
        const sim = computeRbfSimilarity(seedVec, vec);
        score = 0.6 * (sim * 100) + 0.4 * score;
      }

      return score;
    },
    []
  );

  // Re-order queued unverified candidates in pendingQueueRef so the strongest candidates are audited & revealed sooner
  const prioritizePendingQueue = useCallback(() => {
    const q = pendingQueueRef.current;
    if (q.length < 2) return;

    const indexByUid = new Map<string, { cand: DiscoveryCandidate; idx: number }>();
    for (let i = 0; i < cardsRef.current.length; i++) {
      const c = cardsRef.current[i];
      indexByUid.set(c.candidate.uid, { cand: c.candidate, idx: i });
    }

    const scoreMap = new Map<string, number>();
    for (const uid of q) {
      const entry = indexByUid.get(uid);
      scoreMap.set(
        uid,
        entry ? scoreQueuedCandidate(entry.cand, entry.idx) : -Infinity
      );
    }

    q.sort((a, b) => (scoreMap.get(b) ?? -Infinity) - (scoreMap.get(a) ?? -Infinity));
  }, [scoreQueuedCandidate]);

  // Queue-only taste prioritization (NEVER reorders already-visible DOM cards — zero layout jumps!)
  const scheduleBelowFoldRerank = useCallback(() => {
    if (rerankTimerRef.current !== null) return;
    rerankTimerRef.current = window.setTimeout(() => {
      rerankTimerRef.current = null;
      prioritizePendingQueue();
    }, 180);
  }, [prioritizePendingQueue]);

  // Apply a verified/cached QualityReport cleanly (handles blocklist dHash, dupes, learning)
  const applyQualityReportToCard = useCallback(
    async (
      uid: string,
      cand: DiscoveryCandidate,
      report: QualityReport,
      gen: number,
      vp: typeof verifyParamsRef.current,
      blob?: Blob,
      previewBlob?: Blob
    ) => {
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted || searchGenRef.current !== gen) return;

      // 1. Constraint check (resolution + aspect/orientation + tone + report verdict)
      const minDims = getCandidateMinDims(cand, vp.minResolution, vp.aspectRatio);
      const ratioBounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];
      const constraint = checkCachedReportAgainstConstraints(report, {
        minWidth: minDims.minWidth,
        minHeight: minDims.minHeight,
        minRatio: ratioBounds.minRatio,
        maxRatio: ratioBounds.maxRatio,
        tone: vp.tone,
      });

      // 2. Persistent blocklist check by perceptual dHash
      if (isEntryBlocked(blocklistRef.current, { uid: cand.uid, dhash: report.dhash })) {
        updateCardByUid(uid, (c) => ({
          ...c,
          status: "rejected",
          report,
          rejectReason: "Matches a previously hidden wallpaper",
        }));
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot();
        }
        return;
      }

      // 3. Session perceptual duplicate check (Hamming <= 8)
      if (report.dhash && report.dhash !== "0000000000000000") {
        const dup = seenDhashesRef.current.find(
          (e) => e.uid !== uid && hammingDistance(e.dhash, report.dhash) <= 8
        );
        if (dup) {
          updateCardByUid(uid, (c) => ({
            ...c,
            status: "rejected",
            report,
            rejectReason: "Near-duplicate of another result",
          }));
          if (viewModeRef.current === "collection" && !loadingRef.current) {
            persistCollectionSnapshot();
          }
          return;
        }
      }

      // 4. Self-learning entity reputation + personal taste evaluation
      const learningAdj = await evaluateCandidateWithLearning(cand, report);
      if (signal.aborted || searchGenRef.current !== gen) return;

      if (!constraint.ok || learningAdj.entityAutoReject) {
        updateCardByUid(uid, (c) => ({
          ...c,
          status: "rejected",
          report,
          learningAdj,
          rejectReason: learningAdj.entityAutoReject
            ? learningAdj.entityCautionNote ||
              "Blocked by learned uploader reputation"
            : constraint.reason || "Did not pass quality verification",
        }));
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot();
        }
        return;
      }

      if (report.dhash && report.dhash !== "0000000000000000") {
        seenDhashesRef.current.push({ uid, dhash: report.dhash });
      }

      const objectUrl = blob ? putBlobInLru(uid, blob) : undefined;
      const previewUrl = previewBlob ? putPreviewInLru(uid, previewBlob) : undefined;
      const nextStatus =
        report.verdict === "caution" || Boolean(learningAdj.entityCautionNote)
          ? "caution"
          : "verified";

      // Assign strictly monotonic reveal order so newly verified cards always append smoothly at the end
      if (!revealedOrderRef.current.has(uid)) {
        revealedOrderRef.current.set(uid, ++revealedSeqCounterRef.current);
      }

      updateCardByUid(uid, (c) => ({
        ...c,
        status: nextStatus,
        report,
        learningAdj,
        ...(objectUrl ? { objectUrl } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        rejectReason: undefined,
      }));
      if (viewModeRef.current === "collection" && !loadingRef.current) {
        persistCollectionSnapshot();
      }
      scheduleBelowFoldRerank();
    },
    [
      persistCollectionSnapshot,
      putBlobInLru,
      putPreviewInLru,
      scheduleBelowFoldRerank,
      updateCardByUid,
    ]
  );

  // Verify a single wallpaper: checks L1b IndexedDB audit_cache first (0 bytes!), else Web Worker 1:1 audit
  const verifyUid = useCallback(
    async (uid: string) => {
      const vp = verifyParamsRef.current;
      const gen = vp.gen;
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted || searchGenRef.current !== gen) return;

      const card =
        cardsRef.current.find((c) => c.candidate.uid === uid) ??
        (deepLinkItemRef.current?.candidate.uid === uid
          ? deepLinkItemRef.current
          : undefined);
      if (!card || card.status !== "pending") return;

      const cand = card.candidate;
      updateCardByUid(uid, (c) => ({
        ...c,
        status: "verifying",
        rejectReason: undefined,
      }));

      try {
        // L1b IndexedDB audit_cache fast-path (skips full-res download; ignores context-dependent tone/resolution rejections)
        const cachedReport = await loadCachedAuditReport(cand.uid).catch(() => null);
        if (signal.aborted || searchGenRef.current !== gen) return;
        if (cachedReport && !isContextDependentRejection(cachedReport)) {
          await applyQualityReportToCard(uid, cand, cachedReport, gen, vp);
          return;
        }

        const minDims = getCandidateMinDims(cand, vp.minResolution, vp.aspectRatio);
        const ratioBounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];

        // Pre-download dimension & aspect guard: never stream full-res bytes just to reject
        // dimensions already known from provider metadata.
        if (cand.width && cand.height && cand.width > 0 && cand.height > 0) {
          const candRatio = cand.width / cand.height;
          if (
            cand.width < minDims.minWidth ||
            cand.height < minDims.minHeight ||
            candRatio < ratioBounds.minRatio ||
            candRatio > ratioBounds.maxRatio
          ) {
            const reason =
              cand.width < minDims.minWidth || cand.height < minDims.minHeight
                ? `Resolution ${cand.width}×${cand.height} below selected target`
                : `Orientation/aspect ${cand.width}×${cand.height} does not match selected screen`;
            updateCardByUid(uid, (c) => ({
              ...c,
              status: "rejected",
              rejectReason: reason,
            }));
            if (viewModeRef.current === "collection" && !loadingRef.current) {
              persistCollectionSnapshot();
            }
            return;
          }
        }

        const blob = await fetchCandidateBlob(cand.url, signal);
        if (signal.aborted || searchGenRef.current !== gen) return;

        const targetProf: MediaProfile =
          vp.mediaProfile !== "auto"
            ? vp.mediaProfile
            : cand.provenance?.detectedProfile ?? resolvedProfileRef.current;
        const learnedThresholds = await getLearnedThresholdsForProfile(targetProf);

        // Generate a crisp ~30 KiB true-aspect Retina preview for Wallhaven cards (whose
        // upstream `/orig/` thumbs are 169x300 on portrait & 300x128 on ultrawide).
        const wantPreview =
          cand.provider === "wallhaven" &&
          (vp.aspectRatio === "9:19.5" || vp.aspectRatio === "21:9");

        const { report, previewBlob } = await auditBlobWithPreviewInWorker(blob, {
          tone: vp.tone,
          strict: vp.strict,
          mediaProfile: vp.mediaProfile,
          query: vp.query,
          provenance: cand.provenance,
          minWidth: minDims.minWidth,
          minHeight: minDims.minHeight,
          minRatio: ratioBounds.minRatio,
          maxRatio: ratioBounds.maxRatio,
          previewMaxDim: wantPreview ? WALLHAVEN_PREVIEW_MAX_DIM : undefined,
          learnedThresholds,
        });

        if (signal.aborted || searchGenRef.current !== gen) return;

        // Opt-in Phase 5A: On-Device WebGPU/WASM AI Vision for stripped-JPEG detection
        const mlPrefs = loadMlPrefs();
        if (mlPrefs.aiVisionEnabled && !report.rejected) {
          try {
            const mlAi = await classifyBlobWithMl(blob, {
              modelMode: mlPrefs.modelMode,
            });
            if (signal.aborted || searchGenRef.current !== gen) return;
            report.mlAi = mlAi;
            const mlVerdict = evaluateMlAiVerdict(mlAi, {
              hasVerifiedCameraExif: Boolean(
                report.forensics?.camera || cand.provenance?.camera
              ),
              isPreAiEra: Boolean(
                report.forensics?.isPreAiExif || cand.provenance?.isPreAiEra
              ),
            });
            if (mlVerdict.autoReject) {
              report.rejected = true;
              report.verdict = "rejected";
              report.rejectedByGate = "ml_ai";
              report.rejectReason =
                mlVerdict.note || "ML Vision detected likely AI generation";
            } else if (mlVerdict.caution && report.verdict !== "rejected") {
              report.verdict = "caution";
              if (mlVerdict.note) {
                report.hygieneNotes = [...(report.hygieneNotes || []), mlVerdict.note];
              }
            }
          } catch {
            // Non-fatal: keep heuristic/forensic verdict if ML worker fails
          }
        }

        // Persist JSON QualityReport ONLY (never Blobs, and never context-dependent tone/resolution rejections!)
        if (!isContextDependentRejection(report)) {
          void saveCachedAuditReport(cand.uid, report);
        }

        await applyQualityReportToCard(uid, cand, report, gen, vp, blob, previewBlob);
      } catch (err) {
        if (signal.aborted || searchGenRef.current !== gen) return;
        const msg = err instanceof Error ? err.message : "Could not verify image";
        updateCardByUid(uid, (c) => ({
          ...c,
          status: "error",
          rejectReason: msg,
        }));
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot();
        }
      }
    },
    [applyQualityReportToCard, persistCollectionSnapshot, updateCardByUid]
  );

  // Priority worker queue: max 3 proxy / max 4 total concurrency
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
        const card =
          cardsRef.current.find((c) => c.candidate.uid === uid) ??
          (deepLinkItemRef.current?.candidate.uid === uid
            ? deepLinkItemRef.current
            : undefined);
        if (
          !card ||
          card.status !== "pending" ||
          isEntryBlocked(blocklistRef.current, { uid, dhash: card.report?.dhash })
        ) {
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
      if (verifyParamsRef.current.strict && !waveUidsRef.current.has(uid)) {
        waveUidsRef.current.add(uid);
        setWaveVersion((v) => v + 1);
      }
      pumpQueue();
    },
    [pumpQueue]
  );

  // Pull the next batch of unqueued pending candidates from cardsRef:
  // - Non-CORS candidates (Wallhaven, Konachan, Cleveland) reveal immediately via server curation (0 `/api/proxy` bytes!)
  // - Direct-CORS candidates (Wikimedia, NASA, Unsplash, Pexels) queue for full 1:1 Web Worker verification (0 Vercel bytes!)
  const queueNextPendingBatch = useCallback(
    (batchSize: number): number => {
      const vp = verifyParamsRef.current;
      if (!vp.strict) return 0;
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted) return 0;

      const queuedSet = new Set(pendingQueueRef.current);
      const metadataUnqueued: Array<{ idx: number; uid: string; cand: DiscoveryCandidate }> = [];

      for (let i = 0; i < cardsRef.current.length; i++) {
        const c = cardsRef.current[i];
        if (c.status !== "pending" || c.curatedByMetadata) continue;
        const uid = c.candidate.uid;
        if (queuedSet.has(uid) || inFlightSetRef.current.has(uid)) continue;
        if (isEntryBlocked(blocklistRef.current, { uid, dhash: c.report?.dhash })) {
          continue;
        }
        metadataUnqueued.push({ idx: i, uid, cand: c.candidate });
      }

      if (metadataUnqueued.length === 0) return 0;

      const metaRevealCap = Math.max(batchSize, SCROLL_METADATA_REVEAL);
      const updatesByUid = new Map<string, Partial<CuratedCardItem>>();
      let revealedMetaCount = 0;

      for (const item of metadataUnqueued) {
        if (revealedMetaCount >= metaRevealCap) break;
        const check = checkMetadataPreScreen(item.cand, vp);
        if (!check.ok) {
          updatesByUid.set(item.uid, {
            status: "rejected",
            rejectReason: check.reason || "Did not match selected screen",
          });
          continue;
        }
        if (!revealedOrderRef.current.has(item.uid)) {
          revealedOrderRef.current.set(item.uid, ++revealedSeqCounterRef.current);
        }
        updatesByUid.set(item.uid, {
          curatedByMetadata: true,
          rejectReason: undefined,
        });
        revealedMetaCount++;
      }

      if (updatesByUid.size > 0) {
        const applyMap = (list: CuratedCardItem[]) =>
          list.map((c) => {
            const patch = updatesByUid.get(c.candidate.uid);
            return patch ? { ...c, ...patch } : c;
          });
        cardsRef.current = applyMap(cardsRef.current);
        setCards(applyMap);
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot();
        }
      }

      setWaveVersion((v) => v + 1);
      return revealedMetaCount;
    },
    [
      persistCollectionSnapshot,
      prioritizePendingQueue,
      pumpQueue,
      scoreQueuedCandidate,
    ]
  );

  // Batch hydrate freshly loaded candidates against L1b IndexedDB audit_cache (0 bytes!):
  // - L1b cache hits reveal immediately with full verified QualityReports.
  // - On initial load (`!isAppend`) when both non-CORS metadata candidates and direct-CORS
  //   candidates coexist, give the first 6 direct-CORS candidates a brief (<=950ms, early-exit at >=4)
  //   parallel CDN head-start so the Hero + first rows reveal together in true server-interleaved
  //   multi-provider order (0 Wallhaven front-loading, 0 Vercel `/api/proxy` burn, 0 layout jump).
  // - Remaining direct-CORS candidates continue verifying quietly in the background and append monotonically.
  const hydrateAndQueueBatch = useCallback(
    async (
      candidates: DiscoveryCandidate[],
      gen: number,
      vp: typeof verifyParamsRef.current,
      isAppend = false
    ) => {
      if (!vp.strict || candidates.length === 0) return;

      hydratingCountRef.current += 1;
      setIsHydratingBatch(true);

      try {
        // Bound L1b IndexedDB audit_cache lookups so a cold/locked browser DB never stalls initial card reveal
        const L1B_LOOKUP_TIMEOUT_MS = 400;
        const lookupPromise = Promise.all(
          candidates.map(async (cand) => ({
            cand,
            cachedReport: await loadCachedAuditReport(cand.uid).catch(() => null),
          }))
        );
        const lookupResults = await new Promise<
          Array<{ cand: DiscoveryCandidate; cachedReport: QualityReport | null }>
        >((resolve) => {
          let settled = false;
          const finish = (
            val: Array<{ cand: DiscoveryCandidate; cachedReport: QualityReport | null }>
          ) => {
            if (settled) return;
            settled = true;
            globalThis.clearTimeout(timer);
            resolve(val);
          };
          const timer = globalThis.setTimeout(() => {
            finish(candidates.map((cand) => ({ cand, cachedReport: null })));
          }, L1B_LOOKUP_TIMEOUT_MS);
          void lookupPromise.then(finish, () =>
            finish(candidates.map((cand) => ({ cand, cachedReport: null })))
          );
        });

        const signal = verifyAbortRef.current?.signal;
        if (!signal || signal.aborted || searchGenRef.current !== gen) return;

        // Evaluate learning adjustments for all L1b cache hits in parallel (fault-tolerant per item)
        const evaluatedHits = await Promise.all(
          lookupResults.map(async ({ cand, cachedReport }) => {
            if (!cachedReport || isContextDependentRejection(cachedReport)) {
              return { cand, cachedReport: null, learningAdj: null };
            }
            const learningAdj = await evaluateCandidateWithLearning(
              cand,
              cachedReport
            ).catch(() => null);
            if (!learningAdj) {
              return { cand, cachedReport: null, learningAdj: null };
            }
            return { cand, cachedReport, learningAdj };
          })
        );

        if (signal.aborted || searchGenRef.current !== gen) return;

        const metadataRevealTarget = isAppend
          ? SCROLL_METADATA_REVEAL
          : INITIAL_METADATA_REVEAL;

        const preRejectedByUid = new Map<string, Partial<CuratedCardItem>>();
        const l1bEntriesByIdx = new Map<
          number,
          {
            cand: DiscoveryCandidate;
            cachedReport: QualityReport;
            learningAdj: LearningRankingAdjustment;
          }
        >();
        const metadataCandidatesByIdx = new Map<number, DiscoveryCandidate>();
        const uncachedDirect: Array<{
          idx: number;
          uid: string;
          cand: DiscoveryCandidate;
          score: number;
        }> = [];

        // Pass 1: Partition candidates while preserving exact original server-interleaved indices.
        // All server-vetted providers (ESA, NASA, Wikimedia, Blender Artists, Pexels, Unsplash,
        // Pixabay, Flickr, Wallhaven, Konachan, Cleveland) reveal together in exact server
        // round-robin order so no single provider front-loads Screen 1, while direct-CORS hosts
        // auto-verify at 1:1 on Lightbox open (0 Vercel `/api/proxy` burn, 0 background stalls).
        for (let idx = 0; idx < evaluatedHits.length; idx++) {
          const { cand, cachedReport, learningAdj } = evaluatedHits[idx];
          const uid = cand.uid;

          if (cachedReport && learningAdj) {
            l1bEntriesByIdx.set(idx, { cand, cachedReport, learningAdj });
            continue;
          }

          const preCheck = checkMetadataPreScreen(cand, vp);
          if (!preCheck.ok) {
            preRejectedByUid.set(uid, {
              status: "rejected",
              rejectReason: preCheck.reason || "Did not match selected screen",
            });
            continue;
          }

          if (metadataCandidatesByIdx.size < metadataRevealTarget) {
            metadataCandidatesByIdx.set(idx, cand);
          }
        }

        // Pass 2: On initial load with mixed non-CORS + direct-CORS candidates, launch the first 6
        // direct-CORS candidates in parallel and wait up to 950ms (early-exit at >=4 verified) so
        // the initial reveal preserves true server-interleaved multi-provider order.
        type HeadStartOutcome =
          | {
              kind: "evaluated";
              cand: DiscoveryCandidate;
              report: QualityReport;
              learningAdj: LearningRankingAdjustment;
              blob: Blob;
              previewBlob?: Blob;
            }
          | { kind: "error"; reason: string };

        const headStartOutcomeByIdx = new Map<number, HeadStartOutcome>();
        const shouldRunHeadStart =
          !isAppend &&
          vp.strict &&
          metadataCandidatesByIdx.size > 0 &&
          uncachedDirect.length > 0;

        const headStartBatch = shouldRunHeadStart
          ? uncachedDirect.slice(0, HEAD_START_DIRECT_COUNT)
          : [];
        const headStartUidSet = new Set(headStartBatch.map((item) => item.uid));

        if (headStartBatch.length > 0) {
          let headStartCommitted = false;
          let headStartPassedCount = 0;
          let headStartSettledCount = 0;
          const barrierCheck: { fn: (() => void) | null } = { fn: null };

          for (const item of headStartBatch) {
            const { idx, uid, cand } = item;
            inFlightSetRef.current.add(uid);
            waveUidsRef.current.add(uid);
            activeWorkersRef.current += 1;

            void (async () => {
              try {
                const blob = await fetchCandidateBlob(cand.url, signal);
                if (signal.aborted || searchGenRef.current !== gen) return;

                const minDims = getCandidateMinDims(
                  cand,
                  vp.minResolution,
                  vp.aspectRatio
                );
                const ratioBounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];
                const targetProf: MediaProfile =
                  vp.mediaProfile !== "auto"
                    ? vp.mediaProfile
                    : cand.provenance?.detectedProfile ?? resolvedProfileRef.current;
                const learnedThresholds =
                  await getLearnedThresholdsForProfile(targetProf);
                if (signal.aborted || searchGenRef.current !== gen) return;

                const { report, previewBlob } = await auditBlobWithPreviewInWorker(
                  blob,
                  {
                    tone: vp.tone,
                    strict: vp.strict,
                    mediaProfile: vp.mediaProfile,
                    query: vp.query,
                    provenance: cand.provenance,
                    minWidth: minDims.minWidth,
                    minHeight: minDims.minHeight,
                    minRatio: ratioBounds.minRatio,
                    maxRatio: ratioBounds.maxRatio,
                    learnedThresholds,
                  }
                );
                if (signal.aborted || searchGenRef.current !== gen) return;

                const mlPrefs = loadMlPrefs();
                if (mlPrefs.aiVisionEnabled && !report.rejected) {
                  try {
                    const mlAi = await classifyBlobWithMl(blob, {
                      modelMode: mlPrefs.modelMode,
                    });
                    if (signal.aborted || searchGenRef.current !== gen) return;
                    report.mlAi = mlAi;
                    const mlVerdict = evaluateMlAiVerdict(mlAi, {
                      hasVerifiedCameraExif: Boolean(
                        report.forensics?.camera || cand.provenance?.camera
                      ),
                      isPreAiEra: Boolean(
                        report.forensics?.isPreAiExif ||
                          cand.provenance?.isPreAiEra
                      ),
                    });
                    if (mlVerdict.autoReject) {
                      report.rejected = true;
                      report.verdict = "rejected";
                      report.rejectedByGate = "ml_ai";
                      report.rejectReason =
                        mlVerdict.note || "ML Vision detected likely AI generation";
                    } else if (mlVerdict.caution && report.verdict !== "rejected") {
                      report.verdict = "caution";
                      if (mlVerdict.note) {
                        report.hygieneNotes = [
                          ...(report.hygieneNotes || []),
                          mlVerdict.note,
                        ];
                      }
                    }
                  } catch {
                    // Non-fatal: keep heuristic/forensic verdict if ML worker fails
                  }
                }

                if (!isContextDependentRejection(report)) {
                  void saveCachedAuditReport(cand.uid, report);
                }

                if (headStartCommitted) {
                  await applyQualityReportToCard(
                    uid,
                    cand,
                    report,
                    gen,
                    vp,
                    blob,
                    previewBlob
                  );
                  return;
                }

                const learningAdj = await evaluateCandidateWithLearning(
                  cand,
                  report
                );
                if (signal.aborted || searchGenRef.current !== gen) return;

                if (headStartCommitted) {
                  await applyQualityReportToCard(
                    uid,
                    cand,
                    report,
                    gen,
                    vp,
                    blob,
                    previewBlob
                  );
                  return;
                }

                headStartOutcomeByIdx.set(idx, {
                  kind: "evaluated",
                  cand,
                  report,
                  learningAdj,
                  blob,
                  previewBlob,
                });

                const constraint = checkCachedReportAgainstConstraints(report, {
                  minWidth: minDims.minWidth,
                  minHeight: minDims.minHeight,
                  minRatio: ratioBounds.minRatio,
                  maxRatio: ratioBounds.maxRatio,
                  tone: vp.tone,
                });
                const isBlockedNow = isEntryBlocked(blocklistRef.current, {
                  uid: cand.uid,
                  dhash: report.dhash,
                });
                if (constraint.ok && !learningAdj.entityAutoReject && !isBlockedNow) {
                  headStartPassedCount += 1;
                }
              } catch (err) {
                if (signal.aborted || searchGenRef.current !== gen) return;
                const msg =
                  err instanceof Error ? err.message : "Could not verify image";
                if (headStartCommitted) {
                  updateCardByUid(uid, (c) => ({
                    ...c,
                    status: "error",
                    rejectReason: msg,
                  }));
                  if (viewModeRef.current === "collection" && !loadingRef.current) {
                    persistCollectionSnapshot();
                  }
                } else {
                  headStartOutcomeByIdx.set(idx, { kind: "error", reason: msg });
                }
              } finally {
                headStartSettledCount += 1;
                barrierCheck.fn?.();
                if (searchGenRef.current === gen) {
                  inFlightSetRef.current.delete(uid);
                  activeWorkersRef.current = Math.max(
                    0,
                    activeWorkersRef.current - 1
                  );
                  if (headStartCommitted) {
                    pumpQueue();
                  }
                }
              }
            })();
          }

          // Bounded head-start race (max 950ms, early exit at >=4 passed or all settled, abort-safe)
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              window.clearTimeout(timerId);
              signal.removeEventListener("abort", onAbort);
              resolve();
            };
            const onAbort = () => finish();
            const timerId = window.setTimeout(finish, HEAD_START_TIMEOUT_MS);
            signal.addEventListener("abort", onAbort, { once: true });
            const check = () => {
              if (
                headStartPassedCount >= HEAD_START_EARLY_PASS_TARGET ||
                headStartSettledCount >= headStartBatch.length
              ) {
                finish();
              }
            };
            barrierCheck.fn = check;
            check();
          });

          headStartCommitted = true;
          barrierCheck.fn = null;

          if (signal.aborted || searchGenRef.current !== gen) return;
        }

        // Pass 3: Single deterministic sequential commit in exact server-interleaved candidate order
        const updatesByUid = new Map<string, Partial<CuratedCardItem>>(
          preRejectedByUid
        );
        let l1bPassedCount = 0;
        let headStartBlobsStored = 0;

        for (let idx = 0; idx < evaluatedHits.length; idx++) {
          const { cand } = evaluatedHits[idx];
          const uid = cand.uid;

          const l1b = l1bEntriesByIdx.get(idx);
          if (l1b) {
            const { cachedReport, learningAdj } = l1b;
            waveUidsRef.current.add(uid);

            if (
              isEntryBlocked(blocklistRef.current, {
                uid,
                dhash: cachedReport.dhash,
              })
            ) {
              updatesByUid.set(uid, {
                status: "rejected",
                report: cachedReport,
                rejectReason: "Matches a previously hidden wallpaper",
              });
              continue;
            }

            if (
              cachedReport.dhash &&
              cachedReport.dhash !== "0000000000000000"
            ) {
              const dup = seenDhashesRef.current.find(
                (e) =>
                  e.uid !== uid && hammingDistance(e.dhash, cachedReport.dhash) <= 8
              );
              if (dup) {
                updatesByUid.set(uid, {
                  status: "rejected",
                  report: cachedReport,
                  rejectReason: "Near-duplicate of another result",
                });
                continue;
              }
            }

            const minDims = getCandidateMinDims(
              cand,
              vp.minResolution,
              vp.aspectRatio
            );
            const ratioBounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];
            const constraint = checkCachedReportAgainstConstraints(cachedReport, {
              minWidth: minDims.minWidth,
              minHeight: minDims.minHeight,
              minRatio: ratioBounds.minRatio,
              maxRatio: ratioBounds.maxRatio,
              tone: vp.tone,
            });

            if (!constraint.ok || learningAdj.entityAutoReject) {
              updatesByUid.set(uid, {
                status: "rejected",
                report: cachedReport,
                learningAdj,
                rejectReason: learningAdj.entityAutoReject
                  ? learningAdj.entityCautionNote ||
                    "Blocked by learned uploader reputation"
                  : constraint.reason || "Did not pass quality verification",
              });
              continue;
            }

            if (
              cachedReport.dhash &&
              cachedReport.dhash !== "0000000000000000"
            ) {
              seenDhashesRef.current.push({ uid, dhash: cachedReport.dhash });
            }

            if (!revealedOrderRef.current.has(uid)) {
              revealedOrderRef.current.set(uid, ++revealedSeqCounterRef.current);
            }

            const nextStatus =
              cachedReport.verdict === "caution" ||
              Boolean(learningAdj.entityCautionNote)
                ? "caution"
                : "verified";

            updatesByUid.set(uid, {
              status: nextStatus,
              report: cachedReport,
              learningAdj,
              rejectReason: undefined,
            });
            l1bPassedCount++;
            continue;
          }

          const headStartOutcome = headStartOutcomeByIdx.get(idx);
          if (headStartOutcome) {
            if (headStartOutcome.kind === "error") {
              updatesByUid.set(uid, {
                status: "error",
                rejectReason: headStartOutcome.reason,
              });
              continue;
            }

            const { report, learningAdj, blob, previewBlob } = headStartOutcome;
            if (
              isEntryBlocked(blocklistRef.current, { uid, dhash: report.dhash })
            ) {
              updatesByUid.set(uid, {
                status: "rejected",
                report,
                rejectReason: "Matches a previously hidden wallpaper",
              });
              continue;
            }

            if (report.dhash && report.dhash !== "0000000000000000") {
              const dup = seenDhashesRef.current.find(
                (e) => e.uid !== uid && hammingDistance(e.dhash, report.dhash) <= 8
              );
              if (dup) {
                updatesByUid.set(uid, {
                  status: "rejected",
                  report,
                  rejectReason: "Near-duplicate of another result",
                });
                continue;
              }
            }

            const minDims = getCandidateMinDims(
              cand,
              vp.minResolution,
              vp.aspectRatio
            );
            const ratioBounds = ASPECT_RATIO_BOUNDS[vp.aspectRatio];
            const constraint = checkCachedReportAgainstConstraints(report, {
              minWidth: minDims.minWidth,
              minHeight: minDims.minHeight,
              minRatio: ratioBounds.minRatio,
              maxRatio: ratioBounds.maxRatio,
              tone: vp.tone,
            });

            if (!constraint.ok || learningAdj.entityAutoReject) {
              updatesByUid.set(uid, {
                status: "rejected",
                report,
                learningAdj,
                rejectReason: learningAdj.entityAutoReject
                  ? learningAdj.entityCautionNote ||
                    "Blocked by learned uploader reputation"
                  : constraint.reason || "Did not pass quality verification",
              });
              continue;
            }

            if (report.dhash && report.dhash !== "0000000000000000") {
              seenDhashesRef.current.push({ uid, dhash: report.dhash });
            }

            // Cache top head-start full-res blobs cleanly within the 5-entry LRU cap (zero premature eviction)
            let objectUrl: string | undefined;
            if (headStartBlobsStored < MAX_BLOB_LRU) {
              objectUrl = putBlobInLru(uid, blob);
              headStartBlobsStored++;
            }
            const previewUrl = previewBlob
              ? putPreviewInLru(uid, previewBlob)
              : undefined;

            if (!revealedOrderRef.current.has(uid)) {
              revealedOrderRef.current.set(uid, ++revealedSeqCounterRef.current);
            }

            const nextStatus =
              report.verdict === "caution" ||
              Boolean(learningAdj.entityCautionNote)
                ? "caution"
                : "verified";

            updatesByUid.set(uid, {
              status: nextStatus,
              report,
              learningAdj,
              ...(objectUrl ? { objectUrl } : {}),
              ...(previewUrl ? { previewUrl } : {}),
              rejectReason: undefined,
            });
            continue;
          }

          if (headStartUidSet.has(uid)) {
            // Still auditing in background past 950ms; will append monotonically when done
            updatesByUid.set(uid, {
              status: "verifying",
              rejectReason: undefined,
            });
            continue;
          }

          if (metadataCandidatesByIdx.has(idx)) {
            if (!revealedOrderRef.current.has(uid)) {
              revealedOrderRef.current.set(uid, ++revealedSeqCounterRef.current);
            }
            updatesByUid.set(uid, {
              curatedByMetadata: true,
              rejectReason: undefined,
            });
          }
        }

        // Single atomic commit of all L1b-hydrated, head-start verified & metadata-curated cards in exact interleaved order
        if (updatesByUid.size > 0) {
          const applyMap = (list: CuratedCardItem[]) =>
            list.map((c) => {
              const patch = updatesByUid.get(c.candidate.uid);
              return patch ? { ...c, ...patch } : c;
            });
          cardsRef.current = applyMap(cardsRef.current);
          setCards(applyMap);
        }

        const remainingDirect = uncachedDirect.filter(
          (item) => !headStartUidSet.has(item.uid)
        );
        const directBatchTarget = isAppend
          ? SCROLL_VERIFY_BATCH
          : INITIAL_VERIFY_BATCH;
        const neededDirect = Math.max(
          0,
          directBatchTarget - l1bPassedCount - headStartBatch.length
        );

        remainingDirect.sort((a, b) => b.score - a.score);
        const initialSlice = remainingDirect
          .slice(0, neededDirect)
          .map((x) => x.uid);

        for (const uid of initialSlice) {
          if (
            !pendingQueueRef.current.includes(uid) &&
            !inFlightSetRef.current.has(uid)
          ) {
            pendingQueueRef.current.push(uid);
          }
          waveUidsRef.current.add(uid);
        }

        if (initialSlice.length > 0) {
          prioritizePendingQueue();
        }
        setWaveVersion((v) => v + 1);

        if (initialSlice.length > 0) {
          window.setTimeout(() => pumpQueue(), 16);
        }
      } finally {
        if (searchGenRef.current === gen) {
          hydratingCountRef.current = Math.max(0, hydratingCountRef.current - 1);
          if (hydratingCountRef.current === 0) {
            setIsHydratingBatch(false);
            if (
              viewModeRef.current === "collection" &&
              cardsRef.current.length > 0
            ) {
              persistCollectionSnapshot();
            }
          }
        }
      }
    },
    [
      applyQualityReportToCard,
      persistCollectionSnapshot,
      prioritizePendingQueue,
      pumpQueue,
      putBlobInLru,
      putPreviewInLru,
      scoreQueuedCandidate,
      updateCardByUid,
    ]
  );

  // Resume queue automatically when returning to Discover view
  useEffect(() => {
    if (isActive) pumpQueue();
  }, [isActive, pumpQueue]);

  // Keep active collection snapshot pruned whenever the user blocks or unblocks a wallpaper
  useEffect(() => {
    if (
      viewModeRef.current !== "collection" ||
      loadingRef.current ||
      cardsRef.current.length === 0
    ) {
      return;
    }
    persistCollectionSnapshot();
  }, [blocklist, persistCollectionSnapshot]);

  // Re-evaluate scores & auto-filter set when learning model is updated in Your Taste drawer
  useEffect(() => {
    if (learningRevision === 0) return;
    let alive = true;
    const startGen = searchGenRef.current;
    void (async () => {
      await refreshAutoFilteredEntities();
      const updated = await Promise.all(
        cardsRef.current.map(async (c) => {
          if (!c.report) return c;
          const adj = await evaluateCandidateWithLearning(c.candidate, c.report);
          return { ...c, learningAdj: adj };
        })
      );
      if (alive && searchGenRef.current === startGen) {
        cardsRef.current = updated;
        setCards(updated);
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot({ cards: updated });
        }
        scheduleBelowFoldRerank();
      }
    })();
    return () => {
      alive = false;
    };
  }, [
    learningRevision,
    persistCollectionSnapshot,
    refreshAutoFilteredEntities,
    scheduleBelowFoldRerank,
  ]);

  // Impression IntersectionObserver: tracks seen UIDs & >=1s viewport impressions on revealed cards
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const rootEl = scrollContainerRef.current;

    const impressionObs = new IntersectionObserver(
      (entries) => {
        const newlySeen: string[] = [];
        for (const entry of entries) {
          const uid = (entry.target as HTMLElement).dataset.uid;
          if (!uid) continue;
          if (entry.isIntersecting) {
            const idx = visibleCardsRef.current.findIndex(
              (c) => c.candidate.uid === uid
            );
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

    impressionObserverRef.current = impressionObs;

    for (const el of cardNodeMapRef.current.values()) {
      impressionObs.observe(el);
    }

    return () => {
      impressionObs.disconnect();
    };
  }, []);

  const getCardRefCallback = useCallback((uid: string) => {
    const existing = cardRefCallbacksRef.current.get(uid);
    if (existing) return existing;
    const cb = (el: HTMLElement | null) => {
      const prev = cardNodeMapRef.current.get(uid);
      if (prev && prev !== el) {
        impressionObserverRef.current?.unobserve(prev);
        cardNodeMapRef.current.delete(uid);
      }
      if (el) {
        cardNodeMapRef.current.set(uid, el);
        impressionObserverRef.current?.observe(el);
      }
    };
    cardRefCallbacksRef.current.set(uid, cb);
    return cb;
  }, []);

  // Commit clean, coordinated history state & notify parent (never writes user-private data!)
  const commitDiscoveryHistory = useCallback(
    (
      p: {
        mode: "collection" | "search" | "similar";
        tab: InterestTabId;
        collectionId: string;
        searchQuery: string;
        searchProfile?: MediaProfileFilter | null;
        aspect: AspectRatioId;
        minRes: ResolutionTier;
        tone: ToneFilter | null;
        color: string;
        wp?: string | null;
        wf?: string | null;
        similarUid?: string | null;
        overlayKind?: WallroomRouteState["overlayKind"];
      },
      action: "push" | "replace",
      opts?: { forceWhenInactive?: boolean }
    ) => {
      const wpVal = p.wp ?? null;
      const wfVal = wpVal && wpVal.startsWith("wm-") ? p.wf ?? null : null;
      const searchProfileVal: MediaProfileFilter | null =
        p.mode === "search" && p.searchProfile && p.searchProfile !== "auto"
          ? p.searchProfile
          : null;
      const snapshot: CuratorDiscoveryRouteSnapshot = {
        mode: p.mode,
        tab: p.tab,
        collectionId: p.collectionId,
        searchQuery: p.searchQuery,
        searchProfile: searchProfileVal,
        aspect: p.aspect,
        minRes: p.minRes,
        tone: p.tone,
        color: p.color,
        wp: wpVal,
        wf: wfVal,
        similarUid: p.similarUid ?? null,
      };
      onDiscoveryRouteChangeRef.current?.(snapshot);

      if (isApplyingPopStateRef.current) return;
      if (!isActiveRef.current && !opts?.forceWhenInactive) return;

      const curr = getCurrentHistoryRoute();
      const effectiveAction: "push" | "replace" =
        action === "push" && curr?.overlayKind === "mobile-search"
          ? "replace"
          : action;

      commitWallroomHistory(
        {
          appTab: "curate",
          drawer: null,
          mode: p.mode,
          tab: p.tab,
          collectionId: p.collectionId,
          searchQuery: p.searchQuery,
          searchProfile: searchProfileVal,
          aspect: p.aspect,
          minRes: p.minRes,
          tone: p.tone,
          color: p.color,
          wp: wpVal,
          wf: wfVal,
          similarUid: p.similarUid ?? null,
          overlayKind: p.overlayKind ?? null,
        },
        effectiveAction
      );
    },
    []
  );

  const buildCandidateFromPin = useCallback(
    (pin: PinnedRecord): DiscoveryCandidate | null => {
      if (!pin.remoteUrl) return null;
      const provider: ProviderId = VALID_PROVIDER_IDS.has(
        pin.provider as ProviderId
      )
        ? (pin.provider as ProviderId)
        : "wallhaven";
      const safeStem =
        pin.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60) || pin.uid;
      return {
        uid: pin.uid,
        title: pin.name,
        filename: `${safeStem}.jpg`,
        url: pin.remoteUrl,
        thumbUrl: pin.thumbUrl || pin.remoteUrl,
        provider,
        resolutionHint:
          pin.width && pin.height ? `${pin.width} × ${pin.height}` : "Original",
        width: pin.width,
        height: pin.height,
        preScore: pin.totalScore ?? 80,
        license: pin.license,
        licenseUrl: pin.licenseUrl,
        attribution: pin.attribution,
        authorUrl: pin.authorUrl,
        sourceUrl: pin.sourceUrl,
        artistSourceUrl: pin.artistSourceUrl,
        downloadLocation: pin.downloadLocation,
        provenance: pin.mediaProfile
          ? { detectedProfile: pin.mediaProfile }
          : undefined,
      };
    },
    []
  );

  // Resolve any shared `?wp=<uid>[&wf=<filename>]` URL into the Lightbox (0ms if already loaded, else `/api/wallpaper`)
  const resolveAndOpenSharedWallpaper = useCallback(
    async (uid: string, wf: string | null) => {
      deepLinkAbortRef.current?.abort();
      deepLinkAbortRef.current = null;

      // 1. Check loaded gallery cards first (0ms)
      const existingCard = cardsRef.current.find((c) => c.candidate.uid === uid);
      if (existingCard) {
        setDeepLinkLoading(false);
        setLightboxUid(uid);
        if (
          filterStateRef.current.strictVerify &&
          existingCard.status === "pending" &&
          !existingCard.report &&
          isDirectCorsUrl(existingCard.candidate.url)
        ) {
          enqueueUid(uid, true);
        }
        return;
      }

      // 2. Check cached deep-link item (0ms on Back/Forward)
      if (deepLinkItemRef.current?.candidate.uid === uid) {
        setDeepLinkLoading(false);
        setLightboxUid(uid);
        return;
      }

      // 3. Check local Saved pins for instant render while enriching via `/api/wallpaper`
      const matchedPin = pinsRef.current.find(
        (p) => p.uid === uid && Boolean(p.remoteUrl)
      );
      const pinCandidate = matchedPin ? buildCandidateFromPin(matchedPin) : null;
      if (pinCandidate) {
        const pinItem: CuratedCardItem = {
          candidate: pinCandidate,
          status: "pending",
          curatedByMetadata: true,
        };
        deepLinkItemRef.current = pinItem;
        setDeepLinkItem(pinItem);
        setDeepLinkLoading(false);
        setLightboxUid(uid);
      } else {
        setLightboxUid(uid);
        setDeepLinkLoading(true);
      }

      const controller = new AbortController();
      deepLinkAbortRef.current = controller;

      try {
        const params = new URLSearchParams({ uid });
        if (wf && uid.startsWith("wm-")) {
          params.set("wf", wf);
        }
        const res = await fetch(`/api/wallpaper?${params.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as { candidate?: DiscoveryCandidate };
        if (controller.signal.aborted) return;

        if (!data?.candidate) {
          throw new Error("Wallpaper not found");
        }

        const resolvedItem: CuratedCardItem = {
          candidate: data.candidate,
          status: "pending",
          curatedByMetadata: true,
        };
        deepLinkItemRef.current = resolvedItem;
        setDeepLinkItem(resolvedItem);
        setDeepLinkLoading(false);
        setLightboxUid(data.candidate.uid);

        if (
          filterStateRef.current.strictVerify &&
          isDirectCorsUrl(data.candidate.url)
        ) {
          enqueueUid(data.candidate.uid, true);
        }
      } catch {
        if (controller.signal.aborted) return;
        if (pinCandidate) return;

        setDeepLinkLoading(false);
        setLightboxUid(null);
        onNotifyRef.current("Shared wallpaper could not be loaded — showing gallery");

        const curF = filterStateRef.current;
        commitDiscoveryHistory(
          {
            mode: viewModeRef.current,
            tab: activeTabRef.current,
            collectionId: activeCollectionIdRef.current,
            searchQuery: activeSearchQueryRef.current,
            searchProfile:
              viewModeRef.current === "search"
                ? searchProfileOverrideRef.current
                : null,
            aspect: curF.aspectRatio,
            minRes: curF.minResolution,
            tone: curF.toneOverride,
            color: curF.colorOverride,
            wp: null,
            wf: null,
            similarUid: similarCtxRef.current?.seedUid ?? null,
            overlayKind: null,
          },
          "replace"
        );
      } finally {
        if (deepLinkAbortRef.current === controller) {
          deepLinkAbortRef.current = null;
        }
      }
    },
    [buildCandidateFromPin, commitDiscoveryHistory, enqueueUid]
  );

  // Unified discovery feed loader supporting:
  // 1) For You 3-stage local mix (2-3 Edge-cached curated slots)
  // 2) Single curated mood (intent="curated", limit=42)
  // 3) Free-text search (intent="search", mediaProfile=opts.searchProfile ?? "auto", limit=42)
  // 4) Multi-provider More Like This (intent="curated", RBF-kNN rerank)
  const executeFeedLoad = useCallback(
    async (opts: {
      mode: "collection" | "search" | "similar";
      tab: InterestTabId;
      collectionId: string;
      searchQuery: string;
      searchProfile?: MediaProfileFilter;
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
      historyAction?: "push" | "replace" | "none";
    }) => {
      const gen = opts.append ? searchGenRef.current : ++searchGenRef.current;
      const effectiveSearchProfile: MediaProfileFilter =
        opts.mode === "search" ? (opts.searchProfile ?? "auto") : "auto";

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
        revealedOrderRef.current.clear();
        revealedSeqCounterRef.current = 0;
        waveUidsRef.current.clear();
        hydratingCountRef.current = 0;
        sentinelIntersectingRef.current = false;
        poolBufferRef.current = [];
        mixNetworkPageOffsetRef.current = 0;
        localShufflesSinceFetchRef.current = 0;
        autoWavesUsedRef.current = 0;
        prefetchInFlightRef.current = false;
        pendingScrollRestoreRef.current = null;
        sessionIdRef.current = `sess-${Date.now()}-${gen}`;
        clearBlobLru();
        cardsRef.current = [];
        loadingRef.current = true;
        setCards([]);
        setWaveVersion((v) => v + 1);
        setIsHydratingBatch(false);
        setLoading(true);
        setShowSkippedDrawer(false);
        scrollContainerRef.current?.scrollTo({ top: 0 });

        if (opts.historyAction !== "none") {
          commitDiscoveryHistory(
            {
              mode: opts.mode,
              tab: opts.tab,
              collectionId: opts.collectionId,
              searchQuery: opts.searchQuery,
              searchProfile:
                opts.mode === "search" ? effectiveSearchProfile : null,
              aspect: opts.aspect,
              minRes: opts.minRes,
              tone: opts.toneOvr,
              color: opts.colorOvr,
              wp: null,
              wf: null,
              similarUid:
                opts.mode === "similar" ? opts.similar?.seedUid ?? null : null,
              overlayKind: null,
            },
            opts.historyAction ?? "replace"
          );
        }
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
            ? effectiveSearchProfile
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
        let effectivePage = opts.targetPage;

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
                const useLikeSlot =
                  Boolean(slot.likeWallhavenId) &&
                  (opts.source === "all" || opts.source === "wallhaven");
                const payload: DiscoverQueryPayload = useLikeSlot
                  ? {
                      likeWallhavenId: slot.likeWallhavenId,
                      mediaProfile: slot.collection.recipe.profile,
                      aspectRatio: opts.aspect,
                      minResolution: opts.minRes,
                      tone: opts.toneOvr ?? "any",
                      colorHex: opts.colorOvr || undefined,
                      sources: ["wallhaven"],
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
            const rawInterleaved = [
              ...remainingBuffered,
              ...interleaveWeightedSlots(streams),
            ].filter(
              (c, idx, arr) =>
                arr.findIndex((x) => x.uid === c.uid) === idx &&
                !existingUids.has(c.uid) &&
                !isCandidatePreBlocked(c)
            );
            const existingHashes = opts.append
              ? cardsRef.current.map((x) => ({
                  fullDhash: x.report?.dhash ?? x.candidate.thumbDhash,
                  centerDhash: x.candidate.thumbCenterDhash,
                }))
              : [];
            const interleaved = deduplicateCandidatesPerceptually(
              rawInterleaved,
              existingHashes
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
          const isCuratedMoodInitial =
            opts.mode === "collection" &&
            !isYourMix &&
            !opts.append &&
            opts.targetPage === 1;
          const initialPage = isCuratedMoodInitial
            ? getMoodStartPage(collection.id)
            : opts.targetPage;
          effectivePage = initialPage;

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
              page: effectivePage,
              limit: opts.append ? APPEND_FEED_LIMIT : r.limit,
            };
          } else if (opts.mode === "search") {
            payload = {
              query: opts.searchQuery.trim() || undefined,
              mediaProfile: effectiveSearchProfile,
              aspectRatio: opts.aspect,
              minResolution: opts.minRes,
              tone: opts.toneOvr ?? "any",
              colorHex: opts.colorOvr || undefined,
              sources: opts.source !== "all" ? [opts.source] : undefined,
              allowSketchy: opts.sketchy,
              strictAiFilter: true,
              intent: "search",
              page: effectivePage,
              limit: opts.append ? APPEND_FEED_LIMIT : INITIAL_FEED_LIMIT,
            };
          } else {
            const r = collection.recipe;
            payload = {
              query: r.query || undefined,
              mediaProfile: r.profile,
              aspectRatio: opts.aspect,
              minResolution: opts.minRes,
              tone: opts.toneOvr ?? r.tone,
              colorHex: opts.colorOvr || r.colorHex || undefined,
              sources: opts.source !== "all" ? [opts.source] : r.sources,
              allowSketchy: opts.sketchy,
              strictAiFilter: true,
              intent: "curated",
              page: effectivePage,
              limit: opts.append ? APPEND_FEED_LIMIT : INITIAL_FEED_LIMIT,
            };
          }

          const { data } = await fetchDiscoverWithL1a(payload, signal);
          if (searchGenRef.current !== gen) return;

          const excludeSeedUid =
            opts.mode === "similar" && opts.similar ? opts.similar.seedUid : null;

          const filterCandidates = (raw?: DiscoveryCandidate[]) =>
            (raw || []).filter(
              (c) =>
                c.uid !== excludeSeedUid &&
                !existingUids.has(c.uid) &&
                !isCandidatePreBlocked(c)
            );

          let activeData = data;
          let filtered = filterCandidates(data.candidates);

          // Persistent per-mood auto-advance: if >= 65% of returned page is already seen,
          // step once to the next Edge-cached finite page (1..5), falling back cleanly if empty.
          if (
            isCuratedMoodInitial &&
            filtered.length >= 6 &&
            data.hasMore &&
            initialPage < 5
          ) {
            const seenCount = filtered.reduce(
              (acc, c) => acc + (recentlySeenSet.has(c.uid) ? 1 : 0),
              0
            );
            if (seenCount / filtered.length >= 0.65) {
              const nextPage = advanceMoodStartPage(collection.id, 5);
              try {
                const { data: nextData } = await fetchDiscoverWithL1a(
                  { ...payload, page: nextPage },
                  signal
                );
                if (searchGenRef.current !== gen) return;
                const nextFiltered = filterCandidates(nextData.candidates);
                if (nextFiltered.length > 0) {
                  activeData = nextData;
                  filtered = nextFiltered;
                  effectivePage = nextPage;
                } else {
                  setMoodStartPage(collection.id, initialPage);
                }
              } catch (err) {
                if (signal.aborted) throw err;
                setMoodStartPage(collection.id, initialPage);
              }
            }
          } else if (isCuratedMoodInitial && initialPage > 1 && filtered.length === 0) {
            // Saved cursor page came back empty (e.g. active narrow filter): fall back cleanly to page 1.
            try {
              const { data: page1Data } = await fetchDiscoverWithL1a(
                { ...payload, page: 1 },
                signal
              );
              if (searchGenRef.current !== gen) return;
              const page1Filtered = filterCandidates(page1Data.candidates);
              if (page1Filtered.length > 0) {
                activeData = page1Data;
                filtered = page1Filtered;
                effectivePage = 1;
                setMoodStartPage(collection.id, 1);
              }
            } catch (err) {
              if (signal.aborted) throw err;
            }
          }

          nextKeyed = activeData.keyedProvidersAvailable;
          nextHasMore = Boolean(activeData.hasMore);
          nextResolvedProfile = activeData.resolvedMediaProfile;

          mergedCandidates = opts.append
            ? filtered
            : deprioritizeRecentlySeen(filtered, recentlySeenSet);
        }

        if (searchGenRef.current !== gen) return;

        // Deduplicate exact re-uploads & slightly cropped variants against already-loaded cards
        const existingCardHashes = opts.append
          ? cardsRef.current.map((x) => ({
              fullDhash: x.report?.dhash ?? x.candidate.thumbDhash,
              centerDhash: x.candidate.thumbCenterDhash,
            }))
          : [];
        mergedCandidates = deduplicateCandidatesPerceptually(
          mergedCandidates,
          existingCardHashes
        );

        if (nextKeyed) setKeyedAvailable(nextKeyed);
        hasMoreRef.current = nextHasMore;
        pageRef.current = effectivePage;
        setHasMore(nextHasMore);
        setPage(effectivePage);
        if (nextResolvedProfile) {
          resolvedProfileRef.current = nextResolvedProfile;
          setResolvedProfile(nextResolvedProfile);
        }

        const freshItems: CuratedCardItem[] = mergedCandidates.map((candidate) => ({
          candidate,
          status: "pending",
        }));

        if (opts.append) {
          cardsRef.current = [...cardsRef.current, ...freshItems];
          setCards((prev) => [...prev, ...freshItems]);
        } else {
          cardsRef.current = freshItems;
          setCards(freshItems);
        }

        // Persist the loaded / appended collection view immediately when strict hydration won't run
        // (when strict=true, hydrateAndQueueBatch persists once the interleaved initial wave commits)
        if (
          opts.mode === "collection" &&
          cardsRef.current.length > 0 &&
          (!opts.strict || mergedCandidates.length === 0)
        ) {
          const feedSnapshotKey = buildViewSnapshotKey({
            collectionId: opts.collectionId,
            aspectRatio: opts.aspect,
            minResolution: opts.minRes,
            toneOverride: opts.toneOvr,
            colorOverride: opts.colorOvr,
            sourceFilter: opts.source,
            allowSketchy: opts.sketchy,
            strictVerify: opts.strict,
          });
          persistCollectionSnapshot({
            key: feedSnapshotKey,
            cards: cardsRef.current,
            page: effectivePage,
            hasMore: nextHasMore,
            resolvedProfile: nextResolvedProfile ?? resolvedProfileRef.current,
            scrollTop: opts.append ? undefined : 0,
          });
        }

        // Hydrate from L1b audit_cache & reveal all pre-screened candidates BEFORE clearing `loading`
        // so neither collection nor search mode ever flashes `1:1 Live · 0 ready` with empty cards.
        if (opts.strict && mergedCandidates.length > 0) {
          await hydrateAndQueueBatch(mergedCandidates, gen, vp, opts.append).catch(
            () => {}
          );
        }

        // Opt-in Phase 5B: Non-blocking Crowd Technical Consensus enrichment (0 calls when disabled/unconfigured)
        if (isCrowdShieldEnabled() && mergedCandidates.length > 0) {
          const uids = mergedCandidates.map((c) => c.uid);
          const entities = Array.from(
            new Set(
              mergedCandidates.flatMap((c) =>
                extractEntityKeysFromCandidate(c).map((k) => k.entityKey)
              )
            )
          ).slice(0, 30);
          const exifUids = mergedCandidates
            .filter((c) => Boolean(c.provenance?.camera))
            .map((c) => c.uid);

          void fetchCrowdConsensusBatch({ uids, entities, exifUids }).then((signals) => {
            if (searchGenRef.current !== gen || Object.keys(signals).length === 0) return;
            const applyCrowd = (prev: CuratedCardItem[]) =>
              prev.map((card) => {
                const uidSig = signals[`uid:${card.candidate.uid}`];
                const entKeys = extractEntityKeysFromCandidate(card.candidate);
                const entSig = entKeys
                  .map((k) => signals[`entity:${k.entityKey}`])
                  .find((s) => s && (s.crowdAutoFilter || s.crowdAutoCaution));
                const activeSig =
                  uidSig && (uidSig.crowdAutoFilter || uidSig.crowdAutoCaution)
                    ? uidSig
                    : entSig;
                if (!activeSig) return card;

                const nextAdj = {
                  ...(card.learningAdj ?? {
                    calibratedTechScore: card.report?.humanQualityScore ?? card.candidate.preScore,
                    tasteDelta: 0,
                    finalRankScore: card.candidate.preScore,
                    entityRisk: 0,
                    entityAutoReject: false,
                    activeUncertainty: 0,
                  }),
                  crowdSignal: activeSig,
                };
                if (activeSig.crowdAutoFilter && !card.userRestored) {
                  return {
                    ...card,
                    status: "rejected" as const,
                    learningAdj: nextAdj,
                    rejectReason:
                      activeSig.label || "Filtered by community AI consensus",
                  };
                }
                return {
                  ...card,
                  status:
                    card.status === "verified" ? ("caution" as const) : card.status,
                  learningAdj: nextAdj,
                };
              });
            cardsRef.current = applyCrowd(cardsRef.current);
            setCards(applyCrowd);
            if (viewModeRef.current === "collection" && !loadingRef.current) {
              persistCollectionSnapshot();
            }
          });
        }
      } catch (err) {
        if (signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "Could not load wallpapers right now."
        );
      } finally {
        if (searchGenRef.current === gen) {
          loadingRef.current = false;
          setLoading(false);
          setLoadingMore(false);
          setShuffling(false);
          prefetchInFlightRef.current = false;
        }
      }
    },
    [
      clearBlobLru,
      commitDiscoveryHistory,
      hydrateAndQueueBatch,
      isCandidatePreBlocked,
      persistCollectionSnapshot,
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
        searchProfile: searchProfileOverride,
        toneOverride,
        colorOverride,
        sourceFilter,
      };
    }
    return {
      tab: activeTab,
      collectionId: activeCollection.id,
      label: activeCollection.isCategoryAll
        ? getInterestTabLabel(activeTab)
        : activeCollection.label,
      viewMode: "collection",
      searchQuery: "",
      searchProfile: "auto",
      toneOverride,
      colorOverride,
      sourceFilter,
    };
  }, [
    activeCollection.id,
    activeCollection.isCategoryAll,
    activeCollection.label,
    activeCollectionId,
    activeSearchQuery,
    activeTab,
    colorOverride,
    searchProfileOverride,
    sourceFilter,
    toneOverride,
    viewMode,
  ]);

  // Initial mount: hydrate DisplayPrefs (or auto-detect on first visit) + URL query & deep-link sync
  // StrictMode-safe: resets bootedRef on cleanup so Mount #2 re-runs after synthetic unmount abort.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    let cancelled = false;

    const savedPrefs = loadDisplayPrefs();
    let defaultAspect: AspectRatioId;
    let defaultRes: ResolutionTier;
    if (savedPrefs) {
      defaultAspect = savedPrefs.aspectRatio;
      defaultRes = savedPrefs.minResolution;
    } else {
      const detected = detectUserScreenProfile();
      defaultAspect = detected.aspect;
      defaultRes = detected.res;
      saveDisplayPrefs({
        aspectRatio: detected.aspect,
        minResolution: detected.res,
        autoDetected: true,
      });
    }

    const parsed = parseWallroomSearchParams(window.location.search, {
      aspect: defaultAspect,
      minRes: defaultRes,
    });

    const bootAspect = parsed.aspect;
    const bootRes = parsed.minRes;
    const bootTab = parsed.tab;
    const bootCollectionId = parsed.collectionId;
    const bootMode: "collection" | "search" =
      parsed.mode === "search" ? "search" : "collection";
    const bootQ = parsed.searchQuery;
    const bootSearchProfile: MediaProfileFilter =
      bootMode === "search" &&
      parsed.searchProfile &&
      parsed.searchProfile !== "auto"
        ? parsed.searchProfile
        : "auto";
    const bootToneOverride = parsed.tone;
    const bootColor = parsed.color;
    const bootWp = parsed.appTab === "curate" ? parsed.wp : null;
    const bootWf = parsed.appTab === "curate" ? parsed.wf : null;

    if (bootMode === "search" && bootQ) {
      onActiveSearchChangeRef.current?.(bootQ);
    }

    setAspectRatio(bootAspect);
    setMinResolution(bootRes);
    setActiveTab(bootTab);
    setActiveCollectionId(bootCollectionId);
    setViewMode(bootMode);
    setActiveSearchQuery(bootQ);
    setSearchProfileOverride(bootSearchProfile);
    setToneOverride(bootToneOverride);
    setColorOverride(bootColor);

    activeTabRef.current = bootTab;
    viewModeRef.current = bootMode;
    activeCollectionIdRef.current = bootCollectionId;
    activeSearchQueryRef.current = bootQ;
    searchProfileOverrideRef.current = bootSearchProfile;
    filterStateRef.current = {
      aspectRatio: bootAspect,
      minResolution: bootRes,
      toneOverride: bootToneOverride,
      colorOverride: bootColor,
      sourceFilter: "all",
      allowSketchy: false,
      strictVerify: true,
    };
    if (bootMode === "collection") {
      setLastCollectionForTab(bootTab, bootCollectionId);
    }

    if (parsed.appTab === "curate") {
      const existingHist = getCurrentHistoryRoute();
      const preservedOverlayKind =
        existingHist &&
        existingHist.depth > 0 &&
        existingHist.appTab === "curate" &&
        existingHist.wp === bootWp
          ? existingHist.overlayKind ?? null
          : null;

      commitDiscoveryHistory(
        {
          mode: bootMode,
          tab: bootTab,
          collectionId: bootCollectionId,
          searchQuery: bootQ,
          searchProfile: bootMode === "search" ? bootSearchProfile : null,
          aspect: bootAspect,
          minRes: bootRes,
          tone: bootToneOverride,
          color: bootColor,
          wp: bootWp,
          wf: bootWf,
          similarUid: null,
          overlayKind: preservedOverlayKind,
        },
        "replace",
        { forceWhenInactive: true }
      );

      if (bootWp) {
        void resolveAndOpenSharedWallpaper(bootWp, bootWf);
      }
    } else {
      onDiscoveryRouteChangeRef.current?.({
        mode: bootMode,
        tab: bootTab,
        collectionId: bootCollectionId,
        searchQuery: bootQ,
        searchProfile:
          bootMode === "search" && bootSearchProfile !== "auto"
            ? bootSearchProfile
            : null,
        aspect: bootAspect,
        minRes: bootRes,
        tone: bootToneOverride,
        color: bootColor,
        wp: null,
        wf: null,
        similarUid: null,
      });
    }

    void refreshAutoFilteredEntities().then(() => {
      // Never clobber an explicit tab/search load that already started before boot IDB resolved
      if (cancelled || searchGenRef.current > 0) return;
      void executeFeedLoad({
        mode: bootMode,
        tab: bootTab,
        collectionId: bootCollectionId,
        searchQuery: bootQ,
        searchProfile: bootSearchProfile,
        similar: null,
        aspect: bootAspect,
        minRes: bootRes,
        toneOvr: bootToneOverride,
        colorOvr: bootColor,
        source: "all",
        strict: true,
        sketchy: false,
        targetPage: 1,
        append: false,
        historyAction: "none",
      });
    });

    return () => {
      cancelled = true;
      bootedRef.current = false;
      deepLinkAbortRef.current?.abort();
    };
  }, [
    commitDiscoveryHistory,
    executeFeedLoad,
    refreshAutoFilteredEntities,
    resolveAndOpenSharedWallpaper,
  ]);

  // Helper to reload current view with selective state overrides
  const reloadWithOverrides = useCallback(
    (overrides?: {
      mode?: "collection" | "search" | "similar";
      tab?: InterestTabId;
      collectionId?: string;
      searchQuery?: string;
      searchProfile?: MediaProfileFilter;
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
      historyAction?: "push" | "replace" | "none";
    }) => {
      const nextMode = overrides?.mode ?? viewMode;
      const nextTab = overrides?.tab ?? activeTab;
      const nextColId = overrides?.collectionId ?? activeCollectionId;
      const nextQ = overrides?.searchQuery !== undefined ? overrides.searchQuery : activeSearchQuery;
      const nextSearchProfile: MediaProfileFilter =
        overrides?.searchProfile !== undefined
          ? overrides.searchProfile
          : nextMode === "search"
            ? searchProfileOverride
            : "auto";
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
        searchProfile: nextSearchProfile,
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
        historyAction: overrides?.historyAction,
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
      searchProfileOverride,
      similarCtx,
      sourceFilter,
      strictVerify,
      toneOverride,
      viewMode,
    ]
  );

  // Enter any collection view with in-memory session snapshot restore on HIT, or fresh fetch on MISS
  const enterCollectionView = useCallback(
    (opts: {
      tab: InterestTabId;
      collectionId: string;
      aspect?: AspectRatioId;
      minRes?: ResolutionTier;
      toneOvr?: ToneFilter | null;
      colorOvr?: string;
      source?: ProviderId | "all";
      strict?: boolean;
      sketchy?: boolean;
      skipSaveCurrent?: boolean;
      historyAction?: "push" | "replace" | "none";
      fromHistory?: boolean;
    }) => {
      if (!opts.skipSaveCurrent) {
        saveCurrentViewSnapshotIfReady();
      }

      const effectiveHistoryAction: "push" | "replace" | "none" =
        opts.fromHistory ? "none" : opts.historyAction ?? "replace";

      const nextAspect = opts.aspect ?? aspectRatio;
      const nextMinRes = opts.minRes ?? minResolution;
      const nextToneOvr = opts.toneOvr !== undefined ? opts.toneOvr : toneOverride;
      const nextColorOvr = opts.colorOvr !== undefined ? opts.colorOvr : colorOverride;
      const nextSource = opts.source ?? sourceFilter;
      const nextStrict = opts.strict !== undefined ? opts.strict : strictVerify;
      const nextSketchy = opts.sketchy !== undefined ? opts.sketchy : allowSketchy;

      const snapshotKey = buildViewSnapshotKey({
        collectionId: opts.collectionId,
        aspectRatio: nextAspect,
        minResolution: nextMinRes,
        toneOverride: nextToneOvr,
        colorOverride: nextColorOvr,
        sourceFilter: nextSource,
        allowSketchy: nextSketchy,
        strictVerify: nextStrict,
      });

      setActiveTab(opts.tab);
      setActiveCollectionId(opts.collectionId);
      setViewMode("collection");
      setActiveSearchQuery("");
      setSearchProfileOverride("auto");
      setSearchPrior(null);
      setSimilarCtx(null);
      setAspectRatio(nextAspect);
      setMinResolution(nextMinRes);
      setToneOverride(nextToneOvr);
      setColorOverride(nextColorOvr);
      setSourceFilter(nextSource);
      setAllowSketchy(nextSketchy);
      setStrictVerify(nextStrict);
      onActiveSearchChange?.("");

      // Sync refs immediately so back-to-back calls see the target collection state
      activeTabRef.current = opts.tab;
      viewModeRef.current = "collection";
      activeCollectionIdRef.current = opts.collectionId;
      activeSearchQueryRef.current = "";
      searchProfileOverrideRef.current = "auto";
      filterStateRef.current = {
        aspectRatio: nextAspect,
        minResolution: nextMinRes,
        toneOverride: nextToneOvr,
        colorOverride: nextColorOvr,
        sourceFilter: nextSource,
        allowSketchy: nextSketchy,
        strictVerify: nextStrict,
      };

      const cached = getViewSnapshot(snapshotKey);
      if (cached) {
        const pruned = pruneSnapshotWithBlocklist(cached, blocklistRef.current);
        if (pruned.cards.length > 0) {
          if (
            pruned.cards.length !== cached.cards.length ||
            pruned.poolBuffer.length !== cached.poolBuffer.length
          ) {
            setViewSnapshot(snapshotKey, pruned);
          }

          const gen = ++searchGenRef.current;
          verifyAbortRef.current?.abort();
          verifyAbortRef.current = new AbortController();

          pendingQueueRef.current = [];
          inFlightSetRef.current.clear();
          activeWorkersRef.current = 0;
          activeProxyWorkersRef.current = 0;
          impressedUidsRef.current.clear();
          lightboxClosedUidsRef.current.clear();
          highestViewedIndexRef.current = -1;
          waveUidsRef.current.clear();
          hydratingCountRef.current = 0;
          sentinelIntersectingRef.current = false;
          autoWavesUsedRef.current = MAX_AUTO_PREFETCH_WAVES;
          prefetchInFlightRef.current = false;
          sessionIdRef.current = `sess-${Date.now()}-${gen}`;

          seenDhashesRef.current = pruned.cards
            .filter(
              (c) =>
                (c.status === "verified" || c.status === "caution") &&
                c.report?.dhash &&
                c.report.dhash !== "0000000000000000"
            )
            .map((c) => ({ uid: c.candidate.uid, dhash: c.report!.dhash }));

          const collection =
            getCollectionById(opts.collectionId) ??
            getDefaultCollectionForTab(opts.tab);
          const isYourMix = Boolean(collection.isYourMix);
          const resolvedToneForVerify: ToneFilter =
            nextToneOvr ?? (isYourMix ? "any" : collection.recipe.tone);
          const resolvedProfileForVerify: MediaProfileFilter = isYourMix
            ? "auto"
            : collection.recipe.profile;

          verifyParamsRef.current = {
            gen,
            tone: resolvedToneForVerify,
            minResolution: nextMinRes,
            aspectRatio: nextAspect,
            mediaProfile: resolvedProfileForVerify,
            query: isYourMix ? "" : collection.recipe.query,
            strict: nextStrict,
          };

          cardsRef.current = pruned.cards;
          revealedOrderRef.current = new Map(pruned.revealedOrder);
          revealedSeqCounterRef.current = pruned.revealedSeqCounter;
          poolBufferRef.current = [...pruned.poolBuffer];
          activeMixSlotsRef.current = [...pruned.activeMixSlots];
          mixNetworkPageOffsetRef.current = pruned.mixNetworkPageOffset;
          localShufflesSinceFetchRef.current = pruned.localShufflesSinceFetch;
          pageRef.current = pruned.page;
          hasMoreRef.current = pruned.hasMore;
          resolvedProfileRef.current = pruned.resolvedProfile;
          loadingRef.current = false;

          setCards(pruned.cards);
          setPage(pruned.page);
          setHasMore(pruned.hasMore);
          setResolvedProfile(pruned.resolvedProfile);
          setLoading(false);
          setLoadingMore(false);
          setShuffling(false);
          setError(null);
          setIsHydratingBatch(false);
          setShowSkippedDrawer(false);

          if (effectiveHistoryAction !== "none") {
            commitDiscoveryHistory(
              {
                mode: "collection",
                tab: opts.tab,
                collectionId: opts.collectionId,
                searchQuery: "",
                aspect: nextAspect,
                minRes: nextMinRes,
                tone: nextToneOvr,
                color: nextColorOvr,
                wp: null,
                wf: null,
                similarUid: null,
                overlayKind: null,
              },
              effectiveHistoryAction
            );
          }

          const targetScrollTop = pruned.scrollTop;
          pendingScrollRestoreRef.current = { gen, targetScrollTop };
          if (typeof window !== "undefined") {
            window.requestAnimationFrame(() => {
              if (searchGenRef.current !== gen) return;
              if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollTop = targetScrollTop;
              }
              window.requestAnimationFrame(() => {
                if (pendingScrollRestoreRef.current?.gen === gen) {
                  pendingScrollRestoreRef.current = null;
                }
              });
            });
          } else {
            pendingScrollRestoreRef.current = null;
          }

          // If restored snapshot had its revealed cards pruned/blocked, reveal pre-screened pending cards immediately
          if (nextStrict) {
            const visibleRestoredCount = pruned.cards.filter(
              (c) =>
                c.status === "verified" ||
                c.status === "caution" ||
                c.curatedByMetadata ||
                c.userRestored
            ).length;
            if (visibleRestoredCount < 9) {
              queueNextPendingBatch(INITIAL_METADATA_REVEAL);
            }
          }

          setWaveVersion((v) => v + 1);
          return;
        }

        // All cached cards were blocked elsewhere — clear stale snapshot and reload fresh
        deleteViewSnapshot(snapshotKey);
      }

      reloadWithOverrides({
        mode: "collection",
        tab: opts.tab,
        collectionId: opts.collectionId,
        searchQuery: "",
        searchProfile: "auto",
        similar: null,
        aspect: nextAspect,
        minRes: nextMinRes,
        toneOvr: nextToneOvr,
        colorOvr: nextColorOvr,
        source: nextSource,
        strict: nextStrict,
        sketchy: nextSketchy,
        historyAction: effectiveHistoryAction,
      });
    },
    [
      allowSketchy,
      aspectRatio,
      colorOverride,
      commitDiscoveryHistory,
      minResolution,
      onActiveSearchChange,
      queueNextPendingBatch,
      reloadWithOverrides,
      saveCurrentViewSnapshotIfReady,
      sourceFilter,
      strictVerify,
      toneOverride,
    ]
  );

  // Route display/filter overrides through the snapshot cache when viewing a collection
  const applyCollectionAwareOverrides = useCallback(
    (
      overrides: {
        aspect?: AspectRatioId;
        minRes?: ResolutionTier;
        toneOvr?: ToneFilter | null;
        colorOvr?: string;
        source?: ProviderId | "all";
        strict?: boolean;
        sketchy?: boolean;
      },
      historyAction: "push" | "replace" = "replace"
    ) => {
      if (viewModeRef.current === "collection") {
        enterCollectionView({
          tab: activeTab,
          collectionId: activeCollectionId,
          ...overrides,
          historyAction,
        });
        return;
      }
      if (overrides.aspect !== undefined) setAspectRatio(overrides.aspect);
      if (overrides.minRes !== undefined) setMinResolution(overrides.minRes);
      if (overrides.toneOvr !== undefined) setToneOverride(overrides.toneOvr);
      if (overrides.colorOvr !== undefined) setColorOverride(overrides.colorOvr);
      if (overrides.source !== undefined) setSourceFilter(overrides.source);
      if (overrides.strict !== undefined) setStrictVerify(overrides.strict);
      if (overrides.sketchy !== undefined) setAllowSketchy(overrides.sketchy);
      reloadWithOverrides({ ...overrides, historyAction });
    },
    [activeCollectionId, activeTab, enterCollectionView, reloadWithOverrides]
  );

  // Navigation Handlers
  const handleSelectTab = useCallback(
    (tab: InterestTabId) => {
      const defCol = getDefaultCollectionForTab(tab);

      if (viewMode === "collection" && tab === activeTab) {
        // Clicking the already-active main tab while on a subcategory or filtered view toggles back to its default (All / Your Mix)
        const alreadyAtCleanDefault =
          activeCollectionId === defCol.id &&
          toneOverride === null &&
          colorOverride === "" &&
          sourceFilter === "all";
        if (
          alreadyAtCleanDefault &&
          !loading &&
          !error &&
          cardsRef.current.length > 0
        ) {
          const currHist = getCurrentHistoryRoute();
          if (
            !currHist ||
            currHist.appTab !== "curate" ||
            currHist.drawer !== null ||
            currHist.wp !== null
          ) {
            commitDiscoveryHistory(
              {
                mode: "collection",
                tab,
                collectionId: defCol.id,
                searchQuery: "",
                aspect: aspectRatio,
                minRes: minResolution,
                tone: null,
                color: "",
                wp: null,
                wf: null,
                similarUid: null,
                overlayKind: null,
              },
              "push"
            );
          }
          if ((scrollContainerRef.current?.scrollTop ?? 0) > 0) {
            scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
          }
          return;
        }
        setLastCollectionForTab(tab, defCol.id);
        enterCollectionView({
          tab,
          collectionId: defCol.id,
          toneOvr: null,
          colorOvr: "",
          source: "all",
          historyAction: "push",
        });
        return;
      }

      // Clicking a different main tab (or returning from search/similar) restores its last remembered subcategory if any
      const rememberedId = getLastCollectionForTab(tab);
      const rememberedCol = rememberedId
        ? getCollectionById(rememberedId)
        : undefined;
      const targetCol =
        rememberedCol && rememberedCol.tab === tab ? rememberedCol : defCol;

      setLastCollectionForTab(tab, targetCol.id);
      enterCollectionView({
        tab,
        collectionId: targetCol.id,
        toneOvr: null,
        colorOvr: "",
        source: "all",
        historyAction: "push",
      });
    },
    [
      activeCollectionId,
      activeTab,
      aspectRatio,
      colorOverride,
      commitDiscoveryHistory,
      enterCollectionView,
      error,
      loading,
      minResolution,
      sourceFilter,
      toneOverride,
      viewMode,
    ]
  );

  const handleSelectCollection = useCallback(
    (col: CuratedCollection) => {
      // Clicking an already-active subcategory pill toggles cleanly back to the category-level default ("All" / "Your Mix")
      const targetCol =
        viewMode === "collection" &&
        col.id === activeCollectionId &&
        !col.isCategoryAll &&
        !col.isYourMix
          ? getDefaultCollectionForTab(col.tab)
          : col;

      const alreadyAtCleanTarget =
        viewMode === "collection" &&
        targetCol.id === activeCollectionId &&
        toneOverride === null &&
        colorOverride === "" &&
        sourceFilter === "all";
      if (
        alreadyAtCleanTarget &&
        !loading &&
        !error &&
        cardsRef.current.length > 0
      ) {
        const currHist = getCurrentHistoryRoute();
        if (
          !currHist ||
          currHist.appTab !== "curate" ||
          currHist.drawer !== null ||
          currHist.wp !== null
        ) {
          commitDiscoveryHistory(
            {
              mode: "collection",
              tab: targetCol.tab,
              collectionId: targetCol.id,
              searchQuery: "",
              aspect: aspectRatio,
              minRes: minResolution,
              tone: null,
              color: "",
              wp: null,
              wf: null,
              similarUid: null,
              overlayKind: null,
            },
            "push"
          );
        }
        if ((scrollContainerRef.current?.scrollTop ?? 0) > 0) {
          scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        }
        return;
      }

      setLastCollectionForTab(targetCol.tab, targetCol.id);
      enterCollectionView({
        tab: targetCol.tab,
        collectionId: targetCol.id,
        toneOvr: null,
        colorOvr: "",
        source: "all",
        historyAction: "push",
      });
    },
    [
      activeCollectionId,
      aspectRatio,
      colorOverride,
      commitDiscoveryHistory,
      enterCollectionView,
      error,
      loading,
      minResolution,
      sourceFilter,
      toneOverride,
      viewMode,
    ]
  );

  const handleSubmitSearch = useCallback(
    (rawQuery: string) => {
      const cleaned = rawQuery.trim();
      if (!cleaned) {
        handleSelectTab("for-you");
        return;
      }
      if (viewMode === "collection") {
        saveCurrentViewSnapshotIfReady();
        setSearchPrior(captureCurrentSnapshot());
      }
      const nextRecents = pushRecentSearch(cleaned);
      onRecentSearchesChange?.(nextRecents);
      onActiveSearchChange?.(cleaned);
      setViewMode("search");
      viewModeRef.current = "search";
      setActiveSearchQuery(cleaned);
      activeSearchQueryRef.current = cleaned;
      setSearchProfileOverride("auto");
      searchProfileOverrideRef.current = "auto";
      setSimilarCtx(null);
      reloadWithOverrides({
        mode: "search",
        searchQuery: cleaned,
        searchProfile: "auto",
        similar: null,
        historyAction: "push",
      });
    },
    [
      captureCurrentSnapshot,
      handleSelectTab,
      onActiveSearchChange,
      onRecentSearchesChange,
      reloadWithOverrides,
      saveCurrentViewSnapshotIfReady,
      viewMode,
    ]
  );

  const handleSelectColorFilter = useCallback(
    (hex: string, historyAction: "push" | "replace" = "replace") => {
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

      applyCollectionAwareOverrides(
        { colorOvr: clean, toneOvr: nextToneOvr },
        historyAction
      );
    },
    [applyCollectionAwareOverrides, effectiveTone, toneOverride]
  );

  // Handle commands dispatched from TopBar (Search Sheet, Color Dot, Quick Mood, Wordmark Reset)
  const lastCmdSeqRef = useRef(-1);
  useEffect(() => {
    if (!externalCommand || externalCommand.seq === lastCmdSeqRef.current) return;
    lastCmdSeqRef.current = externalCommand.seq;

    deepLinkAbortRef.current?.abort();
    setDeepLinkLoading(false);
    setLightboxUid(null);

    switch (externalCommand.kind) {
      case "search":
        handleSubmitSearch(externalCommand.query);
        break;
      case "color":
        handleSelectColorFilter(externalCommand.hex, "push");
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
    (item: CuratedCardItem, opts?: { fromLightbox?: boolean }) => {
      deepLinkAbortRef.current?.abort();
      setDeepLinkLoading(false);
      setLightboxUid(null);
      if (viewMode === "collection") {
        saveCurrentViewSnapshotIfReady();
      }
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
        fromLightbox: Boolean(opts?.fromLightbox),
      };

      similarCtxCacheRef.current.set(item.candidate.uid, nextCtx);
      setSimilarCtx(nextCtx);
      setViewMode("similar");
      viewModeRef.current = "similar";
      setSearchProfileOverride("auto");
      searchProfileOverrideRef.current = "auto";
      setToneOverride(null);
      setColorOverride("");
      setSourceFilter("all");
      onActiveSearchChange?.("");

      reloadWithOverrides({
        mode: "similar",
        searchProfile: "auto",
        similar: nextCtx,
        toneOvr: null,
        colorOvr: "",
        source: "all",
        historyAction: "push",
      });
    },
    [
      captureCurrentSnapshot,
      onActiveSearchChange,
      reloadWithOverrides,
      saveCurrentViewSnapshotIfReady,
      similarCtx,
      viewMode,
    ]
  );

  // Restore prior view via browser Back when applicable, or directly from snapshot cache / L1a cache
  const handleBreadcrumbBack = useCallback(() => {
    const curr = getCurrentHistoryRoute();
    if (
      curr &&
      curr.depth > 0 &&
      ((viewMode === "search" && Boolean(searchPrior)) ||
        (viewMode === "similar" &&
          Boolean(similarCtx) &&
          !similarCtx?.fromLightbox))
    ) {
      window.history.back();
      return;
    }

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

    if (target.viewMode === "collection") {
      setLastCollectionForTab(target.tab, target.collectionId);
      enterCollectionView({
        tab: target.tab,
        collectionId: target.collectionId,
        toneOvr: target.toneOverride,
        colorOvr: target.colorOverride,
        source: target.sourceFilter,
        skipSaveCurrent: true,
        historyAction: "push",
      });
      return;
    }

    setActiveTab(target.tab);
    activeTabRef.current = target.tab;
    setActiveCollectionId(target.collectionId);
    setViewMode(target.viewMode);
    viewModeRef.current = target.viewMode;
    setActiveSearchQuery(target.searchQuery);
    activeSearchQueryRef.current = target.searchQuery;
    setSearchProfileOverride(target.searchProfile);
    searchProfileOverrideRef.current = target.searchProfile;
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
      searchProfile: target.searchProfile,
      similar: null,
      toneOvr: target.toneOverride,
      colorOvr: target.colorOverride,
      source: target.sourceFilter,
      historyAction: "push",
    });
  }, [
    enterCollectionView,
    handleSelectTab,
    onActiveSearchChange,
    reloadWithOverrides,
    searchPrior,
    similarCtx,
    viewMode,
  ]);

  // Apply browser Back / Forward route events forwarded from page.tsx (guarded against re-push!)
  const lastHistorySeqRef = useRef(-1);
  useEffect(() => {
    if (!historyRouteEvent || historyRouteEvent.seq === lastHistorySeqRef.current) {
      return;
    }
    lastHistorySeqRef.current = historyRouteEvent.seq;
    const target = historyRouteEvent.state;

    if (!target.wp || target.appTab !== "curate") {
      deepLinkAbortRef.current?.abort();
      setDeepLinkLoading(false);
    }

    if (target.appTab !== "curate") {
      setLightboxUid(null);
      return;
    }

    isApplyingPopStateRef.current = true;
    try {
      const curMode = viewModeRef.current;
      const curTab = activeTabRef.current;
      const curCol = activeCollectionIdRef.current;
      const curSearch = activeSearchQueryRef.current;
      const curSearchProfile = searchProfileOverrideRef.current;
      const curF = filterStateRef.current;
      const curSimilarUid = similarCtxRef.current?.seedUid ?? null;

      const targetSearchProfile: MediaProfileFilter =
        target.mode === "search" &&
        target.searchProfile &&
        target.searchProfile !== "auto"
          ? target.searchProfile
          : "auto";

      const filtersChanged =
        curF.aspectRatio !== target.aspect ||
        curF.minResolution !== target.minRes ||
        curF.toneOverride !== target.tone ||
        curF.colorOverride !== target.color;

      if (target.mode === "collection") {
        const collectionChanged =
          curMode !== "collection" ||
          curTab !== target.tab ||
          curCol !== target.collectionId ||
          filtersChanged;
        if (collectionChanged) {
          setLastCollectionForTab(target.tab, target.collectionId);
          enterCollectionView({
            tab: target.tab,
            collectionId: target.collectionId,
            aspect: target.aspect,
            minRes: target.minRes,
            toneOvr: target.tone,
            colorOvr: target.color,
            fromHistory: true,
          });
        }
      } else if (target.mode === "search") {
        const searchChanged =
          curMode !== "search" ||
          curSearch !== target.searchQuery ||
          curSearchProfile !== targetSearchProfile ||
          curTab !== target.tab ||
          filtersChanged;
        if (searchChanged) {
          if (curMode === "collection") {
            saveCurrentViewSnapshotIfReady();
          }
          setActiveTab(target.tab);
          activeTabRef.current = target.tab;
          setActiveCollectionId(target.collectionId);
          activeCollectionIdRef.current = target.collectionId;
          setViewMode("search");
          viewModeRef.current = "search";
          setActiveSearchQuery(target.searchQuery);
          activeSearchQueryRef.current = target.searchQuery;
          setSearchProfileOverride(targetSearchProfile);
          searchProfileOverrideRef.current = targetSearchProfile;
          setSimilarCtx(null);
          setAspectRatio(target.aspect);
          setMinResolution(target.minRes);
          setToneOverride(target.tone);
          setColorOverride(target.color);
          onActiveSearchChange?.(target.searchQuery);
          filterStateRef.current = {
            ...curF,
            aspectRatio: target.aspect,
            minResolution: target.minRes,
            toneOverride: target.tone,
            colorOverride: target.color,
          };
          reloadWithOverrides({
            mode: "search",
            tab: target.tab,
            collectionId: target.collectionId,
            searchQuery: target.searchQuery,
            searchProfile: targetSearchProfile,
            similar: null,
            aspect: target.aspect,
            minRes: target.minRes,
            toneOvr: target.tone,
            colorOvr: target.color,
            historyAction: "none",
          });
        }
      } else if (target.mode === "similar") {
        const targetSimilarUid = target.similarUid ?? null;
        const cachedSimilar = targetSimilarUid
          ? similarCtxCacheRef.current.get(targetSimilarUid) ?? null
          : null;
        if (
          cachedSimilar &&
          (curMode !== "similar" ||
            curSimilarUid !== targetSimilarUid ||
            filtersChanged)
        ) {
          if (curMode === "collection") {
            saveCurrentViewSnapshotIfReady();
          }
          setSimilarCtx(cachedSimilar);
          setViewMode("similar");
          viewModeRef.current = "similar";
          setSearchProfileOverride("auto");
          searchProfileOverrideRef.current = "auto";
          setAspectRatio(target.aspect);
          setMinResolution(target.minRes);
          setToneOverride(target.tone);
          setColorOverride(target.color);
          onActiveSearchChange?.("");
          filterStateRef.current = {
            ...curF,
            aspectRatio: target.aspect,
            minResolution: target.minRes,
            toneOverride: target.tone,
            colorOverride: target.color,
          };
          reloadWithOverrides({
            mode: "similar",
            searchProfile: "auto",
            similar: cachedSimilar,
            aspect: target.aspect,
            minRes: target.minRes,
            toneOvr: target.tone,
            colorOvr: target.color,
            historyAction: "none",
          });
        } else if (!cachedSimilar && curMode !== "collection") {
          enterCollectionView({
            tab: target.tab,
            collectionId: target.collectionId,
            aspect: target.aspect,
            minRes: target.minRes,
            toneOvr: target.tone,
            colorOvr: target.color,
            fromHistory: true,
          });
        }
      }

      if (!target.wp) {
        if (
          lightboxUidRef.current &&
          !lightboxEngagedUidsRef.current.has(lightboxUidRef.current)
        ) {
          lightboxClosedUidsRef.current.add(lightboxUidRef.current);
        }
        setLightboxUid(null);
        setDeepLinkLoading(false);
      } else if (target.wp !== lightboxUidRef.current) {
        void resolveAndOpenSharedWallpaper(target.wp, target.wf ?? null);
      }

      onDiscoveryRouteChange?.({
        mode: target.mode,
        tab: target.tab,
        collectionId: target.collectionId,
        searchQuery: target.searchQuery,
        searchProfile:
          target.mode === "search" && targetSearchProfile !== "auto"
            ? targetSearchProfile
            : null,
        aspect: target.aspect,
        minRes: target.minRes,
        tone: target.tone,
        color: target.color,
        wp: target.wp,
        wf: target.wf,
        similarUid: target.similarUid ?? null,
      });
    } finally {
      isApplyingPopStateRef.current = false;
    }
  }, [
    enterCollectionView,
    historyRouteEvent,
    onActiveSearchChange,
    onDiscoveryRouteChange,
    reloadWithOverrides,
    resolveAndOpenSharedWallpaper,
    saveCurrentViewSnapshotIfReady,
  ]);

  // Dedicated Shuffle fresh-deal trigger: invalidates the current view snapshot first, then deals locally or fetches next page
  const handleShuffle = useCallback(() => {
    if (loading || loadingMore) return;
    const now = Date.now();
    if (now - lastShuffleAtRef.current < SHUFFLE_DEBOUNCE_MS) return;
    lastShuffleAtRef.current = now;

    const currentSnapshotKey =
      viewMode === "collection"
        ? buildViewSnapshotKey({
            collectionId: activeCollectionId,
            aspectRatio,
            minResolution,
            toneOverride,
            colorOverride,
            sourceFilter,
            allowSketchy,
            strictVerify,
          })
        : null;
    if (currentSnapshotKey) {
      deleteViewSnapshot(currentSnapshotKey);
    }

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

      // Re-seed monotonic reveal order for already-revealed cards in the newly shuffled order
      revealedOrderRef.current.clear();
      revealedSeqCounterRef.current = 0;
      for (const item of nextOrdered) {
        if (
          item.status === "verified" ||
          item.status === "caution" ||
          item.curatedByMetadata ||
          item.userRestored
        ) {
          revealedOrderRef.current.set(
            item.candidate.uid,
            ++revealedSeqCounterRef.current
          );
        }
      }

      const queuedSet = new Set(pendingQueueRef.current);
      const nextWave = new Set<string>();
      for (const item of nextOrdered) {
        const uid = item.candidate.uid;
        if (
          item.status !== "pending" ||
          queuedSet.has(uid) ||
          inFlightSetRef.current.has(uid)
        ) {
          nextWave.add(uid);
        }
      }
      waveUidsRef.current = nextWave;
      setWaveVersion((v) => v + 1);

      scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      cardsRef.current = nextOrdered;
      setCards(nextOrdered);

      if (currentSnapshotKey && nextOrdered.length > 0) {
        persistCollectionSnapshot({
          key: currentSnapshotKey,
          cards: nextOrdered,
          scrollTop: 0,
        });
      }

      // Hydrate/queue any newly surfaced pending cards from L1b cache
      const pendingNew = nextOrdered
        .filter(
          (it) =>
            it.status === "pending" &&
            !it.curatedByMetadata &&
            !queuedSet.has(it.candidate.uid) &&
            !inFlightSetRef.current.has(it.candidate.uid)
        )
        .map((it) => it.candidate);
      if (strictVerify && pendingNew.length > 0) {
        void hydrateAndQueueBatch(
          pendingNew,
          searchGenRef.current,
          verifyParamsRef.current,
          true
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
      const nextPage = page + 1;
      if (viewMode === "collection" && !activeCollection.isYourMix) {
        setMoodStartPage(activeCollection.id, nextPage);
      }
      reloadWithOverrides({ targetPage: nextPage });
      return;
    }

    if (viewMode === "collection") {
      if (!activeCollection.isYourMix) {
        setMoodStartPage(activeCollection.id, 1);
      }
      // Stay at category-level "All" when shuffling wraps past page 5 instead of jumping into a narrow mood
      if (activeCollection.isCategoryAll) {
        reloadWithOverrides({ targetPage: 1 });
        return;
      }
      const moodList = getCollectionsForTab(activeTab).filter(
        (c) => !c.isYourMix && !c.isCategoryAll
      );
      if (moodList.length > 1) {
        const curIdx = moodList.findIndex((c) => c.id === activeCollection.id);
        const nextCol = moodList[(curIdx + 1) % moodList.length];
        setLastCollectionForTab(nextCol.tab, nextCol.id);
        enterCollectionView({
          tab: nextCol.tab,
          collectionId: nextCol.id,
          toneOvr: null,
          colorOvr: "",
          source: "all",
          skipSaveCurrent: true,
        });
        return;
      }
    }

    // Fallback: fresh local reshuffle with new seed
    const seed = (now ^ 0x9e3779b9) >>> 0;
    const reshuffled = seededShuffle(cardsRef.current, seed);
    revealedOrderRef.current.clear();
    revealedSeqCounterRef.current = 0;
    for (const item of reshuffled) {
      if (
        item.status === "verified" ||
        item.status === "caution" ||
        item.curatedByMetadata ||
        item.userRestored
      ) {
        revealedOrderRef.current.set(
          item.candidate.uid,
          ++revealedSeqCounterRef.current
        );
      }
    }
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    cardsRef.current = reshuffled;
    setCards(reshuffled);
    if (currentSnapshotKey && reshuffled.length > 0) {
      persistCollectionSnapshot({
        key: currentSnapshotKey,
        cards: reshuffled,
        scrollTop: 0,
      });
    }
    setShuffling(false);
  }, [
    activeCollection.id,
    activeCollection.isCategoryAll,
    activeCollection.isYourMix,
    activeCollectionId,
    activeTab,
    allowSketchy,
    aspectRatio,
    colorOverride,
    enterCollectionView,
    hasMore,
    hydrateAndQueueBatch,
    isCandidatePreBlocked,
    loading,
    loadingMore,
    minResolution,
    page,
    persistCollectionSnapshot,
    reloadWithOverrides,
    sourceFilter,
    strictVerify,
    toneOverride,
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
      searchProfile: viewMode === "search" ? searchProfileOverride : "auto",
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
    searchProfileOverride,
    similarCtx,
    sourceFilter,
    strictVerify,
    toneOverride,
    viewMode,
  ]);

  // Gate-Before-Reveal projection & active verification wave progress
  // When strictVerify === true, ONLY verified/caution/restored cards appear, sorted strictly by monotonic reveal order
  // so every newly verified wallpaper appends smoothly at the end — zero popping, shifting, or vanishing!
  const {
    visibleCards,
    rejectedCards,
    unqueuedPendingCount,
    waveTarget,
    auditedInWave,
    remainingInWave,
  } = useMemo(() => {
    const visible: CuratedCardItem[] = [];
    const rejected: CuratedCardItem[] = [];
    let unqueuedPending = 0;
    let target = 0;
    let audited = 0;
    let remaining = 0;
    const waveSet = waveUidsRef.current;

    for (const c of cards) {
      if (isEntryBlocked(blocklist, { uid: c.candidate.uid, dhash: c.report?.dhash })) {
        continue;
      }

      const uid = c.candidate.uid;
      const inWave = waveSet.has(uid);

      if (c.status === "pending") {
        if (c.curatedByMetadata) {
          visible.push(c);
          continue;
        }
        if (inWave) {
          target++;
          remaining++;
        } else {
          unqueuedPending++;
        }
        if (!strictVerify || c.userRestored || c.candidate.uid === lightboxUid) {
          visible.push(c);
        }
        continue;
      }

      if (c.status === "verifying") {
        target++;
        remaining++;
        if (
          !strictVerify ||
          c.userRestored ||
          c.curatedByMetadata ||
          c.candidate.uid === lightboxUid
        ) {
          visible.push(c);
        }
        continue;
      }

      if (c.status === "error") {
        if (inWave) {
          target++;
          audited++;
        }
        if (
          !strictVerify ||
          c.userRestored ||
          c.curatedByMetadata ||
          c.candidate.uid === lightboxUid
        ) {
          visible.push(c);
        }
        continue;
      }

      if (c.status === "rejected" && !c.userRestored) {
        if (inWave) {
          target++;
          audited++;
        }
        rejected.push(c);
        // Never slam the Lightbox shut mid-inspection or hide cards when 1:1 verification is OFF
        if (!strictVerify || c.candidate.uid === lightboxUid) {
          visible.push(c);
        }
        continue;
      }

      // status === "verified" || status === "caution" || c.userRestored
      if (inWave) {
        target++;
        audited++;
      }
      visible.push(c);
    }

    if (strictVerify && visible.length > 1) {
      const orderMap = revealedOrderRef.current;
      visible.sort((a, b) => {
        const seqA = orderMap.get(a.candidate.uid) ?? Number.MAX_SAFE_INTEGER;
        const seqB = orderMap.get(b.candidate.uid) ?? Number.MAX_SAFE_INTEGER;
        return seqA - seqB;
      });
    }

    return {
      visibleCards: visible,
      rejectedCards: rejected,
      unqueuedPendingCount: unqueuedPending,
      waveTarget: target,
      auditedInWave: audited,
      remainingInWave: remaining,
    };
    // waveVersion tracks waveUidsRef mutations so progress updates deterministically
  }, [blocklist, cards, lightboxUid, strictVerify, waveVersion]);

  visibleCardsRef.current = visibleCards;

  // Keep auditing seamlessly if wave 1 yielded few survivors while unchecked local candidates remain
  const willAutoContinueWave =
    strictVerify &&
    !loading &&
    !isHydratingBatch &&
    remainingInWave === 0 &&
    unqueuedPendingCount > 0 &&
    visibleCards.length < 9;

  const isAuditing =
    strictVerify &&
    !loading &&
    (isHydratingBatch || remainingInWave > 0 || willAutoContinueWave);

  const isCurating = loading || loadingMore || isAuditing;

  const curatingProgress = useMemo(() => {
    if (loading) return undefined;
    if (isAuditing && waveTarget > 0) {
      return Math.min(1, auditedInWave / waveTarget);
    }
    return undefined;
  }, [auditedInWave, isAuditing, loading, waveTarget]);

  // Two-tier scroll advancement:
  // Tier 1 (strictVerify): smoothly queue next 12 local pending UIDs before touching the network
  // Tier 2: bounded 2-wave network page+1 auto-prefetch ONLY once current page's pending cards are nearly exhausted
  const maybeAdvanceScrollQueueOrPrefetch = useCallback(() => {
    if (!isActiveRef.current) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return;
    }
    if (loading || loadingMore || isHydratingBatch) return;
    if (pendingScrollRestoreRef.current?.gen === searchGenRef.current) return;

    const vp = verifyParamsRef.current;

    if (vp.strict) {
      // Prune stale, non-pending, or blocked UIDs from pendingQueueRef so activeRemaining matches remainingInWave
      const cardByUid = new Map<string, CuratedCardItem>();
      for (const c of cardsRef.current) {
        cardByUid.set(c.candidate.uid, c);
      }
      const q = pendingQueueRef.current;
      for (let i = q.length - 1; i >= 0; i--) {
        const uid = q[i];
        const card = cardByUid.get(uid);
        if (
          !card ||
          card.status !== "pending" ||
          inFlightSetRef.current.has(uid) ||
          isEntryBlocked(blocklistRef.current, { uid, dhash: card.report?.dhash })
        ) {
          q.splice(i, 1);
        }
      }

      const activeRemaining = q.length + activeWorkersRef.current;

      const queuedSet = new Set(q);
      let localUnqueued = 0;
      for (const c of cardsRef.current) {
        if (
          c.status === "pending" &&
          !c.curatedByMetadata &&
          !queuedSet.has(c.candidate.uid) &&
          !inFlightSetRef.current.has(c.candidate.uid) &&
          !isEntryBlocked(blocklistRef.current, {
            uid: c.candidate.uid,
            dhash: c.report?.dhash,
          })
        ) {
          localUnqueued++;
        }
      }

      if (localUnqueued > 0) {
        if (activeRemaining > 3) return;

        const container = scrollContainerRef.current;
        const sentinel = sentinelRef.current;
        const hasScrolled = (container?.scrollTop ?? 0) >= 24;

        let sentinelInsideViewport = false;
        if (container && sentinel) {
          const sRect = sentinel.getBoundingClientRect();
          const cRect = container.getBoundingClientRect();
          sentinelInsideViewport = sRect.top < cRect.bottom + 120;
        }

        const needsInitialFill =
          visibleCardsRef.current.length + activeRemaining < 9 ||
          (activeRemaining === 0 && sentinelInsideViewport);

        const needsScrollFill =
          sentinelIntersectingRef.current &&
          (hasScrolled || sentinelInsideViewport);

        if (needsInitialFill || needsScrollFill) {
          queueNextPendingBatch(SCROLL_VERIFY_BATCH);
        }
        return;
      }

      // All local candidates are already queued/audited — wait until nearly exhausted before page+1 prefetch
      if (activeRemaining > 3) return;
      if (visibleCardsRef.current.length === 0) return;
    }

    if (!sentinelIntersectingRef.current) return;
    if (prefetchInFlightRef.current) return;
    if (!hasMore) return;
    if (autoWavesUsedRef.current >= MAX_AUTO_PREFETCH_WAVES) return;

    const now = Date.now();
    if (now - lastPrefetchAtRef.current < AUTO_PREFETCH_COOLDOWN_MS) return;

    autoWavesUsedRef.current += 1;
    lastPrefetchAtRef.current = now;
    prefetchInFlightRef.current = true;
    handleLoadMore();
  }, [
    handleLoadMore,
    hasMore,
    isHydratingBatch,
    loading,
    loadingMore,
    queueNextPendingBatch,
  ]);

  const hasVisibleGrid = !loading && visibleCards.length > 0;
  const hasPexelsVisible = useMemo(
    () => visibleCards.some((c) => c.candidate.provider === "pexels"),
    [visibleCards]
  );

  // Observe trailing sentinel with 800px lookahead + passive scroll hook for smooth local-queue -> network-page flow
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = scrollContainerRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const intersecting = Boolean(entry?.isIntersecting);
        sentinelIntersectingRef.current = intersecting;
        if (intersecting) {
          maybeAdvanceScrollQueueOrPrefetch();
        }
      },
      { root: container, rootMargin: "800px 0px", threshold: 0.01 }
    );

    const onScroll = () => {
      if (sentinelIntersectingRef.current) {
        maybeAdvanceScrollQueueOrPrefetch();
      }
    };

    obs.observe(sentinel);
    container?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      obs.disconnect();
      container?.removeEventListener("scroll", onScroll);
      sentinelIntersectingRef.current = false;
    };
  }, [hasVisibleGrid, maybeAdvanceScrollQueueOrPrefetch]);

  // Auto-continue local verification wave when active batch drains and viewport/scroll still needs cards
  useEffect(() => {
    if (!isActive || loading || loadingMore || isHydratingBatch) return;
    if (!strictVerify) return;
    if (remainingInWave <= 3) {
      maybeAdvanceScrollQueueOrPrefetch();
    }
  }, [
    isActive,
    isHydratingBatch,
    loading,
    loadingMore,
    maybeAdvanceScrollQueueOrPrefetch,
    remainingInWave,
    strictVerify,
    visibleCards.length,
  ]);

  // Resume workers & auto-continue wave when returning from another browser tab (prevents visibilityState deadlock)
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && isActiveRef.current) {
        pumpQueue();
        maybeAdvanceScrollQueueOrPrefetch();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [maybeAdvanceScrollQueueOrPrefetch, pumpQueue]);

  // Footer Load More action: drains unchecked local page candidates before issuing network page+1 fetch
  const handleFooterLoadMore = useCallback(() => {
    if (strictVerify && unqueuedPendingCount > 0) {
      queueNextPendingBatch(INITIAL_VERIFY_BATCH);
      return;
    }
    handleLoadMore();
  }, [handleLoadMore, queueNextPendingBatch, strictVerify, unqueuedPendingCount]);

  // Display preference handlers (persisted cleanly in localStorage)
  const handleChangeAspectRatio = useCallback(
    (next: AspectRatioId) => {
      saveDisplayPrefs({
        aspectRatio: next,
        minResolution,
        autoDetected: false,
      });
      applyCollectionAwareOverrides({ aspect: next });
    },
    [applyCollectionAwareOverrides, minResolution]
  );

  const handleChangeMinResolution = useCallback(
    (next: ResolutionTier) => {
      saveDisplayPrefs({
        aspectRatio,
        minResolution: next,
        autoDetected: false,
      });
      applyCollectionAwareOverrides({ minRes: next });
    },
    [applyCollectionAwareOverrides, aspectRatio]
  );

  const handleMatchMyScreen = useCallback(() => {
    const detected = detectUserScreenProfile();
    saveDisplayPrefs({
      aspectRatio: detected.aspect,
      minResolution: detected.res,
      autoDetected: true,
    });
    applyCollectionAwareOverrides({ aspect: detected.aspect, minRes: detected.res });
    const matchedLabel = getMinResolutionTierLabels(detected.aspect, detected.res).summary;
    onNotify(
      `Matched display · ${detected.aspect === "9:19.5" ? "Phone" : detected.aspect} ${matchedLabel}`
    );
  }, [applyCollectionAwareOverrides, onNotify]);

  const handleResetFilterOverrides = useCallback(() => {
    applyCollectionAwareOverrides({
      toneOvr: null,
      colorOvr: "",
      source: "all",
      sketchy: false,
      strict: true,
    });
  }, [applyCollectionAwareOverrides]);

  // Joachims position-bias-safe pairwise preference recording
  const emitPairwiseForWinner = useCallback(
    (winner: CuratedCardItem) => {
      if (!winner.report) return;
      const prof = winner.report.mediaProfile ?? resolvedProfile;
      const orderedVis = visibleCardsRef.current;
      const allVis = orderedVis.filter(
        (c) =>
          (c.status === "verified" || c.status === "caution") &&
          Boolean(c.report) &&
          c.candidate.uid !== winner.candidate.uid
      );
      const winnerIdx = orderedVis.findIndex(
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
      for (let i = 0; i < orderedVis.length && losers.length < 4; i++) {
        if (winnerIdx >= 0 && i >= winnerIdx) break;
        const c = orderedVis[i];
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

        // Opt-in Phase 5A: Index DINOv2-small 384-dim visual embedding for saved wallpapers
        if (loadMlPrefs().dinoEnabled) {
          const cached = blobLruRef.current.get(item.candidate.uid)?.blob;
          if (cached || isDirectCorsUrl(item.candidate.url)) {
            void (cached ? Promise.resolve(cached) : fetchCandidateBlob(item.candidate.url))
              .then((b) => extractDinoEmbeddingFromBlob(b))
              .then((emb) =>
                saveMlEmbedding({
                  uid: item.candidate.uid,
                  modelId: emb.modelId,
                  vector: emb.vector,
                  mlAi: item.report?.mlAi,
                  updatedAt: Date.now(),
                })
              )
              .catch(() => {});
          }
        }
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

      if (isCrowdShieldEnabled()) {
        const entityKeys = extractEntityKeysFromCandidate(item.candidate)
          .filter((k) => k.kind === "uploader" || k.kind === "domain")
          .map((k) => k.entityKey);
        void submitCrowdTechnicalVote({
          uid: item.candidate.uid,
          entityKeys,
          kind: "clean",
          hasVerifiedExif: Boolean(
            item.report?.forensics?.camera || item.candidate.provenance?.camera
          ),
        });
      }

      if (loadMlPrefs().dinoEnabled) {
        const cached = blobLruRef.current.get(item.candidate.uid)?.blob;
        if (cached || isDirectCorsUrl(item.candidate.url)) {
          void (cached ? Promise.resolve(cached) : fetchCandidateBlob(item.candidate.url))
            .then((b) => extractDinoEmbeddingFromBlob(b))
            .then((emb) =>
              saveMlEmbedding({
                uid: item.candidate.uid,
                modelId: emb.modelId,
                vector: emb.vector,
                mlAi: item.report?.mlAi,
                updatedAt: Date.now(),
              })
            )
            .catch(() => {});
        }
      }
    },
    [activeSearchQuery, emitPairwiseForWinner, onFeedbackRecorded, onNotify]
  );

  const handleScanWithMl = useCallback(
    async (item: CuratedCardItem) => {
      const uid = item.candidate.uid;
      setMlScanningUid(uid);
      try {
        const mlPrefs = loadMlPrefs();
        const cached = blobLruRef.current.get(uid)?.blob;
        const blob = cached ?? (await fetchCandidateBlob(item.candidate.url));
        const mlAi = await classifyBlobWithMl(blob, {
          modelMode: mlPrefs.modelMode,
        });
        const mlVerdict = evaluateMlAiVerdict(mlAi, {
          hasVerifiedCameraExif: Boolean(
            item.report?.forensics?.camera || item.candidate.provenance?.camera
          ),
          isPreAiEra: Boolean(
            item.report?.forensics?.isPreAiExif || item.candidate.provenance?.isPreAiEra
          ),
        });

        updateCardByUid(uid, (c) => {
          if (!c.report) {
            return {
              ...c,
              mlAi,
              status: mlVerdict.caution || mlVerdict.autoReject ? "caution" : c.status,
            };
          }
          const nextReport: QualityReport = {
            ...c.report,
            mlAi,
            ...(mlVerdict.autoReject
              ? {
                  verdict: "caution",
                  hygieneNotes: [
                    ...(c.report.hygieneNotes || []),
                    mlVerdict.note || "ML Vision detected likely synthetic generation",
                  ],
                }
              : {}),
          };
          void saveCachedAuditReport(uid, nextReport);
          return {
            ...c,
            mlAi,
            report: nextReport,
            status:
              mlVerdict.autoReject || mlVerdict.caution ? "caution" : c.status,
          };
        });
        if (viewModeRef.current === "collection" && !loadingRef.current) {
          persistCollectionSnapshot();
        }

        void saveMlEmbedding({
          uid,
          modelId: mlAi.modelId,
          vector: [],
          mlAi,
          updatedAt: Date.now(),
        }).catch(() => {});

        onNotify(
          mlAi.aiProbability >= 0.65
            ? `AI Vision: likely synthetic (${Math.round(mlAi.aiProbability * 100)}%) · ${mlAi.device.toUpperCase()}`
            : `AI Vision: authentic (${Math.round(mlAi.realProbability * 100)}%) · ${mlAi.device.toUpperCase()}`
        );
      } catch (err) {
        onNotify(
          err instanceof Error
            ? `AI Vision scan failed: ${err.message}`
            : "AI Vision scan failed"
        );
      } finally {
        setMlScanningUid((cur) => (cur === uid ? null : cur));
      }
    },
    [onNotify, persistCollectionSnapshot, updateCardByUid]
  );

  const handleRestoreRejected = useCallback(
    (rc: CuratedCardItem) => {
      if (!revealedOrderRef.current.has(rc.candidate.uid)) {
        revealedOrderRef.current.set(
          rc.candidate.uid,
          ++revealedSeqCounterRef.current
        );
      }
      updateCardByUid(rc.candidate.uid, (c) => ({
        ...c,
        status: "caution",
        userRestored: true,
      }));
      if (viewModeRef.current === "collection" && !loadingRef.current) {
        persistCollectionSnapshot();
      }
      void recordImplicitFeedback({
        candidate: rc.candidate,
        report: rc.report,
        signalKind: "keep_anyway",
      }).then(() => {
        onFeedbackRecorded();
        onNotify("Restored to gallery");
      });
    },
    [onFeedbackRecorded, onNotify, persistCollectionSnapshot, updateCardByUid]
  );

  const openCardLightbox = useCallback(
    (item: CuratedCardItem) => {
      deepLinkAbortRef.current?.abort();
      setDeepLinkLoading(false);
      setLightboxUid(item.candidate.uid);
      if (
        strictVerify &&
        item.status === "pending" &&
        !item.report &&
        isDirectCorsUrl(item.candidate.url)
      ) {
        enqueueUid(item.candidate.uid, true);
      }
      const curF = filterStateRef.current;
      commitDiscoveryHistory(
        {
          mode: viewModeRef.current,
          tab: activeTabRef.current,
          collectionId: activeCollectionIdRef.current,
          searchQuery: activeSearchQueryRef.current,
          searchProfile:
            viewModeRef.current === "search"
              ? searchProfileOverrideRef.current
              : null,
          aspect: curF.aspectRatio,
          minRes: curF.minResolution,
          tone: curF.toneOverride,
          color: curF.colorOverride,
          wp: item.candidate.uid,
          wf: getWikimediaShareFilenameForCandidate(item.candidate),
          similarUid: similarCtxRef.current?.seedUid ?? null,
          overlayKind: "lightbox",
        },
        "push"
      );
    },
    [commitDiscoveryHistory, enqueueUid, strictVerify]
  );

  const stepLightboxToItem = useCallback(
    (nextItem: CuratedCardItem) => {
      setLightboxUid(nextItem.candidate.uid);
      if (
        strictVerify &&
        nextItem.status === "pending" &&
        !nextItem.report &&
        isDirectCorsUrl(nextItem.candidate.url)
      ) {
        enqueueUid(nextItem.candidate.uid, true);
      }
      const curF = filterStateRef.current;
      const currHist = getCurrentHistoryRoute();
      commitDiscoveryHistory(
        {
          mode: viewModeRef.current,
          tab: activeTabRef.current,
          collectionId: activeCollectionIdRef.current,
          searchQuery: activeSearchQueryRef.current,
          searchProfile:
            viewModeRef.current === "search"
              ? searchProfileOverrideRef.current
              : null,
          aspect: curF.aspectRatio,
          minRes: curF.minResolution,
          tone: curF.toneOverride,
          color: curF.colorOverride,
          wp: nextItem.candidate.uid,
          wf: getWikimediaShareFilenameForCandidate(nextItem.candidate),
          similarUid: similarCtxRef.current?.seedUid ?? null,
          overlayKind: currHist?.overlayKind ?? null,
        },
        "replace"
      );
    },
    [commitDiscoveryHistory, enqueueUid, strictVerify]
  );

  const closeCardLightbox = useCallback(() => {
    deepLinkAbortRef.current?.abort();
    setDeepLinkLoading(false);
    if (
      lightboxUidRef.current &&
      !lightboxEngagedUidsRef.current.has(lightboxUidRef.current)
    ) {
      lightboxClosedUidsRef.current.add(lightboxUidRef.current);
    }
    const curr = getCurrentHistoryRoute();
    if (curr && curr.overlayKind === "lightbox" && curr.depth > 0) {
      window.history.back();
      return;
    }
    setLightboxUid(null);
    const curF = filterStateRef.current;
    commitDiscoveryHistory(
      {
        mode: viewModeRef.current,
        tab: activeTabRef.current,
        collectionId: activeCollectionIdRef.current,
        searchQuery: activeSearchQueryRef.current,
        searchProfile:
          viewModeRef.current === "search"
            ? searchProfileOverrideRef.current
            : null,
        aspect: curF.aspectRatio,
        minRes: curF.minResolution,
        tone: curF.toneOverride,
        color: curF.colorOverride,
        wp: null,
        wf: null,
        similarUid: similarCtxRef.current?.seedUid ?? null,
        overlayKind: null,
      },
      "replace"
    );
  }, [commitDiscoveryHistory]);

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
      const nextLightboxItem =
        autoAdvanceLightbox && curVisIdx >= 0
          ? visibleCards[curVisIdx + 1] ?? visibleCards[curVisIdx - 1] ?? null
          : null;

      if (autoAdvanceLightbox) {
        if (nextLightboxItem) {
          stepLightboxToItem(nextLightboxItem);
        } else {
          closeCardLightbox();
        }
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
          dhash: item.report?.dhash ?? item.candidate.thumbDhash,
          reason,
          feedbackEventId: ev.id,
          onUpgradeReason: (upgradedReason) => {
            void upgradeFeedbackReason(ev.id, upgradedReason).then(() => {
              onFeedbackRecorded();
              onNotify("Taste filter updated");
            });
            if (
              isCrowdShieldEnabled() &&
              (upgradedReason === "ai_slop" ||
                upgradedReason === "blurry_upscaled" ||
                upgradedReason === "compression_artifacts")
            ) {
              const entityKeys = extractEntityKeysFromCandidate(item.candidate)
                .filter((k) => k.kind === "uploader" || k.kind === "domain")
                .map((k) => k.entityKey);
              void submitCrowdTechnicalVote({
                uid: item.candidate.uid,
                entityKeys,
                kind: upgradedReason,
                hasVerifiedExif: Boolean(
                  item.report?.forensics?.camera || item.candidate.provenance?.camera
                ),
              });
            }
          },
        });
      });

      if (
        isCrowdShieldEnabled() &&
        (reason === "ai_slop" ||
          reason === "blurry_upscaled" ||
          reason === "compression_artifacts")
      ) {
        const entityKeys = extractEntityKeysFromCandidate(item.candidate)
          .filter((k) => k.kind === "uploader" || k.kind === "domain")
          .map((k) => k.entityKey);
        void submitCrowdTechnicalVote({
          uid: item.candidate.uid,
          entityKeys,
          kind: reason,
          hasVerifiedExif: Boolean(
            item.report?.forensics?.camera || item.candidate.provenance?.camera
          ),
        });
      }
    },
    [
      activeSearchQuery,
      closeCardLightbox,
      onBlock,
      onFeedbackRecorded,
      onNotify,
      stepLightboxToItem,
      visibleCards,
    ]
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

  const lightboxIdx = useMemo(
    () =>
      lightboxUid
        ? visibleCards.findIndex((c) => c.candidate.uid === lightboxUid)
        : -1,
    [lightboxUid, visibleCards]
  );
  const lightboxItem = useMemo(() => {
    if (!lightboxUid) return null;
    if (lightboxIdx >= 0) return visibleCards[lightboxIdx];
    const inAllCards = cards.find((c) => c.candidate.uid === lightboxUid);
    if (inAllCards) return inAllCards;
    if (deepLinkItem && deepLinkItem.candidate.uid === lightboxUid) {
      return deepLinkItem;
    }
    return null;
  }, [cards, deepLinkItem, lightboxIdx, lightboxUid, visibleCards]);

  // Allow Escape key to cancel a pending deep-link wallpaper load
  useEffect(() => {
    if (!deepLinkLoading || lightboxItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeCardLightbox();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeCardLightbox, deepLinkLoading, lightboxItem]);

  // Baymard removable active-filter chips & brass indicator dot state
  const activeFilterChips: ActiveFilterChip[] = useMemo(() => {
    const chips: ActiveFilterChip[] = [];
    if (toneOverride !== null) {
      chips.push({
        id: "tone",
        label: TONE_LABELS[toneOverride],
        onRemove: () => {
          applyCollectionAwareOverrides({ toneOvr: null });
        },
      });
    }
    if (colorOverride) {
      chips.push({
        id: "color",
        label: colorOverride.toLowerCase(),
        swatchHex: colorOverride,
        onRemove: () => {
          applyCollectionAwareOverrides({ colorOvr: "" });
        },
      });
    }
    if (sourceFilter !== "all") {
      chips.push({
        id: "source",
        label: PROVIDER_LABELS[sourceFilter] || sourceFilter,
        onRemove: () => {
          applyCollectionAwareOverrides({ source: "all" });
        },
      });
    }
    if (allowSketchy) {
      chips.push({
        id: "purity",
        label: "Relaxed",
        onRemove: () => {
          applyCollectionAwareOverrides({ sketchy: false });
        },
      });
    }
    if (!strictVerify) {
      chips.push({
        id: "verify",
        label: "1:1 check off",
        onRemove: () => {
          applyCollectionAwareOverrides({ strict: true });
        },
      });
    }
    return chips;
  }, [
    allowSketchy,
    applyCollectionAwareOverrides,
    colorOverride,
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

  // Clear card & hero accents and scroll dock state when switching tabs, moods, or view modes
  useEffect(() => {
    setHoveredAccentHex(null);
    setHeroAccentHex(null);
  }, [activeTab, activeCollectionId, viewMode]);

  // Passive scroll listener for the floating bottom-right Quick Dock (scrollTop > 520)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const syncDock = () => {
      const next = container.scrollTop > 520;
      setShowScrollDock((prev) => (prev === next ? prev : next));
    };
    syncDock();
    container.addEventListener("scroll", syncDock, { passive: true });
    return () => {
      container.removeEventListener("scroll", syncDock);
    };
  }, [activeTab, activeCollectionId, viewMode]);

  // Dedicated 'R' keyboard shortcut to trigger Shuffle fresh deal (no conflict with existing shortcuts)
  useEffect(() => {
    if (!isActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "r" && e.key !== "R") return;
      if (lightboxUid) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditing) return;
      if (loadingRef.current) return;

      e.preventDefault();
      if (Date.now() - lastShuffleAtRef.current >= SHUFFLE_DEBOUNCE_MS) {
        setShuffleSignal((s) => s + 1);
      }
      handleShuffle();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleShuffle, isActive, lightboxUid]);

  const auroraPalette = CATEGORY_AURORA_PALETTES[activeTab];
  const isBentoAspect = aspectRatio === "16:9" || aspectRatio === "16:10";
  const showHeroSkeleton = aspectRatio !== "9:19.5" && viewMode === "collection";

  // Select up to 4 diverse showcase items from the top 10 visible cards for the Cinema Hero Theater
  // and exclude them cleanly from the gallery grid below (zero duplicates, zero slide-switch grid jump).
  const { showHeroSpotlight, heroItems, gridCards } = useMemo(() => {
    const canShowHero =
      viewMode === "collection" &&
      aspectRatio !== "9:19.5" &&
      visibleCards.length >= 4;

    if (!canShowHero) {
      return {
        showHeroSpotlight: false,
        heroItems: [] as CuratedCardItem[],
        gridCards: visibleCards,
      };
    }

    const targetHeroCount = visibleCards.length >= 8 ? 4 : 1;
    const pool = visibleCards.slice(0, Math.min(10, visibleCards.length));
    const picked: CuratedCardItem[] = [];
    const seenProviders = new Set<ProviderId>();
    const seenUids = new Set<string>();

    // Pass 1: prefer distinct providers among the top 10 so Hero Theater showcases multi-source curation
    for (const item of pool) {
      if (picked.length >= targetHeroCount) break;
      if (!seenProviders.has(item.candidate.provider)) {
        seenProviders.add(item.candidate.provider);
        seenUids.add(item.candidate.uid);
        picked.push(item);
      }
    }

    // Pass 2: fill any remaining slots up to targetHeroCount in top-of-feed order
    for (const item of pool) {
      if (picked.length >= targetHeroCount) break;
      if (!seenUids.has(item.candidate.uid)) {
        seenUids.add(item.candidate.uid);
        picked.push(item);
      }
    }

    // Prefer a crisp high-resolution hero as default slide 0 when available
    if (picked.length > 1) {
      const isCrispHero = (it: CuratedCardItem) =>
        Boolean(it.objectUrl || it.previewUrl) ||
        it.candidate.provider !== "wallhaven";
      if (!isCrispHero(picked[0])) {
        const crispIdx = picked.findIndex(isCrispHero);
        if (crispIdx > 0) {
          const [crisp] = picked.splice(crispIdx, 1);
          picked.unshift(crisp);
        }
      }
    }

    const heroUidSet = new Set(picked.map((it) => it.candidate.uid));
    const remaining = visibleCards.filter(
      (it) => !heroUidSet.has(it.candidate.uid)
    );

    return {
      showHeroSpotlight: true,
      heroItems: picked,
      gridCards: remaining,
    };
  }, [aspectRatio, viewMode, visibleCards]);

  const handleDockShuffle = useCallback(() => {
    if (loading || loadingMore || shuffling) return;
    setDockShuffleSpin(true);
    window.setTimeout(() => setDockShuffleSpin(false), 480);
    if (Date.now() - lastShuffleAtRef.current >= SHUFFLE_DEBOUNCE_MS) {
      setShuffleSignal((s) => s + 1);
    }
    handleShuffle();
  }, [handleShuffle, loading, loadingMore, shuffling]);

  const handleScrollToTop = useCallback(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return (
    <div
      ref={scrollContainerRef}
      className="relative flex min-w-0 w-full flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--bg-canvas)]"
    >
      {/* Gemini-Inspired Living Category-Reactive Aurora Gradient Layer */}
      <div
        aria-hidden="true"
        className="wr-aurora-layer"
        style={
          activeTab === "oled"
            ? ({ "--aurora-opacity": 0.09 } as React.CSSProperties)
            : undefined
        }
      >
        <div
          className="wr-aurora-orb wr-aurora-orb-1"
          style={{ backgroundColor: auroraPalette[0] }}
        />
        <div
          className="wr-aurora-orb wr-aurora-orb-2"
          style={{ backgroundColor: auroraPalette[1] }}
        />
        <div
          className="wr-aurora-orb wr-aurora-orb-3"
          style={{
            backgroundColor:
              hoveredAccentHex ??
              (showHeroSpotlight ? heroAccentHex : null) ??
              auroraPalette[2],
          }}
        />
      </div>

      {/* Discovery-First Typographic Navigation (Interest Bar + Mood Strip + Conditional Breadcrumb/Chips) */}
      <div className="relative z-20 w-full shrink-0">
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
            applyCollectionAwareOverrides({ toneOvr: nextTone });
          }}
          onChangeColor={handleSelectColorFilter}
          onChangeSource={(nextSrc) => {
            applyCollectionAwareOverrides({ source: nextSrc });
          }}
          onToggleSketchy={(next) => {
            applyCollectionAwareOverrides({ sketchy: next });
          }}
          onToggleStrictVerify={(next) => {
            applyCollectionAwareOverrides({ strict: next });
          }}
          onToggleSkippedDrawer={() => setShowSkippedDrawer((v) => !v)}
          onSelectTab={handleSelectTab}
          onSelectCollection={handleSelectCollection}
          onShuffle={handleShuffle}
          shuffling={shuffling}
          shuffleSignal={shuffleSignal}
          isCurating={isCurating}
          curatingProgress={curatingProgress}
        />
      </div>

      {/* Main Exhibition Wall (Row 1 starts ~160px from top on desktop, <140px on mobile!) */}
      <main className="relative z-10 mx-auto w-full min-w-0 max-w-[1600px] flex-1 bg-transparent px-4 pt-2.5 pb-10 sm:px-6 sm:pt-3 lg:px-10">
        {/* Quiet Skipped Review Drawer (hidden unless opened from Filters or Footer) */}
        {showSkippedDrawer && rejectedCards.length > 0 && (
          <section
            aria-label="Skipped wallpapers"
            className="mb-5 space-y-3 rounded-[10px] border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] p-4 shadow-[var(--popover-shadow)] backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-[13px] font-medium text-[var(--ink-primary)]">
                  Skipped during 1:1 verification ({rejectedCards.length})
                </h2>
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Restore any wallpaper to keep it and gently calibrate your filter.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close skipped review"
                onClick={() => setShowSkippedDrawer(false)}
                className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {rejectedCards.map((rc) => (
                <div
                  key={rc.candidate.uid}
                  className="flex min-w-0 items-center gap-3 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] p-2"
                >
                  <div className="h-14 w-24 shrink-0 overflow-hidden rounded-[4px] bg-[var(--card-bg)] opacity-80">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={rc.candidate.thumbUrl || rc.candidate.url}
                      alt={rc.candidate.title}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                      {rc.candidate.title}
                    </div>
                    <div className="line-clamp-2 text-[11px] text-[var(--ink-secondary)]">
                      {rc.rejectReason || "Did not meet 1:1 quality standard"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestoreRejected(rc)}
                    className="wr-press-sm inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--ink-primary)] transition-[transform,background-color,border-color,color] duration-150 hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)]"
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
          <div className="mb-4 flex min-w-0 items-center gap-2.5 rounded-[8px] border border-[var(--danger)]/30 bg-[var(--danger-dim)] px-3.5 py-2.5 text-[12.5px] text-[var(--danger)]">
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {/* Ultra-Clean Minimal Glass Status Pill Above Gallery */}
        {loading ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-3 flex min-h-7 items-center justify-between gap-3"
          >
            <div className="wr-glass-pill inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11.5px] text-[var(--ink-secondary)]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent-brass)] motion-reduce:animate-none"
              />
              <span>Curating…</span>
            </div>
          </div>
        ) : strictVerify && isAuditing ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-3 flex min-h-7 items-center justify-between gap-3"
          >
            <div
              title="Each wallpaper is inspected at full 1:1 resolution to catch blurry upscales, banding, and AI metadata before appearing."
              className="wr-glass-pill inline-flex max-w-full items-center gap-2 rounded-full px-3 py-1 text-[11.5px] text-[var(--ink-secondary)]"
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent-brass)] motion-reduce:animate-none"
              />
              <span className="shrink-0 font-medium text-[var(--ink-primary)]">
                1:1 Live
              </span>
              <span aria-hidden="true" className="text-[var(--ink-faint)]">
                ·
              </span>
              <span className="font-mono-tabular shrink-0 text-[var(--ink-primary)]">
                {visibleCards.length} ready
              </span>
              {waveTarget > 0 && (
                <>
                  <span aria-hidden="true" className="text-[var(--ink-faint)]">
                    ·
                  </span>
                  <span className="font-mono-tabular shrink-0 text-[var(--ink-muted)]">
                    {auditedInWave}/{waveTarget}
                  </span>
                </>
              )}
            </div>
          </div>
        ) : visibleCards.length > 0 ? (
          <div className="mb-3 flex min-h-7 items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                title="Each wallpaper is inspected at full 1:1 resolution to catch blurry upscales, banding, and AI metadata before appearing."
                className="wr-glass-pill inline-flex cursor-default items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] text-[var(--ink-secondary)]"
              >
                <span className="font-mono-tabular font-medium text-[var(--ink-primary)]">
                  {visibleCards.length}
                </span>
                <span>curated</span>
              </div>
              {rejectedCards.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showSkippedDrawer}
                  onClick={() => setShowSkippedDrawer((v) => !v)}
                  className="text-[11.5px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
                >
                  {showSkippedDrawer
                    ? "Hide skipped"
                    : `Review skipped (${rejectedCards.length})`}
                </button>
              )}
            </div>
            {loadingMore && (
              <div className="wr-glass-pill inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[var(--ink-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-brass)] motion-reduce:animate-none"
                />
                <span>Finding more…</span>
              </div>
            )}
          </div>
        ) : null}

        {/* Initial Prismatic Liquid-Glass Shimmer Skeletons (Hero + Grid) */}
        {loading || (strictVerify && isAuditing && visibleCards.length === 0) ? (
          <div aria-label="Preparing verified wallpapers" className="w-full min-w-0">
            {showHeroSkeleton && (
              <div
                aria-hidden="true"
                className="wr-shimmer relative mb-5 aspect-[16/10] w-full overflow-hidden rounded-[18px] bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] sm:mb-7 sm:aspect-[21/9] sm:rounded-[22px] lg:max-h-[500px]"
              />
            )}
            <div
              className={`grid w-full min-w-0 grid-flow-dense ${
                aspectRatio === "9:19.5" ? "gap-3 sm:gap-5" : "gap-4 sm:gap-5"
              } ${gridColsClass(aspectRatio)}`}
            >
              {Array.from({ length: aspectRatio === "21:9" ? 6 : 9 }).map((_, idx) => {
                const isBentoSkeleton =
                  !showHeroSkeleton && idx === 0 && isBentoAspect;
                return (
                  <div
                    key={idx}
                    className={`wr-shimmer relative min-w-0 overflow-hidden bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] ${
                      isBentoSkeleton
                        ? "rounded-[14px] sm:col-span-2 lg:col-span-2 lg:row-span-2"
                        : "rounded-[12px]"
                    }`}
                  >
                    <div
                      className={
                        isBentoSkeleton
                          ? `h-full ${aspectCardClass(aspectRatio)} lg:aspect-auto lg:h-full`
                          : aspectCardClass(aspectRatio)
                      }
                    >
                      {isBentoSkeleton && (
                        <div
                          aria-hidden="true"
                          className={`hidden w-full lg:block ${aspectCardClass(aspectRatio)}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : !isAuditing && visibleCards.length === 0 ? (
          error ? (
            <div className="flex flex-col items-center justify-center gap-4 py-24 text-center">
              <div className="space-y-1.5">
                <h2 className="font-serif text-[22px] font-normal text-[var(--ink-primary)]">
                  Couldn&apos;t load wallpapers right now.
                </h2>
                <p className="mx-auto max-w-md text-[13px] text-[var(--ink-secondary)]">
                  An upstream gallery source timed out or rate-limited this request.
                </p>
              </div>
              <button
                type="button"
                onClick={() => reloadWithOverrides()}
                className="wr-press wr-cta-shine inline-flex items-center gap-1.5 rounded-[7px] bg-[var(--cta-bg)] px-4 py-2 text-[12.5px] font-medium text-[var(--cta-ink)] hover:opacity-90"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Try again</span>
              </button>
            </div>
          ) : (() => {
            const activeResLabels = getMinResolutionTierLabels(aspectRatio, minResolution);
            const fallbackResLabels = getMinResolutionTierLabels(aspectRatio, "2k");
            return (
          <div className="flex flex-col items-center justify-center gap-4 py-24 text-center">
            <div className="space-y-1.5">
              <h2 className="font-serif text-[22px] font-normal text-[var(--ink-primary)]">
                Nothing met the {activeResLabels.summary} standard here.
              </h2>
              <p className="mx-auto max-w-md text-[13px] text-[var(--ink-secondary)]">
                {minResolution === "4k"
                  ? `Try a broader phrase, switch moods, or include ${fallbackResLabels.primary}.`
                  : "Try a broader phrase or switch moods."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {minResolution === "4k" && (
                <button
                  type="button"
                  onClick={() => handleChangeMinResolution("2k")}
                  className="wr-press wr-cta-shine rounded-[7px] bg-[var(--cta-bg)] px-4 py-2 text-[12.5px] font-medium text-[var(--cta-ink)] hover:opacity-90"
                >
                  Include {fallbackResLabels.primary}
                </button>
              )}
              {hasNonDefaultFilters && (
                <button
                  type="button"
                  onClick={handleResetFilterOverrides}
                  className="wr-press wr-cta-shine rounded-[7px] border border-[var(--border-visible)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-hover)]"
                >
                  Reset filters
                </button>
              )}
              {rejectedCards.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSkippedDrawer(true)}
                  className="wr-press rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  Review skipped ({rejectedCards.length})
                </button>
              )}
            </div>
          </div>
            );
          })()
        ) : (
          <>
            {/* Flagship Cinema Spotlight Hero Theater (Living Spatial Ambient Bleed) */}
            {showHeroSpotlight && heroItems.length > 0 && (
              <HeroSpotlight
                items={heroItems}
                aspectRatio={aspectRatio}
                pinnedUids={pinnedUids}
                downloadingUid={downloadingUid}
                getCardRef={getCardRefCallback}
                onActiveAccent={setHeroAccentHex}
                onOpen={openCardLightbox}
                onSave={handleSaveCard}
                onDownload={handleDownloadFromCard}
              />
            )}

            {/* Zero-Chrome Architectural Bento Gallery Grid (Museum Spotlight Hover Dimming) */}
            <div
              className={`wr-gallery-grid grid w-full min-w-0 grid-flow-dense ${
                aspectRatio === "9:19.5" ? "gap-3 sm:gap-5" : "gap-4 sm:gap-5"
              } ${gridColsClass(aspectRatio)}`}
            >
              {gridCards.map((item, idx) => (
                <WallpaperCard
                  key={item.candidate.uid}
                  item={item}
                  aspectRatio={aspectRatio}
                  isPinned={pinnedUids.has(item.candidate.uid)}
                  isDownloading={downloadingUid === item.candidate.uid}
                  eager={idx < 6}
                  featured={
                    isBentoAspect &&
                    (showHeroSpotlight
                      ? (idx === 3 && gridCards.length >= 6) ||
                        (idx === 11 && gridCards.length >= 14)
                      : idx === 0 && gridCards.length >= 3)
                  }
                  index={idx}
                  onHoverAccent={setHoveredAccentHex}
                  cardRef={getCardRefCallback(item.candidate.uid)}
                  onOpen={openCardLightbox}
                  onSave={handleSaveCard}
                  onDownload={handleDownloadFromCard}
                  onSimilar={handleMoreLikeThis}
                  onHide={handleHideFromCard}
                />
              ))}

              {/* Up to 3 prismatic liquid-glass trailing shimmer frames while active 1:1 wave streams in */}
              {strictVerify &&
                isAuditing &&
                Array.from({
                  length: Math.min(
                    3,
                    Math.max(
                      1,
                      remainingInWave > 0 ? remainingInWave : unqueuedPendingCount || 3
                    )
                  ),
                }).map((_, idx) => (
                  <div
                    key={`trailing-ph-${idx}`}
                    aria-hidden="true"
                    className="wr-shimmer relative min-w-0 overflow-hidden rounded-[12px] bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)]"
                  >
                    <div className={aspectCardClass(aspectRatio)} />
                  </div>
                ))}
            </div>

            {/* Invisible Lookahead Sentinel (800px rootMargin: queues next 12 local pending cards before network page+1) */}
            <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

            {/* Calm Gallery Footer: Load More + Whisper-Quiet Filtered Review + Pexels Credit */}
            {(() => {
              const showLoadControl =
                loadingMore ||
                (!isAuditing &&
                  (hasMore || (strictVerify && unqueuedPendingCount > 0)));
              const showSkippedControl = rejectedCards.length > 0;
              if (!showLoadControl && !showSkippedControl && !hasPexelsVisible) {
                return null;
              }
              return (
                <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pt-8 pb-4 text-[12.5px] text-[var(--ink-muted)]">
                  {loadingMore ? (
                    <span className="inline-flex items-center gap-2 text-[var(--ink-secondary)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Loading more…</span>
                    </span>
                  ) : !isAuditing &&
                    (hasMore || (strictVerify && unqueuedPendingCount > 0)) ? (
                    <button
                      type="button"
                      onClick={handleFooterLoadMore}
                      className="wr-press wr-cta-shine rounded-[8px] border border-[var(--border-visible)] bg-[var(--bg-surface)] px-5 py-2 text-[12.5px] font-medium text-[var(--ink-primary)] shadow-sm hover:bg-[var(--bg-surface-hover)]"
                    >
                      Load more wallpapers
                    </button>
                  ) : null}

                  {showLoadControl && showSkippedControl && (
                    <span aria-hidden="true" className="text-[var(--ink-faint)]">
                      ·
                    </span>
                  )}

                  {showSkippedControl && (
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
                      className="text-[12px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
                    >
                      <span className="font-mono-tabular">{rejectedCards.length}</span>{" "}
                      filtered out · Review
                    </button>
                  )}

                  {hasPexelsVisible && (showLoadControl || showSkippedControl) && (
                    <span aria-hidden="true" className="text-[var(--ink-faint)]">
                      ·
                    </span>
                  )}

                  {hasPexelsVisible && (
                    <a
                      href="https://www.pexels.com"
                      target="_blank"
                      rel="noopener"
                      className="text-[12px] text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-4 transition-colors hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-secondary)]"
                    >
                      Photos provided by Pexels
                    </a>
                  )}
                </footer>
              );
            })()}
          </>
        )}
      </main>

      {/* Floating Bottom-Right Quick Dock on Scroll (Shuffle + Back to Top) */}
      <div
        aria-hidden={!showScrollDock || Boolean(lightboxItem) || visibleCards.length === 0}
        className={`wr-glass-pill fixed right-5 bottom-5 z-30 flex items-center gap-1 rounded-full p-1.5 shadow-[0_14px_38px_rgba(0,0,0,0.42)] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          showScrollDock && !lightboxItem && visibleCards.length > 0
            ? "pointer-events-auto translate-y-0 opacity-100"
            : "pointer-events-none translate-y-3 opacity-0"
        }`}
      >
        <button
          type="button"
          tabIndex={showScrollDock && !lightboxItem ? 0 : -1}
          disabled={loading || loadingMore || shuffling}
          aria-label="Shuffle wallpapers"
          title="Shuffle (R)"
          onClick={handleDockShuffle}
          className="wr-press-sm flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-[transform,background-color,color] duration-150 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]"
        >
          <Shuffle
            className={`h-4 w-4 ${dockShuffleSpin || shuffling ? "wr-spin-once" : ""}`}
          />
        </button>

        <span aria-hidden="true" className="h-4 w-px bg-[var(--border-subtle)]" />

        <button
          type="button"
          tabIndex={showScrollDock && !lightboxItem ? 0 : -1}
          aria-label="Back to top"
          title="Back to top"
          onClick={handleScrollToTop}
          className="wr-press-sm flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-[transform,background-color,color] duration-150 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </div>

      {/* Sleek Frosted Loading Modal for Deep-Linked Shareable Wallpapers */}
      {deepLinkLoading && !lightboxItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Loading shared wallpaper"
          onClick={closeCardLightbox}
          className="wr-lightbox-enter fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-stage)]/94 p-6 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={closeCardLightbox}
            aria-label="Close shared wallpaper"
            title="Close (Esc)"
            className="wr-press fixed top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md hover:border-white/30 hover:bg-[#11100F]/95"
          >
            <X className="h-4 w-4" strokeWidth={1.65} />
          </button>
          <div
            onClick={(e) => e.stopPropagation()}
            className="wr-glass-dock flex items-center gap-3 rounded-full border border-white/15 px-5 py-3 text-[13px] text-[#F4F1EC] shadow-[var(--popover-shadow)]"
          >
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-brass)]" />
            <span>Loading shared wallpaper…</span>
          </div>
        </div>
      )}

      {/* Full-Screen Viewing Room Lightbox */}
      {lightboxItem && (
        <WallpaperLightbox
          item={lightboxItem}
          isPinned={pinnedUids.has(lightboxItem.candidate.uid)}
          downloading={downloadingUid === lightboxItem.candidate.uid}
          mlScanning={mlScanningUid === lightboxItem.candidate.uid}
          hasPrev={lightboxIdx > 0}
          hasNext={lightboxIdx >= 0 && lightboxIdx < visibleCards.length - 1}
          onPrev={() => {
            if (lightboxIdx > 0) {
              if (!lightboxEngagedUidsRef.current.has(lightboxItem.candidate.uid)) {
                lightboxClosedUidsRef.current.add(lightboxItem.candidate.uid);
              }
              stepLightboxToItem(visibleCards[lightboxIdx - 1]);
            }
          }}
          onNext={() => {
            if (lightboxIdx >= 0 && lightboxIdx < visibleCards.length - 1) {
              if (!lightboxEngagedUidsRef.current.has(lightboxItem.candidate.uid)) {
                lightboxClosedUidsRef.current.add(lightboxItem.candidate.uid);
              }
              stepLightboxToItem(visibleCards[lightboxIdx + 1]);
            }
          }}
          onClose={closeCardLightbox}
          onDownload={(it, zoomMs) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            void handleDownloadCard(it, zoomMs);
          }}
          onDownloadCropped={(it, ar, zoomMs) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            void handleDownloadCropped(it, ar, zoomMs);
          }}
          onTogglePin={(it, zoomMs) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            handleSaveCard(it, zoomMs);
          }}
          onBlockWithReason={(it, reason, zoomMs, autoAdv) =>
            handleBlockWithReason(it, reason, zoomMs, autoAdv)
          }
          onGreatWallpaper={(it, zoomMs) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            handleGreatCard(it, zoomMs);
          }}
          onVerifyNow={(it) => {
            updateCardByUid(it.candidate.uid, (c) => ({
              ...c,
              status: "pending",
            }));
            window.setTimeout(() => enqueueUid(it.candidate.uid, true), 10);
          }}
          onScanWithMl={(it) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            void handleScanWithMl(it);
          }}
          onMoreLikeThis={(it) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            handleMoreLikeThis(it, { fromLightbox: true });
          }}
          onClickTag={(tag) => {
            lightboxEngagedUidsRef.current.add(lightboxItem.candidate.uid);
            deepLinkAbortRef.current?.abort();
            setDeepLinkLoading(false);
            setLightboxUid(null);
            handleSubmitSearch(tag);
          }}
          onClickColor={(hex) => {
            lightboxEngagedUidsRef.current.add(lightboxItem.candidate.uid);
            deepLinkAbortRef.current?.abort();
            setDeepLinkLoading(false);
            setLightboxUid(null);
            handleSelectColorFilter(hex, "push");
          }}
          onOpenInDarkroom={(it) => {
            lightboxEngagedUidsRef.current.add(it.candidate.uid);
            deepLinkAbortRef.current?.abort();
            setDeepLinkLoading(false);
            setLightboxUid(null);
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
          onShareCopied={() => onNotify("Shareable link copied")}
        />
      )}
    </div>
  );
}
