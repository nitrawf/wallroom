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
  cardRef?: (el: HTMLElement | null) => void;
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

export const WallpaperCard = React.memo(function WallpaperCard({
  item,
  aspectRatio,
  isPinned,
  isDownloading,
  eager = false,
  cardRef,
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

  React.useEffect(() => {
    setPreviewFailed(false);
  }, [item.previewUrl, candidate.uid]);

  React.useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [imgSrc]);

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

  return (
    <article
      ref={cardRef}
      data-uid={candidate.uid}
      tabIndex={0}
      role="button"
      aria-label={`Inspect ${candidate.title}`}
      onClick={() => onOpen(item)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(item);
        }
      }}
      className="wr-gallery-fade-in motion-reduce:animate-none group relative min-w-0 w-full cursor-pointer overflow-hidden rounded-[4px] bg-[#181614] ring-1 ring-inset ring-white/[0.05] transition-[transform,box-shadow] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:hover:z-10 sm:hover:scale-[1.015] sm:hover:shadow-[0_18px_48px_rgba(0,0,0,0.55)] motion-reduce:sm:hover:scale-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878]/75"
    >
      <div
        className={`relative w-full overflow-hidden bg-[#181614] ${aspectCardClass(aspectRatio)}`}
      >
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
          className={`h-full w-full select-none object-cover ${objectPositionClass} transition-opacity duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            imgLoaded ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Hairline inner print edge — keeps pure-black OLED frames subtly separated from #11100F */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[4px] ring-1 ring-inset ring-white/[0.05]"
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
            className="flex h-[28px] w-[28px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[#A69F95] backdrop-blur-sm transition-colors hover:border-white/25 hover:bg-[#11100F]/90 hover:text-[#F3EFEA] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Soft bottom vignette (hover/focus only on desktop; mobile stays 100% pure artwork) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 hidden items-end justify-between gap-2.5 bg-gradient-to-t from-[#0D0C0B]/84 via-[#0D0C0B]/28 to-transparent px-3 pt-12 pb-2.5 opacity-0 transition-opacity duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:flex sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100">
          <div className="min-w-0 flex-1 space-y-0.5">
            <h3 className="truncate font-sans text-[13px] font-medium leading-tight text-[#F3EFEA]">
              {candidate.title}
            </h3>
            <p className="truncate text-[11px] leading-tight text-[#A69F95]">
              {dimsText ? <span className="font-mono-tabular">{dimsText}</span> : null}
              {dimsText && provenanceText ? " · " : null}
              {provenanceText ? <span>{provenanceText}</span> : null}
            </p>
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
              className={`flex h-[30px] w-[30px] items-center justify-center rounded-full border backdrop-blur-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878] ${
                isPinned
                  ? "border-[#C8A878]/50 bg-[#11100F]/88 text-[#C8A878] hover:border-[#C8A878]/75"
                  : "border-white/10 bg-[#11100F]/75 text-[#F3EFEA]/85 hover:border-white/25 hover:bg-[#11100F]/92 hover:text-[#F3EFEA]"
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
              className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[#F3EFEA]/85 backdrop-blur-sm transition-colors hover:border-white/25 hover:bg-[#11100F]/92 hover:text-[#F3EFEA] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878]"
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
              className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[#F3EFEA]/85 backdrop-blur-sm transition-colors hover:border-white/25 hover:bg-[#11100F]/92 hover:text-[#F3EFEA] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878]"
            >
              <Compass className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
});
