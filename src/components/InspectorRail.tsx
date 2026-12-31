"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  Loader2,
  Moon,
  Palette,
  RotateCcw,
  Slash,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import {
  DEFAULT_STUDIO_ADJUSTMENTS,
  STUDIO_CROP_PRESETS,
  STUDIO_LOOKS,
  clampStudioAdjustments,
  isNeutralStudioAdjustments,
  type StudioAdjustments,
  type StudioCropPresetId,
  type StudioLookPreset,
} from "@/lib/darkroomStudio";
import { CURATED_THEMES, parseHexPaletteInput } from "@/lib/palettes";
import type {
  HarmonizeSettings,
  Polarity,
  StudioItem,
  ThemePaletteSpec,
} from "@/lib/types";

export interface InspectorRailProps {
  activeItem: StudioItem | null;
  activeImage: HTMLImageElement | null;
  theme: ThemePaletteSpec;
  harmonize: HarmonizeSettings;
  studio: StudioAdjustments;
  cropPreset: StudioCropPresetId;
  exportingFormat: "png" | "jpeg" | null;
  onStudioChange: (next: StudioAdjustments) => void;
  onCropPresetChange: (crop: StudioCropPresetId) => void;
  onResetAll: () => void;
  onSelectTheme: (theme: ThemePaletteSpec) => void;
  onSetPolarity: (polarity: Polarity) => void;
  onExtractScreenshot: (file: File) => void;
  onHarmonizeChange: (next: HarmonizeSettings) => void;
  onExportPng: () => void;
  onExportJpeg: () => void;
}

type StudioRailTab = "adjust" | "theme";

const UNSPLASH_HOME_URL =
  "https://unsplash.com/?utm_source=wallroom&utm_medium=referral";
const PEXELS_HOME_URL = "https://www.pexels.com";
const CMA_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";

function formatFileSize(bytes?: number): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatSignedInt(value: number): string {
  const rounded = Math.round(value * 100);
  if (rounded === 0) return "0";
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

function formatBlurPx(value: number): string {
  if (value <= 0.01) return "0px";
  return `${Number.isInteger(value) ? value : value.toFixed(1)}px`;
}

function matchesStudioLook(
  studio: StudioAdjustments,
  look: StudioLookPreset
): boolean {
  const target = clampStudioAdjustments(look.adjustments);
  const eps = 0.005;
  return (
    Math.abs(studio.exposure - target.exposure) < eps &&
    Math.abs(studio.contrast - target.contrast) < eps &&
    Math.abs(studio.saturation - target.saturation) < eps &&
    Math.abs(studio.dim - target.dim) < eps &&
    Math.abs(studio.vignette - target.vignette) < eps &&
    Math.abs(studio.blur - target.blur) < 0.05 &&
    Math.abs(studio.grain - target.grain) < eps &&
    studio.oledBlack === target.oledBlack
  );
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

function isShareAlikeLicense(item: StudioItem | null): boolean {
  if (!item) return false;
  if (item.license && /(?:by-sa|share\s*-?\s*alike)/i.test(item.license)) {
    return true;
  }
  if (item.licenseUrl && /by-sa/i.test(item.licenseUrl)) {
    return true;
  }
  return false;
}

function hasStudioAttribution(item: StudioItem | null): boolean {
  if (!item) return false;
  if (
    item.attribution ||
    item.license ||
    item.licenseUrl ||
    item.sourceUrl ||
    item.artistSourceUrl
  ) {
    return true;
  }
  return (
    item.provider === "unsplash" ||
    item.provider === "pexels" ||
    item.provider === "wikimedia" ||
    item.provider === "cleveland" ||
    item.provider === "esa" ||
    item.provider === "nasa" ||
    item.provider === "blenderartists" ||
    item.provider === "pixabay" ||
    item.provider === "flickr" ||
    item.provider === "konachan" ||
    item.provider === "wallhaven"
  );
}

function renderStudioAttribution(item: StudioItem): React.ReactNode {
  const linkClass =
    "text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-[2.5px] transition-colors hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-primary)]";
  const authorName = item.attribution?.trim();

  switch (item.provider) {
    case "unsplash": {
      const authorHref = ensureUnsplashUtm(item.authorUrl);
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
      return (
        <>
          {authorName ? (
            <>
              Photo by{" "}
              {item.authorUrl ? (
                <a
                  href={item.authorUrl}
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
      if (authorName) {
        parts.push(
          item.authorUrl ? (
            <a
              key="author"
              href={item.authorUrl}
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
      if (item.license || item.licenseUrl) {
        parts.push(
          item.licenseUrl ? (
            <a
              key="license"
              href={item.licenseUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {item.license || "License"}
            </a>
          ) : (
            <span key="license">{item.license}</span>
          )
        );
      }
      parts.push(
        item.sourceUrl ? (
          <a
            key="source"
            href={item.sourceUrl}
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
      if (authorName) {
        parts.push(
          item.authorUrl ? (
            <a
              key="artist"
              href={item.authorUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {authorName}
            </a>
          ) : (
            <span key="artist" className="text-[var(--ink-secondary)]">
              {authorName}
            </span>
          )
        );
      }
      parts.push(
        <a
          key="cc0"
          href={item.licenseUrl || CMA_CC0_URL}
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
          href={item.sourceUrl || "https://www.clevelandart.org/open-access"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Cleveland Museum of Art
        </a>
      );
      return joinWithMidDot(parts);
    }

    case "esa": {
      const credit = authorName || "ESA / ESO";
      return joinWithMidDot([
        <span key="credit">
          Credit <span className="text-[var(--ink-secondary)]">{credit}</span>
        </span>,
        <a
          key="ccby"
          href={item.licenseUrl || "https://creativecommons.org/licenses/by/4.0/"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          CC BY 4.0
        </a>,
        <a
          key="esa-src"
          href={item.sourceUrl || "https://esawebb.org"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Archive
        </a>,
      ]);
    }

    case "nasa": {
      const courtesyLabel = authorName
        ? /\bnasa\b/i.test(authorName)
          ? authorName
          : `${authorName} / NASA`
        : "NASA";
      return joinWithMidDot([
        <span key="courtesy">
          Courtesy of{" "}
          <span className="text-[var(--ink-secondary)]">{courtesyLabel}</span>
        </span>,
        <a
          key="nasa-lib"
          href={item.sourceUrl || "https://images.nasa.gov"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          NASA Library
        </a>,
      ]);
    }

    case "blenderartists": {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          <span key="artist">
            3D render by{" "}
            {item.authorUrl ? (
              <a
                href={item.authorUrl}
                target="_blank"
                rel="noopener"
                className={linkClass}
              >
                {authorName}
              </a>
            ) : (
              <span className="text-[var(--ink-secondary)]">{authorName}</span>
            )}
          </span>
        );
      }
      parts.push(
        <a
          key="ba-src"
          href={item.sourceUrl || "https://blenderartists.org"}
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
      return joinWithMidDot([
        <span key="pxb-author">
          {authorName ? (
            <>
              By <span className="text-[var(--ink-secondary)]">{authorName}</span>{" "}
              on{" "}
            </>
          ) : (
            "Image on "
          )}
          <a
            href={item.sourceUrl || "https://pixabay.com"}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Pixabay
          </a>
        </span>,
        <a
          key="pxb-lic"
          href={item.licenseUrl || "https://pixabay.com/service/license-summary/"}
          target="_blank"
          rel="noopener"
          className={linkClass}
        >
          Pixabay License
        </a>,
      ]);
    }

    case "flickr": {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          <span key="flk-author">
            Photo by{" "}
            {item.authorUrl ? (
              <a
                href={item.authorUrl}
                target="_blank"
                rel="noopener"
                className={linkClass}
              >
                {authorName}
              </a>
            ) : (
              <span className="text-[var(--ink-secondary)]">{authorName}</span>
            )}
          </span>
        );
      }
      if (item.license || item.licenseUrl) {
        parts.push(
          item.licenseUrl ? (
            <a
              key="flk-lic"
              href={item.licenseUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {item.license || "License"}
            </a>
          ) : (
            <span key="flk-lic">{item.license}</span>
          )
        );
      }
      parts.push(
        <a
          key="flk-src"
          href={item.sourceUrl || "https://www.flickr.com"}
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
      const hostName = item.provider === "konachan" ? "Konachan" : "Wallhaven";
      const parts: React.ReactNode[] = [];
      if (item.artistSourceUrl) {
        parts.push(
          <a
            key="artist-source"
            href={item.artistSourceUrl}
            target="_blank"
            rel="noopener"
            className={linkClass}
          >
            Artist source ↗
          </a>
        );
      }
      if (authorName) {
        parts.push(
          <span key="uploader">
            By <span className="text-[var(--ink-secondary)]">{authorName}</span>
          </span>
        );
      }
      parts.push(
        item.sourceUrl ? (
          <a
            key="host"
            href={item.sourceUrl}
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

    default: {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          item.authorUrl ? (
            <a
              key="author"
              href={item.authorUrl}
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
      if (item.license || item.licenseUrl) {
        parts.push(
          item.licenseUrl ? (
            <a
              key="license"
              href={item.licenseUrl}
              target="_blank"
              rel="noopener"
              className={linkClass}
            >
              {item.license || "License"}
            </a>
          ) : (
            <span key="license">{item.license}</span>
          )
        );
      }
      return joinWithMidDot(parts);
    }
  }
}

interface StudioSliderProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue?: number;
  displayValue: string;
  hint?: string;
  onChange: (next: number) => void;
}

function StudioSlider({
  id,
  label,
  value,
  min,
  max,
  step,
  defaultValue = 0,
  displayValue,
  hint,
  onChange,
}: StudioSliderProps) {
  const isModified = Math.abs(value - defaultValue) > 0.001;
  const reset = () => onChange(defaultValue);

  const span = max - min || 1;
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
  const zeroPct = Math.max(0, Math.min(100, ((defaultValue - min) / span) * 100));
  const fillLo = Math.min(zeroPct, pct);
  const fillHi = Math.max(zeroPct, pct);
  const sliderBg =
    fillHi - fillLo > 0.2
      ? `linear-gradient(to right, var(--studio-slider-track) 0%, var(--studio-slider-track) ${fillLo.toFixed(1)}%, var(--accent-brass) ${fillLo.toFixed(1)}%, var(--accent-brass) ${fillHi.toFixed(1)}%, var(--studio-slider-track) ${fillHi.toFixed(1)}%, var(--studio-slider-track) 100%)`
      : "var(--studio-slider-track)";

  return (
    <div className="space-y-1.5" title={hint}>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          onDoubleClick={reset}
          className="cursor-pointer select-none text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
          title="Double-click to reset"
        >
          {label}
        </label>
        <button
          type="button"
          onDoubleClick={reset}
          onClick={() => {
            if (isModified) reset();
          }}
          className={`font-mono-tabular rounded px-1 py-0.5 text-[11px] transition-colors ${
            isModified
              ? "bg-[var(--accent-brass-dim)] font-semibold text-[var(--accent-brass)]"
              : "text-[var(--ink-muted)]"
          }`}
          title={isModified ? "Click or double-click to reset" : "Double-click slider to reset"}
        >
          {displayValue}
        </button>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={reset}
        className="wr-studio-slider w-full"
        style={{ "--slider-bg": sliderBg } as React.CSSProperties}
        aria-label={label}
      />
    </div>
  );
}

interface ToggleSwitchProps {
  checked: boolean;
  onToggle: () => void;
  label: string;
  ariaLabel?: string;
}

function ToggleSwitch({
  checked,
  onToggle,
  label,
  ariaLabel,
}: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel || label}
      onClick={onToggle}
      className={`relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
        checked
          ? "border-[var(--ok)]/60 bg-[var(--ok)]"
          : "border-[var(--border-visible)] bg-[var(--bg-surface-hover)]"
      }`}
    >
      <span
        className={`pointer-events-none block h-[16px] w-[16px] rounded-full shadow-sm transition-transform duration-200 ${
          checked
            ? "translate-x-[18px] bg-white"
            : "translate-x-[2px] bg-[var(--ink-secondary)]"
        }`}
      />
    </button>
  );
}

export function InspectorRail({
  activeItem,
  activeImage,
  theme,
  harmonize,
  studio,
  cropPreset,
  exportingFormat,
  onStudioChange,
  onCropPresetChange,
  onResetAll,
  onSelectTheme,
  onSetPolarity,
  onExtractScreenshot,
  onHarmonizeChange,
  onExportPng,
  onExportJpeg,
}: InspectorRailProps) {
  const [activeTab, setActiveTab] = useState<StudioRailTab>("adjust");
  const [hexOpen, setHexOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [screenshotDragOver, setScreenshotDragOver] = useState(false);
  const screenshotInputRef = useRef<HTMLInputElement>(null);

  const isThemeMatchActive =
    harmonize.preset !== "off" && harmonize.strength > 0.001;
  const hasStudioEdits = !isNeutralStudioAdjustments(studio);
  const hasActiveChanges =
    hasStudioEdits || isThemeMatchActive || cropPreset !== "original";

  const activeLookId = useMemo(
    () => STUDIO_LOOKS.find((look) => matchesStudioLook(studio, look))?.id ?? null,
    [studio]
  );

  const imgWidth = activeImage?.naturalWidth || activeItem?.report?.width || 0;
  const imgHeight = activeImage?.naturalHeight || activeItem?.report?.height || 0;
  const formattedSize = formatFileSize(activeItem?.fileSize);

  const specsLabel = useMemo(() => {
    if (!activeItem) return "Load a wallpaper to unlock live GPU grading";
    const parts: string[] = [];
    if (imgWidth > 0 && imgHeight > 0) {
      parts.push(`${imgWidth} × ${imgHeight}`);
    }
    if (formattedSize) {
      parts.push(formattedSize);
    }
    return parts.join(" · ") || "Ready to export";
  }, [activeItem, formattedSize, imgHeight, imgWidth]);

  const parsedPastePreview = useMemo(
    () => (pasteText.trim() ? parseHexPaletteInput(pasteText) : []),
    [pasteText]
  );

  const protectHighlightsOn = harmonize.protectHighlights >= 0.5;
  const isExporting = exportingFormat !== null;

  const updateStudio = (patch: Partial<StudioAdjustments>) => {
    onStudioChange(clampStudioAdjustments({ ...studio, ...patch }));
  };

  const handleApplyLook = (look: StudioLookPreset) => {
    if (look.id === "original") {
      onStudioChange(DEFAULT_STUDIO_ADJUSTMENTS);
      return;
    }
    onStudioChange(clampStudioAdjustments(look.adjustments));
  };

  const handleDisableThemeMatch = () => {
    onHarmonizeChange({
      ...harmonize,
      preset: "off",
      strength: 0,
      oledBlack: false,
    });
  };

  const handleStrengthChange = (nextStrength: number) => {
    const clamped = Math.max(0, Math.min(0.75, nextStrength));
    if (clamped <= 0.001) {
      handleDisableThemeMatch();
      return;
    }
    onHarmonizeChange({
      ...harmonize,
      preset: "custom",
      strength: clamped,
    });
  };

  const handleToggleProtectHighlights = () => {
    onHarmonizeChange({
      ...harmonize,
      protectHighlights: protectHighlightsOn ? 0.15 : 0.78,
    });
  };

  const handleApplyPastedHex = () => {
    const colors = parseHexPaletteInput(pasteText);
    if (colors.length < 2) return;
    onSelectTheme({
      ...theme,
      id: `custom-hex-${Date.now()}`,
      name: `Custom (${colors.length} colors)`,
      group: "custom",
      tagline: "Custom hex palette",
      palette: colors.slice(0, 9),
    });
  };

  const handleScreenshotDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setScreenshotDragOver(false);
    const file = Array.from(e.dataTransfer.files).find((f) =>
      f.type.startsWith("image/")
    );
    if (file) {
      onExtractScreenshot(file);
    }
  };

  return (
    <aside
      aria-label="Wallpaper Studio Controls"
      className={`wr-lightbox-rail w-full flex-col overflow-hidden border-t border-[var(--border-subtle)] text-[var(--ink-primary)] lg:flex lg:h-full lg:w-[360px] lg:flex-none lg:border-t-0 lg:border-l ${
        activeItem ? "flex min-h-0 flex-1" : "hidden"
      }`}
    >
      {/* 1. COMPACT STUDIO HEADER + 2-TAB SEGMENTED SWITCHER */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] px-3.5 pt-2.5 pb-2.5 sm:px-4 sm:pt-3.5 sm:pb-3">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              {activeItem ? activeItem.name : "Studio"}
            </h2>
            <p
              className={`mt-0.5 truncate text-[11px] text-[var(--ink-muted)] ${
                activeItem ? "font-mono-tabular" : ""
              }`}
            >
              {specsLabel}
            </p>
          </div>

          {activeItem && hasActiveChanges && (
            <button
              type="button"
              onClick={onResetAll}
              className="wr-press wr-glass-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              title="Reset all studio adjustments, theme match, and crop"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          )}
        </div>

        {/* Clean 2-Tab Segmented Switcher */}
        <div
          role="tablist"
          aria-label="Studio editing mode"
          aria-disabled={!activeItem || undefined}
          className={`mt-3 grid grid-cols-2 gap-1 rounded-full border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] p-1 transition-opacity ${
            !activeItem ? "pointer-events-none select-none opacity-45" : ""
          }`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "adjust"}
            onClick={() => setActiveTab("adjust")}
            className={`wr-press flex items-center justify-center gap-1.5 rounded-full py-1.5 text-[12px] font-medium transition-all ${
              activeTab === "adjust"
                ? "wr-glass-active-pill text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Adjust</span>
            {hasStudioEdits && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brass)]"
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "theme"}
            onClick={() => setActiveTab("theme")}
            className={`wr-press flex items-center justify-center gap-1.5 rounded-full py-1.5 text-[12px] font-medium transition-all ${
              activeTab === "theme"
                ? "wr-glass-active-pill text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <Palette className="h-3.5 w-3.5" />
            <span>Theme Match</span>
            {isThemeMatchActive && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brass)]"
              />
            )}
          </button>
        </div>
      </div>

      {/* 2. SCROLLABLE CONTROLS BODY */}
      <div
        aria-disabled={!activeItem || undefined}
        className={`min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5 transition-opacity ${
          !activeItem ? "pointer-events-none select-none opacity-45" : ""
        }`}
      >
        {activeTab === "adjust" ? (
          <>
            {/* One-Click Visual Looks */}
            <section aria-label="Visual Looks" className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold tracking-[0.06em] text-[var(--ink-muted)] uppercase">
                  Looks
                </span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">
                  {activeLookId
                    ? STUDIO_LOOKS.find((l) => l.id === activeLookId)?.label
                    : "Custom"}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {STUDIO_LOOKS.map((look) => {
                  const isActive = activeLookId === look.id;
                  return (
                    <button
                      key={look.id}
                      type="button"
                      onClick={() => handleApplyLook(look)}
                      title={look.description}
                      className={`wr-press group flex flex-col rounded-[12px] border px-3 py-2.5 text-left transition-all ${
                        isActive
                          ? "border-[var(--accent-brass)]/75 bg-[var(--accent-brass-dim)] shadow-[0_0_0_1px_var(--accent-brass-dim)]"
                          : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex items-center -space-x-1">
                          {look.swatches.map((hex, idx) => (
                            <span
                              key={`${look.id}-sw-${idx}`}
                              className="h-3.5 w-3.5 rounded-full border border-[var(--border-visible)] shadow-xs"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                        {isActive && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brass)]" />
                        )}
                      </div>
                      <span className="mt-2 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {look.label}
                      </span>
                      <span className="mt-0.5 truncate text-[10px] text-[var(--ink-muted)]">
                        {look.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* OLED Pure Black Switch */}
            <div
              className={`flex items-center justify-between gap-3 rounded-[12px] border px-3 py-2.5 transition-colors ${
                studio.oledBlack
                  ? "border-[var(--ok)]/45 bg-[var(--ok-dim)]"
                  : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-visible)] bg-black shadow-inner"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
                </span>
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                    OLED Pure Black
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                    True #000000 shadows for OLED panels
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={studio.oledBlack}
                onToggle={() => updateStudio({ oledBlack: !studio.oledBlack })}
                label="OLED Pure Black"
              />
            </div>

            {/* Everyday Tactile Sliders */}
            <section aria-label="Adjustments" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold tracking-[0.06em] text-[var(--ink-muted)] uppercase">
                  Adjustments
                </span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">
                  Double-click to reset
                </span>
              </div>

              <div className="space-y-3.5 rounded-[14px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] px-3.5 py-3.5">
                <StudioSlider
                  id="studio-dim"
                  label="Icon Dim"
                  value={studio.dim}
                  min={0}
                  max={0.65}
                  step={0.01}
                  displayValue={`${Math.round(studio.dim * 100)}%`}
                  hint="Darkens bright areas so desktop icons stay crisp"
                  onChange={(dim) => updateStudio({ dim })}
                />

                <StudioSlider
                  id="studio-exposure"
                  label="Exposure"
                  value={studio.exposure}
                  min={-1}
                  max={1}
                  step={0.01}
                  displayValue={formatSignedInt(studio.exposure)}
                  hint="Overall brightness and light balance"
                  onChange={(exposure) => updateStudio({ exposure })}
                />

                <StudioSlider
                  id="studio-contrast"
                  label="Contrast"
                  value={studio.contrast}
                  min={-0.5}
                  max={0.5}
                  step={0.01}
                  displayValue={formatSignedInt(studio.contrast)}
                  hint="Midtone punch and shadow depth"
                  onChange={(contrast) => updateStudio({ contrast })}
                />

                <StudioSlider
                  id="studio-saturation"
                  label="Saturation"
                  value={studio.saturation}
                  min={-1}
                  max={1}
                  step={0.01}
                  displayValue={formatSignedInt(studio.saturation)}
                  hint="Color vibrancy (-100 for monochrome)"
                  onChange={(saturation) => updateStudio({ saturation })}
                />

                <StudioSlider
                  id="studio-blur"
                  label="Lockscreen Blur"
                  value={studio.blur}
                  min={0}
                  max={24}
                  step={0.5}
                  displayValue={formatBlurPx(studio.blur)}
                  hint="Soft atmospheric blur for clean lockscreens and widgets"
                  onChange={(blur) => updateStudio({ blur })}
                />

                <StudioSlider
                  id="studio-vignette"
                  label="Vignette"
                  value={studio.vignette}
                  min={0}
                  max={1}
                  step={0.01}
                  displayValue={`${Math.round(studio.vignette * 100)}%`}
                  hint="Gentle dark framing around screen edges"
                  onChange={(vignette) => updateStudio({ vignette })}
                />

                <StudioSlider
                  id="studio-grain"
                  label="Film Grain"
                  value={studio.grain}
                  min={0}
                  max={0.35}
                  step={0.01}
                  displayValue={`${Math.round(studio.grain * 100)}%`}
                  hint="Subtle analog texture that smooths sky gradients"
                  onChange={(grain) => updateStudio({ grain })}
                />
              </div>
            </section>
          </>
        ) : (
          <>
            {/* Custom Active Palette Banner (when extracted from screenshot or pasted hex) */}
            {theme.group === "custom" && isThemeMatchActive && (
              <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--accent-brass)]/60 bg-[var(--accent-brass-dim)] px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-semibold text-[var(--ink-primary)]">
                    {theme.name}
                  </div>
                  <div className="text-[10px] text-[var(--ink-muted)]">
                    Active desktop match
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {theme.palette.slice(0, 5).map((hx, idx) => (
                    <span
                      key={`active-custom-${hx}-${idx}`}
                      className="h-3.5 w-3.5 rounded-full border border-[var(--border-visible)]"
                      style={{ backgroundColor: hx }}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Visual Theme Palette Cards */}
            <section aria-label="Color Themes" className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold tracking-[0.06em] text-[var(--ink-muted)] uppercase">
                  Color Themes
                </span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">
                  {isThemeMatchActive ? theme.name : "Original"}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {/* Off / Original Card */}
                <button
                  type="button"
                  onClick={handleDisableThemeMatch}
                  className={`wr-press flex flex-col justify-between rounded-[12px] border px-3 py-2.5 text-left transition-all ${
                    !isThemeMatchActive
                      ? "border-[var(--accent-brass)]/75 bg-[var(--accent-brass-dim)] shadow-[0_0_0_1px_var(--accent-brass-dim)]"
                      : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)]"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                      Off / Original
                    </span>
                    {!isThemeMatchActive && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brass)]" />
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 text-[10.5px] text-[var(--ink-muted)]">
                    <Slash className="h-3 w-3 shrink-0" />
                    <span className="truncate">Natural colors</span>
                  </div>
                </button>

                {CURATED_THEMES.map((t) => {
                  const selected = isThemeMatchActive && theme.id === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onSelectTheme(t)}
                      className={`wr-press flex flex-col justify-between rounded-[12px] border px-3 py-2.5 text-left transition-all ${
                        selected
                          ? "border-[var(--accent-brass)]/75 bg-[var(--accent-brass-dim)] shadow-[0_0_0_1px_var(--accent-brass-dim)]"
                          : "border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] hover:border-[var(--lightbox-rail-control-border-hover)] hover:bg-[var(--lightbox-rail-control-hover)]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                          {t.name}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brass)]" />
                        )}
                      </div>
                      <div className="mt-2 flex items-center gap-1">
                        {t.palette.slice(0, 5).map((hx, idx) => (
                          <span
                            key={`${t.id}-${hx}-${idx}`}
                            className="h-3.5 w-3.5 rounded-full border border-[var(--border-visible)]"
                            style={{ backgroundColor: hx }}
                          />
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Blend Strength + Protect Highlights + Dark/Light Polarity */}
            <section
              aria-label="Theme Blend Controls"
              className="space-y-3.5 rounded-[14px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] px-3.5 py-3.5"
            >
              <StudioSlider
                id="studio-theme-strength"
                label="Blend Strength"
                value={isThemeMatchActive ? Math.min(0.75, harmonize.strength) : 0}
                min={0}
                max={0.75}
                step={0.01}
                displayValue={`${Math.round(
                  (isThemeMatchActive ? Math.min(0.75, harmonize.strength) : 0) * 100
                )}%`}
                hint="How strongly the wallpaper shifts toward the chosen theme"
                onChange={handleStrengthChange}
              />

              <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                    Protect Highlights
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                    Keep clouds &amp; crisp whites natural
                  </div>
                </div>
                <ToggleSwitch
                  checked={protectHighlightsOn}
                  onToggle={handleToggleProtectHighlights}
                  label="Protect Highlights"
                />
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                    Match Polarity
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                    Dark or light desktop palette
                  </div>
                </div>

                <div
                  role="group"
                  aria-label="Desktop polarity"
                  className="grid shrink-0 grid-cols-2 gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => onSetPolarity("dark")}
                    className={`wr-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all ${
                      theme.polarity === "dark"
                        ? "wr-glass-active-pill text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Moon className="h-3 w-3" />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetPolarity("light")}
                    className={`wr-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all ${
                      theme.polarity === "light"
                        ? "wr-glass-active-pill text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Sun className="h-3 w-3" />
                    <span>Light</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Match From Desktop Screenshot Card */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setScreenshotDragOver(true);
              }}
              onDragLeave={() => setScreenshotDragOver(false)}
              onDrop={handleScreenshotDrop}
              className={`rounded-[14px] border border-dashed p-3.5 text-center transition-all ${
                screenshotDragOver
                  ? "border-[var(--accent-brass)] bg-[var(--accent-brass-dim)]"
                  : "border-[var(--lightbox-rail-control-border-hover)] bg-[var(--lightbox-rail-control-bg)] hover:border-[var(--accent-brass)]/60 hover:bg-[var(--lightbox-rail-control-hover)]"
              }`}
            >
              <input
                ref={screenshotInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onExtractScreenshot(file);
                    e.target.value = "";
                  }
                }}
              />
              <button
                type="button"
                onClick={() => screenshotInputRef.current?.click()}
                className="flex w-full flex-col items-center gap-1.5 text-center"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-brass)] shadow-xs">
                  <Camera className="h-4 w-4" />
                </span>
                <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                  Match from Desktop Screenshot
                </span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">
                  Drop a screenshot of your desktop to extract its colors
                </span>
              </button>
            </div>

            {/* Optional Compact Collapsible Custom Hex Palette */}
            <div className="rounded-[12px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)]">
              <button
                type="button"
                aria-expanded={hexOpen}
                onClick={() => setHexOpen((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span>Custom Hex Palette</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-[var(--ink-muted)] transition-transform duration-200 ${
                    hexOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {hexOpen && (
                <div className="space-y-2.5 border-t border-[var(--border-subtle)] px-3 pt-2.5 pb-3">
                  <textarea
                    rows={2}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder="#1e1e2e, #89b4fa, #cba6f7, #f5c2e7…"
                    className="font-mono-tabular w-full resize-none rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent-brass)] focus:outline-none sm:text-[11px]"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      {parsedPastePreview.slice(0, 6).map((hx, idx) => (
                        <span
                          key={`paste-${hx}-${idx}`}
                          className="h-3.5 w-3.5 rounded-full border border-[var(--border-visible)]"
                          style={{ backgroundColor: hx }}
                        />
                      ))}
                      {parsedPastePreview.length === 0 && (
                        <span className="text-[10.5px] text-[var(--ink-muted)]">
                          Paste 2+ hex codes
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={parsedPastePreview.length < 2}
                      onClick={handleApplyPastedHex}
                      className="wr-press rounded-full border border-[var(--accent-brass)]/50 bg-[var(--accent-brass-dim)] px-3 py-1 text-[11px] font-medium text-[var(--accent-brass)] disabled:opacity-40"
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* 3. ALWAYS-PINNED BOTTOM EXPORT DOCK (Solid opaque surface so scrolling controls never bleed behind) */}
      <div className="z-20 shrink-0 space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 pt-2.5 pb-2.5 sm:space-y-2.5 sm:px-4 sm:pt-3 sm:pb-3.5">
        <div
          aria-disabled={!activeItem || undefined}
          className={`space-y-2.5 transition-opacity ${
            !activeItem ? "pointer-events-none select-none opacity-45" : ""
          }`}
        >
          {/* Output Crop Pills (synced live with canvas stage) */}
          <div
            role="group"
            aria-label="Output crop aspect ratio"
            className="grid grid-cols-5 gap-1 rounded-[10px] border border-[var(--lightbox-rail-control-border)] bg-[var(--lightbox-rail-control-bg)] p-1"
          >
            {STUDIO_CROP_PRESETS.map((preset) => {
              const active = cropPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onCropPresetChange(preset.id)}
                  className={`wr-press rounded-[7px] py-1.5 text-center text-[11px] font-medium transition-all ${
                    active
                      ? "wr-glass-active-pill text-[var(--ink-primary)]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                  title={preset.label}
                >
                  {preset.shortLabel}
                </button>
              );
            })}
          </div>

          {/* Split Export CTA */}
          <div className="flex items-stretch gap-2">
            <button
              type="button"
              disabled={!activeItem || isExporting}
              onClick={onExportPng}
              className={`wr-cta-shine wr-press flex h-10 flex-1 items-center justify-center gap-2 rounded-[11px] bg-[var(--cta-bg)] px-4 text-[12.5px] font-semibold text-[var(--cta-ink)] shadow-sm transition-opacity hover:opacity-95 disabled:cursor-not-allowed ${
                isExporting ? "disabled:opacity-40" : ""
              }`}
            >
              {exportingFormat === "png" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>Download PNG</span>
            </button>

            <button
              type="button"
              disabled={!activeItem || isExporting}
              onClick={onExportJpeg}
              className={`wr-press wr-glass-pill flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[11px] px-3.5 text-[12px] font-medium text-[var(--ink-primary)] disabled:cursor-not-allowed ${
                isExporting ? "disabled:opacity-40" : ""
              }`}
              title="Export compact high-quality JPEG for sharing or mobile"
            >
              {exportingFormat === "jpeg" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>JPEG</span>
            </button>
          </div>
        </div>

        {/* Quiet Attribution / License Credit */}
        {activeItem && hasStudioAttribution(activeItem) && (
          <div className="space-y-0.5 text-[10.5px] leading-snug text-[var(--ink-muted)]">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1 truncate">
                {renderStudioAttribution(activeItem)}
              </div>
              {activeItem.sourceUrl && (
                <a
                  href={
                    activeItem.provider === "unsplash"
                      ? ensureUnsplashUtm(activeItem.sourceUrl)
                      : activeItem.sourceUrl
                  }
                  target="_blank"
                  rel="noopener"
                  className="inline-flex shrink-0 items-center gap-0.5 text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-2 transition-colors hover:text-[var(--ink-primary)]"
                >
                  <span>Source</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
            {isShareAlikeLicense(activeItem) && (
              <p className="truncate text-[10px] text-[var(--ink-muted)]">
                Preserve {activeItem.license || "ShareAlike"} credit if redistributing edits.
              </p>
            )}
            {activeItem.provider === "nasa" && (
              <p className="truncate text-[10px] text-[var(--ink-muted)]">
                NASA imagery does not imply endorsement.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
