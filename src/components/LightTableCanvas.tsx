"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  Bookmark,
  BookmarkCheck,
  Columns2,
  Eye,
  Flame,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Upload,
} from "lucide-react";
import { LAYOUT_PRESETS } from "@/lib/layouts";
import { WebGLLutRenderer, isWebGL2Supported } from "@/lib/webglLut";
import type {
  HarmonizeSettings,
  HeatmapMode,
  LayoutPreset,
  NormRect,
  StudioItem,
  WidgetZone,
} from "@/lib/types";

interface LightTableCanvasProps {
  items: StudioItem[];
  activeItem: StudioItem | null;
  activeImage: HTMLImageElement | null;
  lutData: Float32Array | null;
  lutGridSize: number;
  harmonize: HarmonizeSettings;
  layout: LayoutPreset;
  showOverlay: boolean;
  onToggleOverlay: () => void;
  onSelectLayoutPreset: (layoutId: string) => void;
  onUpdateWidgets: (widgets: WidgetZone[]) => void;
  onResetLayout: () => void;
  heatmapMode: HeatmapMode;
  onHeatmapModeChange: (mode: HeatmapMode) => void;
  onSelectItem: (id: string) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onTogglePin: (item: StudioItem) => void;
  onBlockItem: (item: StudioItem) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function scoreColorClass(score: number): string {
  if (score >= 80) return "text-[var(--ok)]";
  if (score >= 65) return "text-[var(--warn)]";
  return "text-[var(--danger)]";
}

export function LightTableCanvas({
  items,
  activeItem,
  activeImage,
  lutData,
  lutGridSize,
  harmonize,
  layout,
  showOverlay,
  onToggleOverlay,
  onSelectLayoutPreset,
  onUpdateWidgets,
  onResetLayout,
  heatmapMode,
  onHeatmapModeChange,
  onSelectItem,
  onUploadFiles,
  onTogglePin,
  onBlockItem,
}: LightTableCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WebGLLutRenderer | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [webglReady, setWebglReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [compareSplit, setCompareSplit] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Widget drag state
  const [dragWidget, setDragWidget] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origRect: NormRect;
  } | null>(null);

  // Compute displayed image aspect ratio
  const imgW = activeImage?.naturalWidth || activeItem?.report?.width || 1920;
  const imgH = activeImage?.naturalHeight || activeItem?.report?.height || 1080;
  const imgAspect = imgW / Math.max(1, imgH);

  // Track available stage box so frame always fits cleanly with zero distortion
  const [frameBox, setFrameBox] = useState<{ width: number; height: number }>({
    width: 960,
    height: 540,
  });

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const recalc = () => {
      const pad = 28;
      const availW = Math.max(240, stage.clientWidth - pad * 2);
      const availH = Math.max(180, stage.clientHeight - pad * 2);
      let w = availW;
      let h = w / imgAspect;
      if (h > availH) {
        h = availH;
        w = h * imgAspect;
      }
      setFrameBox({ width: Math.floor(w), height: Math.floor(h) });
    };

    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [imgAspect]);

  const hasCanvas = Boolean(activeItem && activeImage);

  // Initialize WebGL2 renderer whenever the canvas mounts
  useEffect(() => {
    if (!hasCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!isWebGL2Supported()) {
      setWebglFailed(true);
      return;
    }
    try {
      const renderer = new WebGLLutRenderer(canvas, { preserveDrawingBuffer: false });
      rendererRef.current = renderer;
      setWebglReady(true);
      setWebglFailed(false);
      return () => {
        renderer.dispose();
        rendererRef.current = null;
        setWebglReady(false);
      };
    } catch {
      setWebglFailed(true);
      return undefined;
    }
  }, [hasCanvas]);

  // Upload image to WebGL2 when activeImage changes
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !webglReady || !activeImage) return;
    renderer.setImage(activeImage, activeImage.naturalWidth, activeImage.naturalHeight);
  }, [activeImage, webglReady]);

  // Upload LUT to WebGL2 when lutData changes
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !webglReady || !lutData) return;
    renderer.setLut(lutData, lutGridSize);
  }, [lutData, lutGridSize, webglReady]);

  // Resize & render WebGL2 frame whenever parameters change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (webglReady && rendererRef.current && activeImage) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      rendererRef.current.resize(frameBox.width, frameBox.height, dpr);
      const lutEnabled =
        Boolean(lutData) &&
        (harmonize.strength > 0.001 || harmonize.oledBlack) &&
        harmonize.preset !== "off";
      rendererRef.current.render({
        lutEnabled,
        split: compareSplit ? splitPos : 0,
        heatmapMode,
        dither: harmonize.dither,
        oledBlack: harmonize.oledBlack,
      });
      return;
    }

    // Graceful 2D fallback if WebGL2 is unavailable
    if (webglFailed && activeImage) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(frameBox.width * dpr));
      canvas.height = Math.max(1, Math.round(frameBox.height * dpr));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(activeImage, 0, 0, canvas.width, canvas.height);
      }
    }
  }, [
    webglReady,
    webglFailed,
    activeImage,
    lutData,
    harmonize,
    compareSplit,
    splitPos,
    heatmapMode,
    frameBox,
  ]);

  // Split-curtain pointer handling
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const rect = frameRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const nx = Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width));
      setSplitPos(nx);
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [draggingSplit]);

  // Draggable safe-zone widget handling
  useEffect(() => {
    if (!dragWidget) return;
    const onMove = (e: PointerEvent) => {
      const rect = frameRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const dx = (e.clientX - dragWidget.startClientX) / rect.width;
      const dy = (e.clientY - dragWidget.startClientY) / rect.height;
      const [ox, oy, ow, oh] = dragWidget.origRect;
      const nx = Math.max(0.0, Math.min(1.0 - ow, ox + dx));
      const ny = Math.max(0.0, Math.min(1.0 - oh, oy + dy));
      const updated = layout.widgets.map((w) =>
        w.id === dragWidget.id
          ? {
              ...w,
              rect: [
                Number(nx.toFixed(4)),
                Number(ny.toFixed(4)),
                ow,
                oh,
              ] as NormRect,
            }
          : w
      );
      onUpdateWidgets(updated);
    };
    const onUp = () => setDragWidget(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragWidget, layout.widgets, onUpdateWidgets]);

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

  const sortedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      const sa = a.report?.totalScore ?? -1;
      const sb = b.report?.totalScore ?? -1;
      return sb - sa;
    });
  }, [items]);

  return (
    <section
      className="flex min-w-0 flex-1 flex-col bg-[var(--bg-stage)]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {/* Top Optical Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Before / After Compare Toggle */}
          <button
            type="button"
            onClick={() => setCompareSplit((v) => !v)}
            className={`flex items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
              compareSplit
                ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] text-[var(--accent)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
            title="Toggle Before / After split curtain"
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>Compare</span>
          </button>

          {/* GPU Heatmap Mode Switcher */}
          <div className="flex items-center rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5">
            {(
              [
                { id: "none", label: "Clean" },
                { id: "oled-banding", label: "OLED 1–10" },
                { id: "glare", label: "Glare" },
                { id: "both", label: "Both" },
              ] as Array<{ id: HeatmapMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onHeatmapModeChange(opt.id)}
                className={`flex items-center gap-1 rounded-[3px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  heatmapMode === opt.id
                    ? opt.id === "oled-banding"
                      ? "bg-[#22f59e]/15 text-[var(--oled-mint)]"
                      : opt.id === "glare" || opt.id === "both"
                        ? "bg-[var(--danger-dim)] text-[var(--danger)]"
                        : "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                }`}
              >
                {opt.id === "oled-banding" && <Flame className="h-3 w-3" />}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          {/* Safe-Zone Layout Overlay Toggle + Selector */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleOverlay}
              className={`flex items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                showOverlay
                  ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] text-[var(--accent)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
              title="Preview bar, dock & draggable desktop widget safe zones"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Safe Zones</span>
            </button>

            <select
              aria-label="Desktop layout preset"
              value={layout.id}
              onChange={(e) => onSelectLayoutPreset(e.target.value)}
              className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
            >
              {LAYOUT_PRESETS.map((lp) => (
                <option key={lp.id} value={lp.id}>
                  {lp.name}
                </option>
              ))}
            </select>

            {showOverlay && layout.widgets.length > 0 && (
              <button
                type="button"
                onClick={onResetLayout}
                className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                title="Reset widget positions"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Right File Telemetry & Quick Pin/Block */}
        <div className="flex items-center gap-2">
          {activeItem && (
            <>
              <span className="font-mono-tabular hidden text-[11px] text-[var(--ink-muted)] md:inline">
                {imgW}×{imgH} · {formatBytes(activeItem.fileSize)}
                {webglReady ? " · GPU" : ""}
              </span>
              <button
                type="button"
                onClick={() => onTogglePin(activeItem)}
                className={`flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                  activeItem.pinned
                    ? "border-[var(--ok)]/60 bg-[var(--ok-dim)] text-[var(--ok)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
                title={activeItem.pinned ? "Unpin wallpaper" : "Pin to saved collection"}
              >
                {activeItem.pinned ? (
                  <BookmarkCheck className="h-3.5 w-3.5" />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{activeItem.pinned ? "Pinned" : "Pin"}</span>
              </button>
              <button
                type="button"
                onClick={() => onBlockItem(activeItem)}
                className="flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--danger)]/60 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                title="Reject & blocklist dHash"
              >
                <Ban className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Block</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Pure-Black Optical Stage */}
      <div
        ref={stageRef}
        className="wr-darkroom-grid relative flex h-[44dvh] min-h-[240px] flex-none items-center justify-center overflow-hidden select-none lg:h-auto lg:min-h-[340px] lg:flex-1"
      >
        {activeItem && activeImage ? (
          <div
            ref={frameRef}
            className="relative overflow-hidden border border-white/10 bg-black shadow-[0_24px_80px_rgba(0,0,0,0.9)]"
            style={{ width: frameBox.width, height: frameBox.height }}
          >
            <canvas
              ref={canvasRef}
              className="block h-full w-full"
              style={{ width: frameBox.width, height: frameBox.height }}
            />

            {/* Heatmap Legend Badge */}
            {heatmapMode !== "none" && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 flex items-center gap-2 rounded-[4px] border border-white/15 bg-black/80 px-2 py-1 text-[10px] backdrop-blur-sm">
                {(heatmapMode === "oled-banding" || heatmapMode === "both") && (
                  <span className="flex items-center gap-1 text-[var(--oled-mint)]">
                    <span className="h-2 w-2 rounded-full bg-[var(--oled-mint)]" />
                    Near-black 1–10/255
                  </span>
                )}
                {(heatmapMode === "glare" || heatmapMode === "both") && (
                  <span className="flex items-center gap-1 text-[var(--danger)]">
                    <span className="h-2 w-2 rounded-full bg-[var(--danger)]" />
                    Glare ≥246
                  </span>
                )}
              </div>
            )}

            {/* Desktop Safe-Zone Overlay (Bar + Dock + Draggable Widgets) */}
            {showOverlay && (
              <div className="pointer-events-none absolute inset-0">
                {layout.bar && (
                  <div
                    className="absolute flex items-center justify-center border border-dashed border-[var(--accent)]/80 bg-[var(--accent)]/12"
                    style={{
                      left: `${layout.bar.rect[0] * 100}%`,
                      top: `${layout.bar.rect[1] * 100}%`,
                      width: `${layout.bar.rect[2] * 100}%`,
                      height: `${layout.bar.rect[3] * 100}%`,
                    }}
                  >
                    <span className="font-mono-tabular rounded-[2px] bg-black/80 px-1.5 py-0.5 text-[9px] tracking-wider text-[var(--accent)] uppercase">
                      {layout.bar.label}
                    </span>
                  </div>
                )}

                {layout.dock && (
                  <div
                    className="absolute flex items-center justify-center border border-dashed border-sky-400/75 bg-sky-400/10"
                    style={{
                      left: `${layout.dock.rect[0] * 100}%`,
                      top: `${layout.dock.rect[1] * 100}%`,
                      width: `${layout.dock.rect[2] * 100}%`,
                      height: `${layout.dock.rect[3] * 100}%`,
                    }}
                  >
                    <span className="font-mono-tabular rounded-[2px] bg-black/80 px-1.5 py-0.5 text-[9px] tracking-wider text-sky-300 uppercase">
                      {layout.dock.label}
                    </span>
                  </div>
                )}

                {layout.widgets.map((widget) => {
                  const isDragging = dragWidget?.id === widget.id;
                  return (
                    <div
                      key={widget.id}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setDragWidget({
                          id: widget.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          origRect: [...widget.rect] as NormRect,
                        });
                      }}
                      className={`pointer-events-auto touch-none absolute flex cursor-grab flex-col items-center justify-center rounded-[4px] border border-dashed transition-colors active:cursor-grabbing ${
                        isDragging
                          ? "border-white bg-white/15"
                          : "border-white/70 bg-black/25 hover:border-[var(--accent)] hover:bg-black/35"
                      }`}
                      style={{
                        left: `${widget.rect[0] * 100}%`,
                        top: `${widget.rect[1] * 100}%`,
                        width: `${widget.rect[2] * 100}%`,
                        height: `${widget.rect[3] * 100}%`,
                      }}
                      title={`Drag ${widget.label} zone to re-test quietness`}
                    >
                      {widget.kind === "clock" ? (
                        <span className="font-display text-[clamp(14px,3vw,34px)] font-light tracking-tight text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
                          23:18
                        </span>
                      ) : null}
                      <span className="font-mono-tabular rounded-[2px] bg-black/75 px-1.5 py-0.5 text-[9px] tracking-wider text-white/90 uppercase">
                        {widget.label} · drag
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Before / After Interactive Split Curtain */}
            {compareSplit && (
              <>
                <div
                  className="pointer-events-none absolute top-2.5 left-2.5 rounded-[3px] border border-white/15 bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] tracking-wider text-white/80 uppercase"
                >
                  Original
                </div>
                <div
                  className="pointer-events-none absolute bottom-2.5 right-2.5 rounded-[3px] border border-[var(--accent)]/40 bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] tracking-wider text-[var(--accent)] uppercase"
                >
                  {harmonize.preset === "off" || (harmonize.strength <= 0.001 && !harmonize.oledBlack)
                    ? "LUT Off"
                    : "OKLab LUT"}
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
                    setDraggingSplit(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") setSplitPos((p) => Math.max(0.04, p - 0.03));
                    if (e.key === "ArrowRight") setSplitPos((p) => Math.min(0.96, p + 0.03));
                  }}
                  className="touch-none absolute inset-y-0 z-10 w-5 -translate-x-1/2 cursor-ew-resize"
                  style={{ left: `${splitPos * 100}%` }}
                >
                  <div className="mx-auto h-full w-[1.5px] bg-[var(--accent)] shadow-[0_0_8px_rgba(0,0,0,0.9)]" />
                  <div className="absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--accent)] bg-black/90 text-[var(--accent)] shadow-lg">
                    <Eye className="h-3.5 w-3.5" />
                  </div>
                </div>
              </>
            )}

            {/* Analyzing subtle badge */}
            {activeItem.analyzing && (
              <div className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/85 px-2 py-1 text-[11px] text-[var(--ink-secondary)]">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                <span>Running perceptual audit…</span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)]/85 p-8 text-center">
            <Upload className="h-7 w-7 text-[var(--accent)]" />
            <div className="space-y-1">
              <p className="font-display text-sm font-medium text-[var(--ink-primary)]">
                Drop 1 or 50 wallpapers onto the light table
              </p>
              <p className="text-xs text-[var(--ink-muted)]">
                Or press <kbd className="rounded border border-[var(--border-strong)] px-1 font-mono-tabular">Ctrl+V</kbd> to paste from clipboard. Everything scores locally in your browser.
              </p>
            </div>
          </div>
        )}

        {/* Drag-over high-contrast optical border */}
        {dragOver && (
          <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[6px] border-2 border-dashed border-[var(--accent)] bg-black/70 backdrop-blur-[2px]">
            <div className="flex items-center gap-2 rounded-[4px] border border-[var(--accent)]/60 bg-[var(--bg-panel)] px-4 py-2 text-sm font-medium text-[var(--accent)]">
              <Upload className="h-4 w-4" />
              <span>Drop wallpapers to audit & rank</span>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Contact-Sheet Filmstrip (Batch Queue Ranked by Score) */}
      <div className="flex h-[92px] shrink-0 items-center gap-2 overflow-x-auto border-t border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2">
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
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex h-[68px] w-[94px] shrink-0 flex-col items-center justify-center gap-1 rounded-[4px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-recessed)] text-[var(--ink-muted)] transition-colors hover:border-[var(--accent)]/70 hover:text-[var(--accent)]"
          title="Add one or multiple wallpapers to rank"
        >
          <Plus className="h-4 w-4" />
          <span className="text-[10px] font-medium">Add / Batch</span>
        </button>

        {sortedItems.map((item) => {
          const isActive = item.id === activeItem?.id;
          const score = item.report?.totalScore;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectItem(item.id)}
              className={`group relative h-[68px] w-[120px] shrink-0 overflow-hidden rounded-[4px] border bg-black text-left transition-all ${
                isActive
                  ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/60"
                  : "border-[var(--border-hairline)] opacity-80 hover:border-[var(--border-strong)] hover:opacity-100"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.thumbUrl || item.objectUrl}
                alt={item.name}
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-1.5 pt-3 pb-1">
                <span className="truncate text-[10px] text-white/90">
                  {item.name}
                </span>
                {item.analyzing ? (
                  <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-[var(--accent)]" />
                ) : score !== undefined ? (
                  <span
                    className={`font-mono-tabular shrink-0 text-[10px] font-semibold ${scoreColorClass(score)}`}
                  >
                    {score.toFixed(0)}
                  </span>
                ) : null}
              </div>
              {item.pinned && (
                <span className="absolute top-1 left-1 rounded-[2px] bg-black/80 px-1 text-[8px] font-semibold tracking-wider text-[var(--ok)] uppercase">
                  PIN
                </span>
              )}
              {item.report?.rejected && (
                <span className="absolute top-1 right-1 rounded-[2px] bg-[var(--danger)]/90 px-1 text-[8px] font-semibold tracking-wider text-white uppercase">
                  LOW
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
