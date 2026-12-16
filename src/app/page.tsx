"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Undo2, X } from "lucide-react";
import { DiscoveryView } from "@/components/DiscoveryView";
import { InspectorRail } from "@/components/InspectorRail";
import { LightTableCanvas } from "@/components/LightTableCanvas";
import { SavedView } from "@/components/SavedView";
import { TopBar, type AppTab } from "@/components/TopBar";
import { GRADE_PRESETS, getLayoutById } from "@/lib/layouts";
import { buildOklabLut } from "@/lib/oklab";
import {
  extractThemeFromScreenshot,
  getThemeById,
} from "@/lib/palettes";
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
  HarmonizeSettings,
  HeatmapMode,
  LayoutPreset,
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
}

const LUT_GRID_SIZE = 33;

function decodeBlobToImageAndRgba(
  url: string
): Promise<DecodedCacheEntry> {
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

export default function WallroomPage() {
  const [activeTab, setActiveTab] = useState<AppTab>("studio");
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
  });
  const [inspectingUid, setInspectingUid] = useState<string | null>(null);
  const [exporting8, setExporting8] = useState(false);
  const [exporting16, setExporting16] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const decodedCacheRef = useRef<Map<string, DecodedCacheEntry>>(new Map());
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (message: string, opts?: { undoLabel?: string; onUndo?: () => void }) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({
        id: Date.now(),
        message,
        undoLabel: opts?.undoLabel,
        onUndo: opts?.onUndo,
      });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, 4800);
    },
    []
  );

  // Cleanup blob URLs on unmount
  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

  // Load persisted pins & blocklist from IndexedDB
  useEffect(() => {
    let alive = true;
    Promise.all([loadPins(), loadBlocklist()])
      .then(([loadedPins, loadedBl]) => {
        if (!alive) return;
        setPins(loadedPins);
        setBlocklist(loadedBl);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Build 33^3 OKLab 3D-LUT synchronously (LRU cached, ~8ms on miss, <0.01ms on hit)
  const lutData = useMemo(() => {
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
  }, [theme.palette, harmonize]);

  // Filter out any item whose UID or dHash matches blocklist
  const visibleItems = useMemo(
    () =>
      items.filter(
        (it) =>
          !isEntryBlocked(blocklist, {
            uid: it.uid,
            dhash: it.report?.dhash,
          })
      ),
    [blocklist, items]
  );

  const activeItem = useMemo(
    () => visibleItems.find((it) => it.id === activeItemId) ?? visibleItems[0] ?? null,
    [visibleItems, activeItemId]
  );

  // Sync active HTMLImageElement from cache when activeItem changes
  useEffect(() => {
    if (!activeItem) {
      setActiveImage(null);
      return;
    }
    const cached = decodedCacheRef.current.get(activeItem.id);
    if (cached) {
      setActiveImage(cached.img);
    }
  }, [activeItem]);

  // Run perceptual audit for a single item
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

  // Bootstrap 3 procedural high-detail sample artworks on initial load
  useEffect(() => {
    let cancelled = false;
    async function bootSamples() {
      const initialTheme = getThemeById("oled-continuum");
      const initialLayout = getLayoutById("hyprland-top");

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
          decodedCacheRef.current.set(id, decoded);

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
            setActiveItemId(id);
            setActiveImage(decoded.img);
          }

          void analyzeItemById(
            id,
            decoded,
            blob.size,
            blob.type || "image/png",
            initialTheme,
            initialLayout
          );
        } catch {
          // Ignore individual sample render failure
        }
      }
    }
    void bootSamples();
    return () => {
      cancelled = true;
    };
  }, [analyzeItemById]);

  // Re-audit all loaded studio items whenever the target Theme changes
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

  // Recompute widget quietness & bar legibility live when layout changes or widgets are dragged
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

  // Upload one or multiple local images (drag-and-drop, file input, or Ctrl+V paste)
  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[], sourceKind: "upload" | "paste" = "upload") => {
      const files = Array.from(fileList).filter((f) =>
        f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name)
      );
      if (files.length === 0) return;

      setActiveTab("studio");
      let firstNewId: string | null = null;
      let firstDecoded: DecodedCacheEntry | null = null;

      for (const file of files) {
        const objectUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(objectUrl);
        try {
          const decoded = await decodeBlobToImageAndRgba(objectUrl);
          const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          decodedCacheRef.current.set(id, decoded);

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
          if (!firstNewId) {
            firstNewId = id;
            firstDecoded = decoded;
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
          files.length > 1
            ? `Loaded & ranking ${files.length} wallpapers locally`
            : `Auditing ${files[0].name || "clipboard image"}`
        );
      }
    },
    [analyzeItemById, layout, showToast, theme]
  );

  // Global Ctrl+V clipboard paste listener
  useEffect(() => {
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
  }, [handleUploadFiles]);

  // Extract UI theme palette directly from a desktop/terminal screenshot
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
          `Extracted ${extracted.polarity}-mode palette (${extracted.palette.length} colors) from screenshot`
        );
      } catch {
        showToast("Could not decode screenshot image");
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    [handleSelectTheme, showToast]
  );

  // Load a discovered 4K candidate via the SSRF-safe CORS /api/proxy into Studio
  const loadRemoteIntoStudio = useCallback(
    async (cand: {
      uid: string;
      name: string;
      url: string;
      thumbUrl?: string;
      provider: DiscoveryCandidate["provider"];
      license?: string;
      attribution?: string;
      sourceUrl?: string;
      downloadLocation?: string;
    }) => {
      setInspectingUid(cand.uid);
      try {
        const proxyParams = new URLSearchParams({ url: cand.url });
        if (cand.downloadLocation) {
          proxyParams.set("track", cand.downloadLocation);
        }
        const res = await fetch(`/api/proxy?${proxyParams.toString()}`);
        if (!res.ok) {
          throw new Error(`Image proxy returned ${res.status}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);
        const decoded = await decodeBlobToImageAndRgba(objectUrl);

        const id = `disc-${cand.uid}`;
        decodedCacheRef.current.set(id, decoded);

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
          attribution: cand.attribution,
          sourceUrl: cand.sourceUrl,
          analyzing: true,
          pinned: isPinned,
        };

        setItems((prev) => [item, ...prev.filter((p) => p.id !== id)]);
        setActiveItemId(id);
        setActiveImage(decoded.img);
        setActiveTab("studio");

        void analyzeItemById(
          id,
          decoded,
          blob.size,
          blob.type || "image/jpeg",
          theme,
          layout
        );
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Failed to fetch candidate: ${err.message}`
            : "Failed to fetch candidate"
        );
      } finally {
        setInspectingUid(null);
      }
    },
    [analyzeItemById, layout, pins, showToast, theme]
  );

  // Pin / Unpin handlers
  const pinnedUidSet = useMemo(() => new Set(pins.map((p) => p.uid)), [pins]);

  const handleTogglePinItem = useCallback(
    async (item: StudioItem) => {
      const currentlyPinned = pinnedUidSet.has(item.uid);
      if (currentlyPinned) {
        await removePin(item.uid);
        setPins((prev) => prev.filter((p) => p.uid !== item.uid));
        setItems((prev) =>
          prev.map((it) => (it.uid === item.uid ? { ...it, pinned: false } : it))
        );
        showToast(`Unpinned ${item.name}`);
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
          attribution: item.attribution,
          license: item.license,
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
        showToast(`Pinned ${item.name}`);
      }
    },
    [pinnedUidSet, showToast, theme.id]
  );

  const handlePinCandidate = useCallback(
    async (cand: DiscoveryCandidate) => {
      if (pinnedUidSet.has(cand.uid)) {
        await removePin(cand.uid);
        setPins((prev) => prev.filter((p) => p.uid !== cand.uid));
        showToast(`Unpinned ${cand.title}`);
        return;
      }
      const rec: PinnedRecord = {
        uid: cand.uid,
        name: cand.title,
        dhash: "",
        themeId: theme.id,
        provider: cand.provider,
        remoteUrl: cand.url,
        thumbUrl: cand.thumbUrl,
        sourceUrl: cand.sourceUrl,
        attribution: cand.attribution,
        license: cand.license,
        width: cand.width,
        height: cand.height,
        totalScore: cand.preScore,
        savedAt: Date.now(),
      };
      await savePin(rec);
      setPins((prev) => [rec, ...prev.filter((p) => p.uid !== rec.uid)]);
      showToast(`Pinned ${cand.title}`);
    },
    [pinnedUidSet, showToast, theme.id]
  );

  // Block + Undo handlers
  const handleBlockItem = useCallback(
    async (item: StudioItem) => {
      const dhash = item.report?.dhash || "";
      const nextBl = await blockEntry({ uid: item.uid, dhash });
      setBlocklist(nextBl);
      const removed = item;
      setItems((prev) => {
        const remaining = prev.filter((it) => it.id !== item.id);
        if (activeItemId === item.id) {
          setActiveItemId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
      showToast(`Blocked ${item.name}`, {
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

  const handleBlockCandidate = useCallback(
    async (cand: DiscoveryCandidate) => {
      const nextBl = await blockEntry({ uid: cand.uid });
      setBlocklist(nextBl);
      showToast(`Blocked ${cand.title}`, {
        undoLabel: "Undo",
        onUndo: () => {
          void unblockEntry({ uid: cand.uid }).then(setBlocklist);
        },
      });
    },
    [showToast]
  );

  // Export 8-bit GPU PNG & 16-bit Lossless HDR PNG
  const handleExport8Bit = useCallback(async () => {
    if (!activeItem) return;
    const decoded = decodedCacheRef.current.get(activeItem.id);
    if (!decoded) return;
    setExporting8(true);
    try {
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
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-void)]">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        activeTheme={theme}
        activeLayout={layout}
        studioCount={visibleItems.length}
        pinnedCount={pins.length}
        blockedCount={blocklist.uids.length + blocklist.dhashes.length}
        onUploadFiles={(files) => void handleUploadFiles(files, "upload")}
      />

      {activeTab === "studio" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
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
            onToggleThemeOled={() =>
              setTheme((prev) => {
                const nextOled = !prev.oledBlack;
                setHarmonize((h) => ({ ...h, oledBlack: nextOled }));
                return { ...prev, oledBlack: nextOled };
              })
            }
            onExtractScreenshot={(file) => void handleExtractScreenshot(file)}
            onHarmonizeChange={setHarmonize}
            onExport8Bit={() => void handleExport8Bit()}
            onExport16Bit={() => void handleExport16Bit()}
          />
        </main>
      )}

      {activeTab === "discover" && (
        <DiscoveryView
          theme={theme}
          defaultAspectRatio={layout.aspectRatio}
          pinnedUids={pinnedUidSet}
          blocklist={blocklist}
          inspectingUid={inspectingUid}
          onInspectCandidate={(cand) =>
            void loadRemoteIntoStudio({
              uid: cand.uid,
              name: cand.title,
              url: cand.url,
              thumbUrl: cand.thumbUrl,
              provider: cand.provider,
              license: cand.license,
              attribution: cand.attribution,
              sourceUrl: cand.sourceUrl,
              downloadLocation: cand.downloadLocation,
            })
          }
          onPinCandidate={(cand) => void handlePinCandidate(cand)}
          onBlockCandidate={(cand) => void handleBlockCandidate(cand)}
        />
      )}

      {activeTab === "saved" && (
        <SavedView
          pins={pins}
          blocklist={blocklist}
          onOpenPinned={(pin) => {
            if (!pin.remoteUrl) return;
            void loadRemoteIntoStudio({
              uid: pin.uid,
              name: pin.name,
              url: pin.remoteUrl,
              thumbUrl: pin.thumbUrl,
              provider: (pin.provider as DiscoveryCandidate["provider"]) || "wallhaven",
              license: pin.license,
              attribution: pin.attribution,
              sourceUrl: pin.sourceUrl,
            });
          }}
          onRemovePin={(uid) => {
            void removePin(uid).then(() => {
              setPins((prev) => prev.filter((p) => p.uid !== uid));
              setItems((prev) =>
                prev.map((it) => (it.uid === uid ? { ...it, pinned: false } : it))
              );
            });
          }}
          onUnblockUid={(uid) => {
            void unblockEntry({ uid }).then(setBlocklist);
          }}
          onUnblockDhash={(dhash) => {
            void unblockEntry({ dhash }).then(setBlocklist);
          }}
        />
      )}

      {/* Ephemeral Darkroom Toast with Undo */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-raised)] px-3.5 py-2 text-xs text-[var(--ink-primary)] shadow-[0_12px_36px_rgba(0,0,0,0.75)]"
        >
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              onClick={() => {
                toast.onUndo?.();
                setToast(null);
              }}
              className="flex items-center gap-1 rounded-[3px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
            >
              <Undo2 className="h-3 w-3" />
              {toast.undoLabel || "Undo"}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
