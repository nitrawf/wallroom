"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Clock,
  Fingerprint,
  Moon,
  MoreHorizontal,
  Search,
  Sliders,
  Sun,
  Upload,
  X,
} from "lucide-react";
import { CURATED_COLOR_SWATCHES } from "@/lib/discovery/collections";
import {
  loadThemeMode,
  subscribeThemeMode,
  toggleThemeMode,
  type ThemeMode,
} from "@/lib/themeMode";

export type AppTab = "curate" | "saved" | "darkroom";

export interface TopBarQuickMood {
  id: string;
  label: string;
  subtitle?: string;
  query?: string;
}

export interface TopBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  pinnedCount: number;
  blockedCount?: number;
  studioCount?: number;
  feedbackCount: number;
  onOpenLearningInspector: () => void;
  onUploadFiles: (files: FileList | File[]) => void;

  // Discovery search & navigation hooks
  searchQuery?: string;
  onSearchSubmit?: (query: string) => void;
  onSelectColorSearch?: (hex: string) => void;
  onSelectQuickMood?: (collectionId: string) => void;
  quickMoods?: TopBarQuickMood[];
  recentSearches?: string[];
  onClearRecentSearches?: () => void;
  onResetHome?: () => void;
  scrolled?: boolean;
  mobileSearchOpen?: boolean;
  onMobileSearchOpenChange?: (open: boolean) => void;
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface ModePillGeometry {
  left: number;
  width: number;
  top: number;
  height: number;
  visible: boolean;
  animate: boolean;
}

const EMPTY_MODE_PILL: ModePillGeometry = {
  left: 0,
  width: 0,
  top: 0,
  height: 0,
  visible: false,
  animate: false,
};

const QUICK_MOOD_DOT_COLORS: Record<string, { color: string; isOled?: boolean }> = {
  "photo-nordic-mist": { color: "#8FB3C7" },
  "for-you-quiet-fog": { color: "#94B4C6" },
  "for-you-after-rain": { color: "#7E6BF2" },
  "anime-shinkai-skies": { color: "#5BB5F9" },
  "for-you-twilight-skies": { color: "#8E7BFF" },
  "art-edo-woodblocks": { color: "#3C6E9C" },
  "for-you-museum-quiet": { color: "#C8A878" },
  "digital-sculpted-glass": { color: "#67D4F5" },
  "for-you-obsidian-form": { color: "#E4E4E7", isOled: true },
  "oled-deep-space-void": { color: "#5B9BFF", isOled: true },
  "for-you-deep-cosmos": { color: "#3B82F6" },
};

const DEFAULT_QUICK_MOODS: TopBarQuickMood[] = [
  {
    id: "for-you-quiet-fog",
    label: "Quiet Fog",
    subtitle: "Nordic mist & open skies",
    query: "misty mountains",
  },
  {
    id: "for-you-after-rain",
    label: "After Rain",
    subtitle: "Wet reflections at night",
    query: "tokyo night rain",
  },
  {
    id: "for-you-twilight-skies",
    label: "Twilight Skies",
    subtitle: "Atmospheric anime clouds",
    query: "anime night sky",
  },
  {
    id: "for-you-museum-quiet",
    label: "Museum Quiet",
    subtitle: "Soft plein-air brushwork",
    query: "impressionist landscape",
  },
  {
    id: "for-you-obsidian-form",
    label: "Obsidian Form",
    subtitle: "Pure black OLED geometry",
    query: "minimalism dark",
  },
  {
    id: "for-you-deep-cosmos",
    label: "Deep Cosmos",
    subtitle: "Webb & Hubble void",
    query: "webb nebula",
  },
];

function WallroomApertureEmblem() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="h-[22px] w-[22px] shrink-0 text-[var(--ink-primary)] transition-transform duration-300 ease-out group-hover:scale-[1.04]"
    >
      <defs>
        <linearGradient
          id="wr-brand-brass"
          x1="4"
          y1="3"
          x2="20"
          y2="21"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--accent-brass)" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.88" />
        </linearGradient>
      </defs>

      {/* Outer precision gallery frame */}
      <rect
        x="2.25"
        y="2.25"
        width="19.5"
        height="19.5"
        rx="5.5"
        stroke="currentColor"
        strokeWidth="1.25"
        className="opacity-35 transition-opacity duration-300 group-hover:opacity-65"
      />

      {/* Inner optical shutter double-frame */}
      <rect
        x="5.85"
        y="5.85"
        width="12.3"
        height="12.3"
        rx="2.6"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeOpacity="0.88"
      />

      {/* Geometric optical shutter facets */}
      <path
        d="M12 6.2L17.8 12L12 17.8L6.2 12L12 6.2Z"
        stroke="url(#wr-brand-brass)"
        strokeWidth="1.2"
        strokeLinejoin="round"
        className="opacity-80 transition-opacity duration-300 group-hover:opacity-100"
      />

      {/* Central precision optical lens point */}
      <circle
        cx="12"
        cy="12"
        r="1.45"
        fill="currentColor"
        className="opacity-90 transition-transform duration-300 origin-center group-hover:scale-110"
      />

      {/* Subtle brushed-brass corner glint (intensifies on hover) */}
      <path
        d="M18.3 3.7L18.85 5.15L20.3 5.7L18.85 6.25L18.3 7.7L17.75 6.25L16.3 5.7L17.75 5.15L18.3 3.7Z"
        fill="url(#wr-brand-brass)"
        className="origin-[18.3px_5.7px] scale-90 opacity-65 transition-all duration-300 ease-out group-hover:scale-110 group-hover:opacity-100"
      />
    </svg>
  );
}

export function TopBar({
  activeTab,
  onTabChange,
  pinnedCount,
  studioCount = 0,
  feedbackCount,
  onOpenLearningInspector,
  onUploadFiles,
  searchQuery,
  onSearchSubmit,
  onSelectColorSearch,
  onSelectQuickMood,
  quickMoods,
  recentSearches = [],
  onClearRecentSearches,
  onResetHome,
  scrolled: scrolledProp,
  mobileSearchOpen: mobileSearchOpenProp,
  onMobileSearchOpenChange,
}: TopBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const desktopSearchContainerRef = useRef<HTMLDivElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const modeTrackRef = useRef<HTMLElement>(null);
  const modeBtnRefs = useRef<Map<AppTab, HTMLButtonElement>>(new Map());
  const modeInitializedRef = useRef(false);

  const [draft, setDraft] = useState(searchQuery ?? "");
  const [desktopSheetOpen, setDesktopSheetOpen] = useState(false);
  const [internalMobileSearchOpen, setInternalMobileSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [detectedScrolled, setDetectedScrolled] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("dark");
  const [modeIndicator, setModeIndicator] =
    useState<ModePillGeometry>(EMPTY_MODE_PILL);

  const isMobileSearchControlled = mobileSearchOpenProp !== undefined;
  const mobileSearchOpen = isMobileSearchControlled
    ? mobileSearchOpenProp
    : internalMobileSearchOpen;

  const setMobileSearchOpen = useCallback(
    (next: boolean) => {
      if (!isMobileSearchControlled) {
        setInternalMobileSearchOpen(next);
      }
      onMobileSearchOpenChange?.(next);
    },
    [isMobileSearchControlled, onMobileSearchOpenChange]
  );

  const moods = quickMoods && quickMoods.length > 0 ? quickMoods : DEFAULT_QUICK_MOODS;
  const isScrolled = scrolledProp ?? detectedScrolled;

  // Measure spring-gliding segmented mode switcher pill
  const measureModeIndicator = useCallback(() => {
    const track = modeTrackRef.current;
    const btn = modeBtnRefs.current.get(activeTab);
    if (!track || !btn || btn.offsetWidth === 0) {
      setModeIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev
      );
      return;
    }

    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    const top = btn.offsetTop;
    const height = btn.offsetHeight;
    const shouldAnimate = modeInitializedRef.current;

    setModeIndicator((prev) => {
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

    if (!modeInitializedRef.current && width > 0) {
      window.requestAnimationFrame(() => {
        modeInitializedRef.current = true;
        setModeIndicator((prev) =>
          prev.animate ? prev : { ...prev, animate: true }
        );
      });
    }
  }, [activeTab]);

  useIsomorphicLayoutEffect(() => {
    measureModeIndicator();

    const track = modeTrackRef.current;
    const btn = modeBtnRefs.current.get(activeTab);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        measureModeIndicator();
      });
      if (track) ro.observe(track);
      if (btn) ro.observe(btn);
    }

    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measureModeIndicator();
      });
    }

    window.addEventListener("resize", measureModeIndicator, { passive: true });
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener("resize", measureModeIndicator);
    };
  }, [activeTab, pinnedCount, studioCount, measureModeIndicator]);

  // Sync persisted Light / Dark theme mode after hydration and subscribe to changes
  useEffect(() => {
    setThemeMode(loadThemeMode());
    return subscribeThemeMode(setThemeMode);
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next = toggleThemeMode();
    setThemeMode(next);
  }, []);

  // Keep draft synchronized when external search query changes (e.g., tag click or reset)
  useEffect(() => {
    if (searchQuery !== undefined) {
      setDraft(searchQuery);
    }
  }, [searchQuery]);

  // Detect scroll on both window and primary vertical scroll containers
  useEffect(() => {
    if (scrolledProp !== undefined) return;
    setDetectedScrolled(typeof window !== "undefined" && window.scrollY > 4);

    const handleScroll = (e: Event) => {
      if (window.scrollY > 4) {
        setDetectedScrolled(true);
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        !target.closest("header") &&
        !target.closest('[role="dialog"]') &&
        target.clientHeight > 300 &&
        target.scrollHeight > target.clientHeight + 20
      ) {
        setDetectedScrolled(target.scrollTop > 4);
      } else if (target === document || target === window) {
        setDetectedScrolled(window.scrollY > 4);
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    document.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      document.removeEventListener("scroll", handleScroll, { capture: true });
    };
  }, [activeTab, scrolledProp]);

  // Global `/` and `Cmd/Ctrl+K` shortcut to focus search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (mobileSearchOpen) {
          setMobileSearchOpen(false);
          return;
        }
        if (desktopSheetOpen) {
          setDesktopSheetOpen(false);
          desktopInputRef.current?.blur();
          return;
        }
        if (mobileMenuOpen) {
          setMobileMenuOpen(false);
          return;
        }
        return;
      }

      // Do not steal `/` or `Cmd+K` when a modal dialog (Lightbox / Taste drawer) is open
      if (document.querySelector('[role="dialog"]')) return;

      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      const isSlash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditing;

      if (isCmdK || isSlash) {
        e.preventDefault();
        if (window.innerWidth < 640) {
          setMobileSearchOpen(true);
          window.requestAnimationFrame(() => mobileInputRef.current?.focus());
        } else {
          setDesktopSheetOpen(true);
          window.requestAnimationFrame(() => {
            desktopInputRef.current?.focus();
            desktopInputRef.current?.select();
          });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktopSheetOpen, mobileMenuOpen, mobileSearchOpen, setMobileSearchOpen]);

  // Close desktop search sheet & mobile menu on outside pointerdown (works on touch & iOS Safari)
  useEffect(() => {
    if (!desktopSheetOpen && !mobileMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target as Node;
      if (
        desktopSheetOpen &&
        desktopSearchContainerRef.current &&
        !desktopSearchContainerRef.current.contains(node)
      ) {
        setDesktopSheetOpen(false);
      }
      if (
        mobileMenuOpen &&
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(node)
      ) {
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [desktopSheetOpen, mobileMenuOpen]);

  // Focus mobile search input when mobile sheet opens
  useEffect(() => {
    if (!mobileSearchOpen) return;
    const id = window.requestAnimationFrame(() => {
      mobileInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [mobileSearchOpen]);

  const submitQuery = useCallback(
    (raw: string) => {
      const cleaned = raw.trim();
      setDraft(cleaned);
      setDesktopSheetOpen(false);
      if (!isMobileSearchControlled) {
        setInternalMobileSearchOpen(false);
      }
      desktopInputRef.current?.blur();
      if (cleaned) {
        if (onSearchSubmit) {
          onSearchSubmit(cleaned);
        } else if (activeTab !== "curate") {
          onTabChange("curate");
        }
      } else if (onResetHome) {
        onResetHome();
      } else if (activeTab !== "curate") {
        onTabChange("curate");
      }
    },
    [
      activeTab,
      isMobileSearchControlled,
      onResetHome,
      onSearchSubmit,
      onTabChange,
    ]
  );

  const handleSelectColor = useCallback(
    (hex: string) => {
      setDesktopSheetOpen(false);
      if (!isMobileSearchControlled) {
        setInternalMobileSearchOpen(false);
      }
      desktopInputRef.current?.blur();
      if (onSelectColorSearch) {
        onSelectColorSearch(hex);
      } else if (activeTab !== "curate") {
        onTabChange("curate");
      }
    },
    [activeTab, isMobileSearchControlled, onSelectColorSearch, onTabChange]
  );

  const handleSelectMood = useCallback(
    (mood: TopBarQuickMood) => {
      setDraft("");
      setDesktopSheetOpen(false);
      if (!isMobileSearchControlled) {
        setInternalMobileSearchOpen(false);
      }
      desktopInputRef.current?.blur();
      if (onSelectQuickMood) {
        onSelectQuickMood(mood.id);
      } else if (mood.query && onSearchSubmit) {
        onSearchSubmit(mood.query);
      } else if (activeTab !== "curate") {
        onTabChange("curate");
      }
    },
    [
      activeTab,
      isMobileSearchControlled,
      onSearchSubmit,
      onSelectQuickMood,
      onTabChange,
    ]
  );

  const handleWordmarkClick = useCallback(() => {
    setDraft("");
    setDesktopSheetOpen(false);
    if (!isMobileSearchControlled) {
      setInternalMobileSearchOpen(false);
    }
    setMobileMenuOpen(false);
    if (onResetHome) {
      onResetHome();
    } else {
      onTabChange("curate");
    }
  }, [isMobileSearchControlled, onResetHome, onTabChange]);

  const themeToggleLabel =
    themeMode === "dark" ? "Switch to light mode" : "Switch to dark mode";

  const renderSearchSheetBody = (compact = false) => (
    <div className={compact ? "space-y-5" : "space-y-4"}>
      {/* Recent Searches */}
      {recentSearches.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
              Recent
            </span>
            {onClearRecentSearches && (
              <button
                type="button"
                onClick={onClearRecentSearches}
                className="wr-press text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {recentSearches.slice(0, 6).map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => submitQuery(term)}
                className="wr-press wr-glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <Clock className="h-3 w-3 text-[var(--ink-faint)]" />
                <span>{term}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 8 Color Swatch Dots */}
      <div className="space-y-2">
        <span className="block text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
          Color
        </span>
        <div className="flex flex-wrap items-center gap-2.5">
          {CURATED_COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch.hex}
              type="button"
              onClick={() => handleSelectColor(swatch.hex)}
              aria-label={`Browse ${swatch.label} wallpapers`}
              title={swatch.label}
              className="group relative flex h-7 w-7 items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80"
            >
              <span
                className="h-5 w-5 rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.22)] ring-1 ring-inset ring-[var(--border-visible)] transition-shadow group-hover:ring-[var(--ink-primary)]/50"
                style={{ backgroundColor: swatch.hex }}
              />
            </button>
          ))}
        </div>
      </div>

      {/* 6 Quick Mood Jumps */}
      <div className="space-y-2">
        <span className="block text-[11px] font-medium tracking-[0.05em] text-[var(--ink-muted)] uppercase">
          Quick Moods
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {moods.slice(0, 6).map((mood) => {
            const dot = QUICK_MOOD_DOT_COLORS[mood.id];
            return (
              <button
                key={mood.id}
                type="button"
                onClick={() => handleSelectMood(mood)}
                className="wr-press flex flex-col items-start rounded-[10px] border border-transparent px-2.5 py-2 text-left hover:border-[var(--border-subtle)] hover:bg-[var(--bg-chip)]"
              >
                <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink-primary)]">
                  {dot && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={
                        dot.isOled
                          ? {
                              backgroundColor: "#060609",
                              boxShadow: `0 0 0 1.25px ${dot.color}`,
                            }
                          : { backgroundColor: dot.color }
                      }
                    />
                  )}
                  <span>{mood.label}</span>
                </span>
                {mood.subtitle && (
                  <span className="line-clamp-1 text-[11px] text-[var(--ink-muted)]">
                    {mood.subtitle}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Outer transparent sticky shell on sm+ so aurora & grain bleed gracefully behind the Floating Liquid-Glass Studio Dock */}
      <header className="sticky top-0 z-30 w-full shrink-0 sm:bg-transparent">
        <div
          className={`mx-auto flex w-full items-center ${
            activeTab === "darkroom"
              ? "max-w-none sm:h-[64px] sm:px-5 sm:pt-2 sm:pb-1"
              : "max-w-[1600px] sm:h-[66px] sm:px-6 sm:pt-2.5 sm:pb-1 lg:px-8"
          }`}
        >
          {/* Floating Liquid-Glass Studio Dock (sm+) / Flush Frosted Bar (< 640px) */}
          <div
            data-scrolled={isScrolled ? "true" : "false"}
            className={`wr-glass-dock flex h-[52px] w-full items-center justify-between gap-2 rounded-none border-x-0 border-t-0 px-3.5 transition-[height,padding,background-color,border-color,box-shadow,transform] duration-200 sm:gap-3 sm:rounded-[18px] sm:border ${
              isScrolled
                ? "sm:h-[49px] sm:px-3.5"
                : "sm:h-[53px] sm:px-4"
            }`}
          >
            {/* Left: Bespoke Geometric Aperture/Prism Emblem + Newsreader Wordmark */}
            <button
              type="button"
              onClick={handleWordmarkClick}
              className="wr-press group inline-flex shrink-0 items-center gap-2 rounded-full py-1 pr-1.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80"
            >
              <WallroomApertureEmblem />
              <span className="font-serif text-[19px] leading-none font-normal tracking-[-0.024em] text-[var(--ink-primary)] transition-opacity duration-200 group-hover:opacity-85">
                Wallroom
              </span>
            </button>

            {/* Center (Desktop sm+): Sculptural Command-K Frosted Search Capsule */}
            <div
              ref={desktopSearchContainerRef}
              className="relative hidden min-w-0 flex-1 max-w-[260px] sm:block md:max-w-[310px] lg:max-w-[360px]"
            >
              <form
                role="search"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitQuery(draft);
                }}
                className="wr-gemini-focus flex h-9 w-full items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-chip)] px-3.5 shadow-[inset_0_1px_1px_rgba(0,0,0,0.08)] transition-[border-color,box-shadow,background-color] duration-200 hover:border-[var(--border-visible)]"
              >
                <Search
                  className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]"
                  strokeWidth={1.8}
                />
                <input
                  ref={desktopInputRef}
                  type="text"
                  value={draft}
                  onFocus={() => setDesktopSheetOpen(true)}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Search moods, artists, colors…"
                  aria-label="Search wallpapers"
                  className="w-full min-w-0 bg-transparent text-[13px] text-[var(--ink-primary)] caret-[var(--accent-brass)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />
                {draft ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setDraft("");
                      if (searchQuery) {
                        onSearchSubmit?.("");
                      }
                      desktopInputRef.current?.focus();
                    }}
                    className="wr-press wr-press-sm flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <kbd
                    aria-hidden="true"
                    className="font-mono-tabular inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--glass-pill-bg)] px-1.5 text-[10px] leading-none text-[var(--ink-muted)] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] select-none"
                  >
                    /
                  </kbd>
                )}
              </form>

              {desktopSheetOpen && (
                <div
                  aria-label="Search suggestions"
                  className="wr-popover-enter wr-glass-dock absolute top-full left-1/2 z-50 mt-2.5 w-[390px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-[16px] p-4 shadow-[var(--popover-shadow)] lg:w-[430px]"
                >
                  {renderSearchSheetBody(false)}
                </div>
              )}
            </div>

            {/* Right: Spring-Gliding Mode Switcher + Circular Glass Controls */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
              {/* Hidden local upload input (Darkroom only) */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />

              {activeTab === "darkroom" && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Import local wallpaper files"
                  title="Import local wallpaper files (or Ctrl+V to paste)"
                  className="wr-press wr-press-sm wr-glass-pill hidden h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] sm:inline-flex lg:px-3"
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                  <span className="hidden lg:inline">Import</span>
                </button>
              )}

              {/* Mobile search trigger (< 640px) */}
              <button
                type="button"
                onClick={() => setMobileSearchOpen(true)}
                aria-label="Search wallpapers"
                className="wr-press wr-press-sm wr-glass-pill flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] sm:hidden"
              >
                <Search className="h-[15px] w-[15px]" strokeWidth={1.75} />
              </button>

              {/* Mobile compact Saved pill (< 640px) */}
              <button
                type="button"
                onClick={() => onTabChange("saved")}
                aria-current={activeTab === "saved" ? "page" : undefined}
                className={`wr-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium sm:hidden ${
                  activeTab === "saved"
                    ? "wr-glass-active-pill text-[var(--ink-primary)]"
                    : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span>Saved</span>
                {pinnedCount > 0 && (
                  <span className="font-mono-tabular text-[11px] font-normal text-[var(--ink-muted)]">
                    {pinnedCount}
                  </span>
                )}
              </button>

              {/* Desktop (sm+): Recessed Glass Segmented Mode Switcher with Measured Sliding Pill */}
              <nav
                ref={modeTrackRef}
                aria-label="Primary views"
                className="relative hidden items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-chip)] p-1 shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] sm:inline-flex"
              >
                {/* Spring-gliding luminous liquid-glass active indicator */}
                <span
                  aria-hidden="true"
                  className="wr-glass-active-pill pointer-events-none absolute left-0 z-0 rounded-full"
                  style={{
                    top: modeIndicator.top,
                    height: modeIndicator.height,
                    width: modeIndicator.width,
                    transform: `translate3d(${modeIndicator.left}px, 0, 0)`,
                    opacity: modeIndicator.visible ? 1 : 0,
                    transition: modeIndicator.animate
                      ? "transform 320ms cubic-bezier(0.22, 1, 0.36, 1), width 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease"
                      : "opacity 180ms ease",
                  }}
                />

                <button
                  ref={(el) => {
                    if (el) modeBtnRefs.current.set("curate", el);
                    else modeBtnRefs.current.delete("curate");
                  }}
                  type="button"
                  onClick={() => onTabChange("curate")}
                  aria-current={activeTab === "curate" ? "page" : undefined}
                  className={`wr-press relative z-10 inline-flex h-7 items-center rounded-full px-3 text-[12.5px] lg:px-3.5 lg:text-[13px] ${
                    activeTab === "curate"
                      ? "font-medium text-[var(--ink-primary)]"
                      : "font-normal text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Discover
                </button>

                <button
                  ref={(el) => {
                    if (el) modeBtnRefs.current.set("saved", el);
                    else modeBtnRefs.current.delete("saved");
                  }}
                  type="button"
                  onClick={() => onTabChange("saved")}
                  aria-current={activeTab === "saved" ? "page" : undefined}
                  className={`wr-press relative z-10 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] lg:px-3.5 lg:text-[13px] ${
                    activeTab === "saved"
                      ? "font-medium text-[var(--ink-primary)]"
                      : "font-normal text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span>Saved</span>
                  {pinnedCount > 0 && (
                    <span
                      className={`font-mono-tabular rounded-full px-1.5 py-0.5 text-[10.5px] leading-none ${
                        activeTab === "saved"
                          ? "bg-[var(--bg-chip)] text-[var(--ink-secondary)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {pinnedCount}
                    </span>
                  )}
                </button>

                <button
                  ref={(el) => {
                    if (el) modeBtnRefs.current.set("darkroom", el);
                    else modeBtnRefs.current.delete("darkroom");
                  }}
                  type="button"
                  onClick={() => onTabChange("darkroom")}
                  aria-current={activeTab === "darkroom" ? "page" : undefined}
                  className={`wr-press relative z-10 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] lg:px-3.5 lg:text-[13px] ${
                    activeTab === "darkroom"
                      ? "font-medium text-[var(--ink-primary)]"
                      : "font-normal text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span>Darkroom</span>
                  {studioCount > 0 && activeTab !== "darkroom" && (
                    <span className="font-mono-tabular text-[10.5px] font-normal text-[var(--ink-muted)]">
                      {studioCount}
                    </span>
                  )}
                </button>
              </nav>

              {/* Circular Glass Utility Controls: Your Taste + Animated Light/Dark Toggle */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onOpenLearningInspector}
                  aria-label="Your Taste & Curation"
                  title="Your Taste — locally learned preferences"
                  className="wr-press wr-press-sm wr-glass-pill relative flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80 sm:h-[34px] sm:w-[34px]"
                >
                  <Fingerprint className="h-[15px] w-[15px]" strokeWidth={1.65} />
                  {feedbackCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-brass)] shadow-[0_0_8px_var(--accent-brass)]"
                    />
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleToggleTheme}
                  aria-label={themeToggleLabel}
                  title={themeToggleLabel}
                  className="wr-press wr-press-sm wr-glass-pill relative flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)]/80 sm:h-[34px] sm:w-[34px]"
                >
                  <span className="relative flex h-4 w-4 items-center justify-center">
                    <Sun
                      aria-hidden="true"
                      className={`absolute h-[15px] w-[15px] transition-[transform,rotate,scale,opacity] duration-300 ease-out ${
                        themeMode === "dark"
                          ? "rotate-0 scale-100 opacity-100"
                          : "rotate-90 scale-50 opacity-0"
                      }`}
                      strokeWidth={1.7}
                    />
                    <Moon
                      aria-hidden="true"
                      className={`absolute h-[15px] w-[15px] transition-[transform,rotate,scale,opacity] duration-300 ease-out ${
                        themeMode === "light"
                          ? "rotate-0 scale-100 opacity-100"
                          : "-rotate-90 scale-50 opacity-0"
                      }`}
                      strokeWidth={1.7}
                    />
                  </span>
                </button>
              </div>

              {/* Mobile Overflow Menu (< 640px) for Discover / Darkroom / Import */}
              <div ref={mobileMenuRef} className="relative sm:hidden">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen((v) => !v)}
                  aria-label="More views"
                  aria-expanded={mobileMenuOpen}
                  className="wr-press wr-press-sm wr-glass-pill flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  <MoreHorizontal className="h-[17px] w-[17px]" strokeWidth={1.7} />
                </button>

                {mobileMenuOpen && (
                  <div className="wr-popover-enter wr-glass-dock absolute top-full right-0 z-50 mt-2 w-44 rounded-[14px] p-1.5 shadow-[var(--popover-shadow)]">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onTabChange("curate");
                      }}
                      className={`wr-press flex w-full items-center justify-between rounded-[9px] px-3 py-2 text-left text-[13px] ${
                        activeTab === "curate"
                          ? "bg-[var(--bg-chip)] font-medium text-[var(--ink-primary)]"
                          : "text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span>Discover</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onTabChange("darkroom");
                      }}
                      className={`wr-press flex w-full items-center justify-between rounded-[9px] px-3 py-2 text-left text-[13px] ${
                        activeTab === "darkroom"
                          ? "bg-[var(--bg-chip)] font-medium text-[var(--ink-primary)]"
                          : "text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Sliders className="h-3.5 w-3.5" strokeWidth={1.65} />
                        Darkroom
                      </span>
                      {studioCount > 0 && (
                        <span className="font-mono-tabular text-[11px] text-[var(--ink-muted)]">
                          {studioCount}
                        </span>
                      )}
                    </button>
                    {activeTab === "darkroom" && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          fileInputRef.current?.click();
                        }}
                        className="wr-press flex w-full items-center gap-2 rounded-[9px] px-3 py-2 text-left text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
                      >
                        <Upload className="h-3.5 w-3.5" strokeWidth={1.65} />
                        <span>Import local file</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile Full-Width Top Search Sheet (< 640px) */}
      {mobileSearchOpen && (
        <div
          className="fixed inset-0 z-50 sm:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Search wallpapers"
        >
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-[4px]"
            onClick={() => setMobileSearchOpen(false)}
          />
          <div className="wr-popover-enter wr-glass-dock relative max-h-[85dvh] overflow-y-auto rounded-b-[18px] border-x-0 border-t-0 px-4 pt-3 pb-5 shadow-[var(--popover-shadow)]">
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                submitQuery(draft);
              }}
              className="mb-4 flex items-center gap-2.5"
            >
              <div className="wr-gemini-focus flex h-11 flex-1 items-center gap-2 rounded-full border border-[var(--border-visible)] bg-[var(--bg-recessed)] px-3.5 transition-[border-color,box-shadow] duration-200">
                <Search
                  className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                  strokeWidth={1.75}
                />
                <input
                  ref={mobileInputRef}
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Search moods, artists, colors…"
                  aria-label="Search wallpapers"
                  className="w-full min-w-0 bg-transparent text-[14px] text-[var(--ink-primary)] caret-[var(--accent-brass)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />
                {draft && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setDraft("");
                      if (searchQuery) {
                        onSearchSubmit?.("");
                      }
                      mobileInputRef.current?.focus();
                    }}
                    className="wr-press wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setMobileSearchOpen(false)}
                className="wr-press h-11 shrink-0 px-2 text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                Cancel
              </button>
            </form>

            {renderSearchSheetBody(true)}
          </div>
        </div>
      )}
    </>
  );
}
