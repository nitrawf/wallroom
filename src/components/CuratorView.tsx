"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpDown,
  Ban,
  Bookmark,
  BookmarkCheck,
  Camera,
  ChevronDown,
  ChevronUp,
  Download,
  Filter,
  Flame,
  Loader2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  WallpaperLightbox,
  type CuratedCardItem,
} from "@/components/WallpaperLightbox";
import {
  evaluateCandidateWithLearning,
  getLearnedThresholdsForProfile,
  recordExplicitFeedback,
  recordImplicitFeedback,
  recordSessionPairwise,
  upgradeFeedbackReason,
} from "@/lib/learning/engine";
import { hammingDistance, isEntryBlocked } from "@/lib/storage";
import { auditBlobInWorker } from "@/lib/workerClient";
import type {
  AspectRatioId,
  BlocklistState,
  DiscoverFilteredStats,
  DiscoverResponse,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  MediaProfile,
  MediaProfileFilter,
  ProviderId,
  QualityReport,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";

interface CuratorViewProps {
  isActive: boolean;
  learningRevision: number;
  pinnedUids: Set<string>;
  blocklist: BlocklistState;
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

const QUICK_PROMPTS: Array<{
  label: string;
  query: string;
  profile?: MediaProfileFilter;
  tone?: ToneFilter;
}> = [
  { label: "Alpine Mist", query: "misty mountains", profile: "photo" },
  { label: "Anime Scenery", query: "anime night sky", profile: "anime" },
  { label: "Museum Art", query: "impressionist landscape painting", profile: "art" },
  { label: "Brutalist", query: "concrete architecture", profile: "photo" },
  { label: "Tokyo Rain", query: "tokyo rain night", profile: "photo", tone: "dark" },
  { label: "Deep Space", query: "webb nebula", profile: "photo", tone: "dark" },
  { label: "OLED Minimal", query: "minimalist abstract", profile: "digital", tone: "oled" },
  { label: "Ukiyo-e", query: "ukiyo-e woodblock", profile: "art" },
];

const MEDIA_PROFILE_OPTIONS: Array<{ id: MediaProfileFilter; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "photo", label: "Photos" },
  { id: "anime", label: "Anime" },
  { id: "art", label: "Fine Art" },
  { id: "digital", label: "Digital / 3D" },
];

const ASPECT_OPTIONS: Array<{ id: AspectRatioId; label: string }> = [
  { id: "16:9", label: "16:9 Desktop" },
  { id: "16:10", label: "16:10 Laptop" },
  { id: "21:9", label: "21:9 Ultrawide" },
  { id: "9:19.5", label: "Phone" },
];

const TONE_OPTIONS: Array<{ id: ToneFilter; label: string }> = [
  { id: "any", label: "Any Tone" },
  { id: "dark", label: "Dark" },
  { id: "oled", label: "Pure Black" },
  { id: "light", label: "Light" },
];

const COLOR_SWATCHES = [
  "#000000",
  "#1d3557",
  "#0099cc",
  "#2a9d8f",
  "#e76f51",
  "#9b5de5",
  "#f4a261",
  "#f2efe9",
];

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

const MAX_BLOB_LRU = 4;

function aspectCardClass(aspect: AspectRatioId): string {
  switch (aspect) {
    case "21:9":
      return "aspect-[21/9]";
    case "9:19.5":
      return "aspect-[9/16]";
    case "16:10":
      return "aspect-[16/10]";
    case "16:9":
    default:
      return "aspect-video";
  }
}

function gridColsClass(aspect: AspectRatioId): string {
  if (aspect === "9:19.5") {
    return "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";
  }
  if (aspect === "21:9") {
    return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
  }
  return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4";
}

const CAMERA_BRAND_MAP: Record<string, string> = {
  olympus: "Olympus",
  nikon: "Nikon",
  sony: "Sony",
  canon: "Canon",
  fujifilm: "Fujifilm",
  panasonic: "Panasonic",
  pentax: "Pentax",
  leica: "Leica",
  hasselblad: "Hasselblad",
  ricoh: "Ricoh",
  sigma: "Sigma",
  kodak: "Kodak",
  minolta: "Minolta",
  samsung: "Samsung",
  apple: "Apple",
  google: "Google",
  phase: "Phase",
};

const SONY_ILCE_MAP: Record<string, string> = {
  "1": "A1",
  "9": "A9",
  "9M2": "A9 II",
  "9M3": "A9 III",
  "7": "A7",
  "7M2": "A7 II",
  "7M3": "A7 III",
  "7M4": "A7 IV",
  "7C": "A7C",
  "7CM2": "A7C II",
  "7CR": "A7CR",
  "7R": "A7R",
  "7RM2": "A7R II",
  "7RM3": "A7R III",
  "7RM3A": "A7R III",
  "7RM4": "A7R IV",
  "7RM4A": "A7R IV",
  "7RM5": "A7R V",
  "7S": "A7S",
  "7SM2": "A7S II",
  "7SM3": "A7S III",
};

function formatCameraLabel(raw: string): string {
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return "";

  let s = trimmed
    .replace(
      /\b(?:IMAGING\s+CORP(?:ORATION)?|OPTICAL\s+CO\.?,?\s*LTD|CAMERA\s+AG|IMAGING\s+COMPANY,?\s*LTD|DIGITAL\s+SOLUTIONS|CORPORATION|CORP|CO\.?,?\s*LTD|INC|LTD)\b\.?/gi,
      " "
    )
    .replace(/[.,]+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!s) return trimmed;

  const tokens = s.split(" ").filter(Boolean);
  // Deduplicate repeated leading manufacturer tokens (e.g. "NIKON NIKON D800")
  if (tokens.length >= 2 && tokens[0].toLowerCase() === tokens[1].toLowerCase()) {
    tokens.splice(1, 1);
  }
  if (
    tokens.length >= 2 &&
    tokens[0].toLowerCase() === "ricoh" &&
    tokens[1].toLowerCase() === "pentax"
  ) {
    tokens.shift();
  }
  if (
    tokens.length >= 2 &&
    tokens[0].toLowerCase() === "om" &&
    tokens[1].toLowerCase().startsWith("om-")
  ) {
    tokens.shift();
  }

  if (tokens.length > 0) {
    const mapped = CAMERA_BRAND_MAP[tokens[0].toLowerCase()];
    if (mapped) {
      tokens[0] = mapped;
    }
  }

  s = tokens.join(" ");

  // Compact, human-readable model normalization
  s = s.replace(/^Sony\s+DSC-/i, "Sony ");
  s = s.replace(/^Sony\s+ILCE-([A-Z0-9]+)\b/i, (_, code: string) => {
    const upper = code.toUpperCase();
    if (SONY_ILCE_MAP[upper]) return `Sony ${SONY_ILCE_MAP[upper]}`;
    if (/^\d{4}$/.test(upper)) return `Sony A${upper}`;
    return `Sony ILCE-${upper}`;
  });
  s = s.replace(/^Canon\s+EOS\s+/i, "Canon ");
  s = s.replace(/\bMark\s+([IVX\d]+)\b/gi, "Mk $1");
  s = s.replace(/([A-Za-z0-9])Mark\s*([IVX\d]+)\b/g, "$1 Mk $2");
  s = s.replace(/^Panasonic\s+(?:DMC|DC)-/i, "Panasonic ");

  return s.replace(/\s+/g, " ").trim() || trimmed;
}

function formatResolutionBadge(
  width?: number,
  height?: number,
  fallbackHint?: string
): { tier: string | null; dims: string } | null {
  let w = width;
  let h = height;
  if ((!w || !h) && fallbackHint) {
    const m = /(\d{3,5})\s*[x×]\s*(\d{3,5})/i.exec(fallbackHint);
    if (m) {
      w = Number(m[1]);
      h = Number(m[2]);
    }
  }
  if (!w || !h) {
    return fallbackHint ? { tier: null, dims: fallbackHint } : null;
  }

  const longEdge = Math.max(w, h);
  const shortEdge = Math.min(w, h);
  let tier: string | null = null;
  if (longEdge >= 7600) {
    tier = "8K";
  } else if (longEdge >= 6000) {
    tier = "6K";
  } else if (longEdge >= 5000) {
    tier = "5K";
  } else if (longEdge >= 3800 && shortEdge >= 2000) {
    tier = "4K";
  } else if (longEdge >= 2560 && longEdge < 3200 && shortEdge >= 1400) {
    tier = "2K";
  }

  return { tier, dims: `${w}×${h}` };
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

/**
 * Fetch image bytes via Direct CORS first for Wikimedia/NASA/Unsplash/Pexels/Cleveland
 * (saving 60-80% Vercel proxy bandwidth!), falling back cleanly to /api/proxy for
 * Wallhaven/Konachan or on CORS failure.
 */
async function fetchCandidateBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = "";
  }

  if (DIRECT_CORS_HOSTS.has(host)) {
    try {
      const directRes = await fetch(url, { mode: "cors", signal });
      if (directRes.ok) {
        return await directRes.blob();
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through cleanly to same-origin /api/proxy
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

export function CuratorView({
  isActive,
  learningRevision,
  pinnedUids,
  blocklist,
  onTogglePin,
  onBlock,
  onOpenInDarkroom,
  onFeedbackRecorded,
  onNotify,
}: CuratorViewProps) {
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [mediaProfile, setMediaProfile] = useState<MediaProfileFilter>("auto");
  const [resolvedProfile, setResolvedProfile] = useState<MediaProfile>("photo");
  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>("16:9");
  const [minResolution, setMinResolution] = useState<ResolutionTier>("4k");
  const [tone, setTone] = useState<ToneFilter>("any");
  const [colorHex, setColorHex] = useState<string>("");
  const [sourceFilter, setSourceFilter] = useState<ProviderId | "all">("all");
  const [strictVerify, setStrictVerify] = useState(true);
  const [allowSketchy, setAllowSketchy] = useState(false);
  const [likeWallhavenId, setLikeWallhavenId] = useState<string | null>(null);

  const [cards, setCards] = useState<CuratedCardItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [serverStats, setServerStats] = useState<DiscoverFilteredStats | null>(null);
  const [keyedAvailable, setKeyedAvailable] = useState({
    wallhavenKey: false,
    pexels: false,
    unsplash: false,
  });

  const [showFilteredDrawer, setShowFilteredDrawer] = useState(false);
  const [lightboxUid, setLightboxUid] = useState<string | null>(null);
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);
  const [hasUnsortedScores, setHasUnsortedScores] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchGenRef = useRef(0);
  const sessionIdRef = useRef(`sess-${Date.now()}`);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  // Strict 4-entry LRU for verified Blobs + Object URLs (prevents RAM bloat!)
  const blobLruRef = useRef<Map<string, { blob: Blob; objectUrl: string }>>(new Map());
  const seenDhashesRef = useRef<Array<{ uid: string; dhash: string }>>([]);
  const blocklistRef = useRef(blocklist);
  blocklistRef.current = blocklist;
  const cardsRef = useRef<CuratedCardItem[]>([]);
  cardsRef.current = cards;

  // Viewport-first priority queue + Impression tracker (for Joachims pairwise prefs)
  const pendingQueueRef = useRef<string[]>([]);
  const inFlightSetRef = useRef<Set<string>>(new Set());
  const activeWorkersRef = useRef(0);
  const impressedUidsRef = useRef<Set<string>>(new Set());
  const lightboxClosedUidsRef = useRef<Set<string>>(new Set());
  const impressionTimersRef = useRef<Map<string, number>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const cardNodeMapRef = useRef<Map<string, HTMLElement>>(new Map());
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
    mediaProfile: "auto",
    query: "",
    strict: true,
  });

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
    return () => {
      verifyAbortRef.current?.abort();
      clearBlobLru();
      observerRef.current?.disconnect();
      for (const t of impressionTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      impressionTimersRef.current.clear();
    };
  }, [clearBlobLru]);

  // Verify a single wallpaper inside Web Worker (OffscreenCanvas ~3.5 MiB peak RAM!)
  const verifyUid = useCallback(
    async (uid: string) => {
      const vp = verifyParamsRef.current;
      const signal = verifyAbortRef.current?.signal;
      if (!signal || signal.aborted || searchGenRef.current !== vp.gen) return;

      const card = cardsRef.current.find((c) => c.candidate.uid === uid);
      if (!card || card.status !== "pending") return;

      const cand = card.candidate;
      setCards((prev) =>
        prev.map((c) =>
          c.candidate.uid === uid ? { ...c, status: "verifying", rejectReason: undefined } : c
        )
      );

      try {
        const blob = await fetchCandidateBlob(cand.url, signal);
        if (signal.aborted || searchGenRef.current !== vp.gen) return;

        const minDims = RESOLUTION_MIN_DIMS[vp.minResolution][vp.aspectRatio];
        const targetProf: MediaProfile =
          vp.mediaProfile !== "auto"
            ? vp.mediaProfile
            : cand.provenance?.detectedProfile ?? resolvedProfile;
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

        if (signal.aborted || searchGenRef.current !== vp.gen) return;

        // 1. Persistent blocklist check by perceptual dHash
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

        // 2. Session perceptual duplicate check (Hamming <= 8)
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

        // 3. Apply self-learning entity reputation + personal taste reranker
        const learningAdj = await evaluateCandidateWithLearning(cand, report);
        if (signal.aborted || searchGenRef.current !== vp.gen) return;

        // Hard rejection (pixel gate OR learned repeat-AI-uploader block) — NEVER retain Blob!
        if (report.rejected || report.verdict === "rejected" || learningAdj.entityAutoReject) {
          setCards((prev) =>
            prev.map((c) =>
              c.candidate.uid === uid
                ? {
                    ...c,
                    status: "rejected",
                    report,
                    learningAdj,
                    rejectReason: learningAdj.entityAutoReject
                      ? learningAdj.entityCautionNote || "Blocked by learned uploader reputation"
                      : report.rejectReason || "Did not pass quality filter",
                  }
                : c
            )
          );
          return;
        }

        if (report.dhash && report.dhash !== "0000000000000000") {
          seenDhashesRef.current.push({ uid, dhash: report.dhash });
        }

        const objectUrl = putBlobInLru(uid, blob);
        const nextStatus =
          report.verdict === "caution" || Boolean(learningAdj.entityCautionNote)
            ? "caution"
            : "verified";

        setHasUnsortedScores(true);
        setCards((prev) =>
          prev.map((c) =>
            c.candidate.uid === uid
              ? {
                  ...c,
                  status: nextStatus,
                  report,
                  learningAdj,
                  objectUrl,
                  rejectReason: undefined,
                }
              : c
          )
        );
      } catch (err) {
        if (signal.aborted || searchGenRef.current !== vp.gen) return;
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
    [putBlobInLru, resolvedProfile]
  );

  // Drain viewport-prioritized verification queue (concurrency = 2, pauses when tab hidden!)
  const pumpQueue = useCallback(() => {
    if (!isActiveRef.current) return;
    const signal = verifyAbortRef.current?.signal;
    if (!signal || signal.aborted) return;

    while (activeWorkersRef.current < 2 && pendingQueueRef.current.length > 0) {
      const nextUid = pendingQueueRef.current.shift()!;
      if (inFlightSetRef.current.has(nextUid)) continue;
      const card = cardsRef.current.find((c) => c.candidate.uid === nextUid);
      if (!card || card.status !== "pending") continue;

      inFlightSetRef.current.add(nextUid);
      activeWorkersRef.current++;
      void verifyUid(nextUid).finally(() => {
        inFlightSetRef.current.delete(nextUid);
        activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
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

  // Resume queue automatically when switching back to Curate tab
  useEffect(() => {
    if (isActive) pumpQueue();
  }, [isActive, pumpQueue]);

  // Re-evaluate scores when learning model is edited in Learning Inspector
  useEffect(() => {
    if (learningRevision === 0) return;
    let alive = true;
    void (async () => {
      const updated = await Promise.all(
        cardsRef.current.map(async (c) => {
          if (!c.report) return c;
          const adj = await evaluateCandidateWithLearning(c.candidate, c.report);
          return { ...c, learningAdj: adj };
        })
      );
      if (alive) setCards(updated);
    })();
    return () => {
      alive = false;
    };
  }, [learningRevision]);

  // IntersectionObserver: verify visible cards first + record genuine >=1s viewport impressions
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const uid = (entry.target as HTMLElement).dataset.uid;
          if (!uid) continue;
          if (entry.isIntersecting) {
            if (verifyParamsRef.current.strict) {
              enqueueUid(uid, false);
            }
            if (!impressedUidsRef.current.has(uid) && !impressionTimersRef.current.has(uid)) {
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
      },
      { rootMargin: "200px 0px", threshold: 0.25 }
    );
    observerRef.current = obs;
    for (const el of cardNodeMapRef.current.values()) {
      obs.observe(el);
    }
    return () => obs.disconnect();
  }, [enqueueUid]);

  const registerCardRef = useCallback(
    (uid: string) => (el: HTMLElement | null) => {
      const prev = cardNodeMapRef.current.get(uid);
      if (prev && prev !== el) {
        observerRef.current?.unobserve(prev);
        cardNodeMapRef.current.delete(uid);
      }
      if (el) {
        cardNodeMapRef.current.set(uid, el);
        observerRef.current?.observe(el);
      }
    },
    []
  );

  // Sync filters to browser URL query params cleanly (shareable links & refresh persistence)
  const syncUrlParams = useCallback(
    (p: {
      query: string;
      profile: MediaProfileFilter;
      aspect: AspectRatioId;
      minRes: ResolutionTier;
      tone: ToneFilter;
      color: string;
    }) => {
      if (typeof window === "undefined") return;
      const sp = new URLSearchParams();
      if (p.query.trim()) sp.set("q", p.query.trim());
      if (p.profile !== "auto") sp.set("type", p.profile);
      if (p.aspect !== "16:9") sp.set("aspect", p.aspect);
      if (p.minRes !== "4k") sp.set("res", p.minRes);
      if (p.tone !== "any") sp.set("tone", p.tone);
      if (p.color) sp.set("color", p.color.replace(/^#/, ""));
      const qs = sp.toString();
      const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      window.history.replaceState(null, "", nextUrl);
    },
    []
  );

  // Fetch curated candidates via GET /api/discover (real Vercel Edge CDN caching!)
  const fetchSearch = useCallback(
    async (params: {
      query: string;
      profile: MediaProfileFilter;
      aspect: AspectRatioId;
      minRes: ResolutionTier;
      tone: ToneFilter;
      color: string;
      source: ProviderId | "all";
      strict: boolean;
      sketchy: boolean;
      likeId: string | null;
      targetPage: number;
      append: boolean;
    }) => {
      const gen = params.append ? searchGenRef.current : ++searchGenRef.current;
      if (!params.append) {
        verifyAbortRef.current?.abort();
        verifyAbortRef.current = new AbortController();
        pendingQueueRef.current = [];
        inFlightSetRef.current.clear();
        activeWorkersRef.current = 0;
        seenDhashesRef.current = [];
        impressedUidsRef.current.clear();
        lightboxClosedUidsRef.current.clear();
        sessionIdRef.current = `sess-${Date.now()}-${gen}`;
        clearBlobLru();
        setLoading(true);
        setShowFilteredDrawer(false);
        setHasUnsortedScores(false);
        syncUrlParams({
          query: params.query,
          profile: params.profile,
          aspect: params.aspect,
          minRes: params.minRes,
          tone: params.tone,
          color: params.color,
        });
      } else {
        if (!verifyAbortRef.current || verifyAbortRef.current.signal.aborted) {
          verifyAbortRef.current = new AbortController();
        }
        setLoadingMore(true);
      }

      verifyParamsRef.current = {
        gen,
        tone: params.tone,
        minResolution: params.minRes,
        aspectRatio: params.aspect,
        mediaProfile: params.profile,
        query: params.query.trim(),
        strict: params.strict,
      };

      const signal = verifyAbortRef.current.signal;
      setError(null);

      try {
        const sp = new URLSearchParams();
        if (params.query.trim()) sp.set("q", params.query.trim());
        sp.set("aspectRatio", params.aspect);
        sp.set("minResolution", params.minRes);
        sp.set("tone", params.tone);
        sp.set("mediaProfile", params.profile);
        if (params.color) sp.set("colorHex", params.color.replace(/^#/, ""));
        if (params.source !== "all") sp.set("sources", params.source);
        if (params.sketchy) sp.set("allowSketchy", "true");
        if (params.likeId) sp.set("likeWallhavenId", params.likeId);
        sp.set("page", String(params.targetPage));
        sp.set("strictAiFilter", "true");
        sp.set("limit", "18");

        const res = await fetch(`/api/discover?${sp.toString()}`, { signal });
        if (!res.ok) {
          throw new Error(`Search failed (HTTP ${res.status})`);
        }
        const data = (await res.json()) as DiscoverResponse;
        if (searchGenRef.current !== gen) return;

        setKeyedAvailable(data.keyedProvidersAvailable);
        setWarnings(data.warnings || []);
        setHasMore(Boolean(data.hasMore));
        setPage(params.targetPage);
        if (data.resolvedMediaProfile) {
          setResolvedProfile(data.resolvedMediaProfile);
        }
        setServerStats((prev) =>
          params.append && prev && data.filteredStats
            ? {
                aiBlocked: prev.aiBlocked + data.filteredStats.aiBlocked,
                lowResOrDensity:
                  prev.lowResOrDensity + data.filteredStats.lowResOrDensity,
                nonWallpaper: prev.nonWallpaper + data.filteredStats.nonWallpaper,
                totalScanned: prev.totalScanned + data.filteredStats.totalScanned,
              }
            : data.filteredStats ?? null
        );

        const existingUids = params.append
          ? new Set(cardsRef.current.map((x) => x.candidate.uid))
          : new Set<string>();
        const freshCandidates = (data.candidates || []).filter(
          (c) =>
            !existingUids.has(c.uid) &&
            !isEntryBlocked(blocklistRef.current, { uid: c.uid })
        );

        const freshItems: CuratedCardItem[] = freshCandidates.map((candidate) => ({
          candidate,
          status: "pending",
        }));

        if (params.append) {
          setCards((prev) => [...prev, ...freshItems]);
        } else {
          setCards(freshItems);
        }

        // Immediately queue top 6 above-the-fold cards; remaining cards queue as IntersectionObserver sees them
        if (params.strict && freshCandidates.length > 0) {
          const initialBatch = freshCandidates.slice(0, 6);
          for (const c of initialBatch) {
            pendingQueueRef.current.push(c.uid);
          }
          // Let React commit cardsRef cleanly before pumping
          window.setTimeout(() => pumpQueue(), 20);
        }
      } catch (err) {
        if (signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to search wallpapers.");
      } finally {
        if (searchGenRef.current === gen) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [clearBlobLru, pumpQueue, syncUrlParams]
  );

  // Boot from URL params if present, otherwise curated home feed
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    const q = sp.get("q") || "";
    const type = (sp.get("type") as MediaProfileFilter) || "auto";
    const aspect = (sp.get("aspect") as AspectRatioId) || "16:9";
    const res = (sp.get("res") as ResolutionTier) || "4k";
    const t = (sp.get("tone") as ToneFilter) || "any";
    const col = sp.get("color") ? `#${sp.get("color")!.replace(/^#/, "")}` : "";

    setQueryInput(q);
    setActiveQuery(q);
    setMediaProfile(type);
    setAspectRatio(aspect);
    setMinResolution(res);
    setTone(t);
    setColorHex(col);

    void fetchSearch({
      query: q,
      profile: type,
      aspect,
      minRes: res,
      tone: t,
      color: col,
      source: "all",
      strict: true,
      sketchy: false,
      likeId: null,
      targetPage: 1,
      append: false,
    });
  }, [fetchSearch]);

  // Global "/" hotkey to focus search bar cleanly when in Curator
  useEffect(() => {
    if (!isActive || lightboxUid) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, lightboxUid]);

  const triggerFreshSearch = useCallback(
    (overrides?: {
      query?: string;
      profile?: MediaProfileFilter;
      aspect?: AspectRatioId;
      minRes?: ResolutionTier;
      tone?: ToneFilter;
      color?: string;
      source?: ProviderId | "all";
      strict?: boolean;
      sketchy?: boolean;
      likeId?: string | null;
    }) => {
      const nextQuery = overrides?.query !== undefined ? overrides.query : queryInput;
      const nextProfile = overrides?.profile ?? mediaProfile;
      const nextAspect = overrides?.aspect ?? aspectRatio;
      const nextMinRes = overrides?.minRes ?? minResolution;
      const nextTone = overrides?.tone ?? tone;
      const nextColor = overrides?.color !== undefined ? overrides.color : colorHex;
      const nextSource = overrides?.source ?? sourceFilter;
      const nextStrict = overrides?.strict !== undefined ? overrides.strict : strictVerify;
      const nextSketchy = overrides?.sketchy !== undefined ? overrides.sketchy : allowSketchy;
      const nextLike = overrides?.likeId !== undefined ? overrides.likeId : null;

      setActiveQuery(nextQuery);
      setLikeWallhavenId(nextLike);
      void fetchSearch({
        query: nextQuery,
        profile: nextProfile,
        aspect: nextAspect,
        minRes: nextMinRes,
        tone: nextTone,
        color: nextColor,
        source: nextSource,
        strict: nextStrict,
        sketchy: nextSketchy,
        likeId: nextLike,
        targetPage: 1,
        append: false,
      });
    },
    [
      allowSketchy,
      aspectRatio,
      colorHex,
      fetchSearch,
      mediaProfile,
      minResolution,
      queryInput,
      sourceFilter,
      strictVerify,
      tone,
    ]
  );

  const handleLoadMore = useCallback(() => {
    if (loadingMore || loading) return;
    void fetchSearch({
      query: activeQuery,
      profile: mediaProfile,
      aspect: aspectRatio,
      minRes: minResolution,
      tone,
      color: colorHex,
      source: sourceFilter,
      strict: strictVerify,
      sketchy: allowSketchy,
      likeId: likeWallhavenId,
      targetPage: page + 1,
      append: true,
    });
  }, [
    activeQuery,
    allowSketchy,
    aspectRatio,
    colorHex,
    fetchSearch,
    likeWallhavenId,
    loading,
    loadingMore,
    mediaProfile,
    minResolution,
    page,
    sourceFilter,
    strictVerify,
    tone,
  ]);

  // Emit Joachims position-bias-safe pairwise comparisons when user picks a winner
  const emitPairwiseForWinner = useCallback((winner: CuratedCardItem) => {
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

    // Prioritize cards closed from Lightbox without saving/downloading, then impressed cards above winner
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
  }, [onFeedbackRecorded, resolvedProfile]);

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
          signalKind: zoom1to1Ms && zoom1to1Ms >= 2000 ? "zoom_1to1_confirm" : "download",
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
    async (item: CuratedCardItem, targetAspect: AspectRatioId, zoom1to1Ms?: number) => {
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
        onNotify(`Downloaded ${targetAspect} cropped PNG`);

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
    [emitPairwiseForWinner, onFeedbackRecorded, onTogglePin, pinnedUids, resolvedProfile]
  );

  const handleGreatCard = useCallback(
    (item: CuratedCardItem, zoom1to1Ms?: number) => {
      void recordExplicitFeedback({
        candidate: item.candidate,
        report: item.report,
        reason: "great_wallpaper",
        zoom1to1Ms,
        query: activeQuery,
      }).then(() => {
        onFeedbackRecorded();
        onNotify("Noted — Wallroom will prioritize wallpapers like this");
      });
      emitPairwiseForWinner(item);
    },
    [activeQuery, emitPairwiseForWinner, onFeedbackRecorded, onNotify]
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
        onNotify("Restored — threshold sensitivity gently adjusted");
      });
    },
    [onFeedbackRecorded, onNotify]
  );

  const handleMoreLikeThis = useCallback(
    (item: CuratedCardItem) => {
      const { candidate, report } = item;
      if (candidate.provider === "wallhaven") {
        const wid = candidate.uid.replace(/^wh-/, "");
        setQueryInput(`Similar to ${candidate.title}`);
        triggerFreshSearch({
          query: "",
          likeId: wid,
          source: "wallhaven",
          color: "",
        });
        return;
      }
      const tags = candidate.provenance?.tags?.slice(0, 2).join(" ");
      const fallbackQ = tags || candidate.title.split(" ").slice(0, 3).join(" ");
      const domHex = report?.dominantHex?.[0] || candidate.colors?.[0] || "";
      setQueryInput(fallbackQ);
      setColorHex(domHex);
      triggerFreshSearch({ query: fallbackQ, color: domHex, likeId: null });
    },
    [triggerFreshSearch]
  );

  // Manual user-triggered quality sort (prevents jarring live card teleportation!)
  const handleSortByQuality = useCallback(() => {
    setHasUnsortedScores(false);
    setCards((prev) => {
      const next = [...prev];
      next.sort((a, b) => {
        const aDone = a.status === "verified" || a.status === "caution";
        const bDone = b.status === "verified" || b.status === "caution";
        if (aDone && !bDone) return -1;
        if (!aDone && bDone) return 1;
        if (aDone && bDone) {
          const sa =
            a.learningAdj?.finalRankScore ??
            a.report?.humanQualityScore ??
            a.report?.totalScore ??
            0;
          const sb =
            b.learningAdj?.finalRankScore ??
            b.report?.humanQualityScore ??
            b.report?.totalScore ??
            0;
          return sb - sa;
        }
        return 0;
      });
      return next;
    });
  }, []);

  // Split visible vs rejected cards WITHOUT live-teleporting order!
  const { visibleCards, rejectedCards, verifyingCount, verifiedCount } = useMemo(() => {
    const visible: CuratedCardItem[] = [];
    const rejected: CuratedCardItem[] = [];
    let verifying = 0;
    let verified = 0;

    for (const c of cards) {
      if (isEntryBlocked(blocklist, { uid: c.candidate.uid, dhash: c.report?.dhash })) {
        continue;
      }
      if (c.status === "rejected" && !c.userRestored) {
        rejected.push(c);
        continue;
      }
      if (c.status === "verifying") verifying++;
      if (c.status === "verified" || c.status === "caution") verified++;
      visible.push(c);
    }

    return {
      visibleCards: visible,
      rejectedCards: rejected,
      verifyingCount: verifying,
      verifiedCount: verified,
    };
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
        query: activeQuery,
      }).then((ev) => {
        onFeedbackRecorded();
        onBlock(item.candidate, {
          dhash: item.report?.dhash,
          reason,
          feedbackEventId: ev.id,
          onUpgradeReason: (upgradedReason) => {
            void upgradeFeedbackReason(ev.id, upgradedReason).then(() => {
              onFeedbackRecorded();
              onNotify(`Tagged as ${upgradedReason.replace(/_/g, " ")} — filter updated`);
            });
          },
        });
      });
    },
    [activeQuery, onBlock, onFeedbackRecorded, onNotify, visibleCards]
  );

  const lightboxIdx = useMemo(
    () => (lightboxUid ? visibleCards.findIndex((c) => c.candidate.uid === lightboxUid) : -1),
    [lightboxUid, visibleCards]
  );
  const lightboxItem = lightboxIdx >= 0 ? visibleCards[lightboxIdx] : null;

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

  const totalServerFiltered = serverStats
    ? serverStats.aiBlocked + serverStats.lowResOrDensity + serverStats.nonWallpaper
    : 0;
  const totalFilteredCount = rejectedCards.length + totalServerFiltered;
  const compactHeader = Boolean(activeQuery || likeWallhavenId);

  return (
    <div className="flex min-w-0 w-full flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--bg-void)]">
      {/* Search & Filter Header (collapses cleanly when searching so artwork owns the viewport!) */}
      <section
        className={`w-full min-w-0 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 sm:px-4 ${
          compactHeader ? "py-2 sm:py-3" : "pt-2.5 pb-2 sm:pt-5 sm:pb-3.5"
        }`}
      >
        <div className="mx-auto w-full min-w-0 max-w-[1440px] space-y-2 sm:space-y-3">
          <div className="mx-auto w-full min-w-0 max-w-3xl space-y-1.5 text-center sm:space-y-2.5">
            {!compactHeader && (
              <h1 className="font-display text-[15px] leading-snug font-semibold tracking-tight text-[var(--ink-primary)] sm:text-xl sm:leading-normal">
                Find real 4K wallpapers. Zero AI slop, zero blurry upscales.
              </h1>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                triggerFreshSearch({ query: queryInput, likeId: null });
              }}
              className="flex w-full min-w-0 items-center gap-1.5 sm:gap-2"
            >
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)] sm:left-3.5" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search anything (press / ) — misty mountains, anime night sky, Monet, OLED abstract…"
                  className="min-w-0 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-recessed)] py-1.5 pr-8 pl-9 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none sm:py-2 sm:pr-9 sm:pl-10"
                />
                {(queryInput || likeWallhavenId) && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQueryInput("");
                      setColorHex("");
                      triggerFreshSearch({ query: "", color: "", likeId: null });
                    }}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] sm:right-2.5"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="flex h-[36px] shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--accent)] px-3 text-xs font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:h-[38px] sm:gap-2 sm:px-4 sm:text-sm"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                <span>Curate</span>
              </button>
            </form>

            {/* Quick Human Topic Pills (compact wrap) */}
            {!compactHeader && (
              <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-1 sm:gap-1.5">
                {QUICK_PROMPTS.map((chip) => {
                  const isSelected =
                    activeQuery.trim().toLowerCase() === chip.query.toLowerCase();
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => {
                        const nextProfile = chip.profile ?? "auto";
                        const nextTone = chip.tone ?? tone;
                        setQueryInput(chip.query);
                        setMediaProfile(nextProfile);
                        setTone(nextTone);
                        triggerFreshSearch({
                          query: chip.query,
                          profile: nextProfile,
                          tone: nextTone,
                          likeId: null,
                        });
                      }}
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors sm:px-2.5 sm:text-xs ${
                        isSelected
                          ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] font-medium text-[var(--accent)]"
                          : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Clean Single-Row Human Filter Bar */}
          <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2 sm:gap-2 sm:pt-2.5">
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
              <SlidersHorizontal className="hidden h-3.5 w-3.5 text-[var(--ink-muted)] sm:inline" />

              {/* 4 Tailored Media Profiles */}
              <div className="flex max-w-full flex-wrap items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5 text-xs">
                {MEDIA_PROFILE_OPTIONS.map((opt) => {
                  const autoResolvedLabel =
                    opt.id === "auto" && mediaProfile === "auto"
                      ? `Auto · ${
                          resolvedProfile === "photo"
                            ? "Photo"
                            : resolvedProfile === "anime"
                              ? "Anime"
                              : resolvedProfile === "art"
                                ? "Art"
                                : "Digital"
                        }`
                      : opt.label;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={mediaProfile === opt.id}
                      onClick={() => {
                        setMediaProfile(opt.id);
                        triggerFreshSearch({ profile: opt.id });
                      }}
                      title={
                        opt.id === "auto"
                          ? "Automatically detects Photos, Anime, Fine Art, or Digital from your search — click any tab beside it to override"
                          : `Force ${opt.label} sources and quality rules`
                      }
                      className={`rounded-[3px] px-1.5 py-0.5 text-[11px] font-medium transition-colors sm:px-2 ${
                        mediaProfile === opt.id
                          ? "bg-[var(--bg-raised)] text-[var(--accent)]"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                      }`}
                    >
                      {autoResolvedLabel}
                    </button>
                  );
                })}
              </div>

              {/* Aspect Ratio + Match Screen */}
              <select
                aria-label="Screen aspect ratio"
                value={aspectRatio}
                onChange={(e) => {
                  const next = e.target.value as AspectRatioId;
                  setAspectRatio(next);
                  triggerFreshSearch({ aspect: next });
                }}
                className="min-w-0 max-w-full rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-1.5 py-1 text-[11px] text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none sm:px-2 sm:text-xs"
              >
                {ASPECT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => {
                  const detected = detectUserScreenProfile();
                  setAspectRatio(detected.aspect);
                  setMinResolution(detected.res);
                  triggerFreshSearch({ aspect: detected.aspect, minRes: detected.res });
                  onNotify(`Matched your screen: ${detected.aspect} · ${detected.res.toUpperCase()}`);
                }}
                className="flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                title="Auto-detect your display aspect ratio & resolution"
              >
                <Monitor className="h-3 w-3" />
                <span className="hidden xl:inline">My Screen</span>
              </button>

              {/* Resolution Tier */}
              <div className="flex shrink-0 items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5 text-xs">
                {(["4k", "2k"] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    aria-pressed={minResolution === tier}
                    onClick={() => {
                      setMinResolution(tier);
                      triggerFreshSearch({ minRes: tier });
                    }}
                    className={`rounded-[3px] px-1.5 py-0.5 font-mono-tabular text-[11px] font-medium uppercase transition-colors sm:px-2 ${
                      minResolution === tier
                        ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                    }`}
                  >
                    {tier === "4k" ? "4K+" : "2K+"}
                  </button>
                ))}
              </div>

              {/* Tone Filter */}
              <div className="flex max-w-full flex-wrap items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5 text-xs">
                {TONE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={tone === opt.id}
                    onClick={() => {
                      setTone(opt.id);
                      triggerFreshSearch({ tone: opt.id });
                    }}
                    className={`rounded-[3px] px-1.5 py-0.5 text-[11px] font-medium transition-colors sm:px-2 ${
                      tone === opt.id
                        ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Optional Color Swatches */}
              <div className="hidden items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-1.5 py-1 2xl:flex">
                {COLOR_SWATCHES.map((hx) => {
                  const active = colorHex.toLowerCase() === hx.toLowerCase();
                  return (
                    <button
                      key={hx}
                      type="button"
                      aria-label={`Filter by color ${hx}`}
                      aria-pressed={active}
                      onClick={() => {
                        const next = active ? "" : hx;
                        setColorHex(next);
                        triggerFreshSearch({ color: next });
                      }}
                      className={`h-3.5 w-3.5 rounded-full border transition-transform hover:scale-125 ${
                        active ? "scale-125 border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-white/25"
                      }`}
                      style={{ backgroundColor: hx }}
                    />
                  );
                })}
                {colorHex && (
                  <button
                    type="button"
                    aria-label="Clear color filter"
                    onClick={() => {
                      setColorHex("");
                      triggerFreshSearch({ color: "" });
                    }}
                    className="ml-0.5 text-[var(--ink-muted)] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* Source Picker */}
              <select
                aria-label="Wallpaper source"
                value={sourceFilter}
                onChange={(e) => {
                  const next = e.target.value as ProviderId | "all";
                  setSourceFilter(next);
                  triggerFreshSearch({ source: next });
                }}
                className="min-w-0 max-w-[140px] truncate rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-1.5 py-1 text-[11px] text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none sm:max-w-none sm:px-2 sm:text-xs"
              >
                <option value="all">All Sources</option>
                <option value="wallhaven">Wallhaven</option>
                <option value="wikimedia">Wikimedia Photos</option>
                <option value="konachan">Konachan (Anime)</option>
                <option value="cleveland">Cleveland Museum (Art)</option>
                <option value="nasa">NASA Space</option>
                {keyedAvailable.pexels && <option value="pexels">Pexels</option>}
                {keyedAvailable.unsplash && <option value="unsplash">Unsplash</option>}
              </select>
            </div>

            {/* Right Controls: Optional SFW Toggle + Auto-Verify Toggle */}
            <div className="flex max-w-full flex-wrap items-center gap-1.5 lg:ml-auto">
              <button
                type="button"
                aria-pressed={allowSketchy}
                onClick={() => {
                  const next = !allowSketchy;
                  setAllowSketchy(next);
                  triggerFreshSearch({ sketchy: next });
                }}
                className={`flex shrink-0 items-center gap-1 rounded-[5px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                  allowSketchy
                    ? "border-[var(--warn)]/60 bg-[var(--warn)]/12 text-[var(--warn)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                }`}
                title={
                  allowSketchy
                    ? "Relaxed SFW (includes mild sketchy anime/art; explicit porn still blocked)"
                    : "Strict SFW mode ON (click to allow mild sketchy results)"
                }
              >
                <Flame className="h-3 w-3 shrink-0" />
                <span>{allowSketchy ? "SFW: Relaxed" : "SFW"}</span>
              </button>

              <button
                type="button"
                aria-pressed={strictVerify}
                onClick={() => {
                  const next = !strictVerify;
                  setStrictVerify(next);
                  triggerFreshSearch({ strict: next });
                }}
                className={`flex shrink-0 items-center gap-1 rounded-[5px] border px-2 py-1 text-[11px] font-medium transition-colors sm:gap-1.5 sm:px-2.5 sm:text-xs ${
                  strictVerify
                    ? "border-[var(--ok)]/50 bg-[var(--ok-dim)] text-[var(--ok)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                }`}
                title="Automatically audit visible wallpapers for 1:1 sharpness, JPEG blockiness, banding & stealth AI metadata"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>{strictVerify ? "Auto-Verify: ON" : "Fast Browse"}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Main Gallery Area */}
      <div className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 space-y-2.5 px-3 py-2.5 sm:space-y-3.5 sm:px-4 sm:py-4">
        {/* Live Verification & Transparency Strip */}
        {!loading && (cards.length > 0 || totalFilteredCount > 0) && (
          <div
            aria-live="polite"
            className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs sm:gap-2 sm:px-3.5 sm:py-2"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[var(--ink-secondary)] sm:gap-2">
              {verifyingCount > 0 ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  <span className="min-w-0 break-words">
                    {verifiedCount === 0 ? (
                      "Auditing top wallpapers at 1:1…"
                    ) : (
                      <>
                        Auditing wallpapers at 1:1…{" "}
                        <strong className="font-mono-tabular text-[var(--ink-primary)]">
                          {verifiedCount} verified
                        </strong>
                      </>
                    )}
                  </span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" />
                  <span className="min-w-0 break-words">
                    Showing{" "}
                    <strong className="font-mono-tabular text-[var(--ink-primary)]">
                      {visibleCards.length}
                    </strong>{" "}
                    {strictVerify ? "curated wallpapers" : "candidates"}
                    {likeWallhavenId
                      ? ` similar to #${likeWallhavenId}`
                      : activeQuery
                        ? ` for “${activeQuery}”`
                        : ""}
                  </span>
                </>
              )}

              {colorHex && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-recessed)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-white/25"
                    style={{ backgroundColor: colorHex }}
                  />
                  {colorHex}
                  <button
                    type="button"
                    onClick={() => {
                      setColorHex("");
                      triggerFreshSearch({ color: "" });
                    }}
                    className="text-[var(--ink-muted)] hover:text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              )}

              {serverStats && serverStats.aiBlocked > 0 && (
                <span className="rounded-full bg-[var(--bg-recessed)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)]">
                  {serverStats.aiBlocked} AI-tagged removed
                </span>
              )}
              {serverStats && serverStats.lowResOrDensity > 0 && (
                <span className="rounded-full bg-[var(--bg-recessed)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)]">
                  {serverStats.lowResOrDensity} low-res skipped
                </span>
              )}
            </div>

            <div className="flex max-w-full flex-wrap items-center gap-1.5">
              {hasUnsortedScores && verifiedCount >= 3 && (
                <button
                  type="button"
                  onClick={handleSortByQuality}
                  className="flex items-center gap-1 rounded-[4px] border border-[var(--accent)]/50 bg-[var(--accent-dim)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20"
                  title="Reorder visible grid by verified quality & learned taste"
                >
                  <ArrowUpDown className="h-3 w-3" />
                  <span>Sort by Quality</span>
                </button>
              )}

              {rejectedCards.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showFilteredDrawer}
                  onClick={() => setShowFilteredDrawer((v) => !v)}
                  className="flex items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                >
                  <Filter className="h-3 w-3 text-[var(--danger)]" />
                  <span>Filtered out ({rejectedCards.length})</span>
                  {showFilteredDrawer ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Expandable Rejected Slop Audit Drawer */}
        {showFilteredDrawer && rejectedCards.length > 0 && (
          <div className="space-y-3 rounded-[6px] border border-[var(--danger)]/30 bg-[var(--bg-panel)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
              <span className="font-medium text-[var(--ink-primary)]">
                Automatically Filtered Out ({rejectedCards.length})
              </span>
              <span className="text-[11px] text-[var(--ink-muted)]">
                Click Keep if our filter was too strict—Wallroom learns from false positives
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {rejectedCards.map((rc) => (
                <div
                  key={rc.candidate.uid}
                  className="flex min-w-0 items-center gap-3 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-2"
                >
                  <div className="h-14 w-24 shrink-0 overflow-hidden rounded-[3px] bg-black opacity-60">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={rc.candidate.thumbUrl || rc.candidate.url}
                      alt={rc.candidate.title}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate text-xs font-medium text-[var(--ink-secondary)]">
                      {rc.candidate.title}
                    </div>
                    <div className="line-clamp-2 text-[11px] text-[var(--danger)]">
                      {rc.rejectReason || "Did not pass quality filter"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestoreRejected(rc)}
                    className="flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--ink-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    title="Override filter and restore to gallery"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Keep
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Errors & Provider Warnings */}
        {error && (
          <div className="flex min-w-0 items-center gap-2 rounded-[6px] border border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3.5 py-2.5 text-xs text-[var(--danger)]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="flex min-w-0 items-center gap-2 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11px] text-[var(--ink-muted)]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" />
            <span className="min-w-0 break-words">{warnings.join(" · ")}</span>
          </div>
        )}

        {/* Loading Skeleton */}
        {loading ? (
          <div className={`grid w-full min-w-0 gap-3 sm:gap-3.5 ${gridColsClass(aspectRatio)}`}>
            {Array.from({ length: 9 }).map((_, idx) => (
              <div
                key={idx}
                className="min-w-0 overflow-hidden rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
              >
                <div
                  className={`${aspectCardClass(aspectRatio)} animate-pulse bg-[var(--bg-raised)]`}
                />
              </div>
            ))}
          </div>
        ) : visibleCards.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-[8px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-6 py-16 text-center">
            <Sparkles className="h-7 w-7 text-[var(--ink-muted)]" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--ink-primary)]">
                {rejectedCards.length > 0
                  ? `All ${rejectedCards.length} results were filtered out as low-quality, upscaled, or AI-generated`
                  : "No high-resolution wallpapers matched that search"}
              </p>
              <p className="mx-auto max-w-md text-xs text-[var(--ink-muted)]">
                Try broader keywords, switch from 4K+ to 2K+, or change media type to Auto.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {minResolution === "4k" && (
                <button
                  type="button"
                  onClick={() => {
                    setMinResolution("2k");
                    triggerFreshSearch({ minRes: "2k" });
                  }}
                  className="rounded-[6px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-3 py-1.5 text-xs font-medium text-[var(--accent)]"
                >
                  Try 2K+ Resolution
                </button>
              )}
              {tone !== "any" && (
                <button
                  type="button"
                  onClick={() => {
                    setTone("any");
                    triggerFreshSearch({ tone: "any" });
                  }}
                  className="rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-raised)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
                >
                  Reset Tone to Any
                </button>
              )}
              {rejectedCards.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowFilteredDrawer(true)}
                  className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-3 py-1.5 text-xs text-[var(--ink-secondary)]"
                >
                  Inspect Filtered ({rejectedCards.length})
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Clean Full-Bleed Wallpaper Gallery (Frozen order — zero teleportation!) */}
            <div className={`grid w-full min-w-0 gap-3 sm:gap-3.5 ${gridColsClass(aspectRatio)}`}>
              {visibleCards.map((item) => {
                const { candidate, status, report, learningAdj } = item;
                const isPinned = pinnedUids.has(candidate.uid);
                const isDownloading = downloadingUid === candidate.uid;
                const camera = report?.forensics?.camera || candidate.provenance?.camera;
                const cameraLabel = camera ? formatCameraLabel(camera) : "";
                const isPreAi = Boolean(
                  report?.forensics?.isPreAiExif || candidate.provenance?.isPreAiEra
                );
                const score =
                  learningAdj?.calibratedTechScore ??
                  report?.humanQualityScore ??
                  report?.totalScore;
                const resBadge = formatResolutionBadge(
                  report?.width ?? candidate.width,
                  report?.height ?? candidate.height,
                  candidate.resolutionHint
                );
                const resLabel = resBadge?.dims || candidate.resolutionHint;

                return (
                  <article
                    key={candidate.uid}
                    ref={registerCardRef(candidate.uid)}
                    data-uid={candidate.uid}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect ${candidate.title}`}
                    onClick={() => openCardLightbox(item)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openCardLightbox(item);
                      }
                    }}
                    className="group relative min-w-0 w-full cursor-pointer overflow-hidden rounded-[8px] border border-[var(--border-hairline)] bg-black transition-all hover:border-[var(--border-strong)] hover:shadow-[0_14px_40px_rgba(0,0,0,0.65)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                  >
                    <div
                      className={`relative w-full overflow-hidden bg-black ${aspectCardClass(aspectRatio)}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={candidate.thumbUrl || item.objectUrl || candidate.url}
                        alt={candidate.title}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />

                      {/* Subtle Top-Left Status Badge */}
                      <div className="absolute top-2.5 left-2.5 flex max-w-[calc(100%-3.5rem)] flex-wrap items-center gap-1.5">
                        {status === "verifying" ? (
                          <span className="flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] text-white/85 backdrop-blur-sm">
                            <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-[var(--accent)]" />
                            Checking
                          </span>
                        ) : status === "verified" ? (
                          <span className="flex items-center gap-1 rounded-full border border-[var(--ok)]/35 bg-black/80 px-2 py-0.5 text-[10px] font-medium text-[var(--ok)] backdrop-blur-sm">
                            <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                            Verified
                          </span>
                        ) : status === "caution" ? (
                          <span className="rounded-full border border-[var(--warn)]/40 bg-black/80 px-2 py-0.5 text-[10px] font-medium text-[var(--warn)] backdrop-blur-sm">
                            Caution
                          </span>
                        ) : status === "error" ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCards((prev) =>
                                prev.map((c) =>
                                  c.candidate.uid === candidate.uid
                                    ? { ...c, status: "pending" }
                                    : c
                                )
                              );
                              window.setTimeout(() => enqueueUid(candidate.uid, true), 10);
                            }}
                            className="flex items-center gap-1 rounded-full border border-[var(--warn)]/50 bg-black/85 px-2 py-0.5 text-[10px] text-[var(--warn)] backdrop-blur-sm hover:bg-black"
                            title={item.rejectReason || "Verification failed — click to retry"}
                          >
                            <RefreshCw className="h-2.5 w-2.5 shrink-0" />
                            Retry check
                          </button>
                        ) : null}

                        {cameraLabel ? (
                          <span
                            className="hidden items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] text-white/90 backdrop-blur-sm md:flex"
                            title={`Shot on ${camera}`}
                          >
                            <Camera className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]" />
                            <span className="max-w-[140px] truncate">{cameraLabel}</span>
                          </span>
                        ) : isPreAi ? (
                          <span className="hidden rounded-full bg-black/75 px-2 py-0.5 text-[10px] text-white/85 backdrop-blur-sm sm:inline">
                            Pre-AI
                          </span>
                        ) : null}
                      </div>

                      {/* Subtle Top-Right Score (Only after real verification!) */}
                      {score !== undefined && (
                        <div
                          className="font-mono-tabular absolute top-2.5 right-2.5 rounded-full bg-black/80 px-2 py-0.5 text-[10px] font-semibold text-white/95 backdrop-blur-sm"
                          title="Verified human wallpaper quality score"
                        >
                          {Math.round(score)}
                        </div>
                      )}

                      {/* Subtle Persistent Resolution Pill (Desktop resting state; fades out cleanly on hover) */}
                      {resBadge && (
                        <div className="pointer-events-none absolute right-2.5 bottom-2.5 hidden items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 font-mono-tabular text-[10px] text-white/85 backdrop-blur-sm transition-opacity sm:flex sm:group-hover:opacity-0 sm:group-focus-within:opacity-0">
                          {resBadge.tier && (
                            <span className="font-semibold text-white">
                              {resBadge.tier}
                            </span>
                          )}
                          <span className={resBadge.tier ? "text-white/65" : "text-white/90"}>
                            {resBadge.dims}
                          </span>
                        </div>
                      )}

                      {/* Clean Bottom Hover Bar */}
                      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-3 pt-9 pb-2.5 opacity-95 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-xs font-medium text-white">
                            {candidate.title}
                          </h3>
                          <p className="font-mono-tabular truncate text-[10px] text-white/75">
                            {resLabel} · {candidate.attribution || candidate.provider}
                          </p>
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={() => void handleDownloadCard(item)}
                            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent)] text-black transition-transform hover:scale-105 disabled:opacity-50"
                            title="Download full resolution"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleSaveCard(item)}
                            className={`flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-sm transition-colors ${
                              isPinned
                                ? "border-[var(--ok)]/60 bg-[var(--ok)]/20 text-[var(--ok)]"
                                : "border-white/20 bg-black/70 text-white/85 hover:border-white/40 hover:text-white"
                            }`}
                            title={isPinned ? "Remove from Saved" : "Save wallpaper"}
                          >
                            {isPinned ? (
                              <BookmarkCheck className="h-3.5 w-3.5" />
                            ) : (
                              <Bookmark className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              handleBlockWithReason(item, "not_my_taste", undefined, false)
                            }
                            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-black/70 text-white/80 backdrop-blur-sm transition-colors hover:border-[var(--danger)]/70 hover:bg-[var(--danger)]/20 hover:text-[var(--danger)]"
                            title="Hide & flag reason"
                          >
                            <Ban className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Pagination / Load More */}
            {hasMore && (
              <div className="flex justify-center pt-4 pb-6">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={handleLoadMore}
                  className="flex items-center gap-2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-6 py-2.5 text-xs font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                >
                  {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>{loadingMore ? "Loading more…" : "Load More Wallpapers"}</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Full-Screen Lightbox Preview & Triage */}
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
              if (prevItem.status === "pending") enqueueUid(prevItem.candidate.uid, true);
            }
          }}
          onNext={() => {
            if (lightboxIdx >= 0 && lightboxIdx < visibleCards.length - 1) {
              lightboxClosedUidsRef.current.add(lightboxItem.candidate.uid);
              const nextItem = visibleCards[lightboxIdx + 1];
              setLightboxUid(nextItem.candidate.uid);
              if (nextItem.status === "pending") enqueueUid(nextItem.candidate.uid, true);
            }
          }}
          onClose={closeCardLightbox}
          onDownload={(it, zoomMs) => void handleDownloadCard(it, zoomMs)}
          onDownloadCropped={(it, ar, zoomMs) => void handleDownloadCropped(it, ar, zoomMs)}
          onTogglePin={(it, zoomMs) => handleSaveCard(it, zoomMs)}
          onBlockWithReason={(it, reason, zoomMs, autoAdv) =>
            handleBlockWithReason(it, reason, zoomMs, autoAdv)
          }
          onGreatWallpaper={(it, zoomMs) => handleGreatCard(it, zoomMs)}
          onVerifyNow={(it) => {
            setCards((prev) =>
              prev.map((c) =>
                c.candidate.uid === it.candidate.uid ? { ...c, status: "pending" } : c
              )
            );
            window.setTimeout(() => enqueueUid(it.candidate.uid, true), 10);
          }}
          onMoreLikeThis={handleMoreLikeThis}
          onClickTag={(tag) => {
            setQueryInput(tag);
            triggerFreshSearch({ query: tag, likeId: null });
          }}
          onClickColor={(hex) => {
            setColorHex(hex);
            triggerFreshSearch({ color: hex });
          }}
          onOpenInDarkroom={(it) => {
            void recordImplicitFeedback({
              candidate: it.candidate,
              report: it.report,
              signalKind: "open_darkroom",
            }).then(onFeedbackRecorded);
            onOpenInDarkroom(it.candidate, blobLruRef.current.get(it.candidate.uid)?.blob);
          }}
        />
      )}
    </div>
  );
}
