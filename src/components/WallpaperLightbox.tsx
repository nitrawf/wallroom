"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Bookmark,
  BookmarkCheck,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crop,
  Download,
  ExternalLink,
  Flag,
  Keyboard,
  Loader2,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  ThumbsUp,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  DesktopMockupOverlay,
  MOCKUP_OS_OPTIONS,
  type MockupOsId,
} from "@/components/DesktopMockupOverlay";
import type {
  AspectRatioId,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  LearningRankingAdjustment,
  MediaProfile,
  QualityReport,
} from "@/lib/types";

export interface CuratedCardItem {
  candidate: DiscoveryCandidate;
  status: "pending" | "verifying" | "verified" | "caution" | "rejected" | "error";
  report?: QualityReport;
  learningAdj?: LearningRankingAdjustment;
  objectUrl?: string;
  rejectReason?: string;
  userRestored?: boolean;
  isExploration?: boolean;
}

interface WallpaperLightboxProps {
  item: CuratedCardItem;
  isPinned: boolean;
  downloading: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onDownload: (item: CuratedCardItem, zoom1to1Ms?: number) => void;
  onDownloadCropped: (
    item: CuratedCardItem,
    targetAspect: AspectRatioId,
    zoom1to1Ms?: number
  ) => void;
  onTogglePin: (item: CuratedCardItem, zoom1to1Ms?: number) => void;
  onBlockWithReason: (
    item: CuratedCardItem,
    reason: ExplicitFeedbackReason,
    zoom1to1Ms?: number,
    autoAdvance?: boolean
  ) => void;
  onGreatWallpaper: (item: CuratedCardItem, zoom1to1Ms?: number) => void;
  onVerifyNow: (item: CuratedCardItem) => void;
  onMoreLikeThis: (item: CuratedCardItem) => void;
  onClickTag: (tag: string) => void;
  onClickColor: (hex: string) => void;
  onOpenInDarkroom: (item: CuratedCardItem) => void;
}

const FLAG_REASONS: Array<{ id: ExplicitFeedbackReason; label: string }> = [
  { id: "ai_slop", label: "AI Generated / Slop" },
  { id: "blurry_upscaled", label: "Blurry / Upscaled" },
  { id: "compression_artifacts", label: "Compression / Banding" },
  { id: "cluttered_wallpaper", label: "Too Cluttered" },
  { id: "off_topic", label: "Off-Topic" },
  { id: "not_my_taste", label: "Not My Taste" },
];

const PROFILE_LABELS: Record<MediaProfile, string> = {
  photo: "Photo",
  anime: "Anime",
  art: "Fine Art",
  digital: "Digital / 3D",
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function describeSharpness(report: QualityReport): { label: string; good: boolean } {
  if (report.upscaledBlockPeriod && report.upscaledBlockPeriod > 8) {
    return {
      label: `Upscaled JPEG grid (${report.upscaledBlockPeriod}×${report.upscaledBlockPeriod})`,
      good: false,
    };
  }
  if (report.mediaProfile === "art") {
    return report.sharpness >= 0.3
      ? { label: "Clean brushwork / archival texture", good: true }
      : { label: "Soft / possibly upscaled scan", good: false };
  }
  if (report.mediaProfile === "anime") {
    if ((report.edgeRingingScore ?? 0) >= 42) {
      return { label: "Edge mosquito noise / ringing", good: false };
    }
    return report.sharpness >= 0.45
      ? { label: "Crisp native linework", good: true }
      : { label: "Soft / possibly upscaled", good: false };
  }
  if (report.sharpness >= 0.82) return { label: "Razor sharp at native 1:1", good: true };
  if (report.sharpness >= 0.62) return { label: "Crisp native detail", good: true };
  if (report.sharpness >= 0.54) return { label: "Acceptable sharpness", good: true };
  return { label: "Soft / possibly upscaled", good: false };
}

function describeArtifacts(report: QualityReport): { label: string; good: boolean } {
  if ((report.bandingIndex ?? 0) >= 38) {
    return { label: `Gradient banding (${Math.round(report.bandingIndex ?? 0)}%)`, good: false };
  }
  if ((report.edgeRingingScore ?? 0) >= 42) {
    return { label: "Visible ringing around edges", good: false };
  }
  const b = report.blockinessRatio;
  if (b === undefined) return { label: "Not yet inspected", good: true };
  if (b <= 1.12) return { label: "Clean — no visible compression artifacts", good: true };
  if (b <= 1.24) return { label: "Light compression", good: true };
  return { label: "Noticeable JPEG blockiness", good: false };
}

export function WallpaperLightbox({
  item,
  isPinned,
  downloading,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
  onDownload,
  onDownloadCropped,
  onTogglePin,
  onBlockWithReason,
  onGreatWallpaper,
  onVerifyNow,
  onMoreLikeThis,
  onClickTag,
  onClickColor,
  onOpenInDarkroom,
}: WallpaperLightboxProps) {
  const [zoom100, setZoom100] = useState(false);
  const [mockupOn, setMockupOn] = useState(false);
  const [mockupOs, setMockupOs] = useState<MockupOsId>("macos");
  const [flagMenuOpen, setFlagMenuOpen] = useState(false);
  const [cropMenuOpen, setCropMenuOpen] = useState(false);
  const [showHotkeys, setShowHotkeys] = useState(false);
  const [markedGreat, setMarkedGreat] = useState(false);
  const [activePromptAnswered, setActivePromptAnswered] = useState(false);

  // Full-resolution direct image loading state (so 1:1 zoom NEVER zooms a 300px thumb!)
  const [fullResSrc, setFullResSrc] = useState<string | null>(item.objectUrl || null);
  const [loadingFullRes, setLoadingFullRes] = useState(false);

  // Track 1:1 zoom dwell time for outcome-conditioned learning
  const zoomStartRef = useRef<number | null>(null);
  const zoomTotalMsRef = useRef<number>(0);

  // Drag-to-pan refs inside 1:1 zoom viewport
  const zoomBoxRef = useRef<HTMLDivElement>(null);
  const dragPanRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });
  const pendingCenterRatioRef = useRef<{ rx: number; ry: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const getZoomDwellMs = useCallback(() => {
    let total = zoomTotalMsRef.current;
    if (zoomStartRef.current !== null) {
      total += Date.now() - zoomStartRef.current;
    }
    return total;
  }, []);

  // Reset per-card UI state when stepping to a new wallpaper
  useEffect(() => {
    setZoom100(false);
    setFlagMenuOpen(false);
    setCropMenuOpen(false);
    setMarkedGreat(false);
    setActivePromptAnswered(false);
    zoomStartRef.current = null;
    zoomTotalMsRef.current = 0;
    pendingCenterRatioRef.current = null;
  }, [item.candidate.uid]);

  // Body scroll lock + focus dialog on mount
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Track zoom dwell start/stop
  useEffect(() => {
    if (zoom100) {
      zoomStartRef.current = Date.now();
    } else if (zoomStartRef.current !== null) {
      zoomTotalMsRef.current += Date.now() - zoomStartRef.current;
      zoomStartRef.current = null;
    }
  }, [zoom100]);

  // Load real full-res image cleanly when opening lightbox (if not already verified/cached)
  useEffect(() => {
    if (item.objectUrl) {
      setFullResSrc(item.objectUrl);
      setLoadingFullRes(false);
      return;
    }
    let alive = true;
    const directUrl = item.candidate.url;
    setLoadingFullRes(true);
    const probe = new Image();
    probe.onload = () => {
      if (!alive) return;
      setFullResSrc(directUrl);
      setLoadingFullRes(false);
    };
    probe.onerror = () => {
      if (!alive) return;
      // Fallback to proxy for strict hotlink hosts
      const proxied = `/api/proxy?url=${encodeURIComponent(directUrl)}`;
      setFullResSrc(proxied);
      setLoadingFullRes(false);
    };
    probe.src = directUrl;
    return () => {
      alive = false;
    };
  }, [item.candidate.url, item.objectUrl]);

  // Center 1:1 scroll container on clicked point
  useEffect(() => {
    if (!zoom100 || !zoomBoxRef.current) return;
    const box = zoomBoxRef.current;
    const ratio = pendingCenterRatioRef.current ?? { rx: 0.5, ry: 0.5 };
    const id = window.requestAnimationFrame(() => {
      const targetX = Math.max(0, box.scrollWidth * ratio.rx - box.clientWidth / 2);
      const targetY = Math.max(0, box.scrollHeight * ratio.ry - box.clientHeight / 2);
      box.scrollTo({ left: targetX, top: targetY, behavior: "instant" as ScrollBehavior });
    });
    return () => window.cancelAnimationFrame(id);
  }, [zoom100, fullResSrc]);

  // Lightroom-style keyboard triage hotkeys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (e.key === "Escape") {
        if (showHotkeys) setShowHotkeys(false);
        else if (zoom100) setZoom100(false);
        else onClose();
      } else if ((e.key === "ArrowLeft" || e.key === "k" || e.key === "K") && hasPrev) {
        e.preventDefault();
        onPrev();
      } else if ((e.key === "ArrowRight" || e.key === "j" || e.key === "J") && hasNext) {
        e.preventDefault();
        onNext();
      } else if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        setZoom100((v) => !v);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        setMockupOn((v) => !v);
        setZoom100(false);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        onTogglePin(item, getZoomDwellMs());
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        onDownload(item, getZoomDwellMs());
      } else if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        setMarkedGreat(true);
        onGreatWallpaper(item, getZoomDwellMs());
      } else if (e.key === "x" || e.key === "X") {
        e.preventDefault();
        onBlockWithReason(item, "not_my_taste", getZoomDwellMs(), true);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        onMoreLikeThis(item);
        onClose();
      } else if (e.key === "?") {
        e.preventDefault();
        setShowHotkeys((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    getZoomDwellMs,
    hasNext,
    hasPrev,
    item,
    onBlockWithReason,
    onClose,
    onDownload,
    onGreatWallpaper,
    onMoreLikeThis,
    onNext,
    onPrev,
    onTogglePin,
    showHotkeys,
    zoom100,
  ]);

  const { candidate, report, status, learningAdj } = item;
  const displaySrc = fullResSrc || candidate.thumbUrl || candidate.url;
  const width = report?.width || candidate.width;
  const height = report?.height || candidate.height;
  const fileSize = report?.fileSize || candidate.fileSize || candidate.provenance?.fileSizeBytes;
  const camera = report?.forensics?.camera || candidate.provenance?.camera;
  const isPreAi = Boolean(
    report?.forensics?.isPreAiExif || candidate.provenance?.isPreAiEra
  );
  const createdYear = candidate.provenance?.createdYear;
  const score =
    learningAdj?.calibratedTechScore ?? report?.humanQualityScore ?? report?.totalScore;
  const swatches = (report?.dominantHex?.length ? report.dominantHex : candidate.colors) ?? [];
  const profile = report?.mediaProfile ?? candidate.provenance?.detectedProfile;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={candidate.title}
      className="fixed inset-0 z-50 flex flex-col bg-black/94 backdrop-blur-md focus:outline-none lg:flex-row"
      onClick={onClose}
    >
      {/* Left / Main Full-Bleed Image Stage */}
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-5 lg:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Floating Controls */}
        <div className="absolute top-3 right-3 left-3 z-20 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {status === "verified" && (
              <span className="flex items-center gap-1.5 rounded-full border border-[var(--ok)]/40 bg-black/80 px-2.5 py-1 text-[11px] font-medium text-[var(--ok)] backdrop-blur-sm">
                <ShieldCheck className="h-3.5 w-3.5" />
                Verified
              </span>
            )}
            {status === "verifying" && (
              <span className="flex items-center gap-1.5 rounded-full border border-white/15 bg-black/80 px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] backdrop-blur-sm">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                Auditing 1:1…
              </span>
            )}
            {status === "caution" && (
              <span className="flex items-center gap-1.5 rounded-full border border-[var(--warn)]/40 bg-black/80 px-2.5 py-1 text-[11px] font-medium text-[var(--warn)] backdrop-blur-sm">
                <ShieldAlert className="h-3.5 w-3.5" />
                Caution
              </span>
            )}
            {profile && (
              <span className="rounded-full border border-white/15 bg-black/80 px-2.5 py-1 text-[11px] text-white/85 backdrop-blur-sm">
                {PROFILE_LABELS[profile]}
              </span>
            )}
            {camera && (
              <span className="hidden items-center gap-1 rounded-full border border-white/15 bg-black/80 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur-sm sm:flex">
                <Camera className="h-3 w-3 text-[var(--accent)]" />
                {camera}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {/* Desktop Mockup Toggle */}
            <div className="flex items-center rounded-full border border-white/15 bg-black/80 p-0.5 backdrop-blur-sm">
              <button
                type="button"
                aria-pressed={mockupOn}
                onClick={() => {
                  setMockupOn((v) => !v);
                  setZoom100(false);
                }}
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  mockupOn
                    ? "bg-[var(--accent)] text-black"
                    : "text-white/90 hover:text-white"
                }`}
                title="Preview behind real OS chrome & icons (M)"
              >
                <Monitor className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">OS Preview</span>
              </button>
              {mockupOn && (
                <div className="flex items-center gap-0.5 pr-1 pl-1">
                  {MOCKUP_OS_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMockupOs(opt.id)}
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        mockupOs === opt.id
                          ? "bg-white/20 text-white"
                          : "text-white/60 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 1:1 Native Zoom Toggle */}
            <button
              type="button"
              aria-pressed={zoom100}
              onClick={() => {
                setMockupOn(false);
                setZoom100((v) => !v);
              }}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-medium backdrop-blur-sm transition-colors ${
                zoom100
                  ? "border-[var(--accent)] bg-[var(--accent)] text-black"
                  : "border-white/15 bg-black/80 text-white/90 hover:border-white/30"
              }`}
              title="Toggle 1:1 native pixel loupe (Z) — drag to pan"
            >
              {loadingFullRes ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : zoom100 ? (
                <ZoomOut className="h-3.5 w-3.5" />
              ) : (
                <ZoomIn className="h-3.5 w-3.5" />
              )}
              <span>{zoom100 ? "Fit" : "1:1"}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowHotkeys((v) => !v)}
              aria-label="Keyboard shortcuts"
              className="hidden h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white/80 backdrop-blur-sm hover:border-white/35 hover:text-white sm:flex"
              title="Keyboard shortcuts (?)"
            >
              <Keyboard className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white/90 backdrop-blur-sm hover:border-white/35 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Prev / Next Navigation */}
        {hasPrev && !zoom100 && (
          <button
            type="button"
            onClick={onPrev}
            aria-label="Previous wallpaper"
            className="absolute top-1/2 left-3 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/75 text-white/90 backdrop-blur-sm transition-colors hover:border-white/35 hover:bg-black"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}
        {hasNext && !zoom100 && (
          <button
            type="button"
            onClick={onNext}
            aria-label="Next wallpaper"
            className="absolute top-1/2 right-3 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/75 text-white/90 backdrop-blur-sm transition-colors hover:border-white/35 hover:bg-black"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}

        {/* Image Viewport */}
        {zoom100 ? (
          <div
            ref={zoomBoxRef}
            onPointerDown={(e) => {
              const box = zoomBoxRef.current;
              if (!box) return;
              dragPanRef.current = {
                active: true,
                moved: false,
                startX: e.clientX,
                startY: e.clientY,
                scrollLeft: box.scrollLeft,
                scrollTop: box.scrollTop,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const st = dragPanRef.current;
              const box = zoomBoxRef.current;
              if (!st.active || !box) return;
              const dx = e.clientX - st.startX;
              const dy = e.clientY - st.startY;
              if (Math.abs(dx) > 4 || Math.abs(dy) > 4) st.moved = true;
              box.scrollLeft = st.scrollLeft - dx;
              box.scrollTop = st.scrollTop - dy;
            }}
            onPointerUp={() => {
              const wasMoved = dragPanRef.current.moved;
              dragPanRef.current.active = false;
              if (!wasMoved) setZoom100(false);
            }}
            className="h-full w-full cursor-grab overflow-auto rounded-[6px] border border-white/10 bg-black active:cursor-grabbing"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={displaySrc}
              alt={candidate.title}
              draggable={false}
              className="max-w-none select-none"
            />
          </div>
        ) : (
          <div className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-[6px] border border-white/10 shadow-[0_24px_90px_rgba(0,0,0,0.95)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={displaySrc}
              alt={candidate.title}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                pendingCenterRatioRef.current = {
                  rx: Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width)),
                  ry: Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height)),
                };
                setMockupOn(false);
                setZoom100(true);
              }}
              className="max-h-[calc(52vh-24px)] max-w-full cursor-zoom-in object-contain lg:max-h-[calc(100vh-88px)]"
            />
            {mockupOn && <DesktopMockupOverlay os={mockupOs} />}
          </div>
        )}

        {/* Shortcuts Popover */}
        {showHotkeys && (
          <div className="absolute right-4 bottom-4 z-30 w-64 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)]/95 p-3.5 text-xs shadow-2xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between font-medium text-[var(--ink-primary)]">
              <span>Keyboard Triage</span>
              <button
                type="button"
                onClick={() => setShowHotkeys(false)}
                className="text-[var(--ink-muted)] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-y-1.5 text-[11px] text-[var(--ink-secondary)]">
              <span><kbd className="font-mono-tabular text-[var(--accent)]">J / K</kbd> Next / Prev</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">Z</kbd> 1:1 Loupe</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">M</kbd> OS Mockup</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">D</kbd> Download</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">S</kbd> Save</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">G</kbd> Great</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">X</kbd> Hide + Next</span>
              <span><kbd className="font-mono-tabular text-[var(--accent)]">F</kbd> Similar</span>
            </div>
          </div>
        )}
      </div>

      {/* Right Info, Feedback & Actions Sidebar (constrained height on mobile!) */}
      <aside
        className="flex max-h-[46vh] w-full shrink-0 flex-col justify-between gap-4 overflow-y-auto border-t border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 lg:max-h-none lg:w-[356px] lg:border-t-0 lg:border-l lg:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-4">
          {/* Title & Provenance */}
          <div className="space-y-1">
            <h2 className="font-display text-base leading-snug font-semibold text-[var(--ink-primary)]">
              {candidate.title}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-secondary)]">
              <span className="font-mono-tabular font-medium text-[var(--ink-primary)]">
                {width && height ? `${width} × ${height}` : candidate.resolutionHint}
              </span>
              {fileSize ? (
                <span className="font-mono-tabular text-[var(--ink-muted)]">
                  · {formatBytes(fileSize)}
                </span>
              ) : null}
              <span className="text-[var(--ink-muted)] capitalize">
                · {candidate.provider}
              </span>
            </div>
            {(candidate.attribution || candidate.license) && (
              <p className="text-xs text-[var(--ink-muted)]">
                {[candidate.attribution, candidate.license].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>

          {/* Active Learning Borderline Calibration Prompt (rare, max 2/session) */}
          {learningAdj?.activePromptQuestion && !activePromptAnswered && (
            <div className="space-y-2 rounded-[6px] border border-[var(--accent)]/45 bg-[var(--accent-dim)] p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-[var(--accent)]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Quick Calibration</span>
              </div>
              <p className="text-[11px] text-[var(--ink-primary)]">
                {learningAdj.activePromptQuestion.prompt}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActivePromptAnswered(true);
                    setMarkedGreat(true);
                    onGreatWallpaper(item, getZoomDwellMs());
                  }}
                  className="flex-1 rounded-[4px] border border-[var(--ok)]/60 bg-[var(--ok-dim)] px-2.5 py-1 text-[11px] font-medium text-[var(--ok)]"
                >
                  {learningAdj.activePromptQuestion.positiveLabel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActivePromptAnswered(true);
                    onBlockWithReason(
                      item,
                      learningAdj.activePromptQuestion!.negativeReason,
                      getZoomDwellMs(),
                      true
                    );
                  }}
                  className="flex-1 rounded-[4px] border border-[var(--danger)]/60 bg-[var(--danger-dim)] px-2.5 py-1 text-[11px] font-medium text-[var(--danger)]"
                >
                  {learningAdj.activePromptQuestion.negativeLabel}
                </button>
              </div>
            </div>
          )}

          {/* Quality Audit Breakdown */}
          <div className="space-y-2.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
                Quality Audit
              </span>
              {score !== undefined ? (
                <div className="flex items-center gap-1.5">
                  {learningAdj && Math.abs(learningAdj.tasteDelta) >= 1 && (
                    <span
                      className={`font-mono-tabular text-[10px] ${
                        learningAdj.tasteDelta > 0 ? "text-[var(--ok)]" : "text-[var(--warn)]"
                      }`}
                      title="Personal taste adjustment"
                    >
                      {learningAdj.tasteDelta > 0 ? "+" : ""}
                      {learningAdj.tasteDelta.toFixed(0)} taste
                    </span>
                  )}
                  <span
                    className={`font-mono-tabular text-sm font-semibold ${
                      score >= 80
                        ? "text-[var(--ok)]"
                        : score >= 65
                          ? "text-[var(--warn)]"
                          : "text-[var(--danger)]"
                    }`}
                  >
                    {Math.round(score)} / 100
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={status === "verifying"}
                  onClick={() => onVerifyNow(item)}
                  className="text-[11px] font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
                >
                  {status === "verifying" ? "Checking…" : "Run 1:1 Check"}
                </button>
              )}
            </div>

            {learningAdj?.entityCautionNote && (
              <div className="rounded-[4px] border border-[var(--warn)]/40 bg-[var(--warn)]/10 px-2 py-1 text-[11px] text-[var(--warn)]">
                {learningAdj.entityCautionNote}
              </div>
            )}

            {report ? (
              <div className="space-y-2 text-xs">
                {(() => {
                  const s = describeSharpness(report);
                  return (
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[var(--ink-muted)]">Detail</span>
                      <span
                        className={`text-right font-medium ${
                          s.good ? "text-[var(--ink-primary)]" : "text-[var(--danger)]"
                        }`}
                      >
                        {s.label}
                      </span>
                    </div>
                  );
                })()}

                <div className="flex items-start justify-between gap-2">
                  <span className="text-[var(--ink-muted)]">Authenticity</span>
                  <span className="text-right font-medium text-[var(--ink-primary)]">
                    {report.forensics?.aiDetected
                      ? `AI metadata (${report.forensics.aiReasons[0] || "detected"})`
                      : camera
                        ? `Camera (${camera})`
                        : isPreAi
                          ? `Pre-AI era${createdYear ? ` (${createdYear})` : ""}`
                          : candidate.provenance?.isHumanJuried
                            ? "Human-juried archive"
                            : "Clean headers & tags"}
                  </span>
                </div>

                {(() => {
                  const c = describeArtifacts(report);
                  return (
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[var(--ink-muted)]">Cleanliness</span>
                      <span
                        className={`text-right font-medium ${
                          c.good ? "text-[var(--ink-primary)]" : "text-[var(--warn)]"
                        }`}
                      >
                        {c.label}
                      </span>
                    </div>
                  );
                })()}

                {report.verdictReasons && report.verdictReasons.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {report.verdictReasons.map((reason) => (
                      <span
                        key={reason}
                        className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]"
                      >
                        <CheckCircle2 className="h-2.5 w-2.5 text-[var(--ok)]" />
                        {reason}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-[var(--ink-muted)]">
                {status === "verifying"
                  ? "Inspecting 1:1 native crops, compression grid & AI/stealth headers…"
                  : "Click Run 1:1 Check to audit native sharpness, banding, and metadata."}
              </p>
            )}

            {/* Inline Human Feedback Micro-Bar */}
            <div className="relative flex items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2.5">
              <button
                type="button"
                onClick={() => {
                  setMarkedGreat(true);
                  onGreatWallpaper(item, getZoomDwellMs());
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                  markedGreat
                    ? "border-[var(--ok)]/60 bg-[var(--ok-dim)] text-[var(--ok)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--ink-secondary)] hover:border-[var(--ok)]/50 hover:text-[var(--ok)]"
                }`}
                title="Teach Wallroom you love wallpapers like this (G)"
              >
                <ThumbsUp className="h-3 w-3" />
                <span>{markedGreat ? "Liked!" : "Great"}</span>
              </button>

              <button
                type="button"
                aria-expanded={flagMenuOpen}
                onClick={() => setFlagMenuOpen((v) => !v)}
                className="flex flex-1 items-center justify-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:border-[var(--danger)]/50 hover:text-[var(--danger)]"
                title="Flag AI slop, upscaling, or artifacts to teach the filter"
              >
                <Flag className="h-3 w-3" />
                <span>Flag Issue</span>
                <ChevronDown className="h-3 w-3" />
              </button>

              {flagMenuOpen && (
                <div className="absolute right-0 bottom-full z-30 mb-1.5 w-48 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1 shadow-2xl">
                  {FLAG_REASONS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setFlagMenuOpen(false);
                        onBlockWithReason(item, r.id, getZoomDwellMs(), true);
                      }}
                      className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                    >
                      <span>{r.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Clickable Color Swatches & Tags ("More Like This" exploration!) */}
          {(swatches.length > 0 || (candidate.provenance?.tags?.length ?? 0) > 0) && (
            <div className="space-y-2">
              {swatches.length > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--ink-muted)]">Colors</span>
                  <div className="flex items-center gap-1.5">
                    {swatches.slice(0, 6).map((hex, i) => (
                      <button
                        key={`${hex}-${i}`}
                        type="button"
                        onClick={() => {
                          onClickColor(hex);
                          onClose();
                        }}
                        className="h-4 w-4 rounded-full border border-white/25 transition-transform hover:scale-125"
                        style={{ backgroundColor: hex }}
                        title={`Search wallpapers matching ${hex}`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {candidate.provenance?.tags && candidate.provenance.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {candidate.provenance.tags.slice(0, 6).map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        onClickTag(tag);
                        onClose();
                      }}
                      className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                      title={`Search "${tag}"`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Primary Actions */}
        <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3.5">
          {/* Split Download Button: Original + Smart Aspect Crop */}
          <div className="relative flex items-stretch gap-1">
            <button
              type="button"
              disabled={downloading}
              onClick={() => onDownload(item, getZoomDwellMs())}
              className="flex flex-1 items-center justify-center gap-2 rounded-l-[6px] bg-[var(--accent)] px-3.5 py-2.5 text-sm font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>{downloading ? "Downloading…" : "Download Original"}</span>
            </button>
            <button
              type="button"
              disabled={downloading}
              aria-expanded={cropMenuOpen}
              onClick={() => setCropMenuOpen((v) => !v)}
              className="flex items-center justify-center rounded-r-[6px] bg-[var(--accent)]/85 px-2.5 text-black transition-opacity hover:opacity-90 disabled:opacity-50"
              title="Download cropped to screen ratio"
            >
              <Crop className="h-4 w-4" />
            </button>

            {cropMenuOpen && (
              <div className="absolute right-0 bottom-full z-30 mb-1.5 w-48 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1 shadow-2xl">
                <div className="px-2.5 py-1 text-[10px] font-medium text-[var(--ink-muted)] uppercase">
                  Smart Center Crop
                </div>
                {(
                  [
                    { id: "16:9", label: "16:9 Desktop (4K)" },
                    { id: "16:10", label: "16:10 Laptop" },
                    { id: "21:9", label: "21:9 Ultrawide" },
                    { id: "9:19.5", label: "Phone Lockscreen" },
                  ] as Array<{ id: AspectRatioId; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setCropMenuOpen(false);
                      onDownloadCropped(item, opt.id, getZoomDwellMs());
                    }}
                    className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--ink-primary)]"
                  >
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onTogglePin(item, getZoomDwellMs())}
              className={`flex items-center justify-center gap-1 rounded-[5px] border px-2 py-2 text-xs font-medium transition-colors ${
                isPinned
                  ? "border-[var(--ok)]/60 bg-[var(--ok-dim)] text-[var(--ok)]"
                  : "border-[var(--border-strong)] bg-[var(--bg-raised)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)]"
              }`}
              title="Save (S)"
            >
              {isPinned ? (
                <BookmarkCheck className="h-3.5 w-3.5" />
              ) : (
                <Bookmark className="h-3.5 w-3.5" />
              )}
              <span>{isPinned ? "Saved" : "Save"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onMoreLikeThis(item);
                onClose();
              }}
              className="flex items-center justify-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-2 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
              title="Find visually similar wallpapers (F)"
            >
              <Compass className="h-3.5 w-3.5" />
              <span>Similar</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onBlockWithReason(item, "not_my_taste", getZoomDwellMs(), true)
              }
              className="flex items-center justify-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-2 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--danger)]/60 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
              title="Hide & advance to next (X)"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>Hide</span>
            </button>
          </div>

          <div className="flex items-center justify-between pt-1 text-xs">
            {candidate.sourceUrl ? (
              <a
                href={candidate.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Source</span>
              </a>
            ) : (
              <span />
            )}

            <button
              type="button"
              onClick={() => {
                onOpenInDarkroom(item);
                onClose();
              }}
              className="flex items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--accent)]"
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>Open in Darkroom</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
