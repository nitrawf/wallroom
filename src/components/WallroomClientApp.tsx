"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Compass, Sliders, Undo2, X } from "lucide-react";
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
import {
  DEFAULT_STUDIO_ADJUSTMENTS,
  buildStudioExportFilename,
  computeStudioExportCropRect,
  type StudioAdjustments,
  type StudioCropPresetId,
} from "@/lib/darkroomStudio";
import { GRADE_PRESETS, LAYOUT_PRESETS } from "@/lib/layouts";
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
import {
  CURATED_THEMES,
  extractThemeFromScreenshot,
  getThemeById,
} from "@/lib/palettes";
import { renderSampleToBlob } from "@/lib/sampleArtwork";
import {
  blockEntry,
  isEntryBlocked,
  loadBlocklist,
  loadPins,
  removePin,
  savePin,
  unblockEntry,
} from "@/lib/storage";
import { exportStudioImage } from "@/lib/webglLut";
import { analyzeImageInWorker } from "@/lib/workerClient";
import type {
  BlocklistState,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  HarmonizeSettings,
  MediaProfile,
  PinnedRecord,
  Polarity,
  StudioItem,
  ThemePaletteSpec,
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
const MAX_DECODED_LRU = 5;

function decodeImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = url;
  });
}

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
  const [discoverQuickPicks, setDiscoverQuickPicks] = useState<
    DiscoveryCandidate[]
  >([]);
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

  // Flagship Darkroom Studio state (pure untouched original on open)
  const [theme, setTheme] = useState<ThemePaletteSpec>(() =>
    getThemeById("catppuccin-mocha")
  );
  const [harmonize, setHarmonize] = useState<HarmonizeSettings>(() => ({
    preset: "off",
    strength: 0,
    preserveLuminance: GRADE_PRESETS.balanced.preserveLuminance,
    protectHighlights: GRADE_PRESETS.balanced.protectHighlights,
    oledBlack: false,
    dither: true,
    chromaScale: 1.0,
  }));
  const [studioAdjustments, setStudioAdjustments] = useState<StudioAdjustments>(
    DEFAULT_STUDIO_ADJUSTMENTS
  );
  const [cropPreset, setCropPreset] = useState<StudioCropPresetId>("original");
  const [loadingDarkroomRemote, setLoadingDarkroomRemote] = useState(false);

  const [items, setItems] = useState<StudioItem[]>([]);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [activeImage, setActiveImage] = useState<HTMLImageElement | null>(null);

  const [pins, setPins] = useState<PinnedRecord[]>([]);
  const [blocklist, setBlocklist] = useState<BlocklistState>({
    uids: [],
    dhashes: [],
    entries: [],
  });
  const [exportingFormat, setExportingFormat] = useState<"png" | "jpeg" | null>(
    null
  );
  const [toast, setToast] = useState<ToastState | null>(null);

  const decodedImageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);

  // Bounded LRU cache for decoded Darkroom HTMLImageElements
  const setDecodedImageLru = useCallback((id: string, img: HTMLImageElement) => {
    const map = decodedImageCacheRef.current;
    if (map.has(id)) {
      map.delete(id);
    } else if (map.size >= MAX_DECODED_LRU) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(id, img);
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
    if (harmonize.preset === "off" || harmonize.strength <= 0.001) {
      return null;
    }
    return buildOklabLut(theme.palette, {
      gridSize: LUT_GRID_SIZE,
      strength: harmonize.strength,
      preserveLuminance: harmonize.preserveLuminance,
      protectHighlights: harmonize.protectHighlights,
      oledBlack: false,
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
    const cached = decodedImageCacheRef.current.get(activeItem.id);
    if (cached) {
      setActiveImage(cached);
    } else if (activeItem.objectUrl) {
      void decodeImageElement(activeItem.objectUrl)
        .then((img) => {
          if (cancelled) return;
          setDecodedImageLru(activeItem.id, img);
          setActiveImage(img);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeItem, setDecodedImageLru]);

  const handleSelectTheme = useCallback((nextTheme: ThemePaletteSpec) => {
    setTheme(nextTheme);
    setHarmonize((prev) => {
      const wasOff = prev.preset === "off" || prev.strength <= 0.001;
      if (!wasOff) return prev;
      return {
        ...prev,
        preset: "balanced",
        strength: 0.32,
        preserveLuminance: nextTheme.preserveLuminance,
        protectHighlights: nextTheme.protectHighlights,
        oledBlack: false,
      };
    });
  }, []);

  const handleSetThemePolarity = useCallback((nextPolarity: Polarity) => {
    setTheme((prev) => {
      if (prev.polarity === nextPolarity) return prev;
      if (prev.group !== "custom") {
        if (prev.id === "catppuccin-mocha" && nextPolarity === "light") {
          return getThemeById("catppuccin-latte");
        }
        if (prev.id === "catppuccin-latte" && nextPolarity === "dark") {
          return getThemeById("catppuccin-mocha");
        }
        const match = CURATED_THEMES.find((t) => t.polarity === nextPolarity);
        if (match) return match;
      }
      return {
        ...prev,
        polarity: nextPolarity,
        lumaRange: nextPolarity === "light" ? [0.54, 0.94] : [0.06, 0.48],
      };
    });
  }, []);

  const handleResetDarkroom = useCallback(() => {
    setStudioAdjustments(DEFAULT_STUDIO_ADJUSTMENTS);
    setHarmonize((prev) => ({
      ...prev,
      preset: "off",
      strength: 0,
      oledBlack: false,
    }));
    setCropPreset("original");
  }, []);

  const handleQuickPicksChange = useCallback(
    (candidates: DiscoveryCandidate[]) => {
      setDiscoverQuickPicks(candidates.slice(0, 6));
    },
    []
  );

  const visibleDiscoverQuickPicks = useMemo(
    () =>
      discoverQuickPicks.filter(
        (c) => !isEntryBlocked(blocklist, { uid: c.uid, dhash: c.thumbDhash })
      ),
    [blocklist, discoverQuickPicks]
  );

  const handleBrowseDiscoverFromDarkroom = useCallback(() => {
    navigateToAppTab("curate", "push");
  }, [navigateToAppTab]);

  const handleRemoveDarkroomItem = useCallback(
    (id: string) => {
      decodedImageCacheRef.current.delete(id);
      setItems((prev) => {
        const remaining = prev.filter((it) => it.id !== id);
        if (activeItemId === id) {
          setActiveItemId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
    },
    [activeItemId]
  );

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[], sourceKind: "upload" | "paste" = "upload") => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name)
      );
      if (files.length === 0) return;

      navigateToAppTab("darkroom");
      let firstNewId: string | null = null;
      let firstImg: HTMLImageElement | null = null;
      let firstLoadedName = "";
      let loadedCount = 0;

      for (const file of files) {
        const objectUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(objectUrl);
        try {
          const img = await decodeImageElement(objectUrl);
          const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          setDecodedImageLru(id, img);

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
            analyzing: false,
          };

          setItems((prev) => [item, ...prev]);
          loadedCount++;
          if (!firstNewId) {
            firstNewId = id;
            firstImg = img;
            firstLoadedName = item.name;
          }
        } catch {
          URL.revokeObjectURL(objectUrl);
          objectUrlsRef.current.delete(objectUrl);
        }
      }

      if (firstNewId && firstImg) {
        setActiveItemId(firstNewId);
        setActiveImage(firstImg);
        showToast(
          loadedCount > 1
            ? `Loaded ${loadedCount} wallpapers into Darkroom`
            : `Loaded ${firstLoadedName || "clipboard image"} into Darkroom`
        );
      }
    },
    [navigateToAppTab, setDecodedImageLru, showToast]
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
      setLoadingDarkroomRemote(true);
      try {
        let blob = cachedBlob;
        if (!blob) {
          blob = await fetchRemoteImageBlob(cand.url);
        }

        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);
        const img = await decodeImageElement(objectUrl);

        const id = `disc-${cand.uid}`;
        setDecodedImageLru(id, img);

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
          analyzing: false,
          pinned: isPinned,
        };

        setItems((prev) => [item, ...prev.filter((p) => p.id !== id)]);
        setActiveItemId(id);
        setActiveImage(img);
        navigateToAppTab("darkroom");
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
      } finally {
        setLoadingDarkroomRemote(false);
      }
    },
    [navigateToAppTab, pins, setDecodedImageLru, showToast]
  );

  const handleSelectSavedPinInDarkroom = useCallback(
    (pin: PinnedRecord) => {
      if (!pin.remoteUrl) {
        showToast("Original remote image unavailable for this saved item");
        return;
      }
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
    },
    [loadRemoteIntoDarkroom, showToast]
  );

  const handlePickDiscoverCandidateInDarkroom = useCallback(
    (cand: DiscoveryCandidate) => {
      void loadRemoteIntoDarkroom({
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
      });
    },
    [loadRemoteIntoDarkroom]
  );

  const handleLoadSampleIntoDarkroom = useCallback(
    async (sampleId: string) => {
      setLoadingDarkroomRemote(true);
      try {
        const { blob, width, height, name } =
          await renderSampleToBlob(sampleId);
        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);

        const decoded = await decodeBlobToImageAndRgba(objectUrl);
        const id = `sample-${sampleId}`;
        const uid = `sample-${sampleId}`;
        setDecodedImageLru(id, decoded.img);

        const isPinned = pins.some((p) => p.uid === uid);
        const item: StudioItem = {
          id,
          uid,
          name,
          source: "sample",
          provider: "sample",
          objectUrl,
          thumbUrl: objectUrl,
          fileSize: blob.size,
          mimeType: "image/png",
          analyzing: true,
          pinned: isPinned,
        };

        setItems((prev) => [item, ...prev.filter((p) => p.id !== id)]);
        setActiveItemId(id);
        setActiveImage(decoded.img);
        navigateToAppTab("darkroom");
        showToast(`Loaded studio sample "${name}"`);

        void analyzeImageInWorker(
          {
            rgba: decoded.rgba,
            width: decoded.width || width,
            height: decoded.height || height,
            fileSize: blob.size,
            mimeType: "image/png",
          },
          theme,
          LAYOUT_PRESETS[0],
          { allowSub4k: true, computeGradedProjection: false }
        )
          .then((report) => {
            setItems((prev) =>
              prev.map((it) =>
                it.id === id ? { ...it, report, analyzing: false } : it
              )
            );
          })
          .catch(() => {
            setItems((prev) =>
              prev.map((it) =>
                it.id === id ? { ...it, analyzing: false } : it
              )
            );
          });
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Failed to load sample: ${err.message}`
            : "Failed to load studio sample"
        );
      } finally {
        setLoadingDarkroomRemote(false);
      }
    },
    [navigateToAppTab, pins, setDecodedImageLru, showToast, theme]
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
          width:
            decodedImageCacheRef.current.get(item.id)?.naturalWidth ??
            item.report?.width,
          height:
            decodedImageCacheRef.current.get(item.id)?.naturalHeight ??
            item.report?.height,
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

  // Flagship Darkroom Studio Exports (Cropped + Studio-Graded PNG / JPEG)
  const handleExportStudio = useCallback(
    async (format: "png" | "jpeg") => {
      if (!activeItem || exportingFormat !== null) return;
      const img =
        decodedImageCacheRef.current.get(activeItem.id) ?? activeImage;
      if (!img) return;
      setExportingFormat(format);
      try {
        fireUnsplashDownloadTrack(activeItem.downloadLocation);
        const blob = await exportStudioImage(img, lutData, LUT_GRID_SIZE, {
          studio: studioAdjustments,
          dither: harmonize.dither,
          oledBlack: studioAdjustments.oledBlack || harmonize.oledBlack,
          cropPreset,
          format,
          quality: format === "jpeg" ? 0.93 : undefined,
        });
        const ext = format === "jpeg" ? "jpg" : "png";
        const filename = buildStudioExportFilename(
          activeItem.name,
          cropPreset,
          ext
        );
        const rect = computeStudioExportCropRect(
          img.naturalWidth,
          img.naturalHeight,
          cropPreset
        );
        triggerDownload(blob, filename);
        showToast(
          `Exported ${format.toUpperCase()} (${rect.cw}×${rect.ch})`
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `${format.toUpperCase()} export failed`
        );
      } finally {
        setExportingFormat(null);
      }
    },
    [
      activeImage,
      activeItem,
      cropPreset,
      exportingFormat,
      harmonize.dither,
      harmonize.oledBlack,
      lutData,
      showToast,
      studioAdjustments,
    ]
  );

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
          onQuickPicksChange={handleQuickPicksChange}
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
          onBrowseDiscover={handleBrowseDiscoverFromDarkroom}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {/* Flagship Darkroom Studio */}
      {activeTab === "darkroom" && (
        <main
          className={
            activeItem
              ? "flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:flex-row"
              : "flex min-h-0 flex-1 flex-col overflow-x-clip overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:flex-row lg:overflow-hidden"
          }
        >
          <LightTableCanvas
            items={visibleItems}
            activeItem={activeItem}
            activeImage={activeImage}
            savedPins={pins}
            discoverQuickPicks={visibleDiscoverQuickPicks}
            loadingRemote={loadingDarkroomRemote}
            lutData={lutData}
            lutGridSize={LUT_GRID_SIZE}
            harmonize={harmonize}
            studio={studioAdjustments}
            cropPreset={cropPreset}
            onCropPresetChange={setCropPreset}
            onSelectSavedPin={handleSelectSavedPinInDarkroom}
            onPickDiscoverCandidate={handlePickDiscoverCandidateInDarkroom}
            onLoadSample={(sampleId) =>
              void handleLoadSampleIntoDarkroom(sampleId)
            }
            onBrowseDiscover={handleBrowseDiscoverFromDarkroom}
            onResetAll={handleResetDarkroom}
            onSelectItem={setActiveItemId}
            onUploadFiles={(files) => void handleUploadFiles(files, "upload")}
            onTogglePin={(it) => void handleTogglePinItem(it)}
            onRemoveItem={handleRemoveDarkroomItem}
          />

          <InspectorRail
            activeItem={activeItem}
            activeImage={activeImage}
            theme={theme}
            harmonize={harmonize}
            studio={studioAdjustments}
            cropPreset={cropPreset}
            exportingFormat={exportingFormat}
            onStudioChange={setStudioAdjustments}
            onCropPresetChange={setCropPreset}
            onResetAll={handleResetDarkroom}
            onSelectTheme={handleSelectTheme}
            onSetPolarity={handleSetThemePolarity}
            onExtractScreenshot={(file) => void handleExtractScreenshot(file)}
            onHarmonizeChange={setHarmonize}
            onExportPng={() => void handleExportStudio("png")}
            onExportJpeg={() => void handleExportStudio("jpeg")}
          />
        </main>
      )}

      {/* Thumb-Zone Mobile Bottom Navigation (< 640px) — docked in flex shell so it never overlaps content */}
      <nav
        aria-label="Mobile navigation"
        className="wr-mobile-nav z-30 shrink-0 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:hidden"
      >
        <div className="mx-auto grid max-w-[440px] grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => navigateToAppTab("curate", "push")}
            aria-current={activeTab === "curate" ? "page" : undefined}
            className={`wr-press relative flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-[12px] px-2 py-1 text-[11px] transition-colors ${
              activeTab === "curate"
                ? "bg-[var(--bg-chip)] font-medium text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {activeTab === "curate" && (
              <span
                aria-hidden="true"
                className="absolute top-0 inset-x-5 h-[2px] rounded-full bg-[var(--accent-brass)] shadow-[0_0_8px_var(--accent-brass)]"
              />
            )}
            <Compass
              className={`h-[18px] w-[18px] ${
                activeTab === "curate" ? "text-[var(--accent-brass)]" : ""
              }`}
              strokeWidth={activeTab === "curate" ? 2 : 1.7}
            />
            <span>Discover</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToAppTab("saved", "push")}
            aria-current={activeTab === "saved" ? "page" : undefined}
            className={`wr-press relative flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-[12px] px-2 py-1 text-[11px] transition-colors ${
              activeTab === "saved"
                ? "bg-[var(--bg-chip)] font-medium text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {activeTab === "saved" && (
              <span
                aria-hidden="true"
                className="absolute top-0 inset-x-5 h-[2px] rounded-full bg-[var(--accent-brass)] shadow-[0_0_8px_var(--accent-brass)]"
              />
            )}
            <span className="relative inline-flex">
              <Bookmark
                className={`h-[18px] w-[18px] ${
                  activeTab === "saved" ? "text-[var(--accent-brass)]" : ""
                }`}
                strokeWidth={activeTab === "saved" ? 2 : 1.7}
              />
              {pins.length > 0 && (
                <span className="font-mono-tabular absolute -top-1 -right-2.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[var(--accent-brass)] px-1 text-[9.5px] leading-none font-semibold text-[#0B0B0E]">
                  {pins.length > 99 ? "99+" : pins.length}
                </span>
              )}
            </span>
            <span>Saved</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToAppTab("darkroom", "push")}
            aria-current={activeTab === "darkroom" ? "page" : undefined}
            className={`wr-press relative flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-[12px] px-2 py-1 text-[11px] transition-colors ${
              activeTab === "darkroom"
                ? "bg-[var(--bg-chip)] font-medium text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {activeTab === "darkroom" && (
              <span
                aria-hidden="true"
                className="absolute top-0 inset-x-5 h-[2px] rounded-full bg-[var(--accent-brass)] shadow-[0_0_8px_var(--accent-brass)]"
              />
            )}
            <span className="relative inline-flex">
              <Sliders
                className={`h-[18px] w-[18px] ${
                  activeTab === "darkroom" ? "text-[var(--accent-brass)]" : ""
                }`}
                strokeWidth={activeTab === "darkroom" ? 2 : 1.7}
              />
              {visibleItems.length > 0 && (
                <span className="font-mono-tabular absolute -top-1 -right-2.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[var(--accent-brass)] px-1 text-[9.5px] leading-none font-semibold text-[#0B0B0E]">
                  {visibleItems.length}
                </span>
              )}
            </span>
            <span>Darkroom</span>
          </button>
        </div>
      </nav>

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

      {/* Calm Adaptive Toast — Dynamic-Island top banner on mobile (never blocks nav, stage, or export), bottom on sm+ */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-[70] flex justify-center px-3 sm:top-auto sm:bottom-5 sm:z-50">
          <div
            key={toast.id}
            role="status"
            className="wr-popover-enter wr-sheet-surface pointer-events-auto flex max-w-[94vw] flex-wrap items-center gap-2 rounded-[14px] px-3.5 py-2 text-[12.5px] text-[var(--ink-primary)]"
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
