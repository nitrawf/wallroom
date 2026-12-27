"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Undo2, X } from "lucide-react";
import {
  CuratorView,
  type CuratorDiscoveryRouteSnapshot,
  type DiscoveryExternalCommand,
  type HistoryRouteEvent,
} from "@/components/CuratorView";
import { InspectorRail } from "@/components/InspectorRail";
import { LearningInspectorDrawer } from "@/components/LearningInspectorDrawer";
import { LightTableCanvas } from "@/components/LightTableCanvas";
import { SavedView } from "@/components/SavedView";
import {
  TopBar,
  type AppTab,
  type TopBarQuickMood,
} from "@/components/TopBar";
import {
  BOARD_COLORS,
  MAX_BOARDS,
  buildSavedLibraryBackup,
  createBoard,
  deleteBoard,
  loadBoards,
  mergeImportedBoards,
  parseSavedLibraryImport,
  prunePinFromAllBoards,
  renameBoard,
  togglePinInBoard,
  type SavedBoard,
} from "@/lib/boards";
import {
  clearRecentSearches,
  loadRecentSearches,
} from "@/lib/discovery/clientCache";
import { getQuickMoodCollections } from "@/lib/discovery/collections";
import { fetchImageBlobDirectOrProxy } from "@/lib/directCors";
import { GRADE_PRESETS, getLayoutById } from "@/lib/layouts";
import { getLearningSummary } from "@/lib/learning/engine";
import {
  commitWallroomHistory,
  extractWikimediaShareFilename,
  getCurrentHistoryRoute,
  parseWallroomSearchParams,
  readWallroomHistoryState,
  sanitizeSharedBoardToken,
  type WallroomRouteState,
} from "@/lib/navigationHistory";
import { buildOklabLut } from "@/lib/oklab";
import { extractThemeFromScreenshot, getThemeById } from "@/lib/palettes";
import { SAMPLE_ARTWORKS, renderSampleToBlob } from "@/lib/sampleArtwork";
import {
  blockEntry,
  isEntryBlocked,
  loadBlocklist,
  loadPins,
  removePin,
  savePin,
  unblockEntry,
} from "@/lib/storage";
import { exportGradedPng8Bit } from "@/lib/webglLut";
import {
  analyzeImageInWorker,
  exportPng16BitInWorker,
  recomputeLayoutInWorker,
} from "@/lib/workerClient";
import type {
  BlocklistState,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  HarmonizeSettings,
  HeatmapMode,
  LayoutPreset,
  MediaProfile,
  PinnedRecord,
  StudioItem,
  ThemePaletteSpec,
  WidgetZone,
} from "@/lib/types";

interface DecodedCacheEntry {
  img: HTMLImageElement;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

interface ToastState {
  id: number;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
  reasonUpgrades?: Array<{
    reason: ExplicitFeedbackReason;
    label: string;
    onSelect: () => void;
  }>;
}

const LUT_GRID_SIZE = 33;
const MAX_DECODED_LRU = 3;

function decodeBlobToImageAndRgba(url: string): Promise<DecodedCacheEntry> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          reject(new Error("Canvas 2D context unavailable"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        canvas.width = 0;
        canvas.height = 0;
        resolve({
          img,
          rgba: imageData.data,
          width: w,
          height: h,
        });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = url;
  });
}

async function fetchRemoteImageBlob(url: string): Promise<Blob> {
  return fetchImageBlobDirectOrProxy(url);
}

function fireUnsplashDownloadTrack(downloadLocation?: string): void {
  if (!downloadLocation) return;
  void fetch("/api/track-download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trackUrl: downloadLocation }),
  }).catch(() => {});
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function WallroomClientApp() {
  const [activeTab, setActiveTab] = useState<AppTab>("curate");
  const [learningDrawerOpen, setLearningDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [savedPreviewUid, setSavedPreviewUid] = useState<string | null>(null);
  const [sharedBoardToken, setSharedBoardToken] = useState<string | null>(null);
  const [boards, setBoards] = useState<SavedBoard[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [feedbackCount, setFeedbackCount] = useState(0);
  const [learningRevision, setLearningRevision] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [discoveryCommand, setDiscoveryCommand] =
    useState<DiscoveryExternalCommand | null>(null);
  const [historyRouteEvent, setHistoryRouteEvent] =
    useState<HistoryRouteEvent | null>(null);
  const cmdSeqRef = useRef(0);
  const historyEventSeqRef = useRef(0);
  const isApplyingPopStateRef = useRef(false);

  const activeTabRef = useRef<AppTab>(activeTab);
  activeTabRef.current = activeTab;
  const learningDrawerOpenRef = useRef<boolean>(learningDrawerOpen);
  learningDrawerOpenRef.current = learningDrawerOpen;
  const mobileSearchOpenRef = useRef<boolean>(mobileSearchOpen);
  mobileSearchOpenRef.current = mobileSearchOpen;
  const savedPreviewUidRef = useRef<string | null>(savedPreviewUid);
  savedPreviewUidRef.current = savedPreviewUid;
  const sharedBoardTokenRef = useRef<string | null>(sharedBoardToken);
  sharedBoardTokenRef.current = sharedBoardToken;

  const latestDiscoveryRouteRef = useRef<CuratorDiscoveryRouteSnapshot>({
    mode: "collection",
    tab: "for-you",
    collectionId: "for-you-mix",
    searchQuery: "",
    aspect: "16:9",
    minRes: "4k",
    tone: null,
    color: "",
    wp: null,
    wf: null,
    similarUid: null,
  });

  const handleDiscoveryRouteChange = useCallback(
    (route: CuratorDiscoveryRouteSnapshot) => {
      latestDiscoveryRouteRef.current = route;
    },
    []
  );

  const buildCurrentPageRoute = useCallback((): Omit<
    WallroomRouteState,
    "depth"
  > => {
    const disc = latestDiscoveryRouteRef.current;
    const tab = activeTabRef.current;
    const drawer = learningDrawerOpenRef.current
      ? "taste"
      : mobileSearchOpenRef.current
        ? "mobile-search"
        : null;
    return {
      appTab: tab,
      drawer,
      mode: disc.mode,
      tab: disc.tab,
      collectionId: disc.collectionId,
      searchQuery: disc.searchQuery,
      aspect: disc.aspect,
      minRes: disc.minRes,
      tone: disc.tone,
      color: disc.color,
      wp: tab === "curate" ? disc.wp : tab === "saved" ? savedPreviewUidRef.current : null,
      wf: tab === "curate" ? disc.wf : null,
      board: tab === "saved" ? sharedBoardTokenRef.current : null,
      similarUid: disc.similarUid ?? null,
      overlayKind: null,
    };
  }, []);

  const navigateToAppTab = useCallback(
    (nextTab: AppTab, action: "push" | "replace" = "push") => {
      if (
        nextTab === activeTabRef.current &&
        !learningDrawerOpenRef.current &&
        !mobileSearchOpenRef.current &&
        !savedPreviewUidRef.current &&
        !sharedBoardTokenRef.current
      ) {
        return;
      }
      setActiveTab(nextTab);
      activeTabRef.current = nextTab;
      setLearningDrawerOpen(false);
      learningDrawerOpenRef.current = false;
      setMobileSearchOpen(false);
      mobileSearchOpenRef.current = false;
      setSavedPreviewUid(null);
      savedPreviewUidRef.current = null;
      setSharedBoardToken(null);
      sharedBoardTokenRef.current = null;

      if (isApplyingPopStateRef.current) return;

      const disc = latestDiscoveryRouteRef.current;
      const curr = getCurrentHistoryRoute();
      const effectiveAction: "push" | "replace" =
        action === "push" && curr?.overlayKind === "mobile-search"
          ? "replace"
          : action;

      commitWallroomHistory(
        {
          appTab: nextTab,
          drawer: null,
          mode: disc.mode,
          tab: disc.tab,
          collectionId: disc.collectionId,
          searchQuery: disc.searchQuery,
          aspect: disc.aspect,
          minRes: disc.minRes,
          tone: disc.tone,
          color: disc.color,
          wp: null,
          wf: null,
          board: null,
          similarUid: disc.similarUid ?? null,
          overlayKind: null,
        },
        effectiveAction
      );
    },
    []
  );

  const handleOpenLearningDrawer = useCallback(() => {
    if (learningDrawerOpenRef.current) return;
    setLearningDrawerOpen(true);
    learningDrawerOpenRef.current = true;
    setMobileSearchOpen(false);
    mobileSearchOpenRef.current = false;

    if (isApplyingPopStateRef.current) return;
    const base = getCurrentHistoryRoute() ?? buildCurrentPageRoute();
    const effectiveAction: "push" | "replace" =
      base.overlayKind === "mobile-search" ? "replace" : "push";
    commitWallroomHistory(
      {
        appTab: base.appTab,
        drawer: "taste",
        mode: base.mode,
        tab: base.tab,
        collectionId: base.collectionId,
        searchQuery: base.searchQuery,
        aspect: base.aspect,
        minRes: base.minRes,
        tone: base.tone,
        color: base.color,
        wp: base.wp,
        wf: base.wf,
        board: base.board ?? null,
        similarUid: base.similarUid ?? null,
        overlayKind: "taste",
      },
      effectiveAction
    );
  }, [buildCurrentPageRoute]);

  const handleCloseLearningDrawer = useCallback(() => {
    const curr = getCurrentHistoryRoute();
    if (curr && curr.overlayKind === "taste" && curr.depth > 0) {
      window.history.back();
      return;
    }
    setLearningDrawerOpen(false);
    learningDrawerOpenRef.current = false;
    if (isApplyingPopStateRef.current) return;
    const base = curr ?? buildCurrentPageRoute();
    commitWallroomHistory(
      {
        appTab: base.appTab,
        drawer: null,
        mode: base.mode,
        tab: base.tab,
        collectionId: base.collectionId,
        searchQuery: base.searchQuery,
        aspect: base.aspect,
        minRes: base.minRes,
        tone: base.tone,
        color: base.color,
        wp: base.wp,
        wf: base.wf,
        board: base.board ?? null,
        similarUid: base.similarUid ?? null,
        overlayKind: null,
      },
      "replace"
    );
  }, [buildCurrentPageRoute]);

  const handleMobileSearchOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        if (mobileSearchOpenRef.current) return;
        setMobileSearchOpen(true);
        mobileSearchOpenRef.current = true;
        if (isApplyingPopStateRef.current) return;
        const base = getCurrentHistoryRoute() ?? buildCurrentPageRoute();
        commitWallroomHistory(
          {
            appTab: base.appTab,
            drawer: "mobile-search",
            mode: base.mode,
            tab: base.tab,
            collectionId: base.collectionId,
            searchQuery: base.searchQuery,
            aspect: base.aspect,
            minRes: base.minRes,
            tone: base.tone,
            color: base.color,
            wp: base.wp,
            wf: base.wf,
            board: base.board ?? null,
            similarUid: base.similarUid ?? null,
            overlayKind: "mobile-search",
          },
          "push"
        );
      } else {
        const curr = getCurrentHistoryRoute();
        if (curr && curr.overlayKind === "mobile-search" && curr.depth > 0) {
          window.history.back();
          return;
        }
        setMobileSearchOpen(false);
        mobileSearchOpenRef.current = false;
        if (isApplyingPopStateRef.current) return;
        const base = curr ?? buildCurrentPageRoute();
        commitWallroomHistory(
          {
            appTab: base.appTab,
            drawer: null,
            mode: base.mode,
            tab: base.tab,
            collectionId: base.collectionId,
            searchQuery: base.searchQuery,
            aspect: base.aspect,
            minRes: base.minRes,
            tone: base.tone,
            color: base.color,
            wp: base.wp,
            wf: base.wf,
            board: base.board ?? null,
            similarUid: base.similarUid ?? null,
            overlayKind: null,
          },
          "replace"
        );
      }
    },
    [buildCurrentPageRoute]
  );

  const handleSavedPreviewPinChange = useCallback(
    (pin: PinnedRecord | null) => {
      if (pin) {
        setSavedPreviewUid(pin.uid);
        savedPreviewUidRef.current = pin.uid;
        if (isApplyingPopStateRef.current) return;
        const disc = latestDiscoveryRouteRef.current;
        const wf =
          pin.provider === "wikimedia"
            ? extractWikimediaShareFilename(pin.sourceUrl, pin.remoteUrl)
            : null;
        commitWallroomHistory(
          {
            appTab: "saved",
            drawer: null,
            mode: disc.mode,
            tab: disc.tab,
            collectionId: disc.collectionId,
            searchQuery: disc.searchQuery,
            aspect: disc.aspect,
            minRes: disc.minRes,
            tone: disc.tone,
            color: disc.color,
            wp: pin.uid,
            wf,
            board: sharedBoardTokenRef.current,
            similarUid: disc.similarUid ?? null,
            overlayKind: "saved-preview",
          },
          "push"
        );
      } else {
        const curr = getCurrentHistoryRoute();
        if (curr && curr.overlayKind === "saved-preview" && curr.depth > 0) {
          window.history.back();
          return;
        }
        setSavedPreviewUid(null);
        savedPreviewUidRef.current = null;
        if (isApplyingPopStateRef.current) return;
        const disc = latestDiscoveryRouteRef.current;
        commitWallroomHistory(
          {
            appTab: "saved",
            drawer: null,
            mode: disc.mode,
            tab: disc.tab,
            collectionId: disc.collectionId,
            searchQuery: disc.searchQuery,
            aspect: disc.aspect,
            minRes: disc.minRes,
            tone: disc.tone,
            color: disc.color,
            wp: null,
            wf: null,
            board: sharedBoardTokenRef.current,
            similarUid: disc.similarUid ?? null,
            overlayKind: null,
          },
          "replace"
        );
      }
    },
    []
  );

  const dispatchDiscoveryCommand = useCallback(
    (
      cmd:
        | { kind: "search"; query: string }
        | { kind: "color"; hex: string }
        | { kind: "mood"; collectionId: string }
        | { kind: "reset_home" }
    ) => {
      cmdSeqRef.current += 1;
      setActiveTab("curate");
      activeTabRef.current = "curate";
      setLearningDrawerOpen(false);
      learningDrawerOpenRef.current = false;
      setMobileSearchOpen(false);
      mobileSearchOpenRef.current = false;
      setSavedPreviewUid(null);
      savedPreviewUidRef.current = null;
      setSharedBoardToken(null);
      sharedBoardTokenRef.current = null;
      setDiscoveryCommand({ ...cmd, seq: cmdSeqRef.current });
    },
    []
  );

  // Initial URL hydration for non-Discover views (`?view=saved`, `?view=saved&board=...`, `?view=saved&wp=...`, `?view=darkroom`)
  useEffect(() => {
    const existing = getCurrentHistoryRoute();
    const parsed = parseWallroomSearchParams(window.location.search);

    if (parsed.appTab !== "curate") {
      setActiveTab(parsed.appTab);
      activeTabRef.current = parsed.appTab;

      const nextSavedUid = parsed.appTab === "saved" ? parsed.wp : null;
      const nextSavedWf = parsed.appTab === "saved" ? parsed.wf : null;
      const nextSharedBoard =
        parsed.appTab === "saved"
          ? sanitizeSharedBoardToken(parsed.board)
          : null;
      setSavedPreviewUid(nextSavedUid);
      savedPreviewUidRef.current = nextSavedUid;
      setSharedBoardToken(nextSharedBoard);
      sharedBoardTokenRef.current = nextSharedBoard;

      const preservedOverlayKind =
        existing &&
        existing.depth > 0 &&
        existing.appTab === parsed.appTab &&
        existing.wp === nextSavedUid
          ? existing.overlayKind ?? null
          : null;

      const disc = latestDiscoveryRouteRef.current;
      commitWallroomHistory(
        {
          appTab: parsed.appTab,
          drawer: null,
          mode: disc.mode,
          tab: disc.tab,
          collectionId: disc.collectionId,
          searchQuery: disc.searchQuery,
          aspect: disc.aspect,
          minRes: disc.minRes,
          tone: disc.tone,
          color: disc.color,
          wp: nextSavedUid,
          wf: nextSavedWf,
          board: nextSharedBoard,
          similarUid: disc.similarUid ?? null,
          overlayKind: preservedOverlayKind,
        },
        "replace"
      );
    }
  }, []);

  // Coordinated single browser Back / Forward listener across Discover, Saved, Darkroom & overlays
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const discFallback = latestDiscoveryRouteRef.current;
      const target =
        readWallroomHistoryState(e.state) ??
        parseWallroomSearchParams(window.location.search, {
          aspect: discFallback.aspect,
          minRes: discFallback.minRes,
        });

      isApplyingPopStateRef.current = true;
      try {
        setActiveTab(target.appTab);
        activeTabRef.current = target.appTab;

        const nextTaste = target.drawer === "taste";
        const nextMobileSearch = target.drawer === "mobile-search";
        setLearningDrawerOpen(nextTaste);
        learningDrawerOpenRef.current = nextTaste;
        setMobileSearchOpen(nextMobileSearch);
        mobileSearchOpenRef.current = nextMobileSearch;

        const nextSavedUid = target.appTab === "saved" ? target.wp : null;
        setSavedPreviewUid(nextSavedUid);
        savedPreviewUidRef.current = nextSavedUid;

        const nextSharedBoard =
          target.appTab === "saved"
            ? sanitizeSharedBoardToken(target.board)
            : null;
        setSharedBoardToken(nextSharedBoard);
        sharedBoardTokenRef.current = nextSharedBoard;

        historyEventSeqRef.current += 1;
        setHistoryRouteEvent({
          state: target,
          seq: historyEventSeqRef.current,
        });
      } finally {
        isApplyingPopStateRef.current = false;
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const quickMoods = useMemo<TopBarQuickMood[]>(
    () =>
      getQuickMoodCollections().map((c) => ({
        id: c.id,
        label: c.label,
        subtitle: c.subtitle,
        query: c.recipe.query,
      })),
    []
  );

  // Optional Darkroom state (moved cleanly to the back)
  const [theme, setTheme] = useState<ThemePaletteSpec>(() =>
    getThemeById("oled-continuum")
  );
  const [layout, setLayout] = useState<LayoutPreset>(() =>
    getLayoutById("hyprland-top")
  );
  const [showOverlay, setShowOverlay] = useState(true);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>("none");
  const [harmonize, setHarmonize] = useState<HarmonizeSettings>(() => ({
    preset: "whisper",
    strength: GRADE_PRESETS.whisper.strength,
    preserveLuminance: GRADE_PRESETS.whisper.preserveLuminance,
    protectHighlights: GRADE_PRESETS.whisper.protectHighlights,
    oledBlack: true,
    dither: true,
    chromaScale: 1.0,
  }));

  const [items, setItems] = useState<StudioItem[]>([]);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [activeImage, setActiveImage] = useState<HTMLImageElement | null>(null);

  const [pins, setPins] = useState<PinnedRecord[]>([]);
  const [blocklist, setBlocklist] = useState<BlocklistState>({
    uids: [],
    dhashes: [],
    entries: [],
  });
  const [exporting8, setExporting8] = useState(false);
  const [exporting16, setExporting16] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const decodedCacheRef = useRef<Map<string, DecodedCacheEntry>>(new Map());
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);
  const samplesBootedRef = useRef(false);

  // Strict 3-entry LRU cache for heavy Darkroom decoded RGBA buffers
  const setDecodedLru = useCallback((id: string, entry: DecodedCacheEntry) => {
    const map = decodedCacheRef.current;
    if (map.has(id)) {
      map.delete(id);
    } else if (map.size >= MAX_DECODED_LRU) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(id, entry);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      opts?: {
        undoLabel?: string;
        onUndo?: () => void;
        reasonUpgrades?: ToastState["reasonUpgrades"];
      }
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({
        id: Date.now(),
        message,
        undoLabel: opts?.undoLabel,
        onUndo: opts?.onUndo,
        reasonUpgrades: opts?.reasonUpgrades,
      });
      toastTimerRef.current = window.setTimeout(
        () => {
          setToast(null);
        },
        opts?.reasonUpgrades ? 6000 : 4500
      );
    },
    []
  );

  const refreshFeedbackCount = useCallback(() => {
    void getLearningSummary()
      .then((s) => setFeedbackCount(s.totalFeedback))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  // Load persisted pins, boards, blocklist, learning count & recent searches
  useEffect(() => {
    setRecentSearches(loadRecentSearches());
    setBoards(loadBoards());
    let alive = true;
    Promise.all([loadPins(), loadBlocklist(), getLearningSummary()])
      .then(([loadedPins, loadedBl, summary]) => {
        if (!alive) return;
        setPins(loadedPins);
        setBlocklist(loadedBl);
        setFeedbackCount(summary.totalFeedback);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const lutData = useMemo(() => {
    if (activeTab !== "darkroom") return null;
    if (
      harmonize.preset === "off" ||
      (harmonize.strength <= 0.001 && !harmonize.oledBlack)
    ) {
      return null;
    }
    return buildOklabLut(theme.palette, {
      gridSize: LUT_GRID_SIZE,
      strength: harmonize.strength,
      preserveLuminance: harmonize.preserveLuminance,
      protectHighlights: harmonize.protectHighlights,
      oledBlack: harmonize.oledBlack,
      chromaScale: harmonize.chromaScale,
      linearBlend: true,
    });
  }, [activeTab, theme.palette, harmonize]);

  const pinnedUidSet = useMemo(() => new Set(pins.map((p) => p.uid)), [pins]);

  const visibleItems = useMemo(
    () =>
      items
        .filter(
          (it) =>
            !isEntryBlocked(blocklist, {
              uid: it.uid,
              dhash: it.report?.dhash,
            })
        )
        .map((it) => ({
          ...it,
          pinned: pinnedUidSet.has(it.uid),
        })),
    [blocklist, items, pinnedUidSet]
  );

  const activeItem = useMemo(
    () =>
      visibleItems.find((it) => it.id === activeItemId) ??
      visibleItems[0] ??
      null,
    [visibleItems, activeItemId]
  );

  useEffect(() => {
    if (!activeItem) {
      setActiveImage(null);
      return;
    }
    let cancelled = false;
    const cached = decodedCacheRef.current.get(activeItem.id);
    if (cached) {
      setActiveImage(cached.img);
    } else if (activeItem.objectUrl) {
      void decodeBlobToImageAndRgba(activeItem.objectUrl)
        .then((decoded) => {
          if (cancelled) return;
          setDecodedLru(activeItem.id, decoded);
          setActiveImage(decoded.img);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeItem, setDecodedLru]);

  const analyzeItemById = useCallback(
    async (
      itemId: string,
      decoded: DecodedCacheEntry,
      fileSize: number,
      mimeType: string,
      targetTheme: ThemePaletteSpec,
      targetLayout: LayoutPreset
    ) => {
      setItems((prev) =>
        prev.map((it) => (it.id === itemId ? { ...it, analyzing: true } : it))
      );
      try {
        const report = await analyzeImageInWorker(
          {
            rgba: decoded.rgba,
            width: decoded.width,
            height: decoded.height,
            fileSize,
            mimeType,
          },
          targetTheme,
          targetLayout,
          { allowSub4k: true, computeGradedProjection: true }
        );
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId ? { ...it, report, analyzing: false } : it
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Audit failed";
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId ? { ...it, analyzing: false, error: msg } : it
          )
        );
      }
    },
    []
  );

  // Lazy-boot sample artworks ONLY if user opens Darkroom with no items loaded
  useEffect(() => {
    if (activeTab !== "darkroom" || samplesBootedRef.current || items.length > 0) {
      return;
    }
    samplesBootedRef.current = true;
    let cancelled = false;
    async function bootSamples() {
      for (let i = 0; i < SAMPLE_ARTWORKS.length; i++) {
        const meta = SAMPLE_ARTWORKS[i];
        try {
          const { blob, name } = await renderSampleToBlob(meta.id);
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.add(objectUrl);
          const decoded = await decodeBlobToImageAndRgba(objectUrl);
          if (cancelled) return;

          const id = `sample-${meta.id}`;
          setDecodedLru(id, decoded);

          const item: StudioItem = {
            id,
            uid: id,
            name,
            source: "sample",
            provider: "sample",
            objectUrl,
            thumbUrl: objectUrl,
            fileSize: blob.size,
            mimeType: blob.type || "image/png",
            analyzing: true,
          };

          setItems((prev) => {
            if (prev.some((p) => p.id === id)) return prev;
            return [...prev, item];
          });
          if (i === 0) {
            setActiveItemId((curr) => curr ?? id);
            setActiveImage((curr) => curr ?? decoded.img);
          }

          void analyzeItemById(
            id,
            decoded,
            blob.size,
            blob.type || "image/png",
            theme,
            layout
          );
        } catch {
          // ignore
        }
      }
    }
    void bootSamples();
    return () => {
      cancelled = true;
    };
  }, [activeTab, analyzeItemById, items.length, layout, setDecodedLru, theme]);

  // Re-audit Darkroom items when theme changes
  const prevThemeSigRef = useRef<string>("");
  useEffect(() => {
    const sig = `${theme.id}:${theme.polarity}:${theme.oledBlack}:${theme.palette.join(",")}`;
    if (!prevThemeSigRef.current) {
      prevThemeSigRef.current = sig;
      return;
    }
    if (prevThemeSigRef.current === sig) return;
    prevThemeSigRef.current = sig;

    for (const item of items) {
      const decoded = decodedCacheRef.current.get(item.id);
      if (decoded) {
        void analyzeItemById(
          item.id,
          decoded,
          item.fileSize,
          item.mimeType,
          theme,
          layout
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  const layoutTimerRef = useRef<number | null>(null);
  const scheduleLayoutRecompute = useCallback(
    (nextLayout: LayoutPreset) => {
      if (layoutTimerRef.current !== null) {
        window.clearTimeout(layoutTimerRef.current);
      }
      layoutTimerRef.current = window.setTimeout(() => {
        if (!activeItem) return;
        const decoded = decodedCacheRef.current.get(activeItem.id);
        if (!decoded) return;
        void recomputeLayoutInWorker(
          decoded.rgba,
          decoded.width,
          decoded.height,
          nextLayout
        ).then(({ widgetQuietScore, barLegibility }) => {
          setItems((prev) =>
            prev.map((it) => {
              if (it.id !== activeItem.id || !it.report) return it;
              const totalScore = Number(
                Math.max(
                  0,
                  Math.min(
                    100,
                    0.42 * it.report.qualityScore +
                      0.44 * it.report.conformityScore +
                      0.14 * barLegibility
                  )
                ).toFixed(1)
              );
              return {
                ...it,
                report: {
                  ...it.report,
                  widgetQuietScore,
                  barLegibility,
                  totalScore,
                },
              };
            })
          );
        });
      }, 60);
    },
    [activeItem]
  );

  const handleSelectLayoutPreset = useCallback(
    (layoutId: string) => {
      const next = getLayoutById(layoutId);
      setLayout(next);
      scheduleLayoutRecompute(next);
    },
    [scheduleLayoutRecompute]
  );

  const handleUpdateWidgets = useCallback(
    (widgets: WidgetZone[]) => {
      setLayout((prev) => {
        const next = { ...prev, widgets };
        scheduleLayoutRecompute(next);
        return next;
      });
    },
    [scheduleLayoutRecompute]
  );

  const handleResetLayout = useCallback(() => {
    const fresh = getLayoutById(layout.id);
    setLayout(fresh);
    scheduleLayoutRecompute(fresh);
  }, [layout.id, scheduleLayoutRecompute]);

  const handleSelectTheme = useCallback((nextTheme: ThemePaletteSpec) => {
    setTheme(nextTheme);
    setHarmonize((prev) => ({
      ...prev,
      oledBlack: nextTheme.oledBlack,
    }));
  }, []);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[], sourceKind: "upload" | "paste" = "upload") => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name)
      );
      if (files.length === 0) return;

      navigateToAppTab("darkroom");
      let firstNewId: string | null = null;
      let firstDecoded: DecodedCacheEntry | null = null;
      let firstLoadedName = "";
      let loadedCount = 0;

      for (const file of files) {
        const objectUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(objectUrl);
        try {
          const decoded = await decodeBlobToImageAndRgba(objectUrl);
          const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          setDecodedLru(id, decoded);

          const item: StudioItem = {
            id,
            uid: `local-${file.name}`,
            name: file.name || "Pasted wallpaper",
            source: sourceKind,
            provider: "local",
            objectUrl,
            thumbUrl: objectUrl,
            fileSize: file.size,
            mimeType: file.type || "image/png",
            analyzing: true,
          };

          setItems((prev) => [item, ...prev]);
          loadedCount++;
          if (!firstNewId) {
            firstNewId = id;
            firstDecoded = decoded;
            firstLoadedName = item.name;
          }

          void analyzeItemById(
            id,
            decoded,
            file.size,
            file.type || "image/png",
            theme,
            layout
          );
        } catch {
          URL.revokeObjectURL(objectUrl);
          objectUrlsRef.current.delete(objectUrl);
        }
      }

      if (firstNewId && firstDecoded) {
        setActiveItemId(firstNewId);
        setActiveImage(firstDecoded.img);
        showToast(
          loadedCount > 1
            ? `Loaded ${loadedCount} wallpapers into Darkroom`
            : `Loaded ${firstLoadedName || "clipboard image"} into Darkroom`
        );
      }
    },
    [analyzeItemById, layout, navigateToAppTab, setDecodedLru, showToast, theme]
  );

  // Scoped Ctrl+V paste listener ONLY when actively in Darkroom (never hijacks Curator!)
  useEffect(() => {
    if (activeTab !== "darkroom") return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
      ) {
        return;
      }
      const pastedFiles: File[] = [];
      for (const item of Array.from(e.clipboardData?.items || [])) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void handleUploadFiles(pastedFiles, "paste");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [activeTab, handleUploadFiles]);

  const handleExtractScreenshot = useCallback(
    async (file: File) => {
      const url = URL.createObjectURL(file);
      try {
        const decoded = await decodeBlobToImageAndRgba(url);
        const extracted = extractThemeFromScreenshot(
          decoded.rgba,
          decoded.width,
          decoded.height
        );
        handleSelectTheme(extracted);
        showToast(
          `Extracted ${extracted.polarity}-mode palette (${extracted.palette.length} colors)`
        );
      } catch {
        showToast("Could not decode screenshot image");
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    [handleSelectTheme, showToast]
  );

  const loadRemoteIntoDarkroom = useCallback(
    async (
      cand: {
        uid: string;
        name: string;
        url: string;
        thumbUrl?: string;
        provider: DiscoveryCandidate["provider"];
        license?: string;
        licenseUrl?: string;
        attribution?: string;
        authorUrl?: string;
        sourceUrl?: string;
        artistSourceUrl?: string;
        downloadLocation?: string;
      },
      cachedBlob?: Blob
    ) => {
      try {
        let blob = cachedBlob;
        if (!blob) {
          blob = await fetchRemoteImageBlob(cand.url);
        }

        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);
        const decoded = await decodeBlobToImageAndRgba(objectUrl);

        const id = `disc-${cand.uid}`;
        setDecodedLru(id, decoded);

        const isPinned = pins.some((p) => p.uid === cand.uid);
        const item: StudioItem = {
          id,
          uid: cand.uid,
          name: cand.name,
          source: "discover",
          provider: cand.provider,
          objectUrl,
          remoteUrl: cand.url,
          thumbUrl: cand.thumbUrl || objectUrl,
          fileSize: blob.size,
          mimeType: blob.type || "image/jpeg",
          license: cand.license,
          licenseUrl: cand.licenseUrl,
          attribution: cand.attribution,
          authorUrl: cand.authorUrl,
          sourceUrl: cand.sourceUrl,
          artistSourceUrl: cand.artistSourceUrl,
          downloadLocation: cand.downloadLocation,
          analyzing: true,
          pinned: isPinned,
        };

        setItems((prev) => [item, ...prev.filter((p) => p.id !== id)]);
        setActiveItemId(id);
        setActiveImage(decoded.img);
        navigateToAppTab("darkroom");

        void analyzeItemById(
          id,
          decoded,
          blob.size,
          blob.type || "image/jpeg",
          theme,
          layout
        );
      } catch (err) {
        const curr = getCurrentHistoryRoute();
        if (curr?.wp) {
          commitWallroomHistory(
            {
              appTab: curr.appTab,
              drawer: null,
              mode: curr.mode,
              tab: curr.tab,
              collectionId: curr.collectionId,
              searchQuery: curr.searchQuery,
              aspect: curr.aspect,
              minRes: curr.minRes,
              tone: curr.tone,
              color: curr.color,
              wp: null,
              wf: null,
              board: curr.board ?? null,
              similarUid: curr.similarUid ?? null,
              overlayKind: null,
            },
            "replace"
          );
        }
        showToast(
          err instanceof Error
            ? `Failed to open in Darkroom: ${err.message}`
            : "Failed to open in Darkroom"
        );
      }
    },
    [analyzeItemById, layout, navigateToAppTab, pins, setDecodedLru, showToast, theme]
  );

  const handleTogglePinItem = useCallback(
    async (item: StudioItem) => {
      const currentlyPinned = pinnedUidSet.has(item.uid);
      if (currentlyPinned) {
        await removePin(item.uid);
        setPins((prev) => prev.filter((p) => p.uid !== item.uid));
        setItems((prev) =>
          prev.map((it) => (it.uid === item.uid ? { ...it, pinned: false } : it))
        );
        setBoards(prunePinFromAllBoards(item.uid));
        showToast(`Removed ${item.name} from Saved`);
      } else {
        const rec: PinnedRecord = {
          uid: item.uid,
          name: item.name,
          dhash: item.report?.dhash || "",
          themeId: theme.id,
          provider: item.provider || "local",
          remoteUrl: item.remoteUrl,
          thumbUrl: item.remoteUrl ? item.thumbUrl : undefined,
          sourceUrl: item.sourceUrl,
          artistSourceUrl: item.artistSourceUrl,
          attribution: item.attribution,
          authorUrl: item.authorUrl,
          license: item.license,
          licenseUrl: item.licenseUrl,
          downloadLocation: item.downloadLocation,
          width: item.report?.width,
          height: item.report?.height,
          totalScore: item.report?.totalScore,
          savedAt: Date.now(),
        };
        await savePin(rec);
        setPins((prev) => [rec, ...prev.filter((p) => p.uid !== rec.uid)]);
        setItems((prev) =>
          prev.map((it) => (it.uid === item.uid ? { ...it, pinned: true } : it))
        );
        showToast(`Saved ${item.name}`);
      }
    },
    [pinnedUidSet, showToast, theme.id]
  );

  const handleTogglePinCandidate = useCallback(
    async (
      cand: DiscoveryCandidate,
      score?: number,
      dhash?: string,
      mediaProfile?: MediaProfile
    ) => {
      if (pinnedUidSet.has(cand.uid)) {
        await removePin(cand.uid);
        setPins((prev) => prev.filter((p) => p.uid !== cand.uid));
        setBoards(prunePinFromAllBoards(cand.uid));
        showToast(`Removed ${cand.title} from Saved`);
        return;
      }
      const rec: PinnedRecord = {
        uid: cand.uid,
        name: cand.title,
        dhash: dhash || "",
        themeId: "curated",
        provider: cand.provider,
        remoteUrl: cand.url,
        thumbUrl: cand.thumbUrl,
        sourceUrl: cand.sourceUrl,
        artistSourceUrl: cand.artistSourceUrl,
        attribution:
          cand.attribution ||
          (cand.provider === "konachan" || cand.provider === "wallhaven"
            ? cand.provenance?.uploader
            : undefined),
        authorUrl: cand.authorUrl,
        license: cand.license,
        licenseUrl: cand.licenseUrl,
        downloadLocation: cand.downloadLocation,
        width: cand.width,
        height: cand.height,
        totalScore: score ?? cand.preScore,
        mediaProfile,
        savedAt: Date.now(),
      };
      await savePin(rec);
      setPins((prev) => [rec, ...prev.filter((p) => p.uid !== rec.uid)]);
      showToast(`Saved ${cand.title}`);
    },
    [pinnedUidSet, showToast]
  );

  const handleBlockItem = useCallback(
    async (item: StudioItem) => {
      const dhash = item.report?.dhash || "";
      const nextBl = await blockEntry({
        uid: item.uid,
        dhash,
        title: item.name,
        thumbUrl: item.thumbUrl,
        reason: "not_my_taste",
      });
      setBlocklist(nextBl);
      decodedCacheRef.current.delete(item.id);
      const removed = item;
      setItems((prev) => {
        const remaining = prev.filter((it) => it.id !== item.id);
        if (activeItemId === item.id) {
          setActiveItemId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
      showToast(`Hidden ${item.name}`, {
        undoLabel: "Undo",
        onUndo: () => {
          void unblockEntry({ uid: removed.uid, dhash }).then((restored) => {
            setBlocklist(restored);
            setItems((prev) => [removed, ...prev]);
            setActiveItemId(removed.id);
          });
        },
      });
    },
    [activeItemId, showToast]
  );

  // Hide-First, Categorize-Optional Toast (1-click reason upgrades!)
  const handleBlockCandidate = useCallback(
    async (
      cand: DiscoveryCandidate,
      opts?: {
        dhash?: string;
        reason?: ExplicitFeedbackReason;
        feedbackEventId?: string;
        onUpgradeReason?: (reason: ExplicitFeedbackReason) => void;
      }
    ) => {
      const dhash = opts?.dhash;
      const reason = opts?.reason ?? "not_my_taste";
      const nextBl = await blockEntry({
        uid: cand.uid,
        dhash,
        title: cand.title,
        thumbUrl: cand.thumbUrl,
        reason,
      });
      setBlocklist(nextBl);

      const quickUpgrades: ToastState["reasonUpgrades"] =
        reason === "not_my_taste" && opts?.onUpgradeReason
          ? (
              [
                { reason: "ai_slop", label: "AI-generated" },
                { reason: "blurry_upscaled", label: "Soft or upscaled" },
                { reason: "compression_artifacts", label: "Artifacts" },
                { reason: "off_topic", label: "Wrong mood" },
              ] as Array<{ reason: ExplicitFeedbackReason; label: string }>
            ).map((item) => ({
              reason: item.reason,
              label: item.label,
              onSelect: () => {
                opts.onUpgradeReason?.(item.reason);
                void blockEntry({
                  uid: cand.uid,
                  dhash,
                  title: cand.title,
                  thumbUrl: cand.thumbUrl,
                  reason: item.reason,
                }).then(setBlocklist);
              },
            }))
          : undefined;

      const labelText =
        reason !== "not_my_taste"
          ? "Hidden · Taste updated"
          : "Hidden · Tell us why?";

      showToast(labelText, {
        undoLabel: "Undo",
        onUndo: () => {
          void unblockEntry({ uid: cand.uid, dhash }).then(setBlocklist);
        },
        reasonUpgrades: quickUpgrades,
      });
    },
    [showToast]
  );

  const handleRemovePin = useCallback((uid: string) => {
    void removePin(uid).then(() => {
      setPins((prev) => prev.filter((p) => p.uid !== uid));
      setItems((prev) =>
        prev.map((it) => (it.uid === uid ? { ...it, pinned: false } : it))
      );
      setBoards(prunePinFromAllBoards(uid));
    });
  }, []);

  const handleCreateBoard = useCallback(
    (
      name: string,
      color?: string,
      initialUids?: string[]
    ): SavedBoard | null => {
      const res = createBoard(name, { color, initialUids });
      if (!res) {
        const currentCount = loadBoards().length;
        showToast(
          currentCount >= MAX_BOARDS
            ? `Board limit reached (max ${MAX_BOARDS} boards)`
            : "Enter a valid board name"
        );
        return null;
      }
      setBoards(res.boards);
      showToast(
        initialUids?.length
          ? `Created "${res.board.name}" & added wallpaper`
          : `Created board "${res.board.name}"`
      );
      return res.board;
    },
    [showToast]
  );

  const handleRenameBoard = useCallback(
    (boardId: string, name: string, color?: string) => {
      const next = renameBoard(boardId, name, color);
      setBoards(next);
      showToast("Board updated");
    },
    [showToast]
  );

  const handleDeleteBoard = useCallback(
    (boardId: string) => {
      const next = deleteBoard(boardId);
      setBoards(next);
      setSelectedBoardId((curr) => (curr === boardId ? null : curr));
      showToast("Deleted board (wallpapers kept in All Saved)");
    },
    [showToast]
  );

  const handleTogglePinInBoard = useCallback((boardId: string, uid: string) => {
    const next = togglePinInBoard(boardId, uid);
    setBoards(next);
  }, []);

  const handleExportLibrary = useCallback(() => {
    const backup = buildSavedLibraryBackup(pins, boards);
    const blob = new Blob([JSON.stringify(backup, null, 2)], {
      type: "application/json",
    });
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerDownload(blob, `wallroom-saved-${dateStr}.json`);
    showToast(
      `Exported ${pins.length} wallpaper${pins.length === 1 ? "" : "s"} & ${boards.length} board${boards.length === 1 ? "" : "s"}`
    );
  }, [boards, pins, showToast]);

  const handleImportLibrary = useCallback(
    async (fileText: string) => {
      const parsed = parseSavedLibraryImport(fileText);
      if (!parsed) {
        showToast("Could not import file — invalid or empty Wallroom backup JSON");
        return;
      }

      const existingPins = await loadPins();
      const existingUids = new Set(existingPins.map((p) => p.uid));
      let addedPins = 0;

      for (const pin of parsed.pins) {
        if (existingUids.has(pin.uid)) continue;
        await savePin(pin);
        existingUids.add(pin.uid);
        addedPins += 1;
      }

      const refreshedPins = await loadPins();
      setPins(refreshedPins);

      const {
        boards: nextBoards,
        addedCount,
        mergedCount,
      } = mergeImportedBoards(parsed.boards);
      setBoards(nextBoards);

      const touchedBoards = addedCount + mergedCount;
      showToast(
        `Imported ${addedPins} wallpaper${addedPins === 1 ? "" : "s"} & ${touchedBoards} board${touchedBoards === 1 ? "" : "s"}`
      );
    },
    [showToast]
  );

  const handleImportSharedBoard = useCallback(
    async (boardName: string, sharedPins: PinnedRecord[]) => {
      if (sharedPins.length === 0) return;

      const existingPins = await loadPins();
      const existingUids = new Set(existingPins.map((p) => p.uid));
      for (const pin of sharedPins) {
        if (existingUids.has(pin.uid)) continue;
        await savePin(pin);
        existingUids.add(pin.uid);
      }

      const refreshedPins = await loadPins();
      setPins(refreshedPins);

      const currentBoards = loadBoards();
      const now = Date.now();
      const cleanName = boardName.trim() || "Shared Collection";
      const incomingBoard: SavedBoard = {
        id: `board-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        color: BOARD_COLORS[currentBoards.length % BOARD_COLORS.length],
        uids: sharedPins.map((p) => p.uid),
        createdAt: now,
        updatedAt: now,
      };
      const merged = mergeImportedBoards([incomingBoard]);
      setBoards(merged.boards);

      const matchedBoard =
        merged.boards.find(
          (b) => b.name.toLowerCase() === cleanName.toLowerCase()
        ) ??
        merged.boards.find((b) => b.id === incomingBoard.id) ??
        null;
      setSelectedBoardId(matchedBoard?.id ?? null);

      setSharedBoardToken(null);
      sharedBoardTokenRef.current = null;
      setSavedPreviewUid(null);
      savedPreviewUidRef.current = null;

      const disc = latestDiscoveryRouteRef.current;
      commitWallroomHistory(
        {
          appTab: "saved",
          drawer: null,
          mode: disc.mode,
          tab: disc.tab,
          collectionId: disc.collectionId,
          searchQuery: disc.searchQuery,
          aspect: disc.aspect,
          minRes: disc.minRes,
          tone: disc.tone,
          color: disc.color,
          wp: null,
          wf: null,
          board: null,
          similarUid: disc.similarUid ?? null,
          overlayKind: null,
        },
        "replace"
      );

      showToast(
        `Saved "${matchedBoard?.name ?? cleanName}" (${sharedPins.length} wallpaper${sharedPins.length === 1 ? "" : "s"})`
      );
    },
    [showToast]
  );

  const handleDismissSharedBoard = useCallback(() => {
    setSharedBoardToken(null);
    sharedBoardTokenRef.current = null;
    setSavedPreviewUid(null);
    savedPreviewUidRef.current = null;

    const disc = latestDiscoveryRouteRef.current;
    commitWallroomHistory(
      {
        appTab: "saved",
        drawer: null,
        mode: disc.mode,
        tab: disc.tab,
        collectionId: disc.collectionId,
        searchQuery: disc.searchQuery,
        aspect: disc.aspect,
        minRes: disc.minRes,
        tone: disc.tone,
        color: disc.color,
        wp: null,
        wf: null,
        board: null,
        similarUid: disc.similarUid ?? null,
        overlayKind: null,
      },
      "replace"
    );
  }, []);

  const handleDownloadPinned = useCallback(
    async (pin: PinnedRecord) => {
      if (!pin.remoteUrl) return;
      try {
        fireUnsplashDownloadTrack(pin.downloadLocation);
        const blob = await fetchRemoteImageBlob(pin.remoteUrl);
        const ext = blob.type.includes("png") ? ".png" : ".jpg";
        const safeName =
          pin.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60) || pin.uid;
        triggerDownload(blob, `${safeName}${ext}`);
        showToast(`Downloaded ${pin.name}`);
      } catch (err) {
        showToast(
          err instanceof Error ? `Download failed: ${err.message}` : "Download failed"
        );
      }
    },
    [showToast]
  );

  // Darkroom Exports
  const handleExport8Bit = useCallback(async () => {
    if (!activeItem) return;
    const decoded = decodedCacheRef.current.get(activeItem.id);
    if (!decoded) return;
    setExporting8(true);
    try {
      fireUnsplashDownloadTrack(activeItem.downloadLocation);
      const blob = await exportGradedPng8Bit(
        decoded.img,
        decoded.width,
        decoded.height,
        lutData,
        LUT_GRID_SIZE,
        { dither: harmonize.dither, oledBlack: harmonize.oledBlack }
      );
      const stem = activeItem.name.replace(/\.[^.]+$/, "");
      const suffix = lutData ? `--${theme.id}` : "";
      triggerDownload(blob, `${stem}${suffix}.png`);
      showToast(`Exported 8-bit PNG (${decoded.width}×${decoded.height})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "8-bit export failed");
    } finally {
      setExporting8(false);
    }
  }, [activeItem, harmonize.dither, harmonize.oledBlack, lutData, showToast, theme.id]);

  const handleExport16Bit = useCallback(async () => {
    if (!activeItem) return;
    const decoded = decodedCacheRef.current.get(activeItem.id);
    if (!decoded) return;
    setExporting16(true);
    try {
      fireUnsplashDownloadTrack(activeItem.downloadLocation);
      const effSettings: HarmonizeSettings =
        harmonize.preset === "off"
          ? { ...harmonize, strength: 0, oledBlack: false }
          : harmonize;
      const blob = await exportPng16BitInWorker(
        decoded.rgba,
        decoded.width,
        decoded.height,
        theme.palette,
        effSettings
      );
      const stem = activeItem.name.replace(/\.[^.]+$/, "");
      triggerDownload(blob, `${stem}--${theme.id}-16bit.png`);
      showToast(`Exported lossless 16-bit RGB PNG (${decoded.width}×${decoded.height})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "16-bit export failed");
    } finally {
      setExporting16(false);
    }
  }, [activeItem, harmonize, showToast, theme.id, theme.palette]);

  return (
    <div className="relative flex h-[100dvh] flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {/* Matte studio film-grain overlay preventing 8-bit gradient banding */}
      <div aria-hidden="true" className="wr-grain-overlay" />

      <TopBar
        activeTab={activeTab}
        onTabChange={(nextTab) => navigateToAppTab(nextTab, "push")}
        pinnedCount={pins.length}
        blockedCount={blocklist.uids.length}
        studioCount={visibleItems.length}
        feedbackCount={feedbackCount}
        onOpenLearningInspector={handleOpenLearningDrawer}
        onUploadFiles={(files) => void handleUploadFiles(files, "upload")}
        searchQuery={searchQuery}
        onSearchSubmit={(q) => dispatchDiscoveryCommand({ kind: "search", query: q })}
        onSelectColorSearch={(hex) =>
          dispatchDiscoveryCommand({ kind: "color", hex })
        }
        onSelectQuickMood={(collectionId) =>
          dispatchDiscoveryCommand({ kind: "mood", collectionId })
        }
        quickMoods={quickMoods}
        recentSearches={recentSearches}
        onClearRecentSearches={() => {
          clearRecentSearches();
          setRecentSearches([]);
        }}
        onResetHome={() => dispatchDiscoveryCommand({ kind: "reset_home" })}
        mobileSearchOpen={mobileSearchOpen}
        onMobileSearchOpenChange={handleMobileSearchOpenChange}
      />

      {/* Primary View: Discovery-First 4K Gallery (pauses worker queue when hidden!) */}
      <div className={activeTab === "curate" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <CuratorView
          isActive={activeTab === "curate"}
          learningRevision={learningRevision}
          pinnedUids={pinnedUidSet}
          pins={pins}
          blocklist={blocklist}
          externalCommand={discoveryCommand}
          historyRouteEvent={historyRouteEvent}
          onDiscoveryRouteChange={handleDiscoveryRouteChange}
          onActiveSearchChange={setSearchQuery}
          onRecentSearchesChange={setRecentSearches}
          onTogglePin={(cand, score, dhash, profile) =>
            void handleTogglePinCandidate(cand, score, dhash, profile)
          }
          onBlock={(cand, opts) => void handleBlockCandidate(cand, opts)}
          onOpenInDarkroom={(cand, cachedBlob) =>
            void loadRemoteIntoDarkroom(
              {
                uid: cand.uid,
                name: cand.title,
                url: cand.url,
                thumbUrl: cand.thumbUrl,
                provider: cand.provider,
                license: cand.license,
                licenseUrl: cand.licenseUrl,
                attribution:
                  cand.attribution ||
                  (cand.provider === "konachan" || cand.provider === "wallhaven"
                    ? cand.provenance?.uploader
                    : undefined),
                authorUrl: cand.authorUrl,
                sourceUrl: cand.sourceUrl,
                artistSourceUrl: cand.artistSourceUrl,
                downloadLocation: cand.downloadLocation,
              },
              cachedBlob
            )
          }
          onFeedbackRecorded={refreshFeedbackCount}
          onNotify={showToast}
        />
      </div>

      {activeTab === "saved" && (
        <SavedView
          pins={pins}
          boards={boards}
          selectedBoardId={selectedBoardId}
          onSelectBoardId={setSelectedBoardId}
          sharedBoardToken={sharedBoardToken}
          blocklist={blocklist}
          externalPreviewUid={savedPreviewUid}
          onPreviewPinChange={handleSavedPreviewPinChange}
          onDownloadPinned={handleDownloadPinned}
          onOpenPinnedInDarkroom={(pin) => {
            if (!pin.remoteUrl) return;
            setSavedPreviewUid(null);
            savedPreviewUidRef.current = null;
            void loadRemoteIntoDarkroom({
              uid: pin.uid,
              name: pin.name,
              url: pin.remoteUrl,
              thumbUrl: pin.thumbUrl,
              provider:
                (pin.provider as DiscoveryCandidate["provider"]) || "wallhaven",
              license: pin.license,
              licenseUrl: pin.licenseUrl,
              attribution: pin.attribution,
              authorUrl: pin.authorUrl,
              sourceUrl: pin.sourceUrl,
              artistSourceUrl: pin.artistSourceUrl,
              downloadLocation: pin.downloadLocation,
            });
          }}
          onRemovePin={handleRemovePin}
          onUnblockUid={(uid) => {
            void unblockEntry({ uid }).then(setBlocklist);
          }}
          onUnblockDhash={(dhash) => {
            void unblockEntry({ dhash }).then(setBlocklist);
          }}
          onCreateBoard={handleCreateBoard}
          onRenameBoard={handleRenameBoard}
          onDeleteBoard={handleDeleteBoard}
          onTogglePinInBoard={handleTogglePinInBoard}
          onExportLibrary={handleExportLibrary}
          onImportLibrary={handleImportLibrary}
          onImportSharedBoard={handleImportSharedBoard}
          onDismissSharedBoard={handleDismissSharedBoard}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {/* Optional Darkroom / Designer (Moved to the back) */}
      {activeTab === "darkroom" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:flex-row lg:overflow-hidden">
          <LightTableCanvas
            items={visibleItems}
            activeItem={activeItem}
            activeImage={activeImage}
            lutData={lutData}
            lutGridSize={LUT_GRID_SIZE}
            harmonize={harmonize}
            layout={layout}
            showOverlay={showOverlay}
            onToggleOverlay={() => setShowOverlay((v) => !v)}
            onSelectLayoutPreset={handleSelectLayoutPreset}
            onUpdateWidgets={handleUpdateWidgets}
            onResetLayout={handleResetLayout}
            heatmapMode={heatmapMode}
            onHeatmapModeChange={setHeatmapMode}
            onSelectItem={setActiveItemId}
            onUploadFiles={(files) => void handleUploadFiles(files, "upload")}
            onTogglePin={(it) => void handleTogglePinItem(it)}
            onBlockItem={(it) => void handleBlockItem(it)}
          />

          <InspectorRail
            activeItem={activeItem}
            report={activeItem?.report ?? null}
            analyzing={Boolean(activeItem?.analyzing)}
            theme={theme}
            layout={layout}
            harmonize={harmonize}
            exporting8={exporting8}
            exporting16={exporting16}
            onSelectTheme={handleSelectTheme}
            onTogglePolarity={() =>
              setTheme((prev) => ({
                ...prev,
                polarity: prev.polarity === "dark" ? "light" : "dark",
                lumaRange: prev.polarity === "dark" ? [0.54, 0.94] : [0.06, 0.48],
              }))
            }
            onToggleThemeOled={() => {
              const nextOled = !theme.oledBlack;
              setTheme((prev) => ({ ...prev, oledBlack: nextOled }));
              setHarmonize((h) => ({ ...h, oledBlack: nextOled }));
            }}
            onExtractScreenshot={(file) => void handleExtractScreenshot(file)}
            onHarmonizeChange={setHarmonize}
            onExport8Bit={() => void handleExport8Bit()}
            onExport16Bit={() => void handleExport16Bit()}
          />
        </main>
      )}

      {/* Scrutable "What Wallroom Learned" Inspector Drawer */}
      <LearningInspectorDrawer
        open={learningDrawerOpen}
        onClose={handleCloseLearningDrawer}
        onModelChanged={() => {
          refreshFeedbackCount();
          setLearningRevision((v) => v + 1);
        }}
        onNotify={(msg) => showToast(msg)}
      />

      {/* Calm Adaptive Toast with Optional Reason Chips & Undo */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-3">
          <div
            key={toast.id}
            role="status"
            className="wr-popover-enter wr-glass-dock pointer-events-auto flex max-w-[94vw] flex-wrap items-center gap-2 rounded-[14px] px-3.5 py-2 text-[12.5px] text-[var(--ink-primary)] shadow-[var(--popover-shadow)]"
          >
            <span className="text-[var(--ink-primary)]">{toast.message}</span>
            {toast.reasonUpgrades && (
              <div className="flex flex-wrap items-center gap-1.5">
                {toast.reasonUpgrades.map((u) => (
                  <button
                    key={u.reason}
                    type="button"
                    onClick={() => {
                      u.onSelect();
                      setToast(null);
                    }}
                    className="wr-press rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {u.label}
                  </button>
                ))}
              </div>
            )}
            {toast.onUndo && (
              <button
                type="button"
                onClick={() => {
                  toast.onUndo?.();
                  setToast(null);
                }}
                className="wr-press inline-flex items-center gap-1 rounded-[5px] border border-[var(--accent-brass)]/35 bg-[var(--accent-brass-dim)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-brass)] hover:border-[var(--accent-brass)]/60 hover:text-[var(--ink-primary)]"
              >
                <Undo2 className="h-3 w-3" />
                {toast.undoLabel || "Undo"}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
              className="wr-press-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
