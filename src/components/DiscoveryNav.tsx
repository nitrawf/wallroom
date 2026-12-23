"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Monitor,
  Shuffle,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  CURATED_COLOR_SWATCHES,
  INTEREST_TABS,
  type CuratedCollection,
  type InterestTabId,
} from "@/lib/discovery/collections";
import { getMinResolutionTierLabels } from "@/lib/resolution";
import type {
  AspectRatioId,
  ProviderId,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";

export interface ActiveFilterChip {
  id: string;
  label: string;
  swatchHex?: string;
  onRemove: () => void;
}

export interface DiscoveryNavProps {
  activeTab: InterestTabId;
  activeCollectionId: string;
  collections: CuratedCollection[];
  viewMode: "collection" | "search" | "similar";

  // Breadcrumb context (conditional Row 3)
  breadcrumbBackLabel?: string;
  breadcrumbCurrentLabel?: string;
  onBreadcrumbBack?: () => void;

  // Active filter chips (conditional Row 3)
  activeFilterChips: ActiveFilterChip[];
  onResetFilters?: () => void;

  // Display prefs
  aspectRatio: AspectRatioId;
  minResolution: ResolutionTier;
  onChangeAspectRatio: (aspect: AspectRatioId) => void;
  onChangeMinResolution: (res: ResolutionTier) => void;
  onMatchMyScreen: () => void;

  // Filters
  effectiveTone: ToneFilter;
  toneOverride: ToneFilter | null;
  colorOverride: string;
  sourceFilter: ProviderId | "all";
  allowSketchy: boolean;
  strictVerify: boolean;
  hasNonDefaultFilters: boolean;
  keyedAvailable: {
    wallhavenKey: boolean;
    pexels: boolean;
    unsplash: boolean;
    pixabay?: boolean;
    flickr?: boolean;
  };
  skippedCount: number;
  showSkippedDrawer: boolean;
  onChangeTone: (tone: ToneFilter | null) => void;
  onChangeColor: (hex: string) => void;
  onChangeSource: (source: ProviderId | "all") => void;
  onToggleSketchy: (next: boolean) => void;
  onToggleStrictVerify: (next: boolean) => void;
  onToggleSkippedDrawer: () => void;

  // Navigation & Shuffle
  onSelectTab: (tab: InterestTabId) => void;
  onSelectCollection: (collection: CuratedCollection) => void;
  onShuffle: () => void;
  shuffling?: boolean;

  // Quiet bottom hairline curation progress
  isCurating?: boolean;
  curatingProgress?: number;
}

const ASPECT_OPTIONS: Array<{ id: AspectRatioId; short: string; label: string }> = [
  { id: "16:9", short: "16:9", label: "Desktop" },
  { id: "16:10", short: "16:10", label: "Laptop" },
  { id: "21:9", short: "21:9", label: "Ultrawide" },
  { id: "9:19.5", short: "Phone", label: "9:19.5" },
];

const TONE_OPTIONS: Array<{ id: ToneFilter; label: string }> = [
  { id: "any", label: "Any" },
  { id: "dark", label: "Dark" },
  { id: "oled", label: "OLED" },
  { id: "light", label: "Light" },
];

const SOURCE_OPTIONS: Array<{ id: ProviderId | "all"; label: string }> = [
  { id: "all", label: "All Sources" },
  { id: "wallhaven", label: "Wallhaven" },
  { id: "blenderartists", label: "Blender Artists (3D)" },
  { id: "wikimedia", label: "Wikimedia Commons" },
  { id: "esa", label: "ESA Webb & ESO" },
  { id: "nasa", label: "NASA Space" },
  { id: "konachan", label: "Konachan (Anime)" },
  { id: "cleveland", label: "Cleveland Museum" },
];

function aspectShortLabel(aspect: AspectRatioId): string {
  return aspect === "9:19.5" ? "Phone" : aspect;
}

export function DiscoveryNav({
  activeTab,
  activeCollectionId,
  collections,
  viewMode,
  breadcrumbBackLabel,
  breadcrumbCurrentLabel,
  onBreadcrumbBack,
  activeFilterChips,
  onResetFilters,
  aspectRatio,
  minResolution,
  onChangeAspectRatio,
  onChangeMinResolution,
  onMatchMyScreen,
  effectiveTone,
  toneOverride,
  colorOverride,
  sourceFilter,
  allowSketchy,
  strictVerify,
  hasNonDefaultFilters,
  keyedAvailable,
  skippedCount,
  showSkippedDrawer,
  onChangeTone,
  onChangeColor,
  onChangeSource,
  onToggleSketchy,
  onToggleStrictVerify,
  onToggleSkippedDrawer,
  onSelectTab,
  onSelectCollection,
  onShuffle,
  shuffling = false,
  isCurating = false,
  curatingProgress,
}: DiscoveryNavProps) {
  const [openMenu, setOpenMenu] = useState<"display" | "filters" | null>(null);
  const [moodOverflowRight, setMoodOverflowRight] = useState(false);
  const [tabsOverflowRight, setTabsOverflowRight] = useState(false);

  const controlsWrapRef = useRef<HTMLDivElement>(null);
  const moodStripRef = useRef<HTMLDivElement>(null);
  const tabsStripRef = useRef<HTMLDivElement>(null);

  // Close desktop popovers / mobile sheets on Escape or outside mousedown
  useEffect(() => {
    if (!openMenu) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      // Only handle outside-click for desktop popovers; mobile sheets use their own backdrop
      if (typeof window !== "undefined" && window.innerWidth < 640) return;
      const node = e.target as Node;
      if (controlsWrapRef.current && !controlsWrapRef.current.contains(node)) {
        setOpenMenu(null);
      }
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [openMenu]);

  // Track horizontal scroll overflow for subtle right-edge fade masks
  useEffect(() => {
    const checkOverflow = () => {
      const moodEl = moodStripRef.current;
      if (moodEl) {
        setMoodOverflowRight(
          moodEl.scrollWidth - moodEl.clientWidth - moodEl.scrollLeft > 8
        );
      }
      const tabsEl = tabsStripRef.current;
      if (tabsEl) {
        setTabsOverflowRight(
          tabsEl.scrollWidth - tabsEl.clientWidth - tabsEl.scrollLeft > 8
        );
      }
    };

    checkOverflow();
    const moodEl = moodStripRef.current;
    const tabsEl = tabsStripRef.current;
    moodEl?.addEventListener("scroll", checkOverflow, { passive: true });
    tabsEl?.addEventListener("scroll", checkOverflow, { passive: true });
    window.addEventListener("resize", checkOverflow, { passive: true });
    return () => {
      moodEl?.removeEventListener("scroll", checkOverflow);
      tabsEl?.removeEventListener("scroll", checkOverflow);
      window.removeEventListener("resize", checkOverflow);
    };
  }, [activeTab, collections.length]);

  const showConditionalRow =
    Boolean(breadcrumbCurrentLabel) || activeFilterChips.length > 0;

  const resSummaryLabel = getMinResolutionTierLabels(aspectRatio, minResolution).summary;
  const displaySummary = `${aspectShortLabel(aspectRatio)} · ${resSummaryLabel}`;

  const renderDisplayPanelBody = (isMobile: boolean) => {
    const tapHeight = isMobile ? "min-h-[44px]" : "min-h-[34px]";
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase">
              Aspect Ratio
            </span>
            <button
              type="button"
              onClick={() => {
                onMatchMyScreen();
                setOpenMenu(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-[5px] px-2 text-[12px] text-[#C8A878] transition-colors hover:bg-[#211F1C] ${
                isMobile ? "min-h-[36px]" : "py-1"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" strokeWidth={1.65} />
              <span>Match my screen</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {ASPECT_OPTIONS.map((opt) => {
              const active = aspectRatio === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onChangeAspectRatio(opt.id);
                    if (isMobile) setOpenMenu(null);
                  }}
                  className={`flex items-center justify-between rounded-[5px] border px-3 text-left text-[12.5px] transition-colors ${tapHeight} ${
                    active
                      ? "border-[rgba(243,239,234,0.22)] bg-[#211F1C] font-medium text-[#F3EFEA]"
                      : "border-[rgba(243,239,234,0.07)] bg-[#141312] text-[#A69F95] hover:border-[rgba(243,239,234,0.14)] hover:text-[#F3EFEA]"
                  }`}
                >
                  <span className="font-mono-tabular">{opt.short}</span>
                  <span className="text-[11px] text-[#847D74]">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase">
            Minimum Resolution
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            {(["4k", "2k"] as const).map((tier) => {
              const active = minResolution === tier;
              const labels = getMinResolutionTierLabels(aspectRatio, tier);
              return (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onChangeMinResolution(tier);
                    if (isMobile) setOpenMenu(null);
                  }}
                  className={`flex items-center justify-between rounded-[5px] border px-3 text-[12.5px] transition-colors ${tapHeight} ${
                    active
                      ? "border-[rgba(243,239,234,0.22)] bg-[#211F1C] font-medium text-[#F3EFEA]"
                      : "border-[rgba(243,239,234,0.07)] bg-[#141312] text-[#A69F95] hover:border-[rgba(243,239,234,0.14)] hover:text-[#F3EFEA]"
                  }`}
                >
                  <span className="font-mono-tabular">
                    {labels.primary}
                  </span>
                  <span className="text-[11px] text-[#847D74]">
                    {labels.sub}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const renderFiltersPanelBody = (isMobile: boolean) => {
    const tapHeight = isMobile ? "min-h-[44px]" : "min-h-[32px]";
    const shownTone = toneOverride ?? effectiveTone;

    return (
      <div className="space-y-4">
        {/* Tone */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase">
              Tone
            </span>
            {toneOverride !== null && (
              <button
                type="button"
                onClick={() => onChangeTone(null)}
                className="text-[11px] text-[#847D74] transition-colors hover:text-[#F3EFEA]"
              >
                Auto
              </button>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {TONE_OPTIONS.map((opt) => {
              const active = shownTone === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (toneOverride === opt.id) {
                      onChangeTone(null);
                    } else if (toneOverride === null && opt.id === effectiveTone) {
                      // Clicking the mood's already-active default tone is a clean no-op
                      return;
                    } else {
                      onChangeTone(opt.id);
                    }
                  }}
                  className={`rounded-[5px] border px-2 text-center text-[12px] transition-colors ${tapHeight} ${
                    active
                      ? "border-[rgba(243,239,234,0.22)] bg-[#211F1C] font-medium text-[#F3EFEA]"
                      : "border-[rgba(243,239,234,0.07)] bg-[#141312] text-[#A69F95] hover:border-[rgba(243,239,234,0.14)] hover:text-[#F3EFEA]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 8 Color Swatches */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase">
              Color
            </span>
            {colorOverride && (
              <button
                type="button"
                onClick={() => onChangeColor("")}
                className="text-[11px] text-[#847D74] transition-colors hover:text-[#F3EFEA]"
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {CURATED_COLOR_SWATCHES.map((swatch) => {
              const active =
                colorOverride.toLowerCase() === swatch.hex.toLowerCase();
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  aria-label={`Filter by ${swatch.label}`}
                  aria-pressed={active}
                  title={swatch.label}
                  onClick={() => onChangeColor(active ? "" : swatch.hex)}
                  className={`flex items-center justify-center rounded-full transition-transform hover:scale-110 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#C8A878] ${
                    isMobile ? "h-10 w-10" : "h-7 w-7"
                  }`}
                >
                  <span
                    className={`rounded-full transition-shadow ${
                      isMobile ? "h-6 w-6" : "h-5 w-5"
                    } ${
                      active
                        ? "ring-2 ring-[#C8A878] ring-offset-2 ring-offset-[#181614]"
                        : "ring-1 ring-inset ring-white/15"
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                </button>
              );
            })}
          </div>
        </div>

        {/* Source Picker */}
        <div className="space-y-1.5">
          <label
            htmlFor={isMobile ? "wr-source-mobile" : "wr-source-desktop"}
            className="block text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase"
          >
            Source
          </label>
          <select
            id={isMobile ? "wr-source-mobile" : "wr-source-desktop"}
            value={sourceFilter}
            onChange={(e) => onChangeSource(e.target.value as ProviderId | "all")}
            className={`w-full rounded-[5px] border border-[rgba(243,239,234,0.12)] bg-[#141312] px-3 text-[12.5px] text-[#F3EFEA] focus:border-[rgba(243,239,234,0.28)] focus:outline-none ${
              isMobile ? "h-[44px]" : "h-9"
            }`}
          >
            {SOURCE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id} className="bg-[#181614] text-[#F3EFEA]">
                {opt.label}
              </option>
            ))}
            {keyedAvailable.pexels && (
              <option value="pexels" className="bg-[#181614] text-[#F3EFEA]">
                Pexels
              </option>
            )}
            {keyedAvailable.unsplash && (
              <option value="unsplash" className="bg-[#181614] text-[#F3EFEA]">
                Unsplash
              </option>
            )}
            {keyedAvailable.pixabay && (
              <option value="pixabay" className="bg-[#181614] text-[#F3EFEA]">
                Pixabay
              </option>
            )}
            {keyedAvailable.flickr && (
              <option value="flickr" className="bg-[#181614] text-[#F3EFEA]">
                Flickr
              </option>
            )}
          </select>
        </div>

        {/* Purity */}
        <div className="space-y-2">
          <span className="block text-[11px] font-medium tracking-[0.04em] text-[#847D74] uppercase">
            Purity
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-pressed={!allowSketchy}
              onClick={() => onToggleSketchy(false)}
              className={`rounded-[5px] border px-3 text-[12px] transition-colors ${tapHeight} ${
                !allowSketchy
                  ? "border-[rgba(243,239,234,0.22)] bg-[#211F1C] font-medium text-[#F3EFEA]"
                  : "border-[rgba(243,239,234,0.07)] bg-[#141312] text-[#A69F95] hover:text-[#F3EFEA]"
              }`}
            >
              SFW
            </button>
            <button
              type="button"
              aria-pressed={allowSketchy}
              onClick={() => onToggleSketchy(true)}
              className={`rounded-[5px] border px-3 text-[12px] transition-colors ${tapHeight} ${
                allowSketchy
                  ? "border-[rgba(243,239,234,0.22)] bg-[#211F1C] font-medium text-[#F3EFEA]"
                  : "border-[rgba(243,239,234,0.07)] bg-[#141312] text-[#A69F95] hover:text-[#F3EFEA]"
              }`}
            >
              Relaxed
            </button>
          </div>
        </div>

        {/* 1:1 Pixel Verification Toggle */}
        <div className="border-t border-[rgba(243,239,234,0.07)] pt-3">
          <button
            type="button"
            role="switch"
            aria-checked={strictVerify}
            onClick={() => onToggleStrictVerify(!strictVerify)}
            className={`flex w-full items-center justify-between gap-3 rounded-[5px] px-1 text-left transition-colors ${
              isMobile ? "min-h-[44px]" : "py-1"
            }`}
          >
            <div>
              <div className="text-[12.5px] font-medium text-[#F3EFEA]">
                1:1 pixel verification
              </div>
              <div className="text-[11px] text-[#847D74]">
                Auto-audit open sources; verify others on demand
              </div>
            </div>
            <span
              className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                strictVerify ? "bg-[#F3EFEA]" : "bg-[#2A2724]"
              }`}
            >
              <span
                className={`h-4 w-4 rounded-full transition-transform ${
                  strictVerify
                    ? "translate-x-4 bg-[#11100F]"
                    : "translate-x-0 bg-[#847D74]"
                }`}
              />
            </span>
          </button>
        </div>

        {/* Quiet Review Skipped & Reset Footer */}
        {(skippedCount > 0 || (hasNonDefaultFilters && onResetFilters)) && (
          <div className="flex items-center justify-between gap-2 border-t border-[rgba(243,239,234,0.07)] pt-3">
            {skippedCount > 0 ? (
              <button
                type="button"
                aria-expanded={showSkippedDrawer}
                onClick={() => {
                  onToggleSkippedDrawer();
                  setOpenMenu(null);
                }}
                className={`inline-flex items-center gap-1.5 text-[12px] text-[#A69F95] transition-colors hover:text-[#F3EFEA] ${
                  isMobile ? "min-h-[40px]" : "py-0.5"
                }`}
              >
                {showSkippedDrawer && <Check className="h-3 w-3 text-[#C8A878]" />}
                <span>Review skipped ({skippedCount})</span>
              </button>
            ) : (
              <span />
            )}

            {hasNonDefaultFilters && onResetFilters && (
              <button
                type="button"
                onClick={() => {
                  onResetFilters();
                  setOpenMenu(null);
                }}
                className={`text-[12px] text-[#847D74] transition-colors hover:text-[#F3EFEA] ${
                  isMobile ? "min-h-[40px] px-1" : "py-0.5"
                }`}
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const defaultPillLabel =
    collections.find((c) => c.isCategoryAll || c.isYourMix)?.label ?? "All";

  const isDeterminateProgress =
    typeof curatingProgress === "number" && Number.isFinite(curatingProgress);
  const progressPct = isDeterminateProgress
    ? Math.max(4, Math.min(100, Math.round(curatingProgress * 100)))
    : 100;

  return (
    <div className="relative w-full shrink-0 bg-[#11100F]">
      <div className="mx-auto w-full max-w-[1600px] px-4 sm:px-6 lg:px-10">
        {/* Row 1 (44px desktop / 40px mobile): 6 Unboxed Interest Tabs + 3 Quiet Right Controls */}
        <div className="flex h-10 items-center justify-between gap-2 sm:h-[44px] sm:gap-4">
          {/* Interest Tabs */}
          <div className="relative min-w-0 flex-1">
            <nav
              ref={tabsStripRef}
              aria-label="Discovery interests"
              className="scrollbar-none flex snap-x snap-mandatory items-center gap-5 overflow-x-auto pr-4 sm:gap-6 sm:pr-0"
            >
              {INTEREST_TABS.map((tab) => {
                const isActive =
                  viewMode === "collection" && activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => {
                      setOpenMenu(null);
                      onSelectTab(tab.id);
                    }}
                    className={`relative shrink-0 snap-start whitespace-nowrap border-b-[1.5px] py-2.5 text-[13.5px] transition-colors sm:text-[14px] ${
                      isActive
                        ? "border-[#F3EFEA] font-medium text-[#F3EFEA]"
                        : "border-transparent font-normal text-[#847D74] hover:text-[#F3EFEA]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>

            {tabsOverflowRight && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[#11100F] to-transparent"
              />
            )}
          </div>

          {/* Right-aligned 3 Quiet Triggers: Display, Filters, Shuffle */}
          <div
            ref={controlsWrapRef}
            className="relative flex shrink-0 items-center gap-1 border-l border-[rgba(243,239,234,0.07)] pl-2 sm:gap-1.5 sm:border-l-0 sm:pl-0"
          >
            {/* 1. Display Trigger */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openMenu === "display"}
                aria-haspopup="dialog"
                aria-label={`Display settings (${displaySummary})`}
                title={`Display · ${displaySummary}`}
                onClick={() =>
                  setOpenMenu((prev) => (prev === "display" ? null : "display"))
                }
                className={`inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] transition-colors sm:px-2.5 ${
                  openMenu === "display"
                    ? "bg-[#181614] text-[#F3EFEA]"
                    : "text-[#A69F95] hover:bg-[#181614] hover:text-[#F3EFEA]"
                }`}
              >
                <Monitor className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
                <span className="hidden md:inline">Display</span>
                <span className="font-mono-tabular hidden text-[11.5px] text-[#847D74] sm:inline">
                  {displaySummary}
                </span>
                <ChevronDown
                  className={`hidden h-3 w-3 text-[#847D74] transition-transform sm:inline ${
                    openMenu === "display" ? "rotate-180" : ""
                  }`}
                />
              </button>

              {/* Desktop Display Popover */}
              {openMenu === "display" && (
                <div
                  role="dialog"
                  aria-label="Display settings"
                  className="absolute top-full right-0 z-40 mt-2 hidden w-[290px] rounded-[8px] border border-[rgba(243,239,234,0.14)] bg-[#181614] p-4 shadow-[0_24px_64px_rgba(0,0,0,0.68)] sm:block"
                >
                  {renderDisplayPanelBody(false)}
                </div>
              )}
            </div>

            {/* 2. Filters Trigger (6px brass dot when non-default) */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openMenu === "filters"}
                aria-haspopup="dialog"
                aria-label="Filters"
                title="Filters"
                onClick={() =>
                  setOpenMenu((prev) => (prev === "filters" ? null : "filters"))
                }
                className={`relative inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] transition-colors sm:px-2.5 ${
                  openMenu === "filters"
                    ? "bg-[#181614] text-[#F3EFEA]"
                    : "text-[#A69F95] hover:bg-[#181614] hover:text-[#F3EFEA]"
                }`}
              >
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.6}
                />
                <span className="hidden sm:inline">Filters</span>
                {hasNonDefaultFilters && (
                  <span
                    aria-label="Active filters"
                    className="h-1.5 w-1.5 rounded-full bg-[#C8A878]"
                  />
                )}
              </button>

              {/* Desktop Filters Popover */}
              {openMenu === "filters" && (
                <div
                  role="dialog"
                  aria-label="Gallery filters"
                  className="absolute top-full right-0 z-40 mt-2 hidden w-[328px] rounded-[8px] border border-[rgba(243,239,234,0.14)] bg-[#181614] p-4 shadow-[0_24px_64px_rgba(0,0,0,0.68)] sm:block"
                >
                  {renderFiltersPanelBody(false)}
                </div>
              )}
            </div>

            {/* 3. Shuffle Quiet Trigger */}
            <button
              type="button"
              onClick={onShuffle}
              disabled={shuffling}
              aria-label="Shuffle wallpapers"
              title="Shuffle current view"
              className="inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] text-[#A69F95] transition-colors hover:bg-[#181614] hover:text-[#F3EFEA] disabled:opacity-50 sm:px-2.5"
            >
              <Shuffle
                className={`h-3.5 w-3.5 shrink-0 ${shuffling ? "animate-pulse" : ""}`}
                strokeWidth={1.6}
              />
              <span className="hidden sm:inline">Shuffle</span>
            </button>
          </div>
        </div>

        {/* Row 2 (40px desktop / 38px mobile): Single-Row Horizontal Subcategory & Mood Strip */}
        <div className="relative flex h-[38px] items-center sm:h-10">
          <div
            ref={moodStripRef}
            role="tablist"
            aria-label="Moods & subcategories"
            className="scrollbar-none flex w-full snap-x snap-mandatory items-center gap-1.5 overflow-x-auto pr-8 sm:gap-2"
          >
            {collections.map((col) => {
              const isSelected =
                viewMode === "collection" && activeCollectionId === col.id;
              const isDefaultPill = Boolean(col.isCategoryAll || col.isYourMix);
              const pillTitle =
                isSelected && !isDefaultPill
                  ? `${col.subtitle} (click again for ${defaultPillLabel})`
                  : col.subtitle;
              return (
                <button
                  key={col.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  title={pillTitle}
                  onClick={() => onSelectCollection(col)}
                  className={`shrink-0 snap-start whitespace-nowrap rounded-[5px] border px-2.5 py-1 text-[12.5px] transition-colors sm:px-3 sm:text-[13px] ${
                    isSelected
                      ? "border-[rgba(243,239,234,0.14)] bg-[#181614] font-medium text-[#F3EFEA]"
                      : "border-transparent bg-transparent text-[#847D74] hover:bg-[#181614]/60 hover:text-[#F3EFEA]"
                  }`}
                >
                  {col.label}
                </button>
              );
            })}
          </div>

          {moodOverflowRight && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#11100F] via-[#11100F]/80 to-transparent"
            />
          )}
        </div>

        {/* Conditional Row 3 (0px when inactive): Are.na Back-Breadcrumb + Baymard Removable Filter Chips */}
        {showConditionalRow && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1.5 pb-1 text-[12.5px]">
            {/* Left: Are.na Breadcrumb */}
            {breadcrumbCurrentLabel ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-[#A69F95]">
                {onBreadcrumbBack && breadcrumbBackLabel && (
                  <>
                    <button
                      type="button"
                      onClick={onBreadcrumbBack}
                      className="inline-flex items-center gap-1.5 text-[#A69F95] transition-colors hover:text-[#F3EFEA]"
                    >
                      <ArrowLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} />
                      <span>Back to {breadcrumbBackLabel}</span>
                    </button>
                    <span aria-hidden="true" className="text-[#5C5750]">
                      ·
                    </span>
                  </>
                )}
                <span className="truncate font-medium text-[#F3EFEA]">
                  {breadcrumbCurrentLabel}
                </span>
                {!breadcrumbBackLabel && onBreadcrumbBack && (
                  <button
                    type="button"
                    onClick={onBreadcrumbBack}
                    aria-label="Clear view"
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-[#847D74] transition-colors hover:text-[#F3EFEA]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <div />
            )}

            {/* Right: Baymard Removable Active Filter Chips */}
            {activeFilterChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={chip.onRemove}
                    aria-label={`Remove ${chip.label} filter`}
                    className="inline-flex items-center gap-1.5 rounded-[4px] border border-[rgba(243,239,234,0.12)] bg-[#181614] px-2 py-0.5 text-[12px] text-[#F3EFEA] transition-colors hover:border-[rgba(243,239,234,0.24)] hover:bg-[#211F1C]"
                  >
                    {chip.swatchHex && (
                      <span
                        className="h-2.5 w-2.5 rounded-full ring-1 ring-inset ring-white/25"
                        style={{ backgroundColor: chip.swatchHex }}
                      />
                    )}
                    <span>{chip.label}</span>
                    <X className="h-3 w-3 text-[#847D74]" />
                  </button>
                ))}
                {onResetFilters && activeFilterChips.length >= 2 && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="px-1.5 py-0.5 text-[12px] text-[#847D74] transition-colors hover:text-[#F3EFEA]"
                  >
                    Reset
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 1.5px Warm-Brass Curation Progress Hairline flush along bottom */}
      <div
        aria-hidden={!isCurating}
        role={isCurating ? "progressbar" : undefined}
        aria-label={isCurating ? "Curating wallpapers" : undefined}
        aria-valuemin={isCurating ? 0 : undefined}
        aria-valuemax={isCurating ? 100 : undefined}
        aria-valuenow={
          isCurating && isDeterminateProgress ? progressPct : undefined
        }
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] overflow-hidden bg-white/[0.04] transition-opacity duration-500 ease-out ${
          isCurating ? "opacity-100" : "opacity-0"
        }`}
      >
        {isCurating && !isDeterminateProgress ? (
          <div className="wr-brass-indeterminate h-full bg-gradient-to-r from-transparent via-[#C8A878]/75 to-transparent" />
        ) : (
          <div
            className="h-full bg-[#C8A878]/70 transition-[width] duration-500 ease-out"
            style={{ width: isCurating ? `${progressPct}%` : "100%" }}
          />
        )}
      </div>

      {/* Mobile Native-Feeling Bottom Sheets (< 640px) with 44px Tap Targets */}
      {openMenu && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={openMenu === "display" ? "Display settings" : "Gallery filters"}
        >
          <div
            className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
            onClick={() => setOpenMenu(null)}
          />
          <div className="relative max-h-[82vh] w-full overflow-y-auto rounded-t-[12px] border-t border-[rgba(243,239,234,0.14)] bg-[#181614] px-4 pt-3 pb-7 shadow-[0_-18px_48px_rgba(0,0,0,0.75)]">
            <div
              aria-hidden="true"
              className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/15"
            />
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-serif text-[18px] font-normal text-[#F3EFEA]">
                {openMenu === "display" ? "Display" : "Filters"}
              </h2>
              <button
                type="button"
                aria-label="Close panel"
                onClick={() => setOpenMenu(null)}
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#A69F95] hover:bg-[#211F1C] hover:text-[#F3EFEA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {openMenu === "display"
              ? renderDisplayPanelBody(true)
              : renderFiltersPanelBody(true)}
          </div>
        </div>
      )}
    </div>
  );
}
