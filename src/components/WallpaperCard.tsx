"use client";

import React from "react";
import { Bookmark, Compass, Download, Loader2, X } from "lucide-react";
import type { CuratedCardItem } from "@/components/WallpaperLightbox";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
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

const PROVIDER_DISPLAY_NAMES: Record<ProviderId, string> = {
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

function formatDimensions(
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

function formatShortProvenance(item: CuratedCardItem): string {
  const { candidate, report } = item;
  const rawCamera = report?.forensics?.camera || candidate.provenance?.camera;
  const shortCam = rawCamera ? formatCameraLabel(rawCamera) : "";
  const author = candidate.attribution?.trim() || "";
  const providerName = PROVIDER_DISPLAY_NAMES[candidate.provider] || candidate.provider;

  if (candidate.provider === "wallhaven" || candidate.provider === "konachan") {
    const uploader = candidate.provenance?.uploader?.trim() || author;
    if (uploader) {
      return shortCam ? `Uploaded by ${uploader} · ${shortCam}` : `Uploaded by ${uploader}`;
    }
    return shortCam || providerName;
  }

  if (author) {
    return shortCam ? `${author} · ${shortCam}` : author;
  }
  return shortCam || providerName;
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

function extractCardPalette(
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

function isFinePointer(): boolean {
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
  const imgRef = React.useRef<HTMLImageElement | null>(null);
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
  }, [item.previewUrl, candidate.uid]);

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

  const dimsText = formatDimensions(
    report?.width ?? candidate.width,
    report?.height ?? candidate.height,
    candidate.resolutionHint
  );
  const provenanceText = formatShortProvenance(item);

  const radiusClass = featured ? "rounded-[10px]" : "rounded-[8px]";

  const cardStyle = React.useMemo(() => {
    const style: React.CSSProperties & { "--card-glow"?: string } = {
      "--card-glow": glowHex ?? "var(--gemini-b)",
    };
    if (typeof index === "number") {
      style.animationDelay = `${Math.min(Math.max(0, index), 12) * 28}ms`;
    }
    return style;
  }, [glowHex, index]);

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    if (!isFinePointer()) return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${(e.clientX - rect.left).toFixed(1)}px`);
    el.style.setProperty("--my", `${(e.clientY - rect.top).toFixed(1)}px`);
  };

  const handleMouseEnter = () => {
    if (!isFinePointer()) return;
    isHoveredRef.current = true;
    onHoverAccent?.(glowHex);
  };

  const handleMouseLeave = () => {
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
      style={cardStyle}
      onClick={() => onOpen(item)}
      onMouseMove={handleMouseMove}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(item);
        }
      }}
      className={`wr-gallery-fade-in motion-reduce:animate-none group relative min-w-0 w-full cursor-pointer overflow-hidden ${radiusClass} ${
        featured ? "sm:col-span-2 lg:col-span-2 lg:row-span-2" : ""
      } bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] transition-[transform,box-shadow] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:hover:z-10 sm:hover:ring-[var(--card-hover-ring)] sm:hover:shadow-[0_20px_54px_-12px_rgba(0,0,0,0.48),0_0_32px_-8px_var(--card-glow)] active:scale-[0.985] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80`}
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
          className={`absolute inset-0 h-full w-full select-none object-cover ${objectPositionClass} transition-[transform,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.045] motion-reduce:sm:group-hover:scale-100 ${
            imgLoaded ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Cursor-tracking specular glass sheen (zero React re-renders) */}
        <div
          aria-hidden="true"
          className="wr-card-sheen pointer-events-none absolute inset-0 z-[5] opacity-0 transition-opacity duration-300 sm:group-hover:opacity-100"
        />

        {/* Hairline inner print edge — keeps pure-black OLED frames subtly separated in Dark & Light modes */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-[6] ${radiusClass} ring-1 ring-inset ring-[var(--card-ring)]`}
        />

        {/* Subtle artwork-tinted hover rim */}
        <div
          aria-hidden="true"
          style={{
            boxShadow:
              "inset 0 0 0 1px color-mix(in srgb, var(--card-glow) 38%, transparent)",
          }}
          className={`pointer-events-none absolute inset-0 z-[6] ${radiusClass} opacity-0 transition-opacity duration-300 sm:group-hover:opacity-100`}
        />

        {/* Isolated top-right hide trigger (hover/focus only on desktop; mobile stays 100% unobstructed) */}
        <div
          className="pointer-events-none absolute top-2.5 right-2.5 z-10 hidden opacity-0 transition-opacity duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:flex sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="Not for me"
            title="Not for me"
            onClick={() => onHide(item)}
            className="wr-press-sm flex h-[28px] w-[28px] items-center justify-center rounded-full border border-white/14 bg-[#0E0E12]/72 text-[#C2BDB4] backdrop-blur-md transition-[transform,background-color,border-color,color] duration-150 hover:border-white/30 hover:bg-[#0E0E12]/90 hover:text-[#F4F1EC] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Soft bottom vignette (dark scrim over photo ensures readability in both Light & Dark modes) */}
        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 hidden items-end justify-between gap-2.5 bg-gradient-to-t from-[#0B0A0E]/88 via-[#0B0A0E]/34 to-transparent opacity-0 transition-opacity duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:flex sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 ${
            featured ? "px-4 pt-16 pb-3.5" : "px-3 pt-12 pb-2.5"
          }`}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <h3
              className={`truncate font-sans font-medium leading-tight text-[#F4F1EC] ${
                featured ? "text-[14.5px] lg:text-[15px]" : "text-[13px]"
              }`}
            >
              {candidate.title}
            </h3>
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="min-w-0 truncate text-[11px] leading-tight text-[#C2BDB4]">
                {dimsText ? <span className="font-mono-tabular">{dimsText}</span> : null}
                {dimsText && provenanceText ? " · " : null}
                {provenanceText ? <span>{provenanceText}</span> : null}
              </p>
              {paletteDots.length > 0 && (
                <span
                  aria-hidden="true"
                  className="inline-flex shrink-0 items-center gap-[3px]"
                >
                  {paletteDots.map((hex) => (
                    <span
                      key={hex}
                      className="h-2 w-2 rounded-full ring-1 ring-white/25 shadow-[0_1px_2px_rgba(0,0,0,0.45)]"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </span>
              )}
            </div>
          </div>

          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label={isPinned ? "Remove from Saved" : "Save wallpaper"}
              aria-pressed={isPinned}
              title={isPinned ? "Remove from Saved" : "Save"}
              onClick={() => onSave(item)}
              className={`wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border backdrop-blur-md transition-[transform,background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)] ${
                savePop ? "wr-pop" : ""
              } ${
                isPinned
                  ? "border-[#D4B281]/60 bg-[#0E0E12]/88 text-[#D4B281] hover:border-[#D4B281]/85"
                  : "border-white/14 bg-[#0E0E12]/72 text-[#F4F1EC]/88 hover:border-white/30 hover:bg-[#0E0E12]/92 hover:text-[#F4F1EC]"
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
              className="wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/14 bg-[#0E0E12]/72 text-[#F4F1EC]/88 backdrop-blur-md transition-[transform,background-color,border-color,color] duration-150 hover:border-white/30 hover:bg-[#0E0E12]/92 hover:text-[#F4F1EC] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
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
              className="wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/14 bg-[#0E0E12]/72 text-[#F4F1EC]/88 backdrop-blur-md transition-[transform,background-color,border-color,color] duration-150 hover:border-white/30 hover:bg-[#0E0E12]/92 hover:text-[#F4F1EC] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
            >
              <Compass className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
});
