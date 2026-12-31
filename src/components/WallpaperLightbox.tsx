"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crop,
  Download,
  ExternalLink,
  Flag,
  Heart,
  Link2,
  Loader2,
  Monitor,
  ShieldAlert,
  Sliders,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  DesktopMockupOverlay,
  MOCKUP_OS_OPTIONS,
  type MockupOsId,
} from "@/components/DesktopMockupOverlay";
import { isDirectCorsUrl } from "@/lib/directCors";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type {
  AspectRatioId,
  DiscoveryCandidate,
  ExplicitFeedbackReason,
  LearningRankingAdjustment,
  MediaProfile,
  MlClassificationResult,
  ProviderId,
  QualityReport,
} from "@/lib/types";

export interface CuratedCardItem {
  candidate: DiscoveryCandidate;
  status: "pending" | "verifying" | "verified" | "caution" | "rejected" | "error";
  report?: QualityReport;
  mlAi?: MlClassificationResult;
  learningAdj?: LearningRankingAdjustment;
  objectUrl?: string;
  previewUrl?: string;
  rejectReason?: string;
  userRestored?: boolean;
  curatedByMetadata?: boolean;
  isExploration?: boolean;
}

export interface WallpaperLightboxProps {
  item: CuratedCardItem;
  isPinned: boolean;
  downloading: boolean;
  mlScanning?: boolean;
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
  onScanWithMl?: (item: CuratedCardItem) => void;
  onMoreLikeThis: (item: CuratedCardItem) => void;
  onClickTag: (tag: string) => void;
  onClickColor: (hex: string) => void;
  onOpenInDarkroom: (item: CuratedCardItem) => void;
  onShareCopied?: () => void;
}

const HIDE_REASONS: Array<{ id: ExplicitFeedbackReason; label: string }> = [
  { id: "not_my_taste", label: "Not my taste (just hide)" },
  { id: "off_topic", label: "Wrong mood" },
  { id: "ai_slop", label: "AI-generated" },
  { id: "blurry_upscaled", label: "Soft or upscaled" },
  { id: "compression_artifacts", label: "Artifacts" },
];

const FLAG_REASONS: Array<{ id: ExplicitFeedbackReason; label: string }> = [
  { id: "ai_slop", label: "AI-generated" },
  { id: "blurry_upscaled", label: "Soft or upscaled" },
  { id: "compression_artifacts", label: "Artifacts" },
  { id: "off_topic", label: "Wrong mood" },
];

const PROFILE_LABELS: Record<MediaProfile, string> = {
  photo: "Photography",
  anime: "Anime",
  art: "Fine Art",
  digital: "Digital & 3D",
};

const PROVIDER_LABELS: Record<ProviderId, string> = {
  wallhaven: "Wallhaven",
  wikimedia: "Wikimedia",
  nasa: "NASA",
  unsplash: "Unsplash",
  pexels: "Pexels",
  konachan: "Konachan",
  cleveland: "Cleveland Museum",
  esa: "ESA / ESO",
  blenderartists: "Blender Artists",
  pixabay: "Pixabay",
  flickr: "Flickr",
};

const UNSPLASH_HOME_URL =
  "https://unsplash.com/?utm_source=wallroom&utm_medium=referral";
const PEXELS_HOME_URL = "https://www.pexels.com";
const CMA_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";
const LIGHTBOX_AMBIENT_STORAGE_KEY = "wallroom:lightbox_ambient_v1";

function readAmbientPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(LIGHTBOX_AMBIENT_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

function writeAmbientPreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LIGHTBOX_AMBIENT_STORAGE_KEY,
      enabled ? "true" : "false"
    );
  } catch {
    // Ignore quota / private browsing errors
  }
}

interface AmbientLayerState {
  uid: string;
  src: string;
  key: number;
  loaded: boolean;
  failed: boolean;
}

function ensureUnsplashUtm(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === "unsplash.com" ||
      parsed.hostname.endsWith(".unsplash.com")
    ) {
      if (!parsed.searchParams.has("utm_source")) {
        parsed.searchParams.set("utm_source", "wallroom");
      }
      if (!parsed.searchParams.has("utm_medium")) {
        parsed.searchParams.set("utm_medium", "referral");
      }
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

function joinWithMidDot(parts: React.ReactNode[]): React.ReactNode {
  return parts.map((part, idx) => (
    <React.Fragment key={idx}>
      {idx > 0 && (
        <span aria-hidden="true" className="text-[var(--ink-faint)]">
          {" · "}
        </span>
      )}
      {part}
    </React.Fragment>
  ));
}

function renderLightboxAttribution(candidate: DiscoveryCandidate): React.ReactNode {
  const linkClass =
    "text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-[3px] transition-colors hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-primary)]";

  switch (candidate.provider) {
    case "unsplash": {
      const authorHref = ensureUnsplashUtm(candidate.authorUrl);
      const authorName = candidate.attribution?.trim();
      return (
        <>
          {authorName ? (
            <>
              Photo by{" "}
              {authorHref ? (
                <a
                  href={authorHref}
                  target="_blank"
                  rel="noopener"
                  className={linkClass}
                >
                  {authorName}
                </a>
              ) : (
                <span className="text-[var(--ink-secondary)]">{authorName}</span>
              )}{" "}
              on{" "}
            </>
          ) : (
            "Photo on "
          )}
          <a
            href={UNSPLASH_HOME_URL}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Unsplash
          </a>
        </>
      );
    }

    case "pexels": {
      const authorName = candidate.attribution?.trim();
      return (
        <>
          {authorName ? (
            <>
              Photo by{" "}
              {candidate.authorUrl ? (
                <a
                  href={candidate.authorUrl}
                  target="_blank"
                  rel="noopener"
                  className={linkClass}
                >
                  {authorName}
                </a>
              ) : (
                <span className="text-[var(--ink-secondary)]">{authorName}</span>
              )}{" "}
              on{" "}
            </>
          ) : (
            "Photo on "
          )}
          <a
            href={PEXELS_HOME_URL}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Pexels
          </a>
        </>
      );
    }

    case "wikimedia": {
      const parts: React.ReactNode[] = [];
      const authorName = candidate.attribution?.trim();
      if (authorName) {
        parts.push(
          candidate.authorUrl ? (
            <a
              key="author"
              href={candidate.authorUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {authorName}
            </a>
          ) : (
            <span key="author" className="text-[var(--ink-secondary)]">
              {authorName}
            </span>
          )
        );
      }
      if (candidate.license || candidate.licenseUrl) {
        parts.push(
          candidate.licenseUrl ? (
            <a
              key="license"
              href={candidate.licenseUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {candidate.license || "License"}
            </a>
          ) : (
            <span key="license">{candidate.license}</span>
          )
        );
      }
      parts.push(
        candidate.sourceUrl ? (
          <a
            key="source"
            href={candidate.sourceUrl}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Wikimedia Commons
          </a>
        ) : (
          <span key="source">Wikimedia Commons</span>
        )
      );
      return joinWithMidDot(parts);
    }

    case "cleveland": {
      const parts: React.ReactNode[] = [];
      const artist = candidate.attribution?.trim();
      if (artist) {
        parts.push(
          candidate.authorUrl ? (
            <a
              key="artist"
              href={candidate.authorUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {artist}
            </a>
          ) : (
            <span key="artist" className="text-[var(--ink-secondary)]">
              {artist}
            </span>
          )
        );
      }
      parts.push(
        <a
          key="cc0"
          href={candidate.licenseUrl || CMA_CC0_URL}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          CC0 1.0
        </a>
      );
      parts.push(
        <a
          key="cma"
          href={candidate.sourceUrl || "https://www.clevelandart.org/open-access"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Cleveland Museum of Art
        </a>
      );
      return joinWithMidDot(parts);
    }

    case "nasa": {
      const nasaAuthor = candidate.attribution?.trim();
      const courtesyLabel = nasaAuthor
        ? /\bnasa\b/i.test(nasaAuthor)
          ? nasaAuthor
          : `${nasaAuthor} / NASA`
        : "NASA";
      return joinWithMidDot([
        <span key="courtesy">
          Image courtesy of{" "}
          <span className="text-[var(--ink-secondary)]">{courtesyLabel}</span>
        </span>,
        <a
          key="nasa-lib"
          href={candidate.sourceUrl || "https://images.nasa.gov"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          NASA Library
        </a>,
      ]);
    }

    case "esa": {
      const credit = candidate.attribution?.trim() || "ESA / ESO";
      return joinWithMidDot([
        <span key="credit">
          Credit{" "}
          <span className="text-[var(--ink-secondary)]">{credit}</span>
        </span>,
        <a
          key="ccby"
          href={candidate.licenseUrl || "https://creativecommons.org/licenses/by/4.0/"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          CC BY 4.0
        </a>,
        <a
          key="esa-src"
          href={candidate.sourceUrl || "https://esawebb.org"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Archive
        </a>,
      ]);
    }

    case "blenderartists": {
      const artist = candidate.attribution?.trim() || candidate.provenance?.uploader?.trim();
      const parts: React.ReactNode[] = [];
      if (artist) {
        parts.push(
          <span key="artist">
            3D render by{" "}
            {candidate.authorUrl ? (
              <a
                href={candidate.authorUrl}
                target="_blank"
                rel="noopener"
                className={linkClass}
              >
                {artist}
              </a>
            ) : (
              <span className="text-[var(--ink-secondary)]">{artist}</span>
            )}
          </span>
        );
      }
      parts.push(
        <a
          key="ba-src"
          href={candidate.sourceUrl || "https://blenderartists.org"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Blender Artists
        </a>
      );
      return joinWithMidDot(parts);
    }

    case "pixabay": {
      const author = candidate.attribution?.trim();
      return joinWithMidDot([
        <span key="pxb-author">
          {author ? (
            <>
              By <span className="text-[var(--ink-secondary)]">{author}</span> on{" "}
            </>
          ) : (
            "Image on "
          )}
          <a
            href={candidate.sourceUrl || "https://pixabay.com"}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Pixabay
          </a>
        </span>,
        <a
          key="pxb-lic"
          href={candidate.licenseUrl || "https://pixabay.com/service/license-summary/"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Pixabay License
        </a>,
      ]);
    }

    case "flickr": {
      const author = candidate.attribution?.trim();
      const parts: React.ReactNode[] = [];
      if (author) {
        parts.push(
          <span key="flk-author">
            Photo by{" "}
            {candidate.authorUrl ? (
              <a
                href={candidate.authorUrl}
                target="_blank"
                rel="noopener"
                className={linkClass}
              >
                {author}
              </a>
            ) : (
              <span className="text-[var(--ink-secondary)]">{author}</span>
            )}
          </span>
        );
      }
      if (candidate.license) {
        parts.push(
          candidate.licenseUrl ? (
            <a
              key="flk-lic"
              href={candidate.licenseUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {candidate.license}
            </a>
          ) : (
            <span key="flk-lic">{candidate.license}</span>
          )
        );
      }
      parts.push(
        <a
          key="flk-src"
          href={candidate.sourceUrl || "https://www.flickr.com"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Flickr
        </a>
      );
      return joinWithMidDot(parts);
    }

    case "konachan":
    case "wallhaven": {
      const uploader =
        candidate.provenance?.uploader?.trim() ||
        (candidate.provider === "wallhaven"
          ? candidate.attribution?.trim()
          : undefined);
      const hostName = candidate.provider === "konachan" ? "Konachan" : "Wallhaven";
      const parts: React.ReactNode[] = [];
      if (candidate.artistSourceUrl) {
        parts.push(
          <a
            key="artist-source"
            href={candidate.artistSourceUrl}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Artist source ↗
          </a>
        );
      }
      if (uploader) {
        parts.push(
          <span key="uploader">
            Uploaded by{" "}
            <span className="text-[var(--ink-secondary)]">{uploader}</span>
          </span>
        );
      }
      parts.push(
        candidate.sourceUrl ? (
          <a
            key="host"
            href={candidate.sourceUrl}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            {hostName}
          </a>
        ) : (
          <span key="host">{hostName}</span>
        )
      );
      return joinWithMidDot(parts);
    }
  }
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function normalizeCameraLabel(raw?: string): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;

  cleaned = cleaned
    .replace(/\bOLYMPUS IMAGING CORP\.?\s*/i, "Olympus ")
    .replace(/\bOM Digital Solutions\s*/i, "OM System ")
    .replace(/\bNIKON CORPORATION\s*/i, "Nikon ")
    .replace(/\bCanon Inc\.?\s*/i, "Canon ")
    .replace(/\bFUJIFILM\s*/i, "Fujifilm ")
    .replace(/\bSONY\s+/i, "Sony ")
    .replace(/\bLEICA CAMERA AG\s*/i, "Leica ")
    .replace(/\bRICOH IMAGING COMPANY,?\s*LTD\.?\s*/i, "Ricoh ")
    .replace(/\bHASSELBLAD\s*/i, "Hasselblad ")
    .replace(/\bPENTAX CORPORATION\s*/i, "Pentax ")
    .replace(/\bPANASONIC\s*/i, "Panasonic ")
    .replace(/\bILCE-7RM5\b/i, "A7R V")
    .replace(/\bILCE-7RM4\b/i, "A7R IV")
    .replace(/\bILCE-7RM3\b/i, "A7R III")
    .replace(/\bILCE-7M4\b/i, "A7 IV")
    .replace(/\bILCE-7M3\b/i, "A7 III")
    .replace(/\bILCE-1\b/i, "A1")
    .replace(/\bMark\s*/i, "Mk ")
    .replace(/\s+/g, " ")
    .trim();

  // Deduplicate repeated brand names like "Nikon NIKON D850"
  const parts = cleaned.split(" ");
  if (parts.length >= 2 && parts[0].toLowerCase() === parts[1].toLowerCase()) {
    cleaned = [parts[0], ...parts.slice(2)].join(" ");
  }

  if (cleaned.length > 26) {
    const words = cleaned.split(" ");
    let acc = "";
    for (const w of words) {
      if ((acc ? `${acc} ${w}` : w).length > 26) break;
      acc = acc ? `${acc} ${w}` : w;
    }
    cleaned = acc || cleaned.slice(0, 26).trim();
  }

  return cleaned || undefined;
}

function describeSharpness(report: QualityReport): { label: string; good: boolean } {
  if (report.upscaledBlockPeriod && report.upscaledBlockPeriod > 8) {
    return {
      label: `Upscaled grid (${report.upscaledBlockPeriod}×${report.upscaledBlockPeriod})`,
      good: false,
    };
  }
  if (report.mediaProfile === "art") {
    return report.sharpness >= 0.3
      ? { label: "Clean brushwork & canvas texture", good: true }
      : { label: "Soft or possibly upscaled scan", good: false };
  }
  if (report.mediaProfile === "anime") {
    if ((report.edgeRingingScore ?? 0) >= 42) {
      return { label: "Visible edge ringing", good: false };
    }
    return report.sharpness >= 0.45
      ? { label: "Crisp native linework", good: true }
      : { label: "Soft or possibly upscaled", good: false };
  }
  if (report.sharpness >= 0.82) return { label: "Razor sharp at 1:1", good: true };
  if (report.sharpness >= 0.62) return { label: "Crisp native detail", good: true };
  if (report.sharpness >= 0.54) return { label: "Acceptable native detail", good: true };
  return { label: "Soft or possibly upscaled", good: false };
}

function describeArtifacts(report: QualityReport): { label: string; good: boolean } {
  if ((report.bandingIndex ?? 0) >= 38) {
    return { label: `Gradient banding (${Math.round(report.bandingIndex ?? 0)}%)`, good: false };
  }
  if ((report.edgeRingingScore ?? 0) >= 42) {
    return { label: "Visible edge ringing", good: false };
  }
  const b = report.blockinessRatio;
  if (b === undefined) return { label: "Not yet inspected", good: true };
  if (b <= 1.12) return { label: "Clean — no visible compression", good: true };
  if (b <= 1.24) return { label: "Light compression", good: true };
  return { label: "Noticeable JPEG blockiness", good: false };
}

export function WallpaperLightbox({
  item,
  isPinned,
  downloading,
  mlScanning = false,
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
  onScanWithMl,
  onMoreLikeThis,
  onClickTag,
  onClickColor,
  onOpenInDarkroom,
  onShareCopied,
}: WallpaperLightboxProps) {
  const { candidate, report, status, learningAdj } = item;
  const width = report?.width || candidate.width;
  const height = report?.height || candidate.height;
  const initialWidth = width || 0;
  const initialHeight = height || 0;
  const [zoom100, setZoom100] = useState(false);
  const [ambientEnabled, setAmbientEnabled] = useState<boolean>(readAmbientPreference);
  const [mockupOn, setMockupOn] = useState(false);
  const [mockupOs, setMockupOs] = useState<MockupOsId>(
    initialHeight > initialWidth ? "phone" : "macos"
  );
  const [notForMeOpen, setNotForMeOpen] = useState(false);
  const [flagMenuOpen, setFlagMenuOpen] = useState(false);
  const [cropMenuOpen, setCropMenuOpen] = useState(false);
  const [archivalOpen, setArchivalOpen] = useState(false);
  const [showHotkeys, setShowHotkeys] = useState(false);
  const [markedGreat, setMarkedGreat] = useState(false);
  const [activePromptAnswered, setActivePromptAnswered] = useState(false);
  const [controlsIdle, setControlsIdle] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const handleCopyShareLink = useCallback(async () => {
    const url = typeof window !== "undefined" ? window.location.href : "";
    if (!url) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        copied = document.execCommand("copy");
        ta.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setLinkCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setLinkCopied(false);
        copyTimerRef.current = null;
      }, 1800);
      onShareCopied?.();
    }
  }, [onShareCopied]);

  useEffect(() => {
    setLinkCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [item.candidate.uid]);

  // Trigger a crisp `.wr-pop` burst only when isPinned transitions false -> true for the current wallpaper
  const prevPinRef = useRef<{ uid: string; pinned: boolean }>({
    uid: item.candidate.uid,
    pinned: isPinned,
  });
  const [savePopKey, setSavePopKey] = useState(0);

  useEffect(() => {
    const prev = prevPinRef.current;
    if (prev.uid !== item.candidate.uid) {
      setSavePopKey(0);
    } else if (!prev.pinned && isPinned) {
      setSavePopKey((k) => k + 1);
    }
    prevPinRef.current = { uid: item.candidate.uid, pinned: isPinned };
  }, [item.candidate.uid, isPinned]);

  // Full-resolution direct image loading state (so 1:1 zoom NEVER zooms a 300px thumb!)
  const [fullResSrc, setFullResSrc] = useState<string | null>(item.objectUrl || null);
  const [loadingFullRes, setLoadingFullRes] = useState(false);

  const safeThumbUrl = normalizeDisplayThumbUrl(candidate.thumbUrl, {
    provider: candidate.provider,
    width,
    height,
  });
  const displaySrc = fullResSrc || item.previewUrl || safeThumbUrl || candidate.url;
  const fastAmbientSrc =
    item.previewUrl ||
    safeThumbUrl ||
    normalizeDisplayThumbUrl(candidate.url, {
      provider: candidate.provider,
      width,
      height,
    }) ||
    candidate.url;

  // Dual-layer spatial ambient backdrop state for seamless 650ms Prev/Next crossfades
  const [ambientLayers, setAmbientLayers] = useState<{
    current: AmbientLayerState;
    previous: { uid: string; src: string; key: number } | null;
  }>(() => ({
    current: {
      uid: candidate.uid,
      src: fastAmbientSrc,
      key: 0,
      loaded: true,
      failed: false,
    },
    previous: null,
  }));

  const toggleAmbient = useCallback(() => {
    setAmbientEnabled((prev) => {
      const next = !prev;
      writeAmbientPreference(next);
      return next;
    });
  }, []);

  // Crossfade spatial ambient layer cleanly when stepping Prev/Next
  useEffect(() => {
    setAmbientLayers((prev) => {
      if (prev.current.uid === candidate.uid) {
        if (prev.current.failed && displaySrc && displaySrc !== prev.current.src) {
          return {
            ...prev,
            current: {
              ...prev.current,
              src: displaySrc,
              loaded: false,
              failed: false,
            },
          };
        }
        return prev;
      }
      const outgoing =
        prev.current.loaded && !prev.current.failed
          ? {
              uid: prev.current.uid,
              src: prev.current.src,
              key: prev.current.key,
            }
          : prev.previous;
      return {
        current: {
          uid: candidate.uid,
          src: fastAmbientSrc,
          key: prev.current.key + 1,
          loaded: false,
          failed: false,
        },
        previous: outgoing,
      };
    });
  }, [candidate.uid, fastAmbientSrc, displaySrc]);

  // Prune outgoing ambient layer once the 650ms crossfade finishes
  useEffect(() => {
    if (!ambientLayers.previous || !ambientLayers.current.loaded) return;
    const timer = window.setTimeout(() => {
      setAmbientLayers((prev) => (prev.previous ? { ...prev, previous: null } : prev));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [ambientLayers.previous, ambientLayers.current.loaded, ambientLayers.current.key]);

  const handleCurrentAmbientRef = useCallback((el: HTMLImageElement | null) => {
    if (!el) return;
    if (el.complete && el.naturalWidth > 0) {
      setAmbientLayers((prev) =>
        prev.current.loaded
          ? prev
          : { ...prev, current: { ...prev.current, loaded: true, failed: false } }
      );
    }
  }, []);

  const handleCurrentAmbientLoad = useCallback((layerKey: number) => {
    setAmbientLayers((prev) => {
      if (prev.current.key !== layerKey || prev.current.loaded) return prev;
      return {
        ...prev,
        current: { ...prev.current, loaded: true, failed: false },
      };
    });
  }, []);

  const handleCurrentAmbientError = useCallback(
    (layerKey: number) => {
      setAmbientLayers((prev) => {
        if (prev.current.key !== layerKey) return prev;
        if (displaySrc && prev.current.src !== displaySrc) {
          return {
            ...prev,
            current: {
              ...prev.current,
              src: displaySrc,
              loaded: false,
              failed: false,
            },
          };
        }
        return {
          ...prev,
          current: { ...prev.current, loaded: true, failed: true },
        };
      });
    },
    [displaySrc]
  );

  // Track 1:1 zoom dwell time for outcome-conditioned learning
  const zoomStartRef = useRef<number | null>(null);
  const zoomTotalMsRef = useRef<number>(0);

  // Idle timer for floating stage controls (fade after 2.5s of cursor stillness)
  const idleTimerRef = useRef<number | null>(null);

  // Touch swipe refs on mobile stage
  const touchSwipeRef = useRef<{ x: number; y: number } | null>(null);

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
  const cropMenuWrapRef = useRef<HTMLDivElement>(null);
  const hideMenuWrapRef = useRef<HTMLDivElement>(null);
  const hotkeysWrapRef = useRef<HTMLDivElement>(null);
  const stageViewportRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [naturalAspect, setNaturalAspect] = useState<number>(
    initialWidth > 0 && initialHeight > 0 ? initialWidth / initialHeight : 0
  );

  const getZoomDwellMs = useCallback(() => {
    let total = zoomTotalMsRef.current;
    if (zoomStartRef.current !== null) {
      total += Date.now() - zoomStartRef.current;
    }
    return total;
  }, []);

  const bumpStageActivity = useCallback(() => {
    setControlsIdle(false);
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
    }
    idleTimerRef.current = window.setTimeout(() => {
      setControlsIdle(true);
    }, 2500);
  }, []);

  // Initialize and clean up cursor stillness timer
  useEffect(() => {
    bumpStageActivity();
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
    };
  }, [bumpStageActivity, item.candidate.uid]);

  // Reset per-card UI state when stepping to a new wallpaper
  useEffect(() => {
    setZoom100(false);
    setNotForMeOpen(false);
    setFlagMenuOpen(false);
    setCropMenuOpen(false);
    setArchivalOpen(false);
    setMarkedGreat(false);
    setActivePromptAnswered(false);
    const w = item.report?.width || item.candidate.width || 0;
    const h = item.report?.height || item.candidate.height || 0;
    if (w > 0 && h > 0) {
      setNaturalAspect(w / h);
      setMockupOs((prev) => {
        if (h > w) return "phone";
        return prev === "phone" ? "macos" : prev;
      });
    } else {
      setNaturalAspect(0);
    }
    zoomStartRef.current = null;
    zoomTotalMsRef.current = 0;
    pendingCenterRatioRef.current = null;
  }, [item.candidate.uid, item.candidate.width, item.candidate.height, item.report?.width, item.report?.height]);

  // Measure available stage viewport so even thumbnail placeholders fill the projection stage
  // cleanly at full aspect-fitted size (never rendering as a tiny 432x243 postage stamp).
  useEffect(() => {
    const el = stageViewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [zoom100]);

  // Close open Lightbox dropdowns/popovers on outside pointerdown
  useEffect(() => {
    if (!cropMenuOpen && !notForMeOpen && !showHotkeys) return;
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target as Node;
      if (cropMenuOpen && !cropMenuWrapRef.current?.contains(node)) {
        setCropMenuOpen(false);
      }
      if (notForMeOpen && !hideMenuWrapRef.current?.contains(node)) {
        setNotForMeOpen(false);
      }
      if (showHotkeys && !hotkeysWrapRef.current?.contains(node)) {
        setShowHotkeys(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [cropMenuOpen, notForMeOpen, showHotkeys]);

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
  // Prefer direct-CORS fetch BEFORE /api/proxy for CORS-enabled hosts (honoring Unsplash hotlinking).
  useEffect(() => {
    if (item.objectUrl) {
      setFullResSrc(item.objectUrl);
      setLoadingFullRes(false);
      return;
    }
    let alive = true;
    let createdObjectUrl: string | null = null;
    const controller = new AbortController();
    const directUrl = item.candidate.url;
    setFullResSrc(null);
    setLoadingFullRes(true);

    const probeDirectOrProxy = () => {
      const probe = new Image();
      probe.onload = () => {
        if (!alive) return;
        setFullResSrc(directUrl);
        setLoadingFullRes(false);
      };
      probe.onerror = () => {
        if (!alive) return;
        const proxied = `/api/proxy?url=${encodeURIComponent(directUrl)}`;
        setFullResSrc(proxied);
        setLoadingFullRes(false);
      };
      probe.src = directUrl;
    };

    if (isDirectCorsUrl(directUrl)) {
      void fetch(directUrl, { mode: "cors", signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          if (!alive) return;
          createdObjectUrl = URL.createObjectURL(blob);
          setFullResSrc(createdObjectUrl);
          setLoadingFullRes(false);
        })
        .catch(() => {
          if (!alive || controller.signal.aborted) return;
          probeDirectOrProxy();
        });
    } else {
      probeDirectOrProxy();
    }

    return () => {
      alive = false;
      controller.abort();
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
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

  // Lightroom-style keyboard triage hotkeys (all preserved)
  useEffect(() => {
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
      if (e.key === "Escape") {
        if (showHotkeys) setShowHotkeys(false);
        else if (cropMenuOpen) setCropMenuOpen(false);
        else if (notForMeOpen) setNotForMeOpen(false);
        else if (flagMenuOpen) setFlagMenuOpen(false);
        else if (zoom100) setZoom100(false);
        else onClose();
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if ((e.key === "ArrowLeft" || e.key === "k" || e.key === "K") && hasPrev) {
        e.preventDefault();
        onPrev();
      } else if ((e.key === "ArrowRight" || e.key === "j" || e.key === "J") && hasNext) {
        e.preventDefault();
        onNext();
      } else if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        setMockupOn(false);
        setZoom100((v) => !v);
      } else if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        toggleAmbient();
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        setMockupOn((v) => !v);
        setZoom100(false);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        onTogglePin(item, getZoomDwellMs());
      } else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        onOpenInDarkroom(item);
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
      } else if (e.key === "?") {
        e.preventDefault();
        setShowHotkeys((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    cropMenuOpen,
    flagMenuOpen,
    getZoomDwellMs,
    hasNext,
    hasPrev,
    item,
    notForMeOpen,
    onBlockWithReason,
    onClose,
    onDownload,
    onGreatWallpaper,
    onMoreLikeThis,
    onNext,
    onOpenInDarkroom,
    onPrev,
    onTogglePin,
    showHotkeys,
    toggleAmbient,
    zoom100,
  ]);

  const fileSize = report?.fileSize || candidate.fileSize || candidate.provenance?.fileSizeBytes;
  const ambientVisible = ambientEnabled && !zoom100;
  const isShowingThumbPlaceholder = !fullResSrc && !item.previewUrl;
  const isAmbientCrossfading = Boolean(
    ambientLayers.previous && ambientLayers.current.loaded
  );
  const rawCamera = report?.forensics?.camera || candidate.provenance?.camera;
  const camera = normalizeCameraLabel(rawCamera);
  const isPreAi = Boolean(
    report?.forensics?.isPreAiExif || candidate.provenance?.isPreAiEra
  );
  const createdYear = candidate.provenance?.createdYear;
  const swatches = (report?.dominantHex?.length ? report.dominantHex : candidate.colors) ?? [];
  const profile = report?.mediaProfile ?? candidate.provenance?.detectedProfile;
  const providerLabel = PROVIDER_LABELS[candidate.provider] ?? candidate.provider;

  const is4kOrHigher = Boolean(
    (width && height && Math.max(width, height) >= 3200) ||
      /4k|5k|6k|8k|uhd/i.test(candidate.resolutionHint || "")
  );

  const archivalShortMeta =
    camera ||
    (isPreAi
      ? createdYear
        ? `${createdYear} archive`
        : "Pre-AI archive"
      : candidate.provenance?.isHumanJuried
        ? "Archival source"
        : profile
          ? PROFILE_LABELS[profile]
          : undefined);

  const controlsFadeClass =
    controlsIdle && !mockupOn
      ? "opacity-35 hover:opacity-100 focus-within:opacity-100"
      : "opacity-100";

  const knownAspect =
    width && height && width > 0 && height > 0 ? width / height : naturalAspect;
  let fittedBoxStyle: React.CSSProperties | undefined;
  if (knownAspect > 0 && stageSize.w > 40 && stageSize.h > 40) {
    let bw = stageSize.w;
    let bh = bw / knownAspect;
    if (bh > stageSize.h) {
      bh = stageSize.h;
      bw = bh * knownAspect;
    }
    fittedBoxStyle = {
      width: `${Math.max(1, Math.floor(bw))}px`,
      height: `${Math.max(1, Math.floor(bh))}px`,
    };
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={candidate.title}
      className={`wr-lightbox-enter fixed inset-0 z-50 flex flex-col overflow-hidden text-[var(--ink-primary)] focus:outline-none lg:flex-row ${
        zoom100 ? "bg-[#070709]" : "bg-[var(--bg-stage)]"
      }`}
      onClick={onClose}
    >
      {/* Full-Bleed YouTube-Style Spatial Ambient Canvas (spans BOTH artwork stage & frosted rail) */}
      <div
        aria-hidden="true"
        data-active={ambientVisible ? "true" : "false"}
        className="wr-lightbox-ambient-canvas pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        {swatches[0] && (
          <div
            className="pointer-events-none absolute inset-0 opacity-30 blur-[110px] transition-[background] duration-700"
            style={{
              background: swatches[1]
                ? `radial-gradient(circle at 38% 45%, ${swatches[0]} 0%, ${swatches[1]} 45%, transparent 78%)`
                : `radial-gradient(circle at 40% 50%, ${swatches[0]} 0%, transparent 72%)`,
            }}
          />
        )}

        {ambientLayers.previous && (
          <div
            key={`prev-${ambientLayers.previous.key}`}
            className={`wr-lightbox-ambient-layer ${
              isAmbientCrossfading ? "wr-ambient-outgoing" : "opacity-100"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ambientLayers.previous.src}
              alt=""
              aria-hidden="true"
              decoding="async"
              draggable={false}
              className="wr-lightbox-ambient-img"
            />
          </div>
        )}

        {!ambientLayers.current.failed && (
          <div
            key={`curr-${ambientLayers.current.key}`}
            className={`wr-lightbox-ambient-layer ${
              isAmbientCrossfading
                ? "wr-ambient-incoming"
                : ambientLayers.current.loaded
                  ? "opacity-100"
                  : "opacity-0"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={handleCurrentAmbientRef}
              src={ambientLayers.current.src}
              alt=""
              aria-hidden="true"
              decoding="async"
              draggable={false}
              onLoad={() => handleCurrentAmbientLoad(ambientLayers.current.key)}
              onError={() => handleCurrentAmbientError(ambientLayers.current.key)}
              className="wr-lightbox-ambient-img"
            />
          </div>
        )}

        <div className="wr-lightbox-ambient-vignette pointer-events-none absolute inset-0" />
      </div>

      {/* Left / Main Projection Stage */}
      <div
        className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent"
        onClick={(e) => e.stopPropagation()}
        onMouseMove={bumpStageActivity}
        onPointerDown={bumpStageActivity}
        onTouchStart={(e) => {
          bumpStageActivity();
          if (zoom100 || e.touches.length !== 1) return;
          touchSwipeRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
          };
        }}
        onTouchEnd={(e) => {
          const start = touchSwipeRef.current;
          touchSwipeRef.current = null;
          if (!start || zoom100 || e.changedTouches.length !== 1) return;
          const dx = e.changedTouches[0].clientX - start.x;
          const dy = e.changedTouches[0].clientY - start.y;
          if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.35) {
            if (dx < 0 && hasNext) onNext();
            else if (dx > 0 && hasPrev) onPrev();
          }
        }}
      >
        {/* Dedicated Non-Overlapping Top Stage Bar (Mobile Prev/Next + Ambient, OS Preview, 1:1, Share, Close) */}
        <div
          className={`z-20 flex w-full shrink-0 flex-nowrap items-center justify-between gap-1.5 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-1 transition-opacity duration-500 sm:justify-end sm:gap-2 sm:px-5 sm:pt-4 ${controlsFadeClass}`}
        >
          {/* Mobile-only compact Prev / Next buttons (keeps artwork 100% unobstructed on phones) */}
          <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
            {!zoom100 && (hasPrev || hasNext) && (
              <>
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={onPrev}
                  aria-label="Previous wallpaper"
                  className="wr-press flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md disabled:opacity-30"
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={onNext}
                  aria-label="Next wallpaper"
                  className="wr-press flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md disabled:opacity-30"
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </>
            )}
          </div>

          <div className="flex min-w-0 flex-nowrap items-center justify-end gap-1.5 sm:gap-2">
          {/* Ambient Mode Toggle */}
          <button
            type="button"
            aria-pressed={ambientEnabled}
            aria-label={ambientEnabled ? "Ambient mode on" : "Ambient mode off"}
            onClick={toggleAmbient}
            className={`wr-press flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border text-[11px] font-medium backdrop-blur-md sm:h-8 sm:w-auto sm:px-3 ${
              ambientEnabled && !zoom100
                ? "border-[#D4B281]/55 bg-[#161412]/88 text-[#F4F1EC] shadow-[0_0_16px_rgba(212,178,129,0.20)] hover:border-[#D4B281]/80 hover:bg-[#161412]/95"
                : ambientEnabled && zoom100
                  ? "border-white/15 bg-[#11100F]/80 text-[#F4F1EC]/60 hover:border-white/30 hover:text-[#F4F1EC]"
                  : "border-white/15 bg-[#11100F]/80 text-[#F4F1EC]/75 hover:border-white/30 hover:bg-[#11100F]/95 hover:text-[#F4F1EC]"
            }`}
            title={
              zoom100
                ? "Ambient glow paused in 1:1 mode (A)"
                : ambientEnabled
                  ? "Ambient Mode On (A)"
                  : "Ambient Mode Off (A)"
            }
          >
            <Sparkles
              className={`h-3.5 w-3.5 shrink-0 transition-colors ${
                ambientEnabled && !zoom100 ? "text-[#E8C996]" : "text-current opacity-80"
              }`}
              strokeWidth={1.7}
            />
            <span className="hidden sm:inline">Ambient</span>
          </button>

          {/* OS Preview Trigger */}
          <div className="flex min-w-0 max-w-full items-center overflow-x-auto scrollbar-none rounded-full border border-white/15 bg-[#11100F]/80 p-0.5 text-[#F4F1EC] backdrop-blur-md transition-colors hover:border-white/30">
            <button
              type="button"
              aria-pressed={mockupOn}
              onClick={() => {
                setMockupOn((v) => !v);
                setZoom100(false);
              }}
              className={`wr-press flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                mockupOn
                  ? "bg-[#F4F1EC] text-[#0D0D10]"
                  : "text-[#F4F1EC]/85 hover:text-[#F4F1EC]"
              }`}
              title="Preview behind desktop chrome (M)"
            >
              <Monitor className="h-3.5 w-3.5" strokeWidth={1.65} />
              <span className="hidden sm:inline">OS Preview</span>
            </button>
            {mockupOn && (
              <div className="flex shrink-0 items-center gap-0.5 pr-1 pl-1">
                {MOCKUP_OS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMockupOs(opt.id)}
                    className={`wr-press-sm shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      mockupOs === opt.id
                        ? "bg-white/20 text-[#F4F1EC]"
                        : "text-[#F4F1EC]/65 hover:text-[#F4F1EC]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 1:1 Loupe Trigger */}
          <button
            type="button"
            aria-pressed={zoom100}
            onClick={() => {
              setMockupOn(false);
              setZoom100((v) => !v);
            }}
            className={`wr-press font-mono-tabular flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium backdrop-blur-md sm:h-8 sm:px-3 ${
              zoom100
                ? "border-[#F4F1EC] bg-[#F4F1EC] text-[#0D0D10]"
                : "border-white/15 bg-[#11100F]/80 text-[#F4F1EC] hover:border-white/30 hover:bg-[#11100F]/95"
            }`}
            title="Inspect 1:1 native pixels (Z) — drag to pan"
          >
            {loadingFullRes ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : zoom100 ? (
              <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.65} />
            ) : (
              <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.65} />
            )}
            <span>{zoom100 ? "Fit" : "1:1"}</span>
          </button>

          {/* Copy Shareable Link Trigger */}
          <button
            type="button"
            onClick={() => void handleCopyShareLink()}
            aria-label={linkCopied ? "Link copied" : "Copy shareable link"}
            title={linkCopied ? "Link copied!" : "Copy shareable link"}
            className={`wr-press flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border text-[11px] font-medium backdrop-blur-md sm:h-8 sm:w-auto sm:px-2.5 ${
              linkCopied
                ? "border-[var(--ok)]/55 bg-[#11100F]/92 text-[var(--ok)]"
                : "border-white/15 bg-[#11100F]/80 text-[#F4F1EC]/85 hover:border-white/30 hover:bg-[#11100F]/95 hover:text-[#F4F1EC]"
            }`}
          >
            {linkCopied ? (
              <Check className="h-3.5 w-3.5 shrink-0 wr-pop" strokeWidth={2} />
            ) : (
              <Link2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
            )}
            <span className="hidden sm:inline">
              {linkCopied ? "Copied" : "Copy link"}
            </span>
          </button>

          {/* Close Trigger */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            title="Close (Esc)"
            className="wr-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md hover:border-white/30 hover:bg-[#11100F]/95 sm:h-8 sm:w-8"
          >
            <X className="h-4 w-4" strokeWidth={1.65} />
          </button>
          </div>
        </div>

        {/* Desktop Prev / Next Navigation (hidden on <640px where swipe & top-bar arrows keep artwork unobstructed) */}
        {hasPrev && !zoom100 && (
          <button
            type="button"
            onClick={onPrev}
            aria-label="Previous wallpaper"
            title="Previous (K)"
            className={`wr-press absolute top-1/2 left-4 z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md hover:border-white/30 hover:bg-[#11100F]/95 sm:flex ${controlsFadeClass}`}
          >
            <ChevronLeft className="h-5 w-5" strokeWidth={1.6} />
          </button>
        )}
        {hasNext && !zoom100 && (
          <button
            type="button"
            onClick={onNext}
            aria-label="Next wallpaper"
            title="Next (J)"
            className={`wr-press absolute top-1/2 right-4 z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#11100F]/80 text-[#F4F1EC] backdrop-blur-md hover:border-white/30 hover:bg-[#11100F]/95 sm:flex ${controlsFadeClass}`}
          >
            <ChevronRight className="h-5 w-5" strokeWidth={1.6} />
          </button>
        )}

        {/* Photograph Viewport — Zero Border, Aspect-Fitted to Stage */}
        {zoom100 ? (
          <div
            ref={zoomBoxRef}
            onPointerDown={(e) => {
              // On touchscreens let native smooth momentum scrolling handle panning cleanly.
              if (e.pointerType !== "mouse") return;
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
              if (e.pointerType !== "mouse") return;
              const st = dragPanRef.current;
              const box = zoomBoxRef.current;
              if (!st.active || !box) return;
              const dx = e.clientX - st.startX;
              const dy = e.clientY - st.startY;
              if (Math.abs(dx) > 4 || Math.abs(dy) > 4) st.moved = true;
              box.scrollLeft = st.scrollLeft - dx;
              box.scrollTop = st.scrollTop - dy;
            }}
            onPointerUp={(e) => {
              if (e.pointerType !== "mouse") return;
              const wasMoved = dragPanRef.current.moved;
              dragPanRef.current.active = false;
              if (!wasMoved) setZoom100(false);
            }}
            onPointerCancel={() => {
              dragPanRef.current.active = false;
            }}
            className="min-h-0 flex-1 w-full cursor-grab overflow-auto bg-[#070709] active:cursor-grabbing"
          >
            {loadingFullRes && !fullResSrc ? (
              <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-[#AEAAA2]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading native 1:1 pixels…</span>
              </div>
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={fullResSrc || displaySrc}
                alt={candidate.title}
                draggable={false}
                className="max-w-none select-none"
              />
            )}
          </div>
        ) : (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
            className="relative z-10 flex min-h-0 flex-1 items-center justify-center px-3 pt-2 pb-4 sm:px-6 sm:pt-3 sm:pb-6 lg:px-10 lg:pt-3 lg:pb-9"
          >
            <div
              ref={stageViewportRef}
              onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
              }}
              className="flex h-full w-full items-center justify-center"
            >
              <div
                key={candidate.uid}
                style={fittedBoxStyle}
                data-ambient={ambientVisible ? "true" : "false"}
                onClick={(e) => e.stopPropagation()}
                className="wr-lightbox-image-enter wr-lightbox-artwork-frame relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-[12px] ring-1 ring-white/15 sm:rounded-[14px]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={displaySrc}
                  alt={candidate.title}
                  onLoad={(e) => {
                    if (!width || !height) {
                      const im = e.currentTarget;
                      if (im.naturalWidth > 0 && im.naturalHeight > 0) {
                        setNaturalAspect(im.naturalWidth / im.naturalHeight);
                      }
                    }
                  }}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    pendingCenterRatioRef.current = {
                      rx: Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width)),
                      ry: Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height)),
                    };
                    setMockupOn(false);
                    setZoom100(true);
                  }}
                  className={
                    fittedBoxStyle
                      ? `h-full w-full cursor-zoom-in ${
                          isShowingThumbPlaceholder ? "object-cover" : "object-contain"
                        }`
                      : "max-h-[calc(50vh-72px)] max-w-full cursor-zoom-in object-contain lg:max-h-[calc(100vh-112px)]"
                  }
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10"
                />
                {mockupOn && <DesktopMockupOverlay os={mockupOs} />}
              </div>
            </div>
          </div>
        )}

        {/* Shortcuts Popover (?) */}
        {showHotkeys && (
          <div
            ref={hotkeysWrapRef}
            className="wr-popover-enter absolute right-4 bottom-4 z-30 w-64 rounded-[8px] border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] p-4 text-xs shadow-[var(--popover-shadow)] backdrop-blur-md"
          >
            <div className="mb-2.5 flex items-center justify-between font-medium text-[var(--ink-primary)]">
              <span>Keyboard Shortcuts</span>
              <button
                type="button"
                aria-label="Close shortcuts"
                onClick={() => setShowHotkeys(false)}
                className="wr-press-sm text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-y-2 text-[11px] text-[var(--ink-secondary)]">
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">J / K</kbd> Next / Prev
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">Z</kbd> 1:1 Loupe
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">M</kbd> OS Preview
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">A</kbd> Ambient
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">D</kbd> Download
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">S</kbd> Save
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">E</kbd> Darkroom
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">G</kbd> Love this
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">X</kbd> Hide + Next
              </span>
              <span>
                <kbd className="font-mono-tabular text-[var(--accent-brass)]">F</kbd> Similar
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Frosted Translucent Glass Inspector Rail (340px desktop / bottom sheet mobile) */}
      <aside
        data-ambient={ambientVisible ? "true" : "false"}
        className="wr-lightbox-rail relative z-20 flex max-h-[52dvh] w-full shrink-0 flex-col justify-between gap-6 overflow-y-auto rounded-t-[20px] border-t px-4 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-[var(--ink-primary)] sm:px-5 sm:pt-4 lg:max-h-none lg:w-[340px] lg:rounded-none lg:border-t-0 lg:border-l lg:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-4 sm:space-y-5">
          {/* Mobile bottom-sheet pull handle */}
          <div
            aria-hidden="true"
            className="mx-auto -mt-0.5 mb-1 h-1 w-9 rounded-full bg-[var(--border-visible)] lg:hidden"
          />
          {/* Title, Mono Specs & Quiet Artist/License Credit */}
          <div className="space-y-1.5">
            <h2 className="font-serif text-[22px] leading-[1.2] font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
              {candidate.title}
            </h2>

            <p className="font-mono-tabular text-[12px] text-[var(--ink-secondary)]">
              <span>{width && height ? `${width} × ${height}` : candidate.resolutionHint}</span>
              {fileSize ? (
                <span className="text-[var(--ink-muted)]"> · {formatBytes(fileSize)}</span>
              ) : null}
              <span className="text-[var(--ink-muted)]"> · {providerLabel}</span>
            </p>

            <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {renderLightboxAttribution(candidate)}
            </p>
          </div>

          {/* Primary Monochrome Split CTA + Quiet 3-Button Secondary Row */}
          <div className="space-y-2.5">
            {/* Monochrome Download + Crop Split Button */}
            <div ref={cropMenuWrapRef} className="relative flex items-stretch">
              <button
                type="button"
                disabled={downloading}
                onClick={() => onDownload(item, getZoomDwellMs())}
                className="wr-cta-shine wr-press flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-l-[8px] bg-[var(--cta-bg)] px-4 py-2.5 text-[13px] font-medium text-[var(--cta-ink)] hover:opacity-90 disabled:opacity-50 sm:min-h-0 sm:rounded-l-[5px]"
              >
                {downloading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" strokeWidth={1.75} />
                )}
                <span>{downloading ? "Downloading…" : "Download Original"}</span>
              </button>
              <button
                type="button"
                disabled={downloading}
                aria-expanded={cropMenuOpen}
                aria-label="Crop to screen ratio"
                onClick={() => {
                  setNotForMeOpen(false);
                  setCropMenuOpen((v) => !v);
                }}
                className="wr-press-sm flex min-h-[44px] items-center justify-center rounded-r-[8px] border-l border-[var(--cta-ink)]/20 bg-[var(--cta-bg)] px-3.5 text-[var(--cta-ink)] transition-opacity hover:opacity-90 disabled:opacity-50 sm:min-h-0 sm:rounded-r-[5px] sm:px-3"
                title="Download cropped to screen ratio"
              >
                <Crop className="h-4 w-4" strokeWidth={1.75} />
              </button>

              {cropMenuOpen && (
                <div className="wr-popover-enter wr-sheet-surface absolute top-full right-0 z-30 mt-1.5 w-52 rounded-[10px] p-1.5">
                  <div className="px-2.5 py-1 text-[10px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                    Crop to Screen
                  </div>
                  {(
                    [
                      { id: "16:9", label: "16:9 Desktop" },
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
                      className="wr-press-sm flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Balanced 2x2 Hairline Action Grid: Save, Darkroom, Similar, Hide */}
            <div ref={hideMenuWrapRef} className="relative grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onTogglePin(item, getZoomDwellMs())}
                className={`wr-press flex min-h-[42px] items-center justify-center gap-1.5 rounded-[8px] border px-2.5 py-2 text-[12.5px] font-medium sm:min-h-0 sm:rounded-[5px] sm:text-[12px] ${
                  isPinned
                    ? "border-[var(--accent-brass)]/45 bg-[var(--accent-brass-dim)] text-[var(--accent-brass)]"
                    : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] text-[var(--ink-secondary)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)]"
                }`}
                title="Save (S)"
              >
                {isPinned ? (
                  <BookmarkCheck
                    key={savePopKey}
                    className={`h-3.5 w-3.5 shrink-0 ${savePopKey > 0 ? "wr-pop" : ""}`}
                    strokeWidth={1.7}
                  />
                ) : (
                  <Bookmark className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                )}
                <span>{isPinned ? "Saved" : "Save"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onOpenInDarkroom(item);
                }}
                className="wr-press flex min-h-[42px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] px-2.5 py-2 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)] sm:min-h-0 sm:rounded-[5px] sm:text-[12px]"
                title="Edit in Darkroom (E)"
              >
                <Sliders className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                <span>Darkroom</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onMoreLikeThis(item);
                }}
                className="wr-press flex min-h-[42px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] px-2.5 py-2 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)] sm:min-h-0 sm:rounded-[5px] sm:text-[12px]"
                title="Find visually similar wallpapers (F)"
              >
                <Compass className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                <span>Similar</span>
              </button>

              <button
                type="button"
                aria-expanded={notForMeOpen}
                onClick={() => {
                  setCropMenuOpen(false);
                  setNotForMeOpen((v) => !v);
                }}
                className={`wr-press flex min-h-[42px] items-center justify-center gap-1.5 rounded-[8px] border px-2.5 py-2 text-[12.5px] font-medium sm:min-h-0 sm:rounded-[5px] sm:text-[12px] ${
                  notForMeOpen
                    ? "border-[var(--lightbox-rail-control-border-hover)] bg-[var(--lightbox-rail-control-hover)] text-[var(--ink-primary)]"
                    : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] text-[var(--ink-secondary)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)]"
                }`}
                title="Hide & tell us why (X to hide immediately)"
              >
                <Ban className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                <span>Hide</span>
              </button>

              {notForMeOpen && (
                <div className="wr-popover-enter wr-sheet-surface absolute top-full right-0 z-30 mt-1.5 w-52 rounded-[10px] p-1.5">
                  <div className="px-2.5 py-1 text-[10px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                    Hide &amp; Tell Us Why
                  </div>
                  {HIDE_REASONS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setNotForMeOpen(false);
                        onBlockWithReason(item, r.id, getZoomDwellMs(), true);
                      }}
                      className={`wr-press-sm flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] transition-colors ${
                        r.id === "not_my_taste"
                          ? "hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                          : "hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                      }`}
                    >
                      <span>{r.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Clickable Lateral Pivots: Color Swatch Dots & Unboxed Tag Links */}
          {(swatches.length > 0 || (candidate.provenance?.tags?.length ?? 0) > 0) && (
            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
              {swatches.length > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--ink-muted)]">Palette</span>
                  <div className="flex items-center gap-1">
                    {swatches.slice(0, 6).map((hex, i) => (
                      <button
                        key={`${hex}-${i}`}
                        type="button"
                        onClick={() => {
                          onClickColor(hex);
                        }}
                        aria-label={`Find wallpapers in ${hex}`}
                        title={`Find wallpapers in ${hex}`}
                        className="wr-press-sm group flex h-7 w-7 items-center justify-center rounded-full focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
                      >
                        <span
                          className="h-4 w-4 rounded-full ring-1 ring-inset ring-[var(--border-visible)] transition-transform duration-150 group-hover:scale-125"
                          style={{ backgroundColor: hex }}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(() => {
                const rawTags = candidate.provenance?.tags as unknown[] | undefined;
                if (!Array.isArray(rawTags) || rawTags.length === 0) return null;
                const cleanTags: string[] = [];
                const seen = new Set<string>();
                for (const entry of rawTags) {
                  let label = "";
                  if (typeof entry === "string") {
                    label = entry.trim();
                  } else if (entry && typeof entry === "object") {
                    const obj = entry as { name?: unknown; slug?: unknown };
                    label = String(obj.name ?? obj.slug ?? "").trim();
                  }
                  if (!label || /^\[object\s+[^\]]+\]$/i.test(label)) continue;
                  const key = label.toLowerCase();
                  if (seen.has(key)) continue;
                  seen.add(key);
                  cleanTags.push(label);
                  if (cleanTags.length >= 8) break;
                }
                if (cleanTags.length === 0) return null;
                return (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {cleanTags.map((tag, idx) => (
                      <button
                        key={`${tag}-${idx}`}
                        type="button"
                        onClick={() => {
                          onClickTag(tag);
                        }}
                        className="wr-press-sm rounded-full border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)]"
                        title={`Search wallpapers tagged "${tag}"`}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}

          {/* Active Learning Borderline Calibration Prompt (rare, calm styling) */}
          {learningAdj?.activePromptQuestion && !activePromptAnswered && (
            <div className="space-y-2.5 rounded-[6px] border border-[var(--accent-brass)]/30 bg-[var(--accent-brass-dim)] p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-[var(--accent-brass)]">
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Quick Taste Check</span>
              </div>
              <p className="text-[12px] leading-relaxed text-[var(--ink-primary)]">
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
                  className="wr-press flex-1 rounded-[4px] border border-[var(--ok)]/45 bg-[var(--ok-dim)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ok)] hover:bg-[var(--ok)]/20"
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
                  className="wr-press flex-1 rounded-[4px] border border-[var(--danger)]/45 bg-[var(--danger-dim)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger)]/20"
                >
                  {learningAdj.activePromptQuestion.negativeLabel}
                </button>
              </div>
            </div>
          )}

          {/* Collapsed 1-Line Archival Disclosure (replaces boxed Quality Audit 92/100) */}
          <div className="border-t border-[var(--border-subtle)] pt-3.5">
            <button
              type="button"
              aria-expanded={archivalOpen}
              onClick={() => setArchivalOpen((v) => !v)}
              className="group flex w-full items-center justify-between gap-2 py-0.5 text-left text-[12px] transition-colors"
            >
              <span className="flex min-w-0 items-center gap-2">
                {status === "verifying" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--ink-muted)]" />
                ) : status === "rejected" || report?.rejected ? (
                  <ShieldAlert
                    className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]"
                    strokeWidth={1.7}
                  />
                ) : status === "caution" ? (
                  <ShieldAlert
                    className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]"
                    strokeWidth={1.7}
                  />
                ) : status === "verified" || (Boolean(report) && !report?.rejected) ? (
                  <CheckCircle2
                    className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]"
                    strokeWidth={1.75}
                  />
                ) : (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-faint)]" />
                )}

                <span className="truncate text-[var(--ink-secondary)] transition-colors group-hover:text-[var(--ink-primary)]">
                  {status === "verifying"
                    ? "Verifying native detail…"
                    : status === "rejected" || report?.rejected
                      ? `Failed 1:1 check${report?.rejectReason ? ` · ${report.rejectReason}` : ""}`
                      : status === "caution"
                        ? `Review details${archivalShortMeta ? ` · ${archivalShortMeta}` : ""}`
                        : status === "verified" || (Boolean(report) && !report?.rejected)
                          ? camera
                            ? `Verified sharp · ${camera}`
                            : "Verified sharp · Details"
                          : item.curatedByMetadata
                            ? candidate.provider === "cleveland"
                              ? "Museum archive · Quality details"
                              : is4kOrHigher
                                ? "Curated 4K · Quality details"
                                : "Quality & details"
                            : "Quality & details"}
                </span>
              </span>

              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition-transform duration-200 ${
                  archivalOpen ? "rotate-90 text-[var(--ink-primary)]" : ""
                }`}
                strokeWidth={1.75}
              />
            </button>

            {archivalOpen && (
              <div className="mt-3.5 space-y-3.5 text-[12px]">
                {learningAdj?.entityCautionNote && (
                  <p className="rounded-[4px] border border-[var(--warn)]/30 bg-[var(--warn)]/8 px-2.5 py-1.5 text-[11px] text-[var(--warn)]">
                    {learningAdj.entityCautionNote}
                  </p>
                )}

                {learningAdj?.crowdSignal?.label && (
                  <p className="rounded-[4px] border border-[var(--warn)]/30 bg-[var(--warn)]/8 px-2.5 py-1.5 text-[11px] text-[var(--warn)]">
                    {learningAdj.crowdSignal.label}
                  </p>
                )}

                {report ? (
                  <dl className="space-y-2">
                    {(() => {
                      const s = describeSharpness(report);
                      return (
                        <div className="flex items-start justify-between gap-3">
                          <dt className="text-[var(--ink-muted)]">Sharpness</dt>
                          <dd
                            className={`text-right ${
                              s.good ? "text-[var(--ink-primary)]" : "text-[var(--danger)]"
                            }`}
                          >
                            {s.label}
                          </dd>
                        </div>
                      );
                    })()}

                    <div className="flex items-start justify-between gap-3">
                      <dt className="text-[var(--ink-muted)]">Provenance</dt>
                      <dd className="text-right text-[var(--ink-primary)]">
                        {report.forensics?.aiDetected
                          ? `Synthetic metadata (${report.forensics.aiReasons[0] || "detected"})`
                          : camera
                            ? camera
                            : isPreAi
                              ? `Pre-AI era${createdYear ? ` (${createdYear})` : ""}`
                              : candidate.provenance?.isHumanJuried
                                ? "Human-juried archive"
                                : "Clean headers & metadata"}
                      </dd>
                    </div>

                    {(() => {
                      const c = describeArtifacts(report);
                      return (
                        <div className="flex items-start justify-between gap-3">
                          <dt className="text-[var(--ink-muted)]">Cleanliness</dt>
                          <dd
                            className={`text-right ${
                              c.good ? "text-[var(--ink-primary)]" : "text-[var(--warn)]"
                            }`}
                          >
                            {c.label}
                          </dd>
                        </div>
                      );
                    })()}

                    {(() => {
                      const mlAiRes = report.mlAi ?? item.mlAi;
                      if (!mlAiRes) return null;
                      return (
                        <div className="flex items-start justify-between gap-3">
                          <dt className="text-[var(--ink-muted)]">AI Vision</dt>
                          <dd
                            className={`text-right ${
                              mlAiRes.aiProbability >= 0.86
                                ? "text-[var(--danger)]"
                                : mlAiRes.aiProbability >= 0.65
                                  ? "text-[var(--warn)]"
                                  : "text-[var(--ok)]"
                            }`}
                          >
                            {mlAiRes.aiProbability >= 0.65
                              ? `Likely synthetic (${Math.round(mlAiRes.aiProbability * 100)}%)`
                              : `Authentic (${Math.round(mlAiRes.realProbability * 100)}%)`}{" "}
                            · {mlAiRes.device.toUpperCase()}
                          </dd>
                        </div>
                      );
                    })()}
                  </dl>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[var(--ink-muted)]">
                      <span>
                        {status === "verifying"
                          ? "Inspecting native pixels & headers…"
                          : item.curatedByMetadata && candidate.provider === "cleveland"
                            ? "CC0 museum archive · run 1:1 pixel check on demand."
                            : item.curatedByMetadata
                              ? "Pre-screened for resolution, density & AI tags · run 1:1 pixel check on demand."
                              : "Native pixel inspection not yet run."}
                      </span>
                      {status !== "verifying" && (
                        <button
                          type="button"
                          onClick={() => onVerifyNow(item)}
                          className="shrink-0 text-[12px] text-[var(--accent-brass)] underline-offset-4 hover:underline"
                        >
                          Verify 1:1
                        </button>
                      )}
                    </div>
                    {item.mlAi && (
                      <div className="flex items-start justify-between gap-3 pt-1">
                        <span className="text-[var(--ink-muted)]">AI Vision</span>
                        <span
                          className={`text-right ${
                            item.mlAi.aiProbability >= 0.86
                              ? "text-[var(--danger)]"
                              : item.mlAi.aiProbability >= 0.65
                                ? "text-[var(--warn)]"
                                : "text-[var(--ok)]"
                          }`}
                        >
                          {item.mlAi.aiProbability >= 0.65
                            ? `Likely synthetic (${Math.round(item.mlAi.aiProbability * 100)}%)`
                            : `Authentic (${Math.round(item.mlAi.realProbability * 100)}%)`}{" "}
                          · {item.mlAi.device.toUpperCase()}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {onScanWithMl && !(report?.mlAi ?? item.mlAi) && (
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)]">
                    <span>
                      {mlScanning
                        ? "Running on-device AI Vision…"
                        : "Check stripped-JPEG AI artifacts locally"}
                    </span>
                    <button
                      type="button"
                      disabled={mlScanning}
                      onClick={() => onScanWithMl(item)}
                      className="shrink-0 text-[12px] text-[var(--accent-brass)] underline-offset-4 hover:underline disabled:opacity-50"
                    >
                      {mlScanning ? "Scanning…" : "AI Vision"}
                    </button>
                  </div>
                )}

                {candidate.provider === "nasa" && (
                  <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                    NASA imagery does not imply endorsement.
                  </p>
                )}

                {/* Love this + Flag Issue */}
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMarkedGreat(true);
                        onGreatWallpaper(item, getZoomDwellMs());
                      }}
                      className={`wr-press flex flex-1 items-center justify-center gap-1.5 rounded-[5px] border px-2.5 py-1.5 text-[11.5px] font-medium ${
                        markedGreat
                          ? "border-[var(--ok)]/45 bg-[var(--ok-dim)] text-[var(--ok)]"
                          : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] text-[var(--ink-secondary)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--ink-primary)]"
                      }`}
                      title="Show more like this in For You (G)"
                    >
                      <Heart
                        className={`h-3 w-3 ${markedGreat ? "fill-current wr-pop" : ""}`}
                        strokeWidth={1.7}
                      />
                      <span>{markedGreat ? "Loved" : "Love this"}</span>
                    </button>

                    <button
                      type="button"
                      aria-expanded={flagMenuOpen}
                      onClick={() => setFlagMenuOpen((v) => !v)}
                      className={`wr-press flex flex-1 items-center justify-center gap-1.5 rounded-[5px] border px-2.5 py-1.5 text-[11.5px] font-medium ${
                        flagMenuOpen
                          ? "border-[var(--danger)]/45 bg-[var(--danger-dim)] text-[var(--danger)]"
                          : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] text-[var(--ink-secondary)] hover:border-[var(--danger)]/40 hover:bg-[var(--lightbox-rail-control-hover)] hover:text-[var(--danger)]"
                      }`}
                    >
                      <Flag className="h-3 w-3" strokeWidth={1.7} />
                      <span>Flag issue</span>
                    </button>
                  </div>

                  {flagMenuOpen && (
                    <div className="wr-popover-enter grid grid-cols-2 gap-1 pt-0.5">
                      {FLAG_REASONS.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            setFlagMenuOpen(false);
                            onBlockWithReason(item, r.id, getZoomDwellMs(), true);
                          }}
                          className="wr-press-sm rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-left text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--danger)]/40 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Quiet Bottom Rail Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11.5px] text-[var(--ink-muted)]">
          {candidate.sourceUrl ? (
            <a
              href={
                candidate.provider === "unsplash"
                  ? ensureUnsplashUtm(candidate.sourceUrl)
                  : candidate.sourceUrl
              }
              target="_blank"
              rel="noopener"
              className="inline-flex items-center gap-1.5 transition-colors hover:text-[var(--ink-primary)]"
            >
              <ExternalLink className="h-3 w-3" strokeWidth={1.65} />
              <span>Original source</span>
            </a>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={() => setShowHotkeys((v) => !v)}
            className="wr-press-sm font-mono-tabular hidden items-center gap-1 transition-colors hover:text-[var(--ink-primary)] lg:inline-flex"
            title="Keyboard shortcuts (?)"
          >
            <span>?</span>
            <span className="font-sans">Shortcuts</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
