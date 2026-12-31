"use client";

import React from "react";
import { Bookmark, Compass, Download, Loader2, X } from "lucide-react";
import type { CuratedCardItem } from "@/components/WallpaperLightbox";
import { classifyResolutionTier } from "@/lib/resolution";
import { getHighResShowcaseUrl, normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type { AspectRatioId, ProviderId } from "@/lib/types";

export interface WallpaperCardProps {
  item: CuratedCardItem;
  aspectRatio: AspectRatioId;
  isPinned: boolean;
  isDownloading: boolean;
  eager?: boolean;
  featured?: boolean;
  index?: number;
  cardRef?: (el: HTMLElement | null) => void;
  onHoverAccent?: (hex: string | null) => void;
  onOpen: (item: CuratedCardItem) => void;
  onSave: (item: CuratedCardItem) => void;
  onDownload: (item: CuratedCardItem) => void;
  onSimilar: (item: CuratedCardItem) => void;
  onHide: (item: CuratedCardItem) => void;
}

export const PROVIDER_DISPLAY_NAMES: Record<ProviderId, string> = {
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

const CAMERA_BRAND_MAP: Record<string, string> = {
  olympus: "Olympus",
  nikon: "Nikon",
  sony: "Sony",
  canon: "Canon",
  fujifilm: "Fuji",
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
  phase: "Phase One",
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

export function aspectCardClass(aspect: AspectRatioId): string {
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

export function formatCameraLabel(raw: string): string {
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

export function formatDimensions(
  width?: number,
  height?: number,
  fallbackHint?: string
): string {
  if (width && height && width > 0 && height > 0) {
    return `${width} × ${height}`;
  }
  if (fallbackHint) {
    const m = /(\d{3,5})\s*[x×]\s*(\d{3,5})/i.exec(fallbackHint);
    if (m) return `${m[1]} × ${m[2]}`;
    return fallbackHint;
  }
  return "";
}

function normalizeHex(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  let cleaned = raw.trim();
  if (cleaned.startsWith("#")) cleaned = cleaned.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    cleaned =
      cleaned[0] +
      cleaned[0] +
      cleaned[1] +
      cleaned[1] +
      cleaned[2] +
      cleaned[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return `#${cleaned.toLowerCase()}`;
}

export function extractCardPalette(
  reportHexes?: string[],
  candidateHexes?: string[]
): { swatches: string[]; glowHex: string | null } {
  const swatches: string[] = [];
  const seen = new Set<string>();

  const pushFrom = (list?: string[]) => {
    if (!list) return;
    for (const raw of list) {
      if (swatches.length >= 4) break;
      const hex = normalizeHex(raw);
      if (hex && !seen.has(hex)) {
        seen.add(hex);
        swatches.push(hex);
      }
    }
  };

  pushFrom(reportHexes);
  pushFrom(candidateHexes);

  let bestHex: string | null = null;
  let bestScore = -1;

  for (const hex of swatches) {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const l = (max + min) / 2;

    // Skip near-black swatches so ambient hover glows remain luminous
    if (max < 0.14 || l < 0.08) continue;

    const sat = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
    const midWeight = Math.max(0.15, 1 - Math.abs(l - 0.52) * 1.15);
    const score =
      delta * 1.5 + sat * 0.65 * midWeight + (l > 0.16 && l < 0.86 ? 0.12 : 0);

    if (score > bestScore) {
      bestScore = score;
      bestHex = hex;
    }
  }

  return { swatches, glowHex: bestHex };
}

export function isFinePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export const WallpaperCard = React.memo(function WallpaperCard({
  item,
  aspectRatio,
  isPinned,
  isDownloading,
  eager = false,
  featured = false,
  index,
  cardRef,
  onHoverAccent,
  onOpen,
  onSave,
  onDownload,
  onSimilar,
  onHide,
}: WallpaperCardProps) {
  const { candidate, report } = item;
  const imgW = report?.width ?? candidate.width ?? 0;
  const imgH = report?.height ?? candidate.height ?? 0;
  const safeThumbUrl = normalizeDisplayThumbUrl(candidate.thumbUrl, {
    provider: candidate.provider,
    width: imgW,
    height: imgH,
    aspectRatio,
  });
  const primarySrc = item.previewUrl || safeThumbUrl || item.objectUrl || candidate.url;
  const fallbackSrc = safeThumbUrl || candidate.url;
  const [previewFailed, setPreviewFailed] = React.useState(false);
  const imgSrc = previewFailed && item.previewUrl ? fallbackSrc : primarySrc;
  const [imgLoaded, setImgLoaded] = React.useState(false);
  const featuredHiResSrc = featured
    ? item.objectUrl ||
      getHighResShowcaseUrl({
        provider: candidate.provider,
        url: candidate.url,
        thumbUrl: safeThumbUrl,
        width: imgW,
      })
    : null;
  const [featuredHiResLoaded, setFeaturedHiResLoaded] = React.useState(false);
  const [featuredHiResFailed, setFeaturedHiResFailed] = React.useState(false);
  const imgRef = React.useRef<HTMLImageElement | null>(null);
  const tiltRef = React.useRef<HTMLDivElement | null>(null);
  const isHoveredRef = React.useRef(false);
  const onHoverAccentRef = React.useRef(onHoverAccent);
  onHoverAccentRef.current = onHoverAccent;

  // Trigger crisp .wr-pop burst whenever isPinned flips false -> true
  const prevPinnedRef = React.useRef(isPinned);
  const [savePop, setSavePop] = React.useState(false);

  React.useEffect(() => {
    if (isPinned && !prevPinnedRef.current) {
      setSavePop(true);
      const timer = window.setTimeout(() => setSavePop(false), 420);
      prevPinnedRef.current = isPinned;
      return () => window.clearTimeout(timer);
    }
    prevPinnedRef.current = isPinned;
  }, [isPinned]);

  React.useEffect(() => {
    setPreviewFailed(false);
    setFeaturedHiResLoaded(false);
    setFeaturedHiResFailed(false);
  }, [item.previewUrl, candidate.uid, featuredHiResSrc]);

  React.useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [imgSrc]);

  React.useEffect(() => {
    return () => {
      if (isHoveredRef.current) {
        isHoveredRef.current = false;
        onHoverAccentRef.current?.(null);
      }
    };
  }, []);

  const { swatches, glowHex } = React.useMemo(
    () => extractCardPalette(report?.dominantHex, candidate.colors),
    [report?.dominantHex, candidate.colors]
  );
  const paletteDots = swatches.slice(0, 3);

  // When a tall portrait wallpaper (e.g. 9:19.5 or 9:21) is trimmed vertically inside a 9:16 card,
  // anchor slightly toward the upper third (28%) so character heads, faces, and skies aren't clipped.
  const imgRatio = imgW > 0 && imgH > 0 ? imgW / imgH : 0;
  const objectPositionClass =
    aspectRatio === "9:19.5" && imgRatio > 0 && imgRatio < 0.55
      ? "object-[50%_28%]"
      : "object-center";

  const resTier = classifyResolutionTier(imgW, imgH);
  const providerName =
    PROVIDER_DISPLAY_NAMES[candidate.provider] || candidate.provider;

  const radiusClass = featured ? "rounded-[14px]" : "rounded-[12px]";

  const enterStyle = React.useMemo(() => {
    const delayMs = Math.min(Math.max(0, index ?? 0), 10) * 35;
    return {
      "--enter-delay": `${delayMs}ms`,
    } as React.CSSProperties;
  }, [index]);

  const tiltStyle = React.useMemo(() => {
    return {
      "--card-glow": glowHex ?? "var(--gemini-b)",
      "--rx": "0deg",
      "--ry": "0deg",
    } as React.CSSProperties;
  }, [glowHex]);

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse" && !isFinePointer()) return;
    const el = tiltRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const nx = Math.max(-1, Math.min(1, (x / Math.max(1, rect.width)) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, (y / Math.max(1, rect.height)) * 2 - 1));
    el.style.setProperty("--mx", `${x.toFixed(1)}px`);
    el.style.setProperty("--my", `${y.toFixed(1)}px`);
    el.style.setProperty("--rx", `${(-ny * 2.1).toFixed(2)}deg`);
    el.style.setProperty("--ry", `${(nx * 2.1).toFixed(2)}deg`);
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse" && !isFinePointer()) return;
    isHoveredRef.current = true;
    onHoverAccent?.(glowHex);
  };

  const handlePointerLeave = () => {
    const el = tiltRef.current;
    if (el) {
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
    }
    if (!isHoveredRef.current) return;
    isHoveredRef.current = false;
    onHoverAccent?.(null);
  };

  return (
    <article
      ref={cardRef}
      data-uid={candidate.uid}
      tabIndex={0}
      role="button"
      aria-label={`Inspect ${candidate.title}`}
      style={enterStyle}
      onClick={() => onOpen(item)}
      onPointerMove={handlePointerMove}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(item);
        }
      }}
      className={`wr-card-enter motion-reduce:animate-none group relative min-w-0 w-full cursor-pointer ${radiusClass} ${
        featured ? "sm:col-span-2 lg:col-span-2 lg:row-span-2" : ""
      } sm:hover:z-10 active:scale-[0.985] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80`}
    >
      <div
        ref={tiltRef}
        style={tiltStyle}
        className={`wr-card-tilt relative h-full w-full overflow-hidden ${radiusClass} bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] sm:group-hover:ring-[var(--card-hover-ring)] sm:group-hover:shadow-[0_24px_60px_-14px_rgba(0,0,0,0.54),0_0_40px_-6px_var(--card-glow)]`}
      >
        <div
          className={`relative w-full overflow-hidden bg-[var(--card-bg)] ${
            featured
              ? `h-full ${aspectCardClass(aspectRatio)} lg:aspect-auto lg:h-full`
              : aspectCardClass(aspectRatio)
          }`}
        >
          {featured && (
            <div
              aria-hidden="true"
              className={`hidden w-full lg:block ${aspectCardClass(aspectRatio)}`}
            />
          )}

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={imgSrc}
            alt={candidate.title}
            loading={eager ? "eager" : "lazy"}
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            onError={() => {
              if (!previewFailed && item.previewUrl && fallbackSrc && fallbackSrc !== imgSrc) {
                setPreviewFailed(true);
              } else {
                setImgLoaded(true);
              }
            }}
            className={`absolute inset-0 h-full w-full select-none object-cover ${objectPositionClass} transition-[transform,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.04] motion-reduce:sm:group-hover:scale-100 ${
              imgLoaded ? "opacity-100" : "opacity-0"
            }`}
          />

          {/* Progressive crisp 2K/4K upgrade for large 2x2 Bento featured cards (0 proxy bytes) */}
          {featured &&
            featuredHiResSrc &&
            featuredHiResSrc !== imgSrc &&
            !featuredHiResFailed && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                ref={(el) => {
                  if (el && el.complete && el.naturalWidth > 0 && !featuredHiResLoaded) {
                    setFeaturedHiResLoaded(true);
                  }
                }}
                src={featuredHiResSrc}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                onLoad={(e) => {
                  if (e.currentTarget.naturalWidth > 0) {
                    setFeaturedHiResLoaded(true);
                  }
                }}
                onError={() => setFeaturedHiResFailed(true)}
                className={`absolute inset-0 h-full w-full select-none object-cover ${objectPositionClass} transition-[transform,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.04] motion-reduce:sm:group-hover:scale-100 ${
                  featuredHiResLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            )}

          {/* Cursor-tracking specular glass sheen (zero React re-renders) */}
          <div
            aria-hidden="true"
            className="wr-card-sheen pointer-events-none absolute inset-0 z-[5] opacity-0 transition-opacity duration-300 sm:group-hover:opacity-100"
          />

          {/* Crisp specular top-edge highlight + hairline inner print edge */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-[6] ${radiusClass} ring-1 ring-inset ring-[var(--card-ring)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]`}
          />

          {/* Luminous artwork-colored hover rim */}
          <div
            aria-hidden="true"
            style={{
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.28), inset 0 0 0 1px color-mix(in srgb, var(--card-glow) 46%, transparent)",
            }}
            className={`pointer-events-none absolute inset-0 z-[6] ${radiusClass} opacity-0 transition-opacity duration-300 sm:group-hover:opacity-100`}
          />

          {/* Top-left floating frosted micro-badge (resolution tier + provider, subtle hover reveal) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-2.5 z-10 hidden max-w-[calc(100%-20px)] -translate-y-1 items-center gap-1.5 rounded-full bg-black/52 px-2.5 py-1 text-[10.5px] leading-none text-[#F4F1EC] opacity-0 shadow-[0_8px_22px_rgba(0,0,0,0.38),inset_0_1px_0_rgba(255,255,255,0.14)] ring-1 ring-white/15 backdrop-blur-md transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:flex sm:group-hover:translate-y-0 sm:group-hover:opacity-100 sm:group-focus-within:translate-y-0 sm:group-focus-within:opacity-100"
          >
            {resTier && (
              <>
                <span className="font-mono-tabular shrink-0 font-semibold tracking-[0.02em] text-[#E6C792]">
                  {resTier}
                </span>
                <span className="shrink-0 text-white/35">·</span>
              </>
            )}
            <span className="truncate font-medium text-[#F4F1EC]/95">
              {providerName}
            </span>
          </div>

          {/* Mobile subtle saved indicator (< 640px) so touch users spot bookmarked art at a glance */}
          {isPinned && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-2.5 right-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-black/58 text-[#E8C998] shadow-[0_6px_18px_rgba(0,0,0,0.45)] ring-1 ring-[#D4B281]/40 backdrop-blur-md sm:hidden"
            >
              <Bookmark className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.75} />
            </div>
          )}

          {/* Floating Liquid-Glass Hover Action Dock (no muddy dark slab!) */}
          <div
            className="pointer-events-none absolute inset-x-2.5 bottom-2.5 z-10 hidden items-center justify-center sm:flex"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pointer-events-none flex max-w-full translate-y-2 items-center gap-1 rounded-full bg-black/52 px-2.5 py-1.5 opacity-0 shadow-[0_14px_34px_rgba(0,0,0,0.48),inset_0_1px_0_rgba(255,255,255,0.16)] ring-1 ring-white/15 backdrop-blur-md transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:pointer-events-auto sm:group-hover:translate-y-0 sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:translate-y-0 sm:group-focus-within:opacity-100">
              {paletteDots.length > 0 && (
                <>
                  <span
                    aria-hidden="true"
                    className={`shrink-0 items-center gap-[4px] pl-0.5 pr-1 ${
                      aspectRatio === "9:19.5" ? "hidden lg:inline-flex" : "inline-flex"
                    }`}
                  >
                    {paletteDots.map((hex) => (
                      <span
                        key={hex}
                        className="h-2.5 w-2.5 rounded-full ring-1 ring-white/30 shadow-[0_1px_2px_rgba(0,0,0,0.5)]"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`mx-0.5 h-3.5 w-px shrink-0 bg-white/15 ${
                      aspectRatio === "9:19.5" ? "hidden lg:block" : "block"
                    }`}
                  />
                </>
              )}

              <button
                type="button"
                aria-label={isPinned ? "Remove from Saved" : "Save wallpaper"}
                aria-pressed={isPinned}
                title={isPinned ? "Remove from Saved" : "Save"}
                onClick={() => onSave(item)}
                className={`wr-press-sm flex h-7 w-7 items-center justify-center rounded-full transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)] ${
                  savePop ? "wr-pop" : ""
                } ${
                  isPinned
                    ? "bg-[#D4B281]/22 text-[#E8C998] hover:bg-[#D4B281]/32"
                    : "text-[#F4F1EC]/88 hover:bg-white/14 hover:text-white"
                }`}
              >
                <Bookmark
                  className="h-3.5 w-3.5"
                  fill={isPinned ? "currentColor" : "none"}
                />
              </button>

              <button
                type="button"
                disabled={isDownloading}
                aria-label="Download full resolution"
                title="Download"
                onClick={() => onDownload(item)}
                className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[#F4F1EC]/88 transition-[transform,background-color,color] duration-150 hover:bg-white/14 hover:text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
              >
                {isDownloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                aria-label="More like this"
                title="Similar"
                onClick={() => onSimilar(item)}
                className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[#F4F1EC]/88 transition-[transform,background-color,color] duration-150 hover:bg-white/14 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
              >
                <Compass className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                aria-label="Not for me"
                title="Not for me"
                onClick={() => onHide(item)}
                className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[#C8C3BA] transition-[transform,background-color,color] duration-150 hover:bg-white/14 hover:text-[#F4F1EC] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
});
