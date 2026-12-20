"use client";

import React, { useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Palette,
  Sliders,
  Sparkles,
} from "lucide-react";
import { GRADE_PRESETS } from "@/lib/layouts";
import {
  CURATED_THEMES,
  generateOklchTheme,
  parseHexPaletteInput,
} from "@/lib/palettes";
import type {
  GradePresetId,
  HarmonizeSettings,
  HarmonyRule,
  LayoutPreset,
  QualityReport,
  StudioItem,
  SurfaceArchetype,
  ThemePaletteSpec,
} from "@/lib/types";

interface InspectorRailProps {
  activeItem: StudioItem | null;
  report: QualityReport | null;
  analyzing: boolean;
  theme: ThemePaletteSpec;
  layout: LayoutPreset;
  harmonize: HarmonizeSettings;
  exporting8: boolean;
  exporting16: boolean;
  onSelectTheme: (theme: ThemePaletteSpec) => void;
  onTogglePolarity: () => void;
  onToggleThemeOled: () => void;
  onExtractScreenshot: (file: File) => void;
  onHarmonizeChange: (next: HarmonizeSettings) => void;
  onExport8Bit: () => void;
  onExport16Bit: () => void;
}

type PaletteSubTab = "presets" | "oklch" | "paste" | "screenshot";

const UNSPLASH_HOME_URL =
  "https://unsplash.com/?utm_source=wallroom&utm_medium=referral";
const PEXELS_HOME_URL = "https://www.pexels.com";
const CMA_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";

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
    item.provider === "nasa" ||
    item.provider === "konachan" ||
    item.provider === "wallhaven"
  );
}

function renderStudioAttribution(item: StudioItem): React.ReactNode {
  const linkClass =
    "text-[var(--ink-secondary)] underline decoration-white/20 underline-offset-[2.5px] transition-colors hover:text-[var(--ink-primary)] hover:decoration-white/50";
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

    case "nasa": {
      const courtesyLabel = authorName
        ? /\bnasa\b/i.test(authorName)
          ? authorName
          : `${authorName} / NASA`
        : "NASA";
      return joinWithMidDot([
        <span key="courtesy">
          Image courtesy of{" "}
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
            Uploaded by{" "}
            <span className="text-[var(--ink-secondary)]">{authorName}</span>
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

function meterTone(score: number): string {
  if (score >= 80) return "bg-[var(--ok)]";
  if (score >= 65) return "bg-[var(--warn)]";
  return "bg-[var(--danger)]";
}

function scoreTextTone(score: number): string {
  if (score >= 80) return "text-[var(--ok)]";
  if (score >= 65) return "text-[var(--warn)]";
  return "text-[var(--danger)]";
}

function MetricBar({
  label,
  value,
  detail,
}: {
  label: string;
  value: number;
  detail?: string;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-[var(--ink-secondary)]">{label}</span>
        <div className="flex items-baseline gap-1.5">
          {detail && (
            <span className="font-mono-tabular text-[10px] text-[var(--ink-muted)]">
              {detail}
            </span>
          )}
          <span className={`font-mono-tabular font-semibold ${scoreTextTone(clamped)}`}>
            {clamped.toFixed(1)}
          </span>
        </div>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-[2px] bg-[var(--bg-recessed)]">
        <div
          className={`h-full transition-all duration-200 ${meterTone(clamped)}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

const HARMONY_OPTIONS: Array<{ id: HarmonyRule; label: string }> = [
  { id: "warm-cool", label: "Warm–Cool" },
  { id: "split-complementary", label: "Split Comp." },
  { id: "complementary", label: "Complementary" },
  { id: "analogous", label: "Analogous" },
  { id: "monochrome-dot", label: "Mono + Dot" },
];

const SURFACE_OPTIONS: Array<{ id: SurfaceArchetype; label: string }> = [
  { id: "oled-void", label: "OLED Void" },
  { id: "matte-dark", label: "Matte Dark" },
  { id: "warm-espresso", label: "Warm Espresso" },
  { id: "cool-slate", label: "Cool Slate" },
  { id: "warm-paper", label: "Warm Paper" },
  { id: "gallery-white", label: "Gallery White" },
];

export function InspectorRail({
  activeItem,
  report,
  analyzing,
  theme,
  layout,
  harmonize,
  exporting8,
  exporting16,
  onSelectTheme,
  onTogglePolarity,
  onToggleThemeOled,
  onExtractScreenshot,
  onHarmonizeChange,
  onExport8Bit,
  onExport16Bit,
}: InspectorRailProps) {
  const [paletteTab, setPaletteTab] = useState<PaletteSubTab>("presets");
  const [seedHex, setSeedHex] = useState("#6775e4");
  const [harmony, setHarmony] = useState<HarmonyRule>("warm-cool");
  const [surface, setSurface] = useState<SurfaceArchetype>("matte-dark");
  const [pasteText, setPasteText] = useState("");
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  const screenshotInputRef = useRef<HTMLInputElement>(null);

  const applyGradePreset = (presetId: Exclude<GradePresetId, "custom">) => {
    const p = GRADE_PRESETS[presetId];
    onHarmonizeChange({
      ...harmonize,
      preset: presetId,
      strength: p.strength,
      preserveLuminance: p.preserveLuminance,
      protectHighlights: p.protectHighlights,
      ...(presetId === "off" ? { oledBlack: false } : {}),
    });
  };

  const applyOklchSeed = (
    nextSeed = seedHex,
    nextHarmony = harmony,
    nextSurface = surface
  ) => {
    const generated = generateOklchTheme({
      seedHex: nextSeed,
      harmony: nextHarmony,
      surface: nextSurface,
      name: `OKLCH ${nextSeed.toUpperCase()}`,
    });
    onSelectTheme(generated);
  };

  const handleApplyPastedHex = () => {
    const colors = parseHexPaletteInput(pasteText);
    if (colors.length < 2) return;
    onSelectTheme({
      ...theme,
      id: `custom-paste-${Date.now()}`,
      name: `Custom (${colors.length} colors)`,
      group: "custom",
      tagline: "Imported from custom hex / config snippet",
      palette: colors.slice(0, 9),
    });
  };

  const handleCopyHex = (hex: string) => {
    navigator.clipboard?.writeText(hex).catch(() => {});
    setCopiedHex(hex);
    setTimeout(() => setCopiedHex(null), 1200);
  };

  const parsedPastePreview = pasteText.trim()
    ? parseHexPaletteInput(pasteText)
    : [];

  return (
    <aside className="flex w-full shrink-0 flex-col divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] bg-[var(--bg-panel)] lg:h-full lg:w-[356px] lg:overflow-y-auto lg:border-t-0 lg:border-l">
      {/* 1. PERCEPTUAL REPORT CARD */}
      <div className="space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
              Perceptual Audit
            </div>
            <div className="mt-0.5 flex items-baseline gap-2">
              {analyzing && !report ? (
                <span className="flex items-center gap-1.5 text-sm text-[var(--ink-secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  Scoring…
                </span>
              ) : report ? (
                <>
                  <span
                    className={`font-display text-3xl leading-none font-semibold tracking-tight ${scoreTextTone(
                      report.totalScore
                    )}`}
                  >
                    {report.totalScore.toFixed(1)}
                  </span>
                  <span className="font-mono-tabular text-xs text-[var(--ink-muted)]">
                    / 100
                  </span>
                </>
              ) : (
                <span className="font-display text-2xl text-[var(--ink-muted)]">—</span>
              )}
            </div>
          </div>

          {report && (
            <div className="flex flex-wrap justify-end gap-1">
              {report.badges.map((badge) => (
                <span
                  key={badge}
                  className={`font-mono-tabular rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                    badge === "Exact Match" || badge === "OLED Black" || badge === "5K+" || badge === "4K"
                      ? "border-[var(--ok)]/40 bg-[var(--ok-dim)] text-[var(--ok)]"
                      : badge === "Gradeable"
                        ? "border-[var(--accent)]/40 bg-[var(--accent-dim)] text-[var(--accent)]"
                        : "border-[var(--border-strong)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {badge}
                </span>
              ))}
            </div>
          )}
        </div>

        {report?.rejected && report.rejectReason && (
          <div className="flex items-start gap-2 rounded-[4px] border border-[var(--danger)]/40 bg-[var(--danger-dim)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{report.rejectReason}</span>
          </div>
        )}

        {report && (
          <>
            <div className="space-y-2">
              <MetricBar
                label="Technical & Sharpness"
                value={report.qualityScore}
                detail={`${report.sharpness.toFixed(2)}× · ${Math.round(report.activeTileRatio * 100)}% tiles`}
              />
              <MetricBar
                label="OKLab Palette Fit"
                value={report.conformityScore}
                detail={
                  report.gradedConformity > report.conformityScore + 3
                    ? `→ ${report.gradedConformity.toFixed(0)} graded`
                    : `L ${report.meanLuma.toFixed(2)}`
                }
              />
              <MetricBar
                label={layout.bar ? `${layout.bar.label} Legibility` : "Edge Legibility"}
                value={report.barLegibility}
              />
              <MetricBar
                label="Widget Safe-Zone Quietness"
                value={report.widgetQuietScore}
                detail={
                  layout.widgets.length > 0
                    ? `${layout.widgets.length} zone${layout.widgets.length > 1 ? "s" : ""}`
                    : "no widgets"
                }
              />
            </div>

            {/* QD-OLED & Glare Telemetry Row */}
            <div className="grid grid-cols-3 gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-2">
              <div>
                <div className="text-[9px] tracking-wider text-[var(--ink-muted)] uppercase">
                  Pure #000
                </div>
                <div className="font-mono-tabular text-xs font-medium text-[var(--ink-primary)]">
                  {report.pureBlackPct.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-[9px] tracking-wider text-[var(--ink-muted)] uppercase">
                  Band 1–10
                </div>
                <div
                  className={`font-mono-tabular text-xs font-medium ${
                    report.oledBandingPct >= 8
                      ? "text-[var(--danger)]"
                      : report.oledBandingPct >= 3
                        ? "text-[var(--warn)]"
                        : "text-[var(--ok)]"
                  }`}
                >
                  {report.oledBandingPct.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-[9px] tracking-wider text-[var(--ink-muted)] uppercase">
                  Glare ≥246
                </div>
                <div
                  className={`font-mono-tabular text-xs font-medium ${
                    report.lightGlarePct >= 15
                      ? "text-[var(--warn)]"
                      : "text-[var(--ink-primary)]"
                  }`}
                >
                  {report.lightGlarePct.toFixed(1)}%
                </div>
              </div>
            </div>

            {/* Hygiene notes + Dominant image swatches */}
            {(report.hygieneNotes.length > 0 || report.dominantHex.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {report.hygieneNotes.map((note) => {
                    const isWarn =
                      note.includes("risk") ||
                      note.includes("Busy") ||
                      note.includes("glare");
                    return (
                      <span
                        key={note}
                        className={`rounded-[3px] px-1.5 py-0.5 text-[10px] ${
                          isWarn
                            ? "bg-[var(--danger-dim)] text-[var(--danger)]"
                            : "bg-[var(--bg-raised)] text-[var(--ink-secondary)]"
                        }`}
                      >
                        {note}
                      </span>
                    );
                  })}
                </div>

                {report.dominantHex.length > 0 && (
                  <div className="flex items-center gap-1" title="Extracted dominant OKLab clusters (click to copy)">
                    {report.dominantHex.map((hx, idx) => (
                      <button
                        key={`${hx}-${idx}`}
                        type="button"
                        onClick={() => handleCopyHex(hx)}
                        className="h-3.5 w-3.5 rounded-[2px] border border-white/20 transition-transform hover:scale-110"
                        style={{ backgroundColor: hx }}
                        title={`Copy ${hx}`}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 2. THEME PALETTE INPUT */}
      <div className="space-y-3 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
              Target Theme Palette
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onTogglePolarity}
              className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ink-secondary)] uppercase hover:text-[var(--ink-primary)]"
              title="Flip Dark / Light polarity target"
            >
              {theme.polarity}
            </button>
            <button
              type="button"
              onClick={onToggleThemeOled}
              className={`rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] uppercase transition-colors ${
                theme.oledBlack
                  ? "border-[var(--oled-mint)]/50 bg-[#22f59e]/10 text-[var(--oled-mint)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
              }`}
              title="Toggle QD-OLED pure #000000 target"
            >
              OLED
            </button>
          </div>
        </div>

        {/* Active Swatch Strip */}
        <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1.5">
          <span className="truncate text-xs font-medium text-[var(--ink-primary)]">
            {theme.name}
          </span>
          <div className="flex items-center gap-1">
            {theme.palette.map((hx, i) => (
              <button
                key={`${hx}-${i}`}
                type="button"
                onClick={() => handleCopyHex(hx)}
                className="relative h-4 w-4 rounded-[2px] border border-white/20 transition-transform hover:scale-110"
                style={{ backgroundColor: hx }}
                title={`Copy ${hx}`}
              >
                {copiedHex === hx && (
                  <Check className="h-3 w-3 text-white drop-shadow" />
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Palette Input Sub-Tabs */}
        <div className="grid grid-cols-4 gap-0.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5 text-[10px]">
          {(
            [
              { id: "presets", label: "Presets" },
              { id: "oklch", label: "OKLCH" },
              { id: "paste", label: "Paste" },
              { id: "screenshot", label: "Screen" },
            ] as Array<{ id: PaletteSubTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setPaletteTab(t.id)}
              className={`rounded-[3px] py-1 font-medium transition-colors ${
                paletteTab === t.id
                  ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {paletteTab === "presets" && (
          <div className="grid max-h-[168px] grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
            {CURATED_THEMES.map((t) => {
              const selected = t.id === theme.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSelectTheme(t)}
                  className={`flex flex-col gap-1.5 rounded-[4px] border p-2 text-left transition-colors ${
                    selected
                      ? "border-[var(--accent)]/80 bg-[var(--accent-dim)]"
                      : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[11px] font-medium text-[var(--ink-primary)]">
                      {t.name}
                    </span>
                    {t.oledBlack && (
                      <span className="font-mono-tabular text-[8px] text-[var(--oled-mint)]">
                        #000
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5">
                    {t.palette.slice(0, 6).map((hx, idx) => (
                      <span
                        key={`${hx}-${idx}`}
                        className="h-2 flex-1 rounded-[1px] border border-white/10"
                        style={{ backgroundColor: hx }}
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {paletteTab === "oklch" && (
          <div className="space-y-2.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-2.5">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="OKLCH seed color"
                value={seedHex}
                onChange={(e) => {
                  setSeedHex(e.target.value);
                  applyOklchSeed(e.target.value, harmony, surface);
                }}
                className="h-7 w-9 cursor-pointer rounded-[3px] border border-[var(--border-strong)] bg-transparent"
              />
              <input
                type="text"
                value={seedHex}
                onChange={(e) => {
                  const v = e.target.value;
                  setSeedHex(v);
                  if (/^#[0-9a-fA-F]{6}$/.test(v)) {
                    applyOklchSeed(v, harmony, surface);
                  }
                }}
                className="font-mono-tabular flex-1 rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-xs text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => applyOklchSeed()}
                className="rounded-[3px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2 py-1 text-[11px] font-medium text-[var(--accent)]"
              >
                Build
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                aria-label="Surface archetype"
                value={surface}
                onChange={(e) => {
                  const next = e.target.value as SurfaceArchetype;
                  setSurface(next);
                  applyOklchSeed(seedHex, harmony, next);
                }}
                className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--ink-secondary)]"
              >
                {SURFACE_OPTIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Color harmony rule"
                value={harmony}
                onChange={(e) => {
                  const next = e.target.value as HarmonyRule;
                  setHarmony(next);
                  applyOklchSeed(seedHex, next, surface);
                }}
                className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--ink-secondary)]"
              >
                {HARMONY_OPTIONS.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {paletteTab === "paste" && (
          <div className="space-y-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-2.5">
            <textarea
              rows={3}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste hex codes, CSS vars, Base16 YAML, Kitty or Alacritty theme…"
              className="font-mono-tabular w-full resize-none rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2 text-[11px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {parsedPastePreview.slice(0, 7).map((hx, i) => (
                  <span
                    key={`${hx}-${i}`}
                    className="h-3.5 w-3.5 rounded-[2px] border border-white/15"
                    style={{ backgroundColor: hx }}
                  />
                ))}
                {parsedPastePreview.length === 0 && (
                  <span className="text-[10px] text-[var(--ink-muted)]">
                    Need ≥ 2 hex colors
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={parsedPastePreview.length < 2}
                onClick={handleApplyPastedHex}
                className="flex items-center gap-1 rounded-[3px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] disabled:opacity-40"
              >
                <Copy className="h-3 w-3" />
                Apply
              </button>
            </div>
          </div>
        )}

        {paletteTab === "screenshot" && (
          <div className="space-y-2 rounded-[4px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-recessed)] p-3 text-center">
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
            <Camera className="mx-auto h-5 w-5 text-[var(--accent)]" />
            <p className="text-[11px] text-[var(--ink-secondary)]">
              Upload a screenshot of your desktop or terminal—OKLab k-means extracts your UI palette & dark/light polarity locally.
            </p>
            <button
              type="button"
              onClick={() => screenshotInputRef.current?.click()}
              className="rounded-[4px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-3 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20"
            >
              Choose Screenshot…
            </button>
          </div>
        )}
      </div>

      {/* 3. OKLAB 3D-LUT HARMONIZER */}
      <div className="space-y-3 p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sliders className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
              OKLab 33³ 3D-LUT Harmonizer
            </span>
          </div>
          <span className="font-mono-tabular text-[10px] text-[var(--ink-muted)]">
            RBF · Fixed-Point
          </span>
        </div>

        {/* Preset Pills */}
        <div className="grid grid-cols-4 gap-1">
          {(["off", "whisper", "balanced", "full"] as const).map((pid) => {
            const active = harmonize.preset === pid;
            return (
              <button
                key={pid}
                type="button"
                onClick={() => applyGradePreset(pid)}
                className={`rounded-[4px] border py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent)]/80 bg-[var(--accent-dim)] text-[var(--accent)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {GRADE_PRESETS[pid].label}
              </button>
            );
          })}
        </div>

        {/* Sliders */}
        <div className="space-y-2">
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Strength</span>
              <span className="font-mono-tabular text-[var(--ink-primary)]">
                {Math.round(harmonize.strength * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={harmonize.strength}
              onChange={(e) =>
                onHarmonizeChange({
                  ...harmonize,
                  preset: "custom",
                  strength: parseFloat(e.target.value),
                })
              }
              className="wr-slider"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Preserve Luminance</span>
              <span className="font-mono-tabular text-[var(--ink-primary)]">
                {Math.round(harmonize.preserveLuminance * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.4}
              max={1}
              step={0.01}
              value={harmonize.preserveLuminance}
              onChange={(e) =>
                onHarmonizeChange({
                  ...harmonize,
                  preset: "custom",
                  preserveLuminance: parseFloat(e.target.value),
                })
              }
              className="wr-slider"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Protect Highlights</span>
              <span className="font-mono-tabular text-[var(--ink-primary)]">
                {Math.round(harmonize.protectHighlights * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={harmonize.protectHighlights}
              onChange={(e) =>
                onHarmonizeChange({
                  ...harmonize,
                  preset: "custom",
                  protectHighlights: parseFloat(e.target.value),
                })
              }
              className="wr-slider"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Chroma Scale</span>
              <span className="font-mono-tabular text-[var(--ink-primary)]">
                {harmonize.chromaScale.toFixed(2)}×
              </span>
            </div>
            <input
              type="range"
              min={0.7}
              max={1.3}
              step={0.02}
              value={harmonize.chromaScale}
              onChange={(e) =>
                onHarmonizeChange({
                  ...harmonize,
                  preset: "custom",
                  chromaScale: parseFloat(e.target.value),
                })
              }
              className="wr-slider"
            />
          </div>
        </div>

        {/* Hardware / Optical Toggles */}
        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() =>
              onHarmonizeChange({
                ...harmonize,
                preset: "custom",
                oledBlack: !harmonize.oledBlack,
              })
            }
            className={`flex items-center justify-between rounded-[4px] border px-2 py-1.5 text-[11px] font-medium transition-colors ${
              harmonize.oledBlack
                ? "border-[var(--oled-mint)]/60 bg-[#22f59e]/10 text-[var(--oled-mint)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)]"
            }`}
          >
            <span>OLED #000 Floor</span>
            <span className="font-mono-tabular text-[10px]">
              {harmonize.oledBlack ? "ON" : "OFF"}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              onHarmonizeChange({ ...harmonize, dither: !harmonize.dither })
            }
            className={`flex items-center justify-between rounded-[4px] border px-2 py-1.5 text-[11px] font-medium transition-colors ${
              harmonize.dither
                ? "border-[var(--accent)]/60 bg-[var(--accent-dim)] text-[var(--accent)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)]"
            }`}
          >
            <span>TPDF Dither</span>
            <span className="font-mono-tabular text-[10px]">
              {harmonize.dither ? "ON" : "OFF"}
            </span>
          </button>
        </div>
      </div>

      {/* 4. EXPORT & PROVENANCE (Sticky Footer) */}
      <div className="sticky bottom-0 z-10 mt-auto space-y-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-panel)]/95 p-3.5 backdrop-blur-sm">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!activeItem || exporting8}
            onClick={onExport8Bit}
            className="flex items-center justify-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {exporting8 ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>8-bit PNG</span>
          </button>

          <button
            type="button"
            disabled={!activeItem || exporting16}
            onClick={onExport16Bit}
            className="flex items-center justify-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-raised)] px-3 py-2 text-xs font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent)]/70 disabled:opacity-40"
            title="Full float32 striped trilinear LUT -> lossless 16-bit RGB PNG (zero banding)"
          >
            {exporting16 ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
            )}
            <span>16-bit RGB PNG</span>
          </button>
        </div>

        {isShareAlikeLicense(activeItem) && activeItem && (
          <p className="text-[10.5px] leading-snug text-[var(--ink-muted)]">
            ShareAlike license — credit the author and preserve{" "}
            {activeItem.licenseUrl ? (
              <a
                href={activeItem.licenseUrl}
                target="_blank"
                rel="noopener"
                className="text-[var(--ink-secondary)] underline decoration-white/20 underline-offset-2 transition-colors hover:text-[var(--ink-primary)]"
              >
                {activeItem.license || "ShareAlike"}
              </a>
            ) : (
              <span className="text-[var(--ink-secondary)]">
                {activeItem.license || "ShareAlike"}
              </span>
            )}{" "}
            if redistributing edited exports.
          </p>
        )}

        {activeItem && hasStudioAttribution(activeItem) && (
          <div className="space-y-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--ink-muted)]">
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
              <div className="min-w-0 flex-1">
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
                  className="flex shrink-0 items-center gap-0.5 text-[var(--ink-secondary)] underline decoration-white/20 underline-offset-2 transition-colors hover:text-[var(--ink-primary)]"
                >
                  <span>Source</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
            {activeItem.provider === "nasa" && (
              <p className="text-[10px] text-[var(--ink-muted)]">
                NASA imagery does not imply endorsement.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
