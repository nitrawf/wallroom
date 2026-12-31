"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Aperture,
  ArrowLeft,
  Box,
  Check,
  ChevronDown,
  Compass,
  Contrast,
  Monitor,
  MoonStar,
  Palette,
  Shuffle,
  SlidersHorizontal,
  Smartphone,
  X,
  type LucideIcon,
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

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface SlidingIndicator {
  left: number;
  width: number;
  top: number;
  height: number;
  visible: boolean;
  animate: boolean;
}

const EMPTY_INDICATOR: SlidingIndicator = {
  left: 0,
  width: 0,
  top: 0,
  height: 0,
  visible: false,
  animate: false,
};

interface TabChromaticStyle {
  icon: LucideIcon;
  iconColorVar: string;
  lineVar: string;
  haloVar: string;
  glowVar: string;
}

const TAB_CHROMATIC_META: Record<InterestTabId, TabChromaticStyle> = {
  "for-you": {
    icon: Compass,
    iconColorVar: "var(--tab-for-you-icon)",
    lineVar: "var(--tab-for-you-line)",
    haloVar: "var(--tab-for-you-halo)",
    glowVar: "var(--tab-for-you-glow)",
  },
  photo: {
    icon: Aperture,
    iconColorVar: "var(--tab-photo-icon)",
    lineVar: "var(--tab-photo-line)",
    haloVar: "var(--tab-photo-halo)",
    glowVar: "var(--tab-photo-glow)",
  },
  anime: {
    icon: MoonStar,
    iconColorVar: "var(--tab-anime-icon)",
    lineVar: "var(--tab-anime-line)",
    haloVar: "var(--tab-anime-halo)",
    glowVar: "var(--tab-anime-glow)",
  },
  art: {
    icon: Palette,
    iconColorVar: "var(--tab-art-icon)",
    lineVar: "var(--tab-art-line)",
    haloVar: "var(--tab-art-halo)",
    glowVar: "var(--tab-art-glow)",
  },
  digital: {
    icon: Box,
    iconColorVar: "var(--tab-digital-icon)",
    lineVar: "var(--tab-digital-line)",
    haloVar: "var(--tab-digital-halo)",
    glowVar: "var(--tab-digital-glow)",
  },
  oled: {
    icon: Contrast,
    iconColorVar: "var(--tab-oled-icon)",
    lineVar: "var(--tab-oled-line)",
    haloVar: "var(--tab-oled-halo)",
    glowVar: "var(--tab-oled-glow)",
  },
};

interface MoodDotSpec {
  color: string;
  isOled?: boolean;
}

const MOOD_DOT_PALETTE: Record<string, MoodDotSpec> = {
  // For You
  "for-you-quiet-fog": { color: "#94B4C6" },
  "for-you-after-rain": { color: "#7E6BF2" },
  "for-you-twilight-skies": { color: "#8E7BFF" },
  "for-you-museum-quiet": { color: "#C8A878" },
  "for-you-obsidian-form": { color: "#E4E4E7", isOled: true },
  "for-you-deep-cosmos": { color: "#4A8BFF" },
  "for-you-warm-paper": { color: "#DFC49C" },

  // Photography
  "photo-nordic-mist": { color: "#8FB3C7" },
  "photo-brutalist-concrete": { color: "#8E939C" },
  "photo-midnight-tokyo": { color: "#A855F7" },
  "photo-desert-sculptures": { color: "#D99B5E" },
  "photo-deep-forest": { color: "#3B825D" },
  "photo-aerial-ocean": { color: "#2B9EB3" },
  "photo-webb-cosmos": { color: "#4F8BFF" },
  "photo-silver-monochrome": { color: "#C4C6CC" },

  // Anime
  "anime-shinkai-skies": { color: "#5BB5F9" },
  "anime-starlit-moescape": { color: "#6E6FF2" },
  "anime-rainy-windows": { color: "#6E95B8" },
  "anime-painted-countryside": { color: "#65B36E" },
  "anime-neo-tokyo-night": { color: "#E056C1" },
  "anime-sakura-seasons": { color: "#F48FB1" },
  "anime-golden-hour": { color: "#F2A74B" },
  "anime-quiet-winter": { color: "#B8DCF5" },

  // Fine Art
  "art-impressionist-light": { color: "#B8A4D6" },
  "art-edo-woodblocks": { color: "#3C6E9C" },
  "art-stormy-seascapes": { color: "#4B7A8C" },
  "art-dutch-golden-skies": { color: "#C89B54" },
  "art-painted-nocturnes": { color: "#4D6A9E" },
  "art-ink-wash": { color: "#8B8A86" },
  "art-watercolor-studies": { color: "#E09D92" },

  // Digital & 3D
  "digital-sculpted-glass": { color: "#67D4F5" },
  "digital-minimalist-horizons": { color: "#D98494" },
  "digital-scifi-megastructures": { color: "#5BA3BA" },
  "digital-bauhaus-geometry": { color: "#DE5846" },
  "digital-retro-synthwave": { color: "#C84CF0" },
  "digital-painted-worlds": { color: "#4AA69B" },
  "digital-soft-gradients": { color: "#A98CFA" },

  // OLED Black (pure obsidian core with luminous mood-matched rim)
  "oled-pure-minimal": { color: "#E4E4E7", isOled: true },
  "oled-deep-space-void": { color: "#5B9BFF", isOled: true },
  "oled-obsidian-3d": { color: "#7DD3FC", isOled: true },
  "oled-noir-architecture": { color: "#A1A1AA", isOled: true },
  "oled-anime-shadows": { color: "#D896FF", isOled: true },
  "oled-dark-botanicals": { color: "#4ADE80", isOled: true },
  "oled-night-peaks": { color: "#93C5FD", isOled: true },
};

function getMoodDotSpec(col: CuratedCollection): MoodDotSpec {
  const mapped = MOOD_DOT_PALETTE[col.id];
  if (mapped) return mapped;
  if (col.tab === "oled" || col.recipe.tone === "oled") {
    return { color: "#D4D4D8", isOled: true };
  }
  if (col.recipe.colorHex && col.recipe.colorHex !== "#000000") {
    return { color: col.recipe.colorHex };
  }
  switch (col.tab) {
    case "photo":
      return { color: "#4FD8C8" };
    case "anime":
      return { color: "#F48FB1" };
    case "art":
      return { color: "#D4B281" };
    case "digital":
      return { color: "#38BDF8" };
    default:
      return { color: "#8FA8FF" };
  }
}

function buildStripMaskStyle(
  overflowLeft: boolean,
  overflowRight: boolean
): React.CSSProperties | undefined {
  if (overflowLeft && overflowRight) {
    const mask =
      "linear-gradient(to right, transparent, black 20px, black calc(100% - 28px), transparent)";
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  if (overflowRight) {
    const mask = "linear-gradient(to right, black calc(100% - 28px), transparent)";
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  if (overflowLeft) {
    const mask = "linear-gradient(to right, transparent, black 20px, black)";
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  return undefined;
}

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
  shuffleSignal?: number;

  // Inline status indicator rendered cleanly on the right end of Row 2 (Mood Strip)
  statusIndicator?: React.ReactNode;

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
  shuffleSignal = 0,
  statusIndicator,
  isCurating = false,
  curatingProgress,
}: DiscoveryNavProps) {
  const [openMenu, setOpenMenu] = useState<"display" | "filters" | null>(null);
  const [spinKey, setSpinKey] = useState(0);
  const effectiveSpinKey = spinKey + shuffleSignal;

  const [moodOverflowLeft, setMoodOverflowLeft] = useState(false);
  const [moodOverflowRight, setMoodOverflowRight] = useState(false);
  const [tabsOverflowLeft, setTabsOverflowLeft] = useState(false);
  const [tabsOverflowRight, setTabsOverflowRight] = useState(false);

  const [tabsIndicator, setTabsIndicator] =
    useState<SlidingIndicator>(EMPTY_INDICATOR);
  const [moodIndicator, setMoodIndicator] =
    useState<SlidingIndicator>(EMPTY_INDICATOR);

  const controlsWrapRef = useRef<HTMLDivElement>(null);
  const moodStripRef = useRef<HTMLDivElement>(null);
  const tabsStripRef = useRef<HTMLElement>(null);
  const tabBtnRefs = useRef<Map<InterestTabId, HTMLButtonElement>>(new Map());
  const moodBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const tabsInitializedRef = useRef(false);
  const moodInitializedRef = useRef(false);

  const activeTabMeta = TAB_CHROMATIC_META[activeTab];

  // Measure Row 1 sliding glass pill geometry
  const measureTabsIndicator = useCallback(() => {
    const strip = tabsStripRef.current;
    if (!strip || viewMode !== "collection") {
      setTabsIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev
      );
      return;
    }
    const btn = tabBtnRefs.current.get(activeTab);
    if (!btn) {
      setTabsIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev
      );
      return;
    }
    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    const top = btn.offsetTop;
    const height = btn.offsetHeight;

    const shouldAnimate = tabsInitializedRef.current;
    setTabsIndicator((prev) => {
      if (
        prev.left === left &&
        prev.width === width &&
        prev.top === top &&
        prev.height === height &&
        prev.visible === true &&
        prev.animate === shouldAnimate
      ) {
        return prev;
      }
      return {
        left,
        width,
        top,
        height,
        visible: true,
        animate: shouldAnimate,
      };
    });

    if (!tabsInitializedRef.current && width > 0) {
      window.requestAnimationFrame(() => {
        tabsInitializedRef.current = true;
        setTabsIndicator((prev) =>
          prev.animate ? prev : { ...prev, animate: true }
        );
      });
    }
  }, [activeTab, viewMode]);

  // Measure Row 2 sliding frosted pill geometry
  const measureMoodIndicator = useCallback(() => {
    const strip = moodStripRef.current;
    if (!strip || viewMode !== "collection") {
      setMoodIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev
      );
      return;
    }
    const btn = moodBtnRefs.current.get(activeCollectionId);
    if (!btn) {
      setMoodIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev
      );
      return;
    }
    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    const top = btn.offsetTop;
    const height = btn.offsetHeight;

    const shouldAnimate = moodInitializedRef.current;
    setMoodIndicator((prev) => {
      if (
        prev.left === left &&
        prev.width === width &&
        prev.top === top &&
        prev.height === height &&
        prev.visible === true &&
        prev.animate === shouldAnimate
      ) {
        return prev;
      }
      return {
        left,
        width,
        top,
        height,
        visible: true,
        animate: shouldAnimate,
      };
    });

    if (!moodInitializedRef.current && width > 0) {
      window.requestAnimationFrame(() => {
        moodInitializedRef.current = true;
        setMoodIndicator((prev) =>
          prev.animate ? prev : { ...prev, animate: true }
        );
      });
    }
  }, [activeCollectionId, viewMode]);

  // Keep active subcategory visible when switching primary interest tab
  useEffect(() => {
    const strip = moodStripRef.current;
    if (!strip) return;
    const activeBtn = moodBtnRefs.current.get(activeCollectionId);
    if (!activeBtn) {
      strip.scrollLeft = 0;
      return;
    }
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    if (
      btnLeft < strip.scrollLeft ||
      btnRight > strip.scrollLeft + strip.clientWidth
    ) {
      strip.scrollLeft = Math.max(0, btnLeft - 16);
    }
  }, [activeTab, activeCollectionId]);

  // Keep Row 1 indicator synchronized across tab, viewMode, resize, and webfont load
  useIsomorphicLayoutEffect(() => {
    measureTabsIndicator();

    const strip = tabsStripRef.current;
    const activeBtn = tabBtnRefs.current.get(activeTab);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        measureTabsIndicator();
      });
      if (strip) ro.observe(strip);
      if (activeBtn) ro.observe(activeBtn);
    }

    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measureTabsIndicator();
      });
    }

    window.addEventListener("resize", measureTabsIndicator, { passive: true });
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener("resize", measureTabsIndicator);
    };
  }, [activeTab, measureTabsIndicator, viewMode]);

  // Keep Row 2 indicator synchronized across subcategory, tab, collections, resize, and webfont load
  useIsomorphicLayoutEffect(() => {
    measureMoodIndicator();

    const strip = moodStripRef.current;
    const activeBtn = moodBtnRefs.current.get(activeCollectionId);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        measureMoodIndicator();
      });
      if (strip) ro.observe(strip);
      if (activeBtn) ro.observe(activeBtn);
    }

    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measureMoodIndicator();
      });
    }

    window.addEventListener("resize", measureMoodIndicator, { passive: true });
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener("resize", measureMoodIndicator);
    };
  }, [activeCollectionId, activeTab, collections, measureMoodIndicator, viewMode]);

  // Close desktop popovers / mobile sheets on Escape or outside mousedown
  useEffect(() => {
    if (!openMenu) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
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

  // Track horizontal scroll overflow for seamless CSS mask-image edge fades
  useEffect(() => {
    const checkOverflow = () => {
      const moodEl = moodStripRef.current;
      if (moodEl) {
        setMoodOverflowLeft(moodEl.scrollLeft > 8);
        setMoodOverflowRight(
          moodEl.scrollWidth - moodEl.clientWidth - moodEl.scrollLeft > 8
        );
      }
      const tabsEl = tabsStripRef.current;
      if (tabsEl) {
        setTabsOverflowLeft(tabsEl.scrollLeft > 8);
        setTabsOverflowRight(
          tabsEl.scrollWidth - tabsEl.clientWidth - tabsEl.scrollLeft > 8
        );
      }
    };

    checkOverflow();
    const moodEl = moodStripRef.current;
    const tabsEl = tabsStripRef.current;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(checkOverflow);
      if (moodEl) ro.observe(moodEl);
      if (tabsEl) ro.observe(tabsEl);
    }
    moodEl?.addEventListener("scroll", checkOverflow, { passive: true });
    tabsEl?.addEventListener("scroll", checkOverflow, { passive: true });
    window.addEventListener("resize", checkOverflow, { passive: true });
    return () => {
      ro?.disconnect();
      moodEl?.removeEventListener("scroll", checkOverflow);
      tabsEl?.removeEventListener("scroll", checkOverflow);
      window.removeEventListener("resize", checkOverflow);
    };
  }, [activeTab, collections.length]);

  const handleShuffleClick = useCallback(() => {
    setSpinKey((k) => k + 1);
    onShuffle();
  }, [onShuffle]);

  const showConditionalRow =
    Boolean(breadcrumbCurrentLabel) || activeFilterChips.length > 0;

  const resSummaryLabel = getMinResolutionTierLabels(aspectRatio, minResolution).summary;
  const displaySummary = `${aspectShortLabel(aspectRatio)} · ${resSummaryLabel}`;

  const tabsMaskStyle = buildStripMaskStyle(tabsOverflowLeft, tabsOverflowRight);
  const moodMaskStyle = buildStripMaskStyle(moodOverflowLeft, moodOverflowRight);

  const renderDisplayPanelBody = (isMobile: boolean) => {
    const tapHeight = isMobile ? "min-h-[44px]" : "min-h-[34px]";
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
              Aspect Ratio
            </span>
            <button
              type="button"
              onClick={() => {
                onMatchMyScreen();
                setOpenMenu(null);
              }}
              className={`wr-press inline-flex items-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--accent-brass)] hover:bg-[var(--bg-chip)] ${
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
                  className={`wr-press flex items-center justify-between rounded-[9px] border px-3 text-left text-[12.5px] ${tapHeight} ${
                    active
                      ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-chip)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="font-mono-tabular">{opt.short}</span>
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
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
                  className={`wr-press flex items-center justify-between rounded-[9px] border px-3 text-left text-[12.5px] ${tapHeight} ${
                    active
                      ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-chip)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="font-mono-tabular">{labels.primary}</span>
                  <span className="text-[11px] text-[var(--ink-muted)]">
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
            <span className="text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
              Tone
            </span>
            {toneOverride !== null && (
              <button
                type="button"
                onClick={() => onChangeTone(null)}
                className="wr-press text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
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
                      return;
                    } else {
                      onChangeTone(opt.id);
                    }
                  }}
                  className={`wr-press rounded-[8px] border px-2 text-center text-[12px] ${tapHeight} ${
                    active
                      ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-chip)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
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
            <span className="text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
              Color
            </span>
            {colorOverride && (
              <button
                type="button"
                onClick={() => onChangeColor("")}
                className="wr-press text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                Clear
              </button>
            )}
          </div>
          <div
            className={
              isMobile
                ? "grid grid-cols-8 gap-1.5"
                : "flex flex-wrap items-center gap-2"
            }
          >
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
                  className={`wr-press flex items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80 ${
                    isMobile ? "h-10 w-full" : "h-7 w-7"
                  }`}
                >
                  <span
                    className={`rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.22)] transition-shadow ${
                      isMobile ? "h-6 w-6" : "h-5 w-5"
                    } ${
                      active
                        ? "ring-2 ring-[var(--accent-brass)] ring-offset-2 ring-offset-[var(--bg-surface)]"
                        : "ring-1 ring-inset ring-[var(--border-visible)]"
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
            className="block text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase"
          >
            Source
          </label>
          <div className="relative">
            <select
              id={isMobile ? "wr-source-mobile" : "wr-source-desktop"}
              value={sourceFilter}
              onChange={(e) => onChangeSource(e.target.value as ProviderId | "all")}
              className={`wr-glass-pill w-full cursor-pointer appearance-none rounded-[10px] pl-3 pr-9 font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-visible)] focus:border-[var(--accent-brass)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/75 ${
                isMobile ? "h-[44px] text-[16px]" : "h-9 text-[12.5px]"
              }`}
            >
              {SOURCE_OPTIONS.map((opt) => (
                <option
                  key={opt.id}
                  value={opt.id}
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  {opt.label}
                </option>
              ))}
              {keyedAvailable.pexels && (
                <option
                  value="pexels"
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  Pexels
                </option>
              )}
              {keyedAvailable.unsplash && (
                <option
                  value="unsplash"
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  Unsplash
                </option>
              )}
              {keyedAvailable.pixabay && (
                <option
                  value="pixabay"
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  Pixabay
                </option>
              )}
              {keyedAvailable.flickr && (
                <option
                  value="flickr"
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  Flickr
                </option>
              )}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
              strokeWidth={1.75}
            />
          </div>
        </div>

        {/* Purity */}
        <div className="space-y-2">
          <span className="block text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
            Purity
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-pressed={!allowSketchy}
              onClick={() => onToggleSketchy(false)}
              className={`wr-press rounded-[8px] border px-3 text-[12px] ${tapHeight} ${
                !allowSketchy
                  ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-chip)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
              }`}
            >
              SFW
            </button>
            <button
              type="button"
              aria-pressed={allowSketchy}
              onClick={() => onToggleSketchy(true)}
              className={`wr-press rounded-[8px] border px-3 text-[12px] ${tapHeight} ${
                allowSketchy
                  ? "wr-glass-active-pill font-medium text-[var(--ink-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-chip)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Relaxed
            </button>
          </div>
        </div>

        {/* Strict Pixel Quality Toggle */}
        <div className="border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            role="switch"
            aria-checked={strictVerify}
            onClick={() => onToggleStrictVerify(!strictVerify)}
            className={`wr-press flex w-full items-center justify-between gap-3 rounded-[8px] px-1 text-left ${
              isMobile ? "min-h-[44px]" : "py-1"
            }`}
          >
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                Strict pixel quality
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Inspect native pixels in preview &amp; hide borderline matches
              </div>
            </div>
            <span
              className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ${
                strictVerify
                  ? "bg-[var(--cta-bg)]"
                  : "bg-[var(--border-visible)]"
              }`}
            >
              <span
                className={`h-4 w-4 rounded-full transition-transform duration-200 ${
                  strictVerify
                    ? "translate-x-4 bg-[var(--cta-ink)]"
                    : "translate-x-0 bg-[var(--ink-secondary)]"
                }`}
              />
            </span>
          </button>
        </div>

        {/* Quiet Review Skipped & Reset Footer */}
        {(skippedCount > 0 || (hasNonDefaultFilters && onResetFilters)) && (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            {skippedCount > 0 ? (
              <button
                type="button"
                aria-expanded={showSkippedDrawer}
                onClick={() => {
                  onToggleSkippedDrawer();
                  setOpenMenu(null);
                }}
                className={`wr-press inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] ${
                  isMobile ? "min-h-[40px]" : "py-0.5"
                }`}
              >
                {showSkippedDrawer && (
                  <Check className="h-3 w-3 text-[var(--accent-brass)]" />
                )}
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
                className={`wr-press text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] ${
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
    <>
      <div className="relative z-20 w-full shrink-0 border-b border-[var(--border-subtle)] bg-transparent pt-1 pb-1 transition-colors duration-200 sm:pt-1.5 sm:pb-1.5">
        <div className="mx-auto w-full max-w-[1600px] px-3.5 sm:px-6 lg:px-10">
          {/* Row 1 (44px desktop / 42px mobile): Sculptural Category Tabs with Micro-Icons & Chromatic Liquid-Glass Pill + Utility Cluster */}
          <div className="flex h-[42px] items-center justify-between gap-2 sm:h-[46px] sm:gap-4">
            {/* Category Tabs with CSS mask-image overflow fade */}
            <div className="relative min-w-0 flex-1" style={tabsMaskStyle}>
              <nav
                ref={tabsStripRef}
                aria-label="Discovery interests"
                className="scrollbar-none relative flex h-[42px] snap-x snap-mandatory items-center gap-1 overflow-x-auto pr-4 sm:h-[46px] sm:gap-1.5 sm:pr-0"
              >
                {/* Spring-gliding liquid-glass active pill with morphing category-matched chromatic radial halo & glow underline */}
                <span
                  aria-hidden="true"
                  className="wr-glass-active-pill pointer-events-none absolute left-0 z-0 overflow-hidden rounded-[11px]"
                  style={{
                    top: tabsIndicator.top,
                    height: tabsIndicator.height,
                    width: tabsIndicator.width,
                    transform: `translate3d(${tabsIndicator.left}px, 0, 0)`,
                    opacity: tabsIndicator.visible ? 1 : 0,
                    transition: tabsIndicator.animate
                      ? "transform 340ms cubic-bezier(0.22, 1, 0.36, 1), width 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease"
                      : "opacity 200ms ease",
                  }}
                >
                  {/* Soft bottom-centered category chromatic radial halo */}
                  <span
                    className="pointer-events-none absolute inset-0 rounded-[inherit] transition-[background] duration-300"
                    style={{ background: activeTabMeta.haloVar }}
                  />
                  {/* Luminous category-matched chromatic glow underline */}
                  <span
                    className="pointer-events-none absolute inset-x-2.5 bottom-[1px] h-[2px] rounded-full transition-[background,box-shadow] duration-300"
                    style={{
                      background: activeTabMeta.lineVar,
                      boxShadow: activeTabMeta.glowVar,
                    }}
                  />
                </span>

                {INTEREST_TABS.map((tab) => {
                  const isActive =
                    viewMode === "collection" && activeTab === tab.id;
                  const meta = TAB_CHROMATIC_META[tab.id];
                  const TabIcon = meta.icon;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        if (el) tabBtnRefs.current.set(tab.id, el);
                        else tabBtnRefs.current.delete(tab.id);
                      }}
                      type="button"
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => {
                        setOpenMenu(null);
                        onSelectTab(tab.id);
                      }}
                      className={`wr-press group relative z-10 inline-flex shrink-0 snap-start items-center gap-1.5 whitespace-nowrap rounded-[11px] px-2.5 py-1.5 text-[13px] sm:gap-2 sm:px-3.5 sm:py-1.5 sm:text-[13.5px] ${
                        isActive
                          ? "font-medium text-[var(--ink-primary)]"
                          : "font-normal text-[var(--ink-muted)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <TabIcon
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 transition-colors duration-200"
                        strokeWidth={isActive ? 2 : 1.7}
                        style={{
                          color: isActive ? meta.iconColorVar : undefined,
                        }}
                      />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Right Utility Cluster: Glass Display & Filters Pills + Tactile Brass-Accent Shuffle Pill */}
            <div
              ref={controlsWrapRef}
              className="relative flex shrink-0 items-center gap-1.5 pl-1 sm:gap-2 sm:pl-0"
            >
              {/* 1. Display Glass Pill */}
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
                  className={`wr-press wr-press-sm inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full text-[12px] sm:h-[33px] sm:w-auto sm:px-3 sm:text-[12.5px] ${
                    openMenu === "display"
                      ? "wr-glass-active-pill text-[var(--ink-primary)]"
                      : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {aspectRatio === "9:19.5" ? (
                    <Smartphone className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                  ) : (
                    <Monitor className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} />
                  )}
                  <span className="hidden md:inline">Display</span>
                  <span className="font-mono-tabular hidden text-[11px] text-[var(--ink-muted)] sm:inline">
                    {displaySummary}
                  </span>
                  <ChevronDown
                    className={`hidden h-3 w-3 text-[var(--ink-muted)] transition-transform duration-200 sm:inline ${
                      openMenu === "display" ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {/* Desktop Display Popover */}
                {openMenu === "display" && (
                  <div
                    role="dialog"
                    aria-label="Display settings"
                    className="wr-popover-enter wr-sheet-surface absolute top-full right-0 z-40 mt-2 hidden w-[296px] rounded-[15px] p-4 sm:block"
                  >
                    {renderDisplayPanelBody(false)}
                  </div>
                )}
              </div>

              {/* 2. Filters Glass Pill (6px luminous brass dot when non-default) */}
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
                  className={`wr-press wr-press-sm relative inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full text-[12px] sm:h-[33px] sm:w-auto sm:px-3 sm:text-[12.5px] ${
                    openMenu === "filters"
                      ? "wr-glass-active-pill text-[var(--ink-primary)]"
                      : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <SlidersHorizontal
                    className="h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.65}
                  />
                  <span className="hidden sm:inline">Filters</span>
                  {hasNonDefaultFilters && (
                    <span
                      aria-label="Active filters"
                      className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-brass)] shadow-[0_0_7px_var(--accent-brass)] sm:static"
                    />
                  )}
                </button>

                {/* Desktop Filters Popover */}
                {openMenu === "filters" && (
                  <div
                    role="dialog"
                    aria-label="Gallery filters"
                    className="wr-popover-enter wr-sheet-surface absolute top-full right-0 z-40 mt-2 hidden w-[334px] rounded-[15px] p-4 sm:block"
                  >
                    {renderFiltersPanelBody(false)}
                  </div>
                )}
              </div>

              {/* 3. Dedicated Unmistakable Tactile Brass-Accent Shuffle Pill */}
              <button
                type="button"
                onClick={handleShuffleClick}
                disabled={shuffling}
                aria-label="Shuffle fresh wallpapers"
                aria-busy={shuffling || undefined}
                title="Shuffle fresh wallpapers (R)"
                className="wr-press wr-press-sm wr-glass-active-pill group inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-brass)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80 disabled:cursor-wait disabled:opacity-60 sm:h-[33px] sm:w-auto sm:px-3.5"
              >
                <span
                  className={`inline-flex shrink-0 ${
                    shuffling ? "animate-pulse motion-reduce:animate-none" : ""
                  }`}
                >
                  <Shuffle
                    key={effectiveSpinKey}
                    className={`h-3.5 w-3.5 text-[var(--accent-brass)] transition-transform duration-200 group-hover:scale-105 ${
                      effectiveSpinKey > 0 ? "wr-spin-once" : ""
                    }`}
                    strokeWidth={1.9}
                  />
                </span>
                <span className="hidden sm:inline">Shuffle</span>
              </button>
            </div>
          </div>

          {/* Row 2 (38px mobile / 40px desktop): Subcategory & Mood Pills + Inline Live Curation Status */}
          <div className="flex h-[38px] items-center justify-between gap-2 sm:h-[40px] sm:gap-3">
            <div
              className="relative flex h-full min-w-0 flex-1 items-center"
              style={moodMaskStyle}
            >
              <div
                ref={moodStripRef}
                role="tablist"
                aria-label="Moods & subcategories"
                className="scrollbar-none relative flex h-full w-full snap-x snap-mandatory items-center gap-1 overflow-x-auto pr-6 sm:gap-1.5"
              >
                {/* Spring-gliding frosted liquid-glass subcategory capsule */}
                <span
                  aria-hidden="true"
                  className="wr-glass-active-pill pointer-events-none absolute left-0 z-0 rounded-full"
                  style={{
                    top: moodIndicator.top,
                    height: moodIndicator.height,
                    width: moodIndicator.width,
                    transform: `translate3d(${moodIndicator.left}px, 0, 0)`,
                    opacity: moodIndicator.visible ? 1 : 0,
                    transition: moodIndicator.animate
                      ? "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), width 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease"
                      : "opacity 200ms ease",
                  }}
                />

                {collections.map((col) => {
                  const isSelected =
                    viewMode === "collection" && activeCollectionId === col.id;
                  const isDefaultPill = Boolean(col.isCategoryAll || col.isYourMix);
                  const dot = isDefaultPill ? null : getMoodDotSpec(col);
                  const pillTitle =
                    isSelected && !isDefaultPill
                      ? `${col.subtitle} (click again for ${defaultPillLabel})`
                      : col.subtitle;
                  return (
                    <button
                      key={col.id}
                      ref={(el) => {
                        if (el) moodBtnRefs.current.set(col.id, el);
                        else moodBtnRefs.current.delete(col.id);
                      }}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      title={pillTitle}
                      onClick={() => onSelectCollection(col)}
                      className={`wr-press relative z-10 inline-flex shrink-0 snap-start items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12.5px] sm:px-3 sm:text-[12.5px] ${
                        isSelected
                          ? "font-medium text-[var(--ink-primary)]"
                          : "font-normal text-[var(--ink-muted)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {dot && (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full transition-transform duration-200"
                          style={
                            dot.isOled
                              ? {
                                  backgroundColor: "#060609",
                                  boxShadow: isSelected
                                    ? `0 0 0 1.35px ${dot.color}, 0 0 8px ${dot.color}88`
                                    : `0 0 0 1.25px ${dot.color}`,
                                }
                              : {
                                  backgroundColor: dot.color,
                                  boxShadow: isSelected
                                    ? `0 0 8px ${dot.color}99, inset 0 0 0 0.5px rgba(255,255,255,0.28)`
                                    : "inset 0 0 0 0.5px rgba(255,255,255,0.2)",
                                }
                          }
                        />
                      )}
                      <span>{col.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {statusIndicator && (
              <div className="hidden shrink-0 items-center gap-2 pl-0.5 sm:flex">
                {statusIndicator}
              </div>
            )}
          </div>

          {/* Conditional Row 3 (0px when inactive): Are.na Back-Breadcrumb + Baymard Removable Filter Chips */}
          {showConditionalRow && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1.5 pb-1 text-[12.5px]">
              {/* Left: Are.na Breadcrumb */}
              {breadcrumbCurrentLabel ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-[var(--ink-secondary)]">
                  {onBreadcrumbBack && breadcrumbBackLabel && (
                    <>
                      <button
                        type="button"
                        onClick={onBreadcrumbBack}
                        className="wr-press inline-flex items-center gap-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      >
                        <ArrowLeft
                          className="h-3.5 w-3.5 shrink-0"
                          strokeWidth={1.65}
                        />
                        <span>Back to {breadcrumbBackLabel}</span>
                      </button>
                      <span
                        aria-hidden="true"
                        className="text-[var(--ink-faint)]"
                      >
                        ·
                      </span>
                    </>
                  )}
                  <span className="truncate font-medium text-[var(--ink-primary)]">
                    {breadcrumbCurrentLabel}
                  </span>
                  {!breadcrumbBackLabel && onBreadcrumbBack && (
                    <button
                      type="button"
                      onClick={onBreadcrumbBack}
                      aria-label="Clear view"
                      className="wr-press wr-press-sm inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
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
                      className="wr-press wr-glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] text-[var(--ink-primary)]"
                    >
                      {chip.swatchHex && (
                        <span
                          className="h-2.5 w-2.5 rounded-full ring-1 ring-inset ring-[var(--border-visible)]"
                          style={{ backgroundColor: chip.swatchHex }}
                        />
                      )}
                      <span>{chip.label}</span>
                      <X className="h-3 w-3 text-[var(--ink-muted)]" />
                    </button>
                  ))}
                  {onResetFilters && activeFilterChips.length >= 2 && (
                    <button
                      type="button"
                      onClick={onResetFilters}
                      className="wr-press px-1.5 py-0.5 text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    >
                      Reset
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 1.5px Warm-Brass Curation Verification Progress Hairline flush along bottom */}
        <div
          aria-hidden={!isCurating}
          role={isCurating ? "progressbar" : undefined}
          aria-label={isCurating ? "Curating wallpapers" : undefined}
          aria-valuemin={isCurating ? 0 : undefined}
          aria-valuemax={isCurating ? 100 : undefined}
          aria-valuenow={
            isCurating && isDeterminateProgress ? progressPct : undefined
          }
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] overflow-hidden bg-[var(--border-subtle)] transition-opacity duration-500 ease-out ${
            isCurating ? "opacity-100" : "opacity-0"
          }`}
        >
          {isCurating && !isDeterminateProgress ? (
            <div className="wr-brass-indeterminate h-full bg-gradient-to-r from-transparent via-[var(--accent-brass)] to-transparent" />
          ) : (
            <div
              className="h-full bg-gradient-to-r from-[var(--accent-brass)]/75 via-[var(--accent-brass)] to-[var(--ink-primary)]/80 transition-[width] duration-500 ease-out"
              style={{ width: isCurating ? `${progressPct}%` : "100%" }}
            />
          )}
        </div>
      </div>

      {/* Mobile Native-Feeling Bottom Sheets (< 640px) — Portaled to body above TopBar & MobileBottomNav */}
      {openMenu &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[60] flex items-end sm:hidden"
            role="dialog"
            aria-modal="true"
            aria-label={
              openMenu === "display" ? "Display settings" : "Gallery filters"
            }
          >
            <div
              className="absolute inset-0 bg-black/65 backdrop-blur-[6px]"
              onClick={() => setOpenMenu(null)}
            />
            <div className="wr-popover-enter wr-sheet-surface relative max-h-[84dvh] w-full overflow-y-auto rounded-t-[20px] border-x-0 border-b-0 px-4 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
              <div
                aria-hidden="true"
                className="mx-auto mb-3 h-1 w-9 rounded-full bg-[var(--border-visible)]"
              />
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-serif text-[19px] font-normal text-[var(--ink-primary)]">
                  {openMenu === "display" ? "Display" : "Filters"}
                </h2>
                <button
                  type="button"
                  aria-label="Close panel"
                  onClick={() => setOpenMenu(null)}
                  className="wr-press wr-press-sm wr-glass-pill flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {openMenu === "display"
                ? renderDisplayPanelBody(true)
                : renderFiltersPanelBody(true)}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
