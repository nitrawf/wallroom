"use client";

import React from "react";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
} from "lucide-react";
import type { CuratedCardItem } from "@/components/WallpaperLightbox";
import {
  PROVIDER_DISPLAY_NAMES,
  extractCardPalette,
  formatCameraLabel,
  formatDimensions,
  isFinePointer,
} from "@/components/WallpaperCard";
import { classifyResolutionTier } from "@/lib/resolution";
import { getHighResShowcaseUrl, normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type { AspectRatioId } from "@/lib/types";

export interface HeroSpotlightProps {
  items: CuratedCardItem[];
  aspectRatio: AspectRatioId;
  pinnedUids: Set<string>;
  downloadingUid: string | null;
  getCardRef?: (uid: string) => (el: HTMLElement | null) => void;
  onActiveAccent?: (hex: string | null) => void;
  onOpen: (item: CuratedCardItem) => void;
  onSave: (item: CuratedCardItem) => void;
  onDownload: (item: CuratedCardItem) => void;
}

const GENERIC_HERO_TAGS = new Set([
  "4k",
  "5k",
  "8k",
  "uhd",
  "hd",
  "wallpaper",
  "wallpapers",
  "general",
  "photo",
  "photography",
  "image",
  "background",
  "desktop",
  "widescreen",
]);

function formatHeroDisplayTitle(candidate: CuratedCardItem["candidate"]): string {
  const raw = (candidate.title || "").trim();
  const isFallbackId =
    !raw ||
    /^(?:wallhaven|konachan|unsplash|pexels|pixabay|flickr)\s*#[a-z0-9]+/i.test(raw) ||
    /^\d{3,5}\s*[x×]\s*\d{3,5}$/i.test(raw);

  if (!isFallbackId) {
    let cleaned = raw
      .replace(/\s*\(\d{3,5}\s*[x×]\s*\d{3,5}\)\s*$/i, "")
      .replace(/^\d{1,3}[\s._-]+(?=[a-z])/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned && cleaned === cleaned.toLowerCase()) {
      cleaned = cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
    }
    return cleaned;
  }

  const cleanTags = (candidate.provenance?.tags || [])
    .map((t: string) => t.replace(/[_-]+/g, " ").trim())
    .filter((t: string) => t.length >= 3 && t.length <= 24 && !GENERIC_HERO_TAGS.has(t.toLowerCase()))
    .slice(0, 3)
    .map((t: string) => t.replace(/\b\w/g, (ch: string) => ch.toUpperCase()));

  return cleanTags.length > 0 ? cleanTags.join(" · ") : "";
}

function getHeroSources(
  item: CuratedCardItem,
  aspectRatio: AspectRatioId
): { hiResSrc: string; fallbackFullSrc: string; thumbSrc: string } {
  const { candidate, report } = item;
  const imgW = report?.width ?? candidate.width ?? 0;
  const imgH = report?.height ?? candidate.height ?? 0;
  const safeThumb =
    normalizeDisplayThumbUrl(candidate.thumbUrl, {
      provider: candidate.provider,
      width: imgW,
      height: imgH,
      aspectRatio,
    }) || candidate.url;

  const hiResSrc =
    item.objectUrl ||
    getHighResShowcaseUrl({
      provider: candidate.provider,
      url: candidate.url,
      thumbUrl: safeThumb,
      width: imgW,
    });
  const thumbSrc = item.previewUrl || safeThumb;
  return {
    hiResSrc,
    fallbackFullSrc: candidate.url,
    thumbSrc,
  };
}

export const HeroSpotlight = React.memo(function HeroSpotlight({
  items,
  aspectRatio,
  pinnedUids,
  downloadingUid,
  getCardRef,
  onActiveAccent,
  onOpen,
  onSave,
  onDownload,
}: HeroSpotlightProps) {
  const [selectedUid, setSelectedUid] = React.useState<string | null>(
    () => items[0]?.candidate.uid ?? null
  );
  // Progressive sharp-image state per hero UID:
  // - hiResStage: 0 = try hiResSrc, 1 = try fallbackFullSrc, 2 = keep thumb only
  const [hiResLoaded, setHiResLoaded] = React.useState<Record<string, boolean>>({});
  const [hiResStage, setHiResStage] = React.useState<Record<string, number>>({});

  const activeIdx = React.useMemo(() => {
    if (items.length === 0) return 0;
    if (!selectedUid) return 0;
    const found = items.findIndex((it) => it.candidate.uid === selectedUid);
    return found >= 0 ? found : 0;
  }, [items, selectedUid]);

  const activeItem = items[activeIdx] ?? items[0];
  const activeUid = activeItem?.candidate.uid ?? "";

  // Keep selectedUid synced when active item changes due to tab switch / shuffle
  React.useEffect(() => {
    if (activeUid && activeUid !== selectedUid) {
      setSelectedUid(activeUid);
    }
  }, [activeUid, selectedUid]);

  const stageRef = React.useRef<HTMLElement | null>(null);
  const touchStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const didSwipeRef = React.useRef(false);
  const lastBoundUidRef = React.useRef<string>("");
  const setStageRef = React.useCallback(
    (el: HTMLElement | null) => {
      const prevUid = lastBoundUidRef.current;
      if (prevUid && prevUid !== activeUid) {
        getCardRef?.(prevUid)(null);
      }
      stageRef.current = el;
      if (activeUid) {
        lastBoundUidRef.current = activeUid;
        getCardRef?.(activeUid)(el);
      }
    },
    [activeUid, getCardRef]
  );

  React.useEffect(() => {
    const el = stageRef.current;
    if (!el || !activeUid) return;
    const prevUid = lastBoundUidRef.current;
    if (prevUid && prevUid !== activeUid) {
      getCardRef?.(prevUid)(null);
    }
    lastBoundUidRef.current = activeUid;
    getCardRef?.(activeUid)(el);
  }, [activeUid, getCardRef]);

  // Extract active wallpaper palette for ambient aurora harmony
  const { swatches, glowHex } = React.useMemo(
    () =>
      activeItem
        ? extractCardPalette(
            activeItem.report?.dominantHex,
            activeItem.candidate.colors
          )
        : { swatches: [], glowHex: null },
    [activeItem]
  );

  const onActiveAccentRef = React.useRef(onActiveAccent);
  onActiveAccentRef.current = onActiveAccent;

  React.useEffect(() => {
    onActiveAccentRef.current?.(glowHex);
  }, [glowHex, activeUid]);

  React.useEffect(() => {
    return () => {
      onActiveAccentRef.current?.(null);
    };
  }, []);

  // Dual-layer A/B ping-pong spatial ambient glow for silky 700ms crossfades
  const activeAmbientSrc = activeItem
    ? getHeroSources(activeItem, aspectRatio).thumbSrc
    : "";

  const [ambientSlots, setAmbientSlots] = React.useState<{
    slots: [string | null, string | null];
    activeSlot: 0 | 1;
  }>(() => ({
    slots: [activeAmbientSrc || null, null],
    activeSlot: 0,
  }));

  React.useEffect(() => {
    if (!activeAmbientSrc) return;
    setAmbientSlots((prev) => {
      if (prev.slots[prev.activeSlot] === activeAmbientSrc) return prev;
      const nextSlot: 0 | 1 = prev.activeSlot === 0 ? 1 : 0;
      return {
        slots: [
          nextSlot === 0 ? activeAmbientSrc : prev.slots[0],
          nextSlot === 1 ? activeAmbientSrc : prev.slots[1],
        ],
        activeSlot: nextSlot,
      };
    });
  }, [activeAmbientSrc]);

  // Crisp .wr-pop burst only when the currently displayed slide is saved
  const isPinned = activeItem ? pinnedUids.has(activeItem.candidate.uid) : false;
  const isDownloading = activeItem
    ? downloadingUid === activeItem.candidate.uid
    : false;
  const prevPinRef = React.useRef({ uid: activeUid, pinned: isPinned });
  const [savePop, setSavePop] = React.useState(false);

  React.useEffect(() => {
    if (
      prevPinRef.current.uid === activeUid &&
      !prevPinRef.current.pinned &&
      isPinned
    ) {
      setSavePop(true);
      const timer = window.setTimeout(() => setSavePop(false), 420);
      prevPinRef.current = { uid: activeUid, pinned: isPinned };
      return () => window.clearTimeout(timer);
    }
    prevPinRef.current = { uid: activeUid, pinned: isPinned };
  }, [activeUid, isPinned]);

  if (!activeItem) return null;

  const canNavigate = items.length > 1;
  const goPrev = () => {
    if (!canNavigate) return;
    const prevIdx = (activeIdx - 1 + items.length) % items.length;
    setSelectedUid(items[prevIdx].candidate.uid);
  };
  const goNext = () => {
    if (!canNavigate) return;
    const nextIdx = (activeIdx + 1) % items.length;
    setSelectedUid(items[nextIdx].candidate.uid);
  };

  // Gentle cinema tilt (<= 1.15deg) + pointer specular sheen (zero React re-renders)
  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse" && !isFinePointer()) return;
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const nx = Math.max(-1, Math.min(1, (x / Math.max(1, rect.width)) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, (y / Math.max(1, rect.height)) * 2 - 1));
    el.style.setProperty("--mx", `${x.toFixed(1)}px`);
    el.style.setProperty("--my", `${y.toFixed(1)}px`);
    el.style.setProperty("--rx", `${(-ny * 1.1).toFixed(2)}deg`);
    el.style.setProperty("--ry", `${(nx * 1.1).toFixed(2)}deg`);
  };

  const handlePointerLeave = () => {
    const el = stageRef.current;
    if (!el) return;
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
  };

  // Horizontal touch swipe on mobile so slides change cleanly without overlaid arrow chrome
  const handleTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (!canNavigate || e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
    didSwipeRef.current = false;
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || !canNavigate || e.changedTouches.length === 0) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      didSwipeRef.current = true;
      if (dx < 0) goNext();
      else goPrev();
      window.setTimeout(() => {
        didSwipeRef.current = false;
      }, 300);
    }
  };

  const { candidate, report } = activeItem;
  const imgW = report?.width ?? candidate.width ?? 0;
  const imgH = report?.height ?? candidate.height ?? 0;
  const resTier = classifyResolutionTier(imgW, imgH);
  const dimsText = formatDimensions(imgW, imgH, candidate.resolutionHint);
  const providerName =
    PROVIDER_DISPLAY_NAMES[candidate.provider] || candidate.provider;
  const rawCamera = report?.forensics?.camera || candidate.provenance?.camera;
  const cameraText = rawCamera ? formatCameraLabel(rawCamera) : "";
  const paletteDots = swatches.slice(0, 3);
  const heroTitle = formatHeroDisplayTitle(candidate);

  return (
    <section
      aria-label="Featured Cinema Spotlight"
      className="relative mb-5 w-full min-w-0 sm:mb-7"
    >
      {/* YouTube-Style Spatial Ambient Bleed Behind the Hero (dual-layer 700ms crossfade) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-10 -top-16 -bottom-12 z-0 overflow-visible opacity-[0.58]"
        style={{
          maskImage:
            "radial-gradient(ellipse 84% 78% at 50% 48%, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.58) 54%, rgba(0,0,0,0) 86%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 84% 78% at 50% 48%, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.58) 54%, rgba(0,0,0,0) 86%)",
        }}
      >
        {ambientSlots.slots.map((src, slotIdx) =>
          src ? (
            <div
              key={slotIdx}
              className={`pointer-events-none absolute inset-0 transition-opacity duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                ambientSlots.activeSlot === slotIdx ? "opacity-100" : "opacity-0"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt=""
                decoding="async"
                aria-hidden="true"
                className="wr-hero-ambient-img h-full w-full select-none object-cover"
              />
            </div>
          ) : null
        )}
      </div>

      {/* Main Floating Cinema Stage */}
      <article
        ref={setStageRef}
        data-uid={candidate.uid}
        tabIndex={0}
        role="button"
        aria-label={`Inspect featured wallpaper: ${candidate.title}`}
        style={
          {
            "--rx": "0deg",
            "--ry": "0deg",
            "--card-glow": glowHex ?? "var(--accent-brass)",
          } as React.CSSProperties
        }
        onClick={() => {
          if (didSwipeRef.current) return;
          onOpen(activeItem);
        }}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(activeItem);
          } else if (e.key === "ArrowLeft" && canNavigate) {
            e.preventDefault();
            goPrev();
          } else if (e.key === "ArrowRight" && canNavigate) {
            e.preventDefault();
            goNext();
          }
        }}
        className="wr-card-tilt group relative z-10 aspect-[16/10] w-full min-w-0 cursor-pointer select-none overflow-hidden rounded-[18px] bg-[var(--card-bg)] shadow-[0_30px_84px_-20px_rgba(0,0,0,0.62),0_12px_32px_-12px_rgba(0,0,0,0.38)] ring-1 ring-inset ring-[var(--border-visible)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80 sm:aspect-[21/9] sm:rounded-[22px] lg:max-h-[500px]"
      >
        {/* Crossfading Cinema Wallpaper Layers (instant thumb base + progressive razor-sharp 2K/4K overlay) */}
        {items.map((slideItem, idx) => {
          const isSlideActive = idx === activeIdx;
          const uid = slideItem.candidate.uid;
          const { hiResSrc, fallbackFullSrc, thumbSrc } = getHeroSources(
            slideItem,
            aspectRatio
          );
          const stage = hiResStage[uid] ?? 0;
          const activeSharpSrc =
            stage === 0 ? hiResSrc : stage === 1 ? fallbackFullSrc : null;
          const showSharp =
            Boolean(activeSharpSrc) && activeSharpSrc !== thumbSrc && stage < 2;
          const isSharpReady = Boolean(hiResLoaded[uid]);

          return (
            <div
              key={uid}
              aria-hidden={!isSlideActive}
              className={`absolute inset-0 transition-[opacity,transform] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                isSlideActive
                  ? "z-[2] scale-100 opacity-100"
                  : "pointer-events-none z-[1] scale-[1.025] opacity-0"
              }`}
            >
              {/* Instant lightweight base layer so there is never an empty flash */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={thumbSrc}
                alt={isSlideActive ? slideItem.candidate.title : ""}
                loading={idx === 0 ? "eager" : "lazy"}
                decoding="async"
                className="h-full w-full select-none object-cover object-center transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.02]"
              />

              {/* Progressive razor-sharp 2K/4K CDN layer (0 proxy bytes, preloaded across all 4 slides) */}
              {showSharp && activeSharpSrc && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  ref={(el) => {
                    if (el && el.complete && el.naturalWidth > 0 && !hiResLoaded[uid]) {
                      setHiResLoaded((prev) =>
                        prev[uid] ? prev : { ...prev, [uid]: true }
                      );
                    }
                  }}
                  src={activeSharpSrc}
                  alt=""
                  aria-hidden="true"
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  fetchPriority={isSlideActive ? "high" : "low"}
                  onLoad={(e) => {
                    if (e.currentTarget.naturalWidth > 0) {
                      setHiResLoaded((prev) =>
                        prev[uid] ? prev : { ...prev, [uid]: true }
                      );
                    }
                  }}
                  onError={() => {
                    setHiResStage((prev) => {
                      const curr = prev[uid] ?? 0;
                      const next =
                        curr === 0 && fallbackFullSrc && fallbackFullSrc !== hiResSrc
                          ? 1
                          : 2;
                      return { ...prev, [uid]: next };
                    });
                  }}
                  className={`absolute inset-0 h-full w-full select-none object-cover object-center transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.02] ${
                    isSharpReady ? "opacity-100" : "opacity-0"
                  }`}
                />
              )}
            </div>
          );
        })}

        {/* Pointer-Tracking Specular Glass Sheen */}
        <div
          aria-hidden="true"
          className="wr-card-sheen pointer-events-none absolute inset-0 z-[5] opacity-0 transition-opacity duration-300 sm:group-hover:opacity-100"
        />

        {/* Delicate Inner Glass Specular Edge */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[6] rounded-[18px] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ring-1 ring-inset ring-white/12 sm:rounded-[22px]"
        />

        {/* Whisper-Clean Bottom Legibility Scrim (leaves upper artwork pure) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[7] h-[56%] bg-gradient-to-t from-[#08080C]/85 via-[#08080C]/32 to-transparent sm:h-[46%] sm:from-[#08080C]/82 sm:via-[#08080C]/26"
        />

        {/* Prev / Next Navigation Chevrons (Desktop sm+ only; mobile uses touch swipe + dots) */}
        {canNavigate && (
          <>
            <button
              type="button"
              aria-label="Previous featured wallpaper"
              onClick={(e) => {
                e.stopPropagation();
                goPrev();
              }}
              className="wr-press-sm absolute top-1/2 left-4 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-[#0B0B10]/52 text-[#F4F1EC] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.42)] ring-1 ring-white/18 backdrop-blur-md transition-[opacity,transform,background-color,box-shadow] duration-200 hover:bg-[#0B0B10]/78 hover:ring-white/32 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] sm:flex sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
            >
              <ChevronLeft className="h-[18px] w-[18px]" />
            </button>

            <button
              type="button"
              aria-label="Next featured wallpaper"
              onClick={(e) => {
                e.stopPropagation();
                goNext();
              }}
              className="wr-press-sm absolute top-1/2 right-4 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-[#0B0B10]/52 text-[#F4F1EC] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.42)] ring-1 ring-white/18 backdrop-blur-md transition-[opacity,transform,background-color,box-shadow] duration-200 hover:bg-[#0B0B10]/78 hover:ring-white/32 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] sm:flex sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
            >
              <ChevronRight className="h-[18px] w-[18px]" />
            </button>
          </>
        )}

        {/* Minimalist Floating Frosted HUD (stacked cleanly on mobile so title never collides with controls) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col items-start gap-2.5 px-3.5 pt-10 pb-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4 sm:px-6 sm:pb-5">
          {/* Top/Bottom-Left: Delicate Single-Line Serif Title + Crisp Frosted Metadata Pill */}
          <div className="w-full min-w-0 space-y-1.5 sm:w-auto sm:flex-1 sm:space-y-2">
            {heroTitle && (
              <h2 className="truncate font-serif text-[17px] leading-tight font-normal tracking-[-0.01em] text-[#F7F4EE] drop-shadow-[0_2px_12px_rgba(0,0,0,0.68)] sm:text-[22px] lg:text-[26px]">
                {heroTitle}
              </h2>
            )}

            <div className="wr-glass-pill inline-flex max-w-full items-center gap-1.5 rounded-full border-white/16 bg-[#0B0B10]/58 px-2.5 py-1 text-[11px] leading-none text-[#F4F1EC]/92 shadow-[0_8px_24px_rgba(0,0,0,0.38),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-md sm:gap-2 sm:px-3 sm:py-1.5 sm:text-[11.5px]">
              {resTier && (
                <span className="font-mono-tabular shrink-0 font-semibold tracking-[0.02em] text-[#E6C792]">
                  {resTier}
                </span>
              )}
              {dimsText && (
                <span className="font-mono-tabular hidden shrink-0 text-[#D8D3CA] sm:inline">
                  {dimsText}
                </span>
              )}
              {(resTier || dimsText) && (
                <span aria-hidden="true" className="shrink-0 text-white/32">
                  ·
                </span>
              )}
              <span className="truncate font-medium text-[#F7F4EE]">
                {providerName}
              </span>
              {cameraText && (
                <>
                  <span
                    aria-hidden="true"
                    className="hidden shrink-0 text-white/32 md:inline"
                  >
                    ·
                  </span>
                  <span className="hidden truncate text-[#D8D3CA] md:inline">
                    {cameraText}
                  </span>
                </>
              )}
              {paletteDots.length > 0 && (
                <>
                  <span
                    aria-hidden="true"
                    className="hidden h-3 w-px shrink-0 bg-white/16 lg:inline-block"
                  />
                  <span
                    aria-hidden="true"
                    className="hidden shrink-0 items-center gap-[4px] lg:inline-flex"
                  >
                    {paletteDots.map((hex) => (
                      <span
                        key={hex}
                        className="h-2 w-2 rounded-full ring-1 ring-white/30"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Bottom-Right: Interactive 4-Thumbnail Glass Filmstrip (sm+) / Dots (<sm) + Save & Download */}
          <div
            className={`pointer-events-auto flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end sm:gap-2.5 ${
              canNavigate ? "justify-between" : "justify-end"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {canNavigate && (
              <>
                {/* Mobile crisp dot indicators (<sm) */}
                <div
                  role="tablist"
                  aria-label="Featured slides"
                  className="flex items-center gap-1 rounded-full bg-[#0B0B10]/56 px-2.5 py-1 ring-1 ring-white/14 backdrop-blur-md sm:hidden"
                >
                  {items.map((slideItem, idx) => {
                    const active = idx === activeIdx;
                    return (
                      <button
                        key={slideItem.candidate.uid}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={`Show featured wallpaper ${idx + 1}`}
                        onClick={() => setSelectedUid(slideItem.candidate.uid)}
                        className="flex h-6 items-center justify-center px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]"
                      >
                        <span
                          className={`block h-1.5 rounded-full transition-all duration-300 ${
                            active
                              ? "w-4 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]"
                              : "w-1.5 bg-white/40 hover:bg-white/70"
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Desktop 4-thumbnail interactive glass filmstrip (sm+) */}
                <div
                  role="tablist"
                  aria-label="Featured wallpapers"
                  className="hidden items-center gap-1.5 rounded-[12px] bg-[#0B0B10]/54 p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.14)] ring-1 ring-white/16 backdrop-blur-md sm:flex"
                >
                  {items.map((slideItem, idx) => {
                    const active = idx === activeIdx;
                    const { thumbSrc } = getHeroSources(slideItem, aspectRatio);
                    return (
                      <button
                        key={slideItem.candidate.uid}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={`Show featured wallpaper ${idx + 1}: ${slideItem.candidate.title}`}
                        onClick={() => setSelectedUid(slideItem.candidate.uid)}
                        className={`wr-press-sm relative h-[30px] w-[48px] shrink-0 overflow-hidden rounded-[7px] transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] ${
                          active
                            ? "scale-[1.04] opacity-100 ring-[1.5px] ring-white shadow-[0_0_14px_rgba(255,255,255,0.34)]"
                            : "opacity-65 ring-1 ring-white/18 hover:opacity-100 hover:ring-white/45"
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={thumbSrc}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full select-none object-cover"
                        />
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* Sleek Circular Frosted Save & Download Buttons (comfortable 36px touch targets on mobile) */}
            <div className="flex items-center gap-2 sm:gap-1.5">
              <button
                type="button"
                aria-label={isPinned ? "Remove from Saved" : "Save wallpaper"}
                aria-pressed={isPinned}
                title={isPinned ? "Remove from Saved" : "Save"}
                onClick={() => onSave(activeItem)}
                className={`wr-press-sm flex h-9 w-9 items-center justify-center rounded-full shadow-[0_10px_28px_rgba(0,0,0,0.42)] ring-1 backdrop-blur-md transition-[transform,background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] sm:h-10 sm:w-10 ${
                  savePop ? "wr-pop" : ""
                } ${
                  isPinned
                    ? "bg-[#0B0B10]/80 text-[#E6C792] ring-[#D4B281]/65 hover:bg-[#0B0B10]/92"
                    : "bg-[#0B0B10]/56 text-[#F4F1EC] ring-white/18 hover:bg-[#0B0B10]/78 hover:ring-white/35"
                }`}
              >
                <Bookmark
                  className="h-4 w-4"
                  fill={isPinned ? "currentColor" : "none"}
                />
              </button>

              <button
                type="button"
                disabled={isDownloading}
                aria-label="Download full resolution"
                title="Download"
                onClick={() => onDownload(activeItem)}
                className="wr-press-sm wr-cta-shine flex h-9 w-9 items-center justify-center rounded-full bg-[#F4F1EC]/92 text-[#0D0D10] shadow-[0_10px_28px_rgba(0,0,0,0.42)] ring-1 ring-white/40 backdrop-blur-md transition-[transform,background-color,opacity] duration-150 hover:bg-white disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] sm:h-10 sm:w-10"
              >
                {isDownloading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </article>
    </section>
  );
});
