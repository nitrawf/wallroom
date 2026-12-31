"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Aperture,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronsLeftRight,
  Columns2,
  Compass,
  Crop,
  Loader2,
  Monitor,
  Plus,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";
import {
  DesktopMockupOverlay,
  MOCKUP_OS_OPTIONS,
  type MockupOsId,
} from "@/components/DesktopMockupOverlay";
import {
  STUDIO_CROP_PRESETS,
  buildStudioCssFilter,
  computeStudioExportCropRect,
  isNeutralStudioAdjustments,
  type StudioAdjustments,
  type StudioCropPresetId,
} from "@/lib/darkroomStudio";
import { SAMPLE_ARTWORKS } from "@/lib/sampleArtwork";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import { WebGLLutRenderer, isWebGL2Supported } from "@/lib/webglLut";
import type {
  DiscoveryCandidate,
  HarmonizeSettings,
  PinnedRecord,
  StudioItem,
} from "@/lib/types";

export interface LightTableCanvasProps {
  items: StudioItem[];
  activeItem: StudioItem | null;
  activeImage: HTMLImageElement | null;
  savedPins?: PinnedRecord[];
  discoverQuickPicks?: DiscoveryCandidate[];
  loadingRemote?: boolean;
  lutData: Float32Array | null;
  lutGridSize: number;
  harmonize: HarmonizeSettings;
  studio: StudioAdjustments;
  cropPreset: StudioCropPresetId;
  onCropPresetChange: (crop: StudioCropPresetId) => void;
  onSelectSavedPin?: (pin: PinnedRecord) => void;
  onPickDiscoverCandidate?: (cand: DiscoveryCandidate) => void;
  onLoadSample?: (sampleId: string) => void;
  onBrowseDiscover?: () => void;
  onResetAll?: () => void;
  onSelectItem: (id: string) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onTogglePin: (item: StudioItem) => void;
  onRemoveItem?: (id: string) => void;
}

const STUDIO_SAMPLE_SHORT_LABELS: Record<string, { label: string; dot: string }> = {
  "oled-prism": { label: "OLED Prism", dot: "#00d4ff" },
  "alpine-dusk": { label: "Alpine Ridge", dot: "#7598ad" },
  "washi-pines": { label: "Washi Pines", dot: "#c84634" },
};

const STUDIO_OS_LABELS: Record<MockupOsId, string> = {
  macos: "macOS",
  windows: "Windows",
  hyprland: "Linux",
  phone: "Phone",
};

const MAX_WEBGL_CROP_TEXTURE_DIM = 2560;

export function LightTableCanvas({
  items,
  activeItem,
  activeImage,
  savedPins,
  discoverQuickPicks,
  loadingRemote = false,
  lutData,
  lutGridSize,
  harmonize,
  studio,
  cropPreset,
  onCropPresetChange,
  onSelectSavedPin,
  onPickDiscoverCandidate,
  onLoadSample,
  onBrowseDiscover,
  onResetAll,
  onSelectItem,
  onUploadFiles,
  onTogglePin,
  onRemoveItem,
}: LightTableCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const cropScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGLLutRenderer | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cropMenuRef = useRef<HTMLDivElement>(null);

  const [webglReady, setWebglReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [compareSplit, setCompareSplit] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [mockupOn, setMockupOn] = useState(false);
  const [mockupOs, setMockupOs] = useState<MockupOsId>("macos");
  const [cropMenuOpen, setCropMenuOpen] = useState(false);
  const [frameBox, setFrameBox] = useState<{ width: number; height: number }>({
    width: 800,
    height: 450,
  });

  const hasCanvas = Boolean(activeItem && activeImage);
  const imgW = activeImage?.naturalWidth || activeItem?.report?.width || 1920;
  const imgH = activeImage?.naturalHeight || activeItem?.report?.height || 1080;

  const cropRect = useMemo(
    () => computeStudioExportCropRect(imgW, imgH, cropPreset),
    [imgW, imgH, cropPreset]
  );
  const displayAspect = cropRect.cw / Math.max(1, cropRect.ch);

  const activeCropMeta = useMemo(
    () =>
      STUDIO_CROP_PRESETS.find((preset) => preset.id === cropPreset) ??
      STUDIO_CROP_PRESETS[0],
    [cropPreset]
  );

  const hasLutGrade =
    Boolean(lutData) &&
    harmonize.preset !== "off" &&
    (harmonize.strength > 0.001 || harmonize.oledBlack);

  const hasAnyEdits =
    !isNeutralStudioAdjustments(studio) ||
    hasLutGrade ||
    cropPreset !== "original";

  const hasVisualGrade = !isNeutralStudioAdjustments(studio) || hasLutGrade;

  // Match OS preview orientation naturally when switching wallpapers
  useEffect(() => {
    if (!activeItem) return;
    if (cropPreset === "9:19.5") {
      setMockupOs("phone");
    } else if (imgH > imgW && cropPreset === "original") {
      setMockupOs("phone");
    } else {
      setMockupOs((prev) => (prev === "phone" ? "macos" : prev));
    }
  }, [activeItem?.id, cropPreset, imgW, imgH]);

  // Close crop popover on outside pointerdown or Escape
  useEffect(() => {
    if (!cropMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!cropMenuRef.current?.contains(e.target as Node)) {
        setCropMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCropMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [cropMenuOpen]);

  // Keyboard shortcut: '\' toggles Before/After split when editing
  useEffect(() => {
    if (!hasCanvas) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "\\") {
        e.preventDefault();
        setCompareSplit((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasCanvas]);

  // Measure available stage area and fit cropped aspect cleanly with zero distortion
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !hasCanvas) return;

    const recalc = () => {
      const rect = stage.getBoundingClientRect();
      const padX = rect.width < 640 ? 20 : 44;
      const padY = rect.width < 640 ? 14 : 28;
      const availW = Math.max(120, rect.width - padX * 2);
      const availH = Math.max(120, rect.height - padY * 2);
      let w = availW;
      let h = w / displayAspect;
      if (h > availH) {
        h = availH;
        w = h * displayAspect;
      }
      setFrameBox({
        width: Math.max(1, Math.floor(w)),
        height: Math.max(1, Math.floor(h)),
      });
    };

    recalc();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", recalc);
      return () => window.removeEventListener("resize", recalc);
    }
    const ro = new ResizeObserver(recalc);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [displayAspect, hasCanvas, mockupOn, items.length]);

  // Clean up scratch crop canvas on unmount
  useEffect(() => {
    return () => {
      if (cropScratchCanvasRef.current) {
        cropScratchCanvasRef.current.width = 0;
        cropScratchCanvasRef.current.height = 0;
        cropScratchCanvasRef.current = null;
      }
    };
  }, []);

  // Initialize WebGL2 renderer when canvas mounts
  useEffect(() => {
    if (!hasCanvas || webglFailed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!isWebGL2Supported()) {
      setWebglFailed(true);
      setWebglReady(false);
      return;
    }
    try {
      const renderer = new WebGLLutRenderer(canvas, {
        preserveDrawingBuffer: true,
      });
      rendererRef.current = renderer;
      setWebglReady(true);
      return () => {
        renderer.dispose();
        rendererRef.current = null;
        setWebglReady(false);
      };
    } catch {
      setWebglFailed(true);
      setWebglReady(false);
      return undefined;
    }
  }, [hasCanvas, webglFailed]);

  // Upload exact (cropped or original) texture to WebGL2 whenever image or crop changes
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !webglReady || !activeImage) return;

    const isFullFrame =
      cropPreset === "original" ||
      (cropRect.sx === 0 &&
        cropRect.sy === 0 &&
        cropRect.cw === imgW &&
        cropRect.ch === imgH);

    if (isFullFrame) {
      renderer.setImage(activeImage, imgW, imgH);
      return;
    }

    const maxDim = Math.min(
      MAX_WEBGL_CROP_TEXTURE_DIM,
      renderer.getMaxTextureSize()
    );
    const scale =
      Math.max(cropRect.cw, cropRect.ch) > maxDim
        ? maxDim / Math.max(cropRect.cw, cropRect.ch)
        : 1;
    const targetW = Math.max(1, Math.round(cropRect.cw * scale));
    const targetH = Math.max(1, Math.round(cropRect.ch * scale));

    let scratch = cropScratchCanvasRef.current;
    if (!scratch) {
      scratch = document.createElement("canvas");
      cropScratchCanvasRef.current = scratch;
    }
    if (scratch.width !== targetW) scratch.width = targetW;
    if (scratch.height !== targetH) scratch.height = targetH;

    const ctx = scratch.getContext("2d");
    if (!ctx) {
      renderer.setImage(activeImage, imgW, imgH);
      return;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(
      activeImage,
      cropRect.sx,
      cropRect.sy,
      cropRect.cw,
      cropRect.ch,
      0,
      0,
      targetW,
      targetH
    );
    renderer.setImage(scratch, targetW, targetH);
  }, [activeImage, cropPreset, cropRect, imgW, imgH, webglReady]);

  // Upload 3D LUT whenever lutData changes
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !webglReady || !lutData) return;
    renderer.setLut(lutData, lutGridSize);
  }, [lutData, lutGridSize, webglReady]);

  // Real-time proportional blur scaling matching exportStudioImage (desktop & portrait phone)
  const blurScale = Math.max(
    0.45,
    Math.min(1.15, Math.max(frameBox.width, frameBox.height * 0.75) / 960)
  );
  const displayBlurPx =
    studio.blur > 0.05 ? Number((studio.blur * blurScale).toFixed(2)) : 0;
  const blurOverscale =
    displayBlurPx > 0
      ? 1 +
        Math.min(
          0.11,
          (displayBlurPx * 2.2) /
            Math.max(180, Math.min(frameBox.width, frameBox.height))
        )
      : 1;

  // Use a dedicated clipped pure-Original overlay whenever blur > 0 or Canvas2D fallback is active during split
  const needsBeforeOverlay = compareSplit && (displayBlurPx > 0 || webglFailed);

  // Render live WebGL2 (or clean Canvas2D fallback) frame whenever parameters change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeImage) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (webglReady && rendererRef.current) {
      rendererRef.current.resize(frameBox.width, frameBox.height, dpr);
      const webglSplit = compareSplit && displayBlurPx <= 0 ? splitPos : 0;
      rendererRef.current.render({
        lutEnabled: hasLutGrade,
        split: webglSplit,
        heatmapMode: "none",
        dither: harmonize.dither,
        oledBlack: Boolean(studio.oledBlack || harmonize.oledBlack),
        studio,
      });
      return;
    }

    if (webglFailed) {
      const targetW = Math.max(1, Math.round(frameBox.width * dpr));
      const targetH = Math.max(1, Math.round(frameBox.height * dpr));
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(
          activeImage,
          cropRect.sx,
          cropRect.sy,
          cropRect.cw,
          cropRect.ch,
          0,
          0,
          targetW,
          targetH
        );
      }
    }
  }, [
    webglReady,
    webglFailed,
    activeImage,
    lutData,
    lutGridSize,
    hasLutGrade,
    harmonize,
    studio,
    compareSplit,
    splitPos,
    displayBlurPx,
    frameBox,
    cropRect,
  ]);

  // Draw razor-sharp pure Original cropped frame onto beforeCanvasRef whenever split overlay is needed
  useEffect(() => {
    if (!needsBeforeOverlay || !activeImage) return;
    const beforeCanvas = beforeCanvasRef.current;
    if (!beforeCanvas) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(frameBox.width * dpr));
    const targetH = Math.max(1, Math.round(frameBox.height * dpr));
    if (beforeCanvas.width !== targetW) beforeCanvas.width = targetW;
    if (beforeCanvas.height !== targetH) beforeCanvas.height = targetH;

    const ctx = beforeCanvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(
      activeImage,
      cropRect.sx,
      cropRect.sy,
      cropRect.cw,
      cropRect.ch,
      0,
      0,
      targetW,
      targetH
    );
  }, [needsBeforeOverlay, activeImage, frameBox, cropRect]);

  // Split-curtain drag handling
  const updateSplitFromClientX = useCallback((clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const nx = Math.max(0.04, Math.min(0.96, (clientX - rect.left) / rect.width));
    setSplitPos(nx);
  }, []);

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => updateSplitFromClientX(e.clientX);
    const onUp = () => setDraggingSplit(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [draggingSplit, updateSplitFromClientX]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        onUploadFiles(e.dataTransfer.files);
      }
    },
    [onUploadFiles]
  );

  // Build clean CSS filter for Canvas2D fallback or live WebGL2 blur layer
  const gradedCanvasStyle = useMemo<React.CSSProperties>(() => {
    const style: React.CSSProperties = {
      width: frameBox.width,
      height: frameBox.height,
    };

    if (webglFailed) {
      const baseCss = buildStudioCssFilter(studio);
      const hasBlurInBase = /\bblur\(/i.test(baseCss);
      const parts: string[] = [];
      if (baseCss && baseCss !== "none") {
        parts.push(
          hasBlurInBase && displayBlurPx > 0
            ? baseCss.replace(/\bblur\([^)]*\)/gi, `blur(${displayBlurPx}px)`)
            : hasBlurInBase
              ? baseCss.replace(/\bblur\([^)]*\)/gi, "").trim()
              : baseCss
        );
      }
      if (!hasBlurInBase && displayBlurPx > 0) {
        parts.push(`blur(${displayBlurPx}px)`);
      }
      const joined = parts.filter(Boolean).join(" ").trim();
      if (joined) style.filter = joined;
      if (displayBlurPx > 0) {
        style.transform = `scale(${blurOverscale.toFixed(4)})`;
      }
      return style;
    }

    if (displayBlurPx > 0) {
      style.filter = `blur(${displayBlurPx}px)`;
      style.transform = `scale(${blurOverscale.toFixed(4)})`;
    }
    return style;
  }, [webglFailed, studio, displayBlurPx, blurOverscale, frameBox.width, frameBox.height]);

  const ambientSrc =
    activeItem?.objectUrl || activeImage?.src || activeItem?.thumbUrl || "";

  const visibleSavedPins = useMemo(
    () => (savedPins ? savedPins.slice(0, 8) : []),
    [savedPins]
  );

  const visibleDiscoverPicks = useMemo(() => {
    if (!discoverQuickPicks || discoverQuickPicks.length === 0) return [];
    const savedUidSet = new Set(visibleSavedPins.map((p) => p.uid));
    const fresh = discoverQuickPicks.filter((c) => !savedUidSet.has(c.uid));
    return (fresh.length > 0 ? fresh : discoverQuickPicks).slice(0, 4);
  }, [discoverQuickPicks, visibleSavedPins]);

  const displaySavedPins = useMemo(
    () =>
      visibleDiscoverPicks.length > 0
        ? visibleSavedPins.slice(0, 4)
        : visibleSavedPins,
    [visibleDiscoverPicks.length, visibleSavedPins]
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const splitBadgeTopClass = !mockupOn
    ? "top-3"
    : mockupOs === "macos"
      ? "top-9"
      : mockupOs === "hyprland" || mockupOs === "phone"
        ? "top-11"
        : "top-3";

  return (
    <section
      className="wr-studio-stage relative flex min-w-0 shrink-0 flex-col overflow-hidden select-none lg:min-h-0 lg:flex-1"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Hidden persistent file input so upload works seamlessly in empty & loaded states */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Spatial Ambient Bleed (Active Wallpaper) */}
      {activeItem && ambientSrc && (
        <div
          aria-hidden="true"
          className="wr-studio-ambient z-0"
          style={{ opacity: Math.max(0.55, 1 - studio.dim * 0.45) }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={ambientSrc}
            alt=""
            decoding="async"
            draggable={false}
            className="wr-studio-ambient-img"
          />
          <div className="wr-studio-ambient-veil" />
        </div>
      )}

      {/* Subtle Ambient Breathing Halo (Empty State) */}
      {!activeItem && (
        <div aria-hidden="true" className="wr-studio-empty-glow z-0" />
      )}

      {/* Floating Liquid-Glass Top Stage Toolbar (Loaded State) */}
      {activeItem && (
        <div className="relative z-30 flex w-full shrink-0 flex-col gap-1.5 px-3 pt-2 pb-1 sm:gap-2 sm:px-5 sm:pt-4">
          <div className="flex w-full min-w-0 items-center justify-between gap-2">
            {/* Left Stage Controls */}
            <div className="flex min-w-0 items-center gap-1.5">
              {/* Before / After Split Wipe Toggle */}
              <button
                type="button"
                aria-pressed={compareSplit}
                aria-label="Toggle Before and After split comparison"
                onClick={() => setCompareSplit((v) => !v)}
                className={`wr-press flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium sm:px-3 ${
                  compareSplit
                    ? "wr-glass-active-pill text-[var(--ink-primary)]"
                    : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
                title="Compare original vs edited (\)"
              >
                <Columns2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    compareSplit ? "text-[var(--accent-brass)]" : "opacity-85"
                  }`}
                  strokeWidth={1.75}
                />
                <span className="hidden sm:inline">Before / After</span>
                <span className="sm:hidden">Split</span>
              </button>

              {/* OS Preview Toggle Pill */}
              <button
                type="button"
                aria-pressed={mockupOn}
                aria-label="Toggle OS Preview overlay"
                onClick={() => setMockupOn((v) => !v)}
                className={`wr-press flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium sm:px-3 ${
                  mockupOn
                    ? "wr-glass-active-pill text-[var(--ink-primary)]"
                    : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
                title="Preview behind real desktop & phone UI"
              >
                <Monitor
                  className={`h-3.5 w-3.5 shrink-0 ${
                    mockupOn ? "text-[var(--accent-brass)]" : "opacity-85"
                  }`}
                  strokeWidth={1.75}
                />
                <span className="hidden sm:inline">OS Preview</span>
                <span className="sm:hidden">OS</span>
              </button>

              {/* Crop Frame Selector Compact Pill */}
              <div ref={cropMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={cropMenuOpen}
                  aria-label={`Crop frame: ${activeCropMeta.shortLabel}`}
                  onClick={() => setCropMenuOpen((v) => !v)}
                  className={`wr-press flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium sm:px-3 ${
                    cropPreset !== "original" || cropMenuOpen
                      ? "wr-glass-active-pill text-[var(--ink-primary)]"
                      : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                  title="Choose live output crop frame"
                >
                  <Crop
                    className={`h-3.5 w-3.5 shrink-0 ${
                      cropPreset !== "original"
                        ? "text-[var(--accent-brass)]"
                        : "opacity-85"
                    }`}
                    strokeWidth={1.75}
                  />
                  <span>{activeCropMeta.shortLabel}</span>
                  <ChevronDown
                    className={`h-3 w-3 opacity-65 transition-transform duration-200 ${
                      cropMenuOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {cropMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Crop frame presets"
                    className="wr-sheet-surface wr-popover-enter absolute top-full left-0 z-40 mt-2 w-[212px] max-w-[calc(100vw-24px)] rounded-[16px] p-1.5"
                  >
                    {STUDIO_CROP_PRESETS.map((preset) => {
                      const active = preset.id === cropPreset;
                      const previewCrop = computeStudioExportCropRect(
                        imgW,
                        imgH,
                        preset.id
                      );
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            onCropPresetChange(preset.id);
                            setCropMenuOpen(false);
                          }}
                          className={`wr-press flex w-full items-center justify-between gap-2 rounded-[11px] px-2.5 py-2 text-left text-[12px] transition-colors ${
                            active
                              ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                              : "text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className={`flex h-4 w-4 items-center justify-center ${
                                active
                                  ? "text-[var(--accent-brass)]"
                                  : "text-transparent"
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" strokeWidth={2.2} />
                            </span>
                            <span>{preset.label}</span>
                          </span>
                          <span className="font-mono-tabular text-[10.5px] text-[var(--ink-muted)]">
                            {previewCrop.cw}×{previewCrop.ch}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right Circular Liquid-Glass Action Buttons */}
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={openFilePicker}
                aria-label="Add wallpaper from device"
                title="Add wallpaper from device"
                className="wr-glass-pill wr-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <Plus className="h-4 w-4" strokeWidth={1.85} />
              </button>

              <button
                type="button"
                onClick={() => onTogglePin(activeItem)}
                aria-pressed={Boolean(activeItem.pinned)}
                aria-label={
                  activeItem.pinned ? "Remove from Saved" : "Save wallpaper"
                }
                title={activeItem.pinned ? "Saved in collection" : "Save wallpaper"}
                className={`wr-glass-pill wr-press flex h-8 w-8 items-center justify-center rounded-full ${
                  activeItem.pinned
                    ? "border-[var(--ok)]/45 bg-[var(--ok-dim)] text-[var(--ok)]"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {activeItem.pinned ? (
                  <BookmarkCheck className="h-3.5 w-3.5" strokeWidth={1.9} />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" strokeWidth={1.8} />
                )}
              </button>

              {onResetAll && (
                <button
                  type="button"
                  disabled={!hasAnyEdits}
                  onClick={onResetAll}
                  aria-label="Reset all studio adjustments"
                  title={
                    hasAnyEdits
                      ? "Reset all adjustments & crop"
                      : "No adjustments to reset"
                  }
                  className={`wr-glass-pill wr-press flex h-8 w-8 items-center justify-center rounded-full ${
                    hasAnyEdits
                      ? "text-[var(--ink-primary)]"
                      : "cursor-default text-[var(--ink-muted)] opacity-45"
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              )}
            </div>
          </div>

          {/* Floating OS Selector Sub-Bar (Revealed cleanly when OS Preview is ON) */}
          {mockupOn && (
            <div className="flex justify-center">
              <div
                role="radiogroup"
                aria-label="Operating system preview"
                className="wr-glass-dock wr-popover-enter inline-flex max-w-full items-center gap-0.5 overflow-x-auto scrollbar-none rounded-full p-1"
              >
                {MOCKUP_OS_OPTIONS.map((opt) => {
                  const selected = mockupOs === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setMockupOs(opt.id)}
                      className={`wr-press shrink-0 rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                        selected
                          ? "wr-glass-active-pill text-[var(--ink-primary)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {STUDIO_OS_LABELS[opt.id]}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Studio Projection Area */}
      <div
        ref={stageRef}
        className={`relative z-10 flex w-full items-center justify-center overflow-hidden ${
          activeItem
            ? "h-[28dvh] min-h-[175px] max-h-[240px] shrink-0 sm:h-[34dvh] sm:max-h-[300px] lg:h-auto lg:min-h-[320px] lg:max-h-none lg:flex-1"
            : "min-h-full shrink-0 px-3.5 py-5 sm:px-8 sm:py-10 lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
        }`}
      >
        {/* Case 1: Active Wallpaper Ready on Cinema Stage */}
        {activeItem && activeImage ? (
          <div
            ref={frameRef}
            className="wr-studio-frame relative overflow-hidden rounded-[14px] bg-black sm:rounded-[16px]"
            style={{ width: frameBox.width, height: frameBox.height }}
          >
            {/* Layer 1: Live WebGL2 Graded Canvas (or Canvas2D Fallback) + Optional Clipped Blur */}
            <canvas
              key={webglFailed ? "studio-canvas-2d" : "studio-canvas-webgl2"}
              ref={canvasRef}
              className="block h-full w-full"
              style={gradedCanvasStyle}
            />

            {/* Vignette fallback overlay when WebGL2 is unavailable */}
            {webglFailed && studio.vignette > 0.01 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `radial-gradient(ellipse 75% 75% at 50% 50%, transparent 34%, rgba(0, 0, 0, ${(
                    studio.vignette * 0.78
                  ).toFixed(3)}) 100%)`,
                }}
              />
            )}

            {/* Layer 2: Razor-Sharp Pure Original Left Half (when blur > 0 or Canvas2D fallback in Split mode) */}
            {needsBeforeOverlay && (
              <canvas
                ref={beforeCanvasRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 block h-full w-full"
                style={{
                  width: frameBox.width,
                  height: frameBox.height,
                  clipPath: `inset(0 ${((1 - splitPos) * 100).toFixed(3)}% 0 0)`,
                }}
              />
            )}

            {/* Real OS Preview Chrome Overlay (macOS / Windows / Linux / Phone Lockscreen) */}
            {mockupOn && <DesktopMockupOverlay os={mockupOs} />}

            {/* Interactive Glowing Before / After Split Wipe Curtain */}
            {compareSplit && (
              <>
                <div
                  className={`pointer-events-none absolute left-3 z-20 rounded-full border border-white/20 bg-black/55 px-2.5 py-0.5 text-[10.5px] font-medium tracking-wide text-white/95 backdrop-blur-md transition-[top] duration-200 ${splitBadgeTopClass}`}
                >
                  Original
                </div>
                <div
                  className={`pointer-events-none absolute right-3 z-20 rounded-full border border-white/25 bg-black/55 px-2.5 py-0.5 text-[10.5px] font-medium tracking-wide text-white/95 backdrop-blur-md transition-[top] duration-200 ${splitBadgeTopClass}`}
                >
                  {hasVisualGrade ? "Edited" : "Studio"}
                </div>

                <div
                  role="slider"
                  aria-label="Before and after split position"
                  aria-valuemin={4}
                  aria-valuemax={96}
                  aria-valuenow={Math.round(splitPos * 100)}
                  tabIndex={0}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    setDraggingSplit(true);
                    updateSplitFromClientX(e.clientX);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      setSplitPos((p) => Math.max(0.04, p - 0.03));
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      setSplitPos((p) => Math.min(0.96, p + 0.03));
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      setSplitPos(0.04);
                    } else if (e.key === "End") {
                      e.preventDefault();
                      setSplitPos(0.96);
                    }
                  }}
                  className="group touch-none absolute inset-y-0 z-20 w-8 -translate-x-1/2 cursor-ew-resize focus:outline-none"
                  style={{ left: `${splitPos * 100}%` }}
                >
                  {/* Luminous hairline divider */}
                  <div className="mx-auto h-full w-[1.5px] bg-white/85 shadow-[0_0_12px_rgba(255,255,255,0.55),0_0_3px_rgba(0,0,0,0.9)]" />
                  {/* Tactile circular drag handle */}
                  <div
                    data-dragging={draggingSplit ? "true" : "false"}
                    className="wr-studio-split-handle absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-white group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent-brass)]"
                  >
                    <ChevronsLeftRight className="h-4 w-4" strokeWidth={2} />
                  </div>
                </div>
              </>
            )}

            {/* Subtle loading pill when switching remote wallpaper while viewing another */}
            {loadingRemote && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex items-center gap-1.5 rounded-full border border-white/20 bg-black/65 px-3 py-1 text-[11px] font-medium text-white/95 backdrop-blur-md">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-brass)]" />
                <span>Loading wallpaper…</span>
              </div>
            )}
          </div>
        ) : activeItem && !activeImage ? (
          /* Case 2: Wallpaper Selected, Decoding / Error State */
          <div className="wr-glass-dock wr-gallery-fade-in flex max-w-sm flex-col items-center gap-3 rounded-[22px] px-7 py-8 text-center">
            {activeItem.error ? (
              <>
                <p className="font-display text-base font-medium text-[var(--ink-primary)]">
                  Unable to decode image
                </p>
                <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {activeItem.error}
                </p>
                <button
                  type="button"
                  onClick={openFilePicker}
                  className="wr-cta-shine wr-press mt-1 inline-flex items-center gap-2 rounded-full bg-[var(--cta-bg)] px-4 py-2 text-[12.5px] font-medium text-[var(--cta-ink)]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Choose another file</span>
                </button>
              </>
            ) : (
              <>
                <div className="wr-glass-pill flex h-11 w-11 items-center justify-center rounded-full">
                  <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-brass)]" />
                </div>
                <div className="space-y-1">
                  <p className="font-display text-base font-medium text-[var(--ink-primary)]">
                    Preparing studio canvas…
                  </p>
                  <p className="text-[12px] text-[var(--ink-secondary)]">
                    Decoding full-resolution wallpaper locally
                  </p>
                </div>
              </>
            )}
          </div>
        ) : loadingRemote ? (
          /* Case 3: Fetching Selected Wallpaper From Discover / Saved */
          <div className="wr-glass-dock wr-gallery-fade-in flex max-w-sm flex-col items-center gap-3 rounded-[22px] px-7 py-8 text-center">
            <div className="wr-glass-pill flex h-11 w-11 items-center justify-center rounded-full">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-brass)]" />
            </div>
            <div className="space-y-1">
              <p className="font-display text-base font-medium text-[var(--ink-primary)]">
                Opening in Darkroom…
              </p>
              <p className="text-[12px] text-[var(--ink-secondary)]">
                Fetching original high-resolution artwork
              </p>
            </div>
          </div>
        ) : (
          /* Case 4: Inviting Flagship Studio Empty State (Zero Fake Procedural Placeholders) */
          <div className="wr-glass-dock wr-gallery-fade-in relative z-10 w-full max-w-[660px] rounded-[24px] p-5 sm:p-8">
            <div
              className={`flex flex-col items-center rounded-[18px] border border-dashed px-5 py-7 text-center transition-colors sm:px-8 sm:py-9 ${
                dragOver
                  ? "border-[var(--accent-brass)] bg-[var(--accent-brass-dim)]"
                  : "border-[var(--border-visible)] bg-[var(--bg-recessed)]/55"
              }`}
            >
              <div className="wr-glass-pill mb-4 flex h-12 w-12 items-center justify-center rounded-full text-[var(--ink-primary)]">
                <Aperture
                  className="h-5 w-5 text-[var(--accent-brass)]"
                  strokeWidth={1.6}
                />
              </div>

              <h2 className="font-display text-xl font-medium tracking-tight text-[var(--ink-primary)] sm:text-[24px]">
                Drop a 4K wallpaper here
              </h2>

              <p className="mt-2 max-w-[420px] text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                Refine tone, icon dim, lockscreen blur, OLED blacks, and exact
                device crops locally in your browser
                <span className="hidden sm:inline">
                  {" "}— or press{" "}
                  <kbd className="font-mono-tabular rounded-[5px] border border-[var(--border-visible)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--ink-primary)]">
                    Ctrl+V
                  </kbd>{" "}
                  to paste
                </span>
                .
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={openFilePicker}
                  className="wr-cta-shine wr-press inline-flex items-center gap-2 rounded-full bg-[var(--cta-bg)] px-5 py-2.5 text-[13px] font-medium text-[var(--cta-ink)] shadow-sm"
                >
                  <Upload className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>Choose from device</span>
                </button>

                {displaySavedPins.length === 0 &&
                  visibleDiscoverPicks.length === 0 &&
                  onBrowseDiscover && (
                    <button
                      type="button"
                      onClick={onBrowseDiscover}
                      className="wr-glass-pill wr-press inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[13px] font-medium text-[var(--ink-primary)]"
                    >
                      <Compass className="h-3.5 w-3.5 opacity-80" strokeWidth={1.75} />
                      <span>Browse Discover</span>
                    </button>
                  )}
              </div>
            </div>

            {/* Quick-Load Strip 1: From Your Saved Collection */}
            {displaySavedPins.length > 0 && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-4">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium tracking-wide text-[var(--ink-secondary)]">
                    From your Saved
                  </span>
                  {visibleDiscoverPicks.length === 0 && onBrowseDiscover && (
                    <button
                      type="button"
                      onClick={onBrowseDiscover}
                      className="wr-press inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    >
                      <Compass className="h-3 w-3" />
                      <span>Browse Discover</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {displaySavedPins.map((pin) => {
                    const thumbSrc =
                      normalizeDisplayThumbUrl(pin.thumbUrl || pin.remoteUrl, {
                        provider: pin.provider,
                        width: pin.width,
                        height: pin.height,
                      }) ||
                      pin.thumbUrl ||
                      pin.remoteUrl;

                    return (
                      <button
                        key={pin.uid}
                        type="button"
                        onClick={() => onSelectSavedPin?.(pin)}
                        className="group wr-press relative aspect-[16/10] w-full overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--card-bg)] text-left transition-all hover:border-[var(--border-visible)] hover:shadow-md"
                        title={`Edit ${pin.name} in Darkroom`}
                      >
                        {thumbSrc ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={thumbSrc}
                            alt={pin.name}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.05]"
                          />
                        ) : null}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2 pt-5 pb-1.5 opacity-90 transition-opacity group-hover:opacity-100">
                          <span className="block truncate text-[10.5px] font-medium text-white/95">
                            {pin.name}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Quick-Load Strip 2: From Your Discover Feed */}
            {visibleDiscoverPicks.length > 0 && onPickDiscoverCandidate && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-4">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium tracking-wide text-[var(--ink-secondary)]">
                    From your Discover feed
                  </span>
                  {onBrowseDiscover && (
                    <button
                      type="button"
                      onClick={onBrowseDiscover}
                      className="wr-press inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    >
                      <Compass className="h-3 w-3" />
                      <span>Browse Discover</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {visibleDiscoverPicks.map((cand) => {
                    const thumbSrc =
                      normalizeDisplayThumbUrl(cand.thumbUrl || cand.url, {
                        provider: cand.provider,
                        width: cand.width,
                        height: cand.height,
                      }) ||
                      cand.thumbUrl ||
                      cand.url;

                    return (
                      <button
                        key={cand.uid}
                        type="button"
                        onClick={() => onPickDiscoverCandidate(cand)}
                        className="group wr-press relative aspect-[16/10] w-full overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--card-bg)] text-left transition-all hover:border-[var(--border-visible)] hover:shadow-md"
                        title={`Edit "${cand.title}" in Darkroom`}
                      >
                        {thumbSrc ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={thumbSrc}
                            alt={cand.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.05]"
                          />
                        ) : null}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2 pt-5 pb-1.5 opacity-90 transition-opacity group-hover:opacity-100">
                          <span className="block truncate text-[10.5px] font-medium text-white/95">
                            {cand.title}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Instant Offline Studio Samples Footer */}
            {onLoadSample && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-2 border-t border-[var(--border-subtle)] pt-4 text-[11.5px] text-[var(--ink-muted)]">
                <span>Or test with a studio sample:</span>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {SAMPLE_ARTWORKS.map((sample) => {
                    const meta = STUDIO_SAMPLE_SHORT_LABELS[sample.id];
                    return (
                      <button
                        key={sample.id}
                        type="button"
                        onClick={() => onLoadSample(sample.id)}
                        title={sample.subtitle}
                        className="wr-glass-pill wr-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      >
                        {meta?.dot && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 rounded-full ring-1 ring-white/20"
                            style={{ backgroundColor: meta.dot }}
                          />
                        )}
                        <span>{meta?.label ?? sample.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quiet Floating Bottom Filmstrip (Shown Only When Multiple Photos Are Open) */}
      {items.length > 1 && (
        <div className="relative z-20 flex w-full shrink-0 justify-center px-3 pt-1 pb-3 sm:px-5 sm:pb-4">
          <div className="wr-glass-dock flex max-w-full items-center gap-2 overflow-x-auto scrollbar-none rounded-[16px] p-1.5">
            <button
              type="button"
              onClick={openFilePicker}
              aria-label="Add another wallpaper"
              title="Add another wallpaper"
              className="wr-press flex h-12 w-12 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-[var(--border-visible)] bg-[var(--bg-recessed)]/65 text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-brass)]/70 hover:text-[var(--ink-primary)]"
            >
              <Plus className="h-4 w-4" strokeWidth={1.85} />
            </button>

            {items.map((item) => {
              const isActive = item.id === activeItem?.id;
              return (
                <div key={item.id} className="group relative shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelectItem(item.id)}
                    aria-current={isActive ? "true" : undefined}
                    title={item.name}
                    className={`wr-press relative block h-12 w-[78px] overflow-hidden rounded-[10px] border bg-[var(--card-bg)] transition-all ${
                      isActive
                        ? "border-[var(--ink-primary)] opacity-100 ring-1 ring-[var(--ink-primary)]/45 shadow-md"
                        : "border-[var(--border-subtle)] opacity-75 hover:border-[var(--border-visible)] hover:opacity-100"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.thumbUrl || item.objectUrl}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                    {item.pinned && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-1 left-1 h-1.5 w-1.5 rounded-full bg-[var(--ok)] shadow-[0_0_6px_rgba(0,0,0,0.9)]"
                      />
                    )}
                  </button>

                  {onRemoveItem && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveItem(item.id);
                      }}
                      aria-label={`Remove ${item.name} from studio`}
                      title="Remove from studio"
                      className="wr-press-sm absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-white/25 bg-black/85 text-white opacity-90 shadow-sm transition-opacity sm:h-4.5 sm:w-4.5 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" strokeWidth={2.2} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Drag-Over High-Contrast Studio Drop Overlay */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-[20px] border-2 border-dashed border-[var(--accent-brass)] bg-[var(--bg-glass)] backdrop-blur-md">
          <div className="wr-glass-dock flex items-center gap-2.5 rounded-full px-5 py-2.5 text-[13px] font-medium text-[var(--ink-primary)]">
            <Upload className="h-4 w-4 text-[var(--accent-brass)]" />
            <span>Drop wallpaper to open in Darkroom</span>
          </div>
        </div>
      )}
    </section>
  );
}
