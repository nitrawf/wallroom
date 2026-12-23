"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Clock,
  Moon,
  MoreHorizontal,
  Search,
  Sliders,
  Sparkles,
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
}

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
}: TopBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const desktopSearchContainerRef = useRef<HTMLDivElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  const [draft, setDraft] = useState(searchQuery ?? "");
  const [desktopSheetOpen, setDesktopSheetOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [detectedScrolled, setDetectedScrolled] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("dark");

  const moods = quickMoods && quickMoods.length > 0 ? quickMoods : DEFAULT_QUICK_MOODS;
  const isScrolled = scrolledProp ?? detectedScrolled;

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
  }, [desktopSheetOpen, mobileMenuOpen, mobileSearchOpen]);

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
      setMobileSearchOpen(false);
      desktopInputRef.current?.blur();
      if (activeTab !== "curate") {
        onTabChange("curate");
      }
      if (cleaned) {
        onSearchSubmit?.(cleaned);
      } else {
        onResetHome?.();
      }
    },
    [activeTab, onResetHome, onSearchSubmit, onTabChange]
  );

  const handleSelectColor = useCallback(
    (hex: string) => {
      setDesktopSheetOpen(false);
      setMobileSearchOpen(false);
      desktopInputRef.current?.blur();
      if (activeTab !== "curate") {
        onTabChange("curate");
      }
      onSelectColorSearch?.(hex);
    },
    [activeTab, onSelectColorSearch, onTabChange]
  );

  const handleSelectMood = useCallback(
    (mood: TopBarQuickMood) => {
      setDraft("");
      setDesktopSheetOpen(false);
      setMobileSearchOpen(false);
      desktopInputRef.current?.blur();
      if (activeTab !== "curate") {
        onTabChange("curate");
      }
      if (onSelectQuickMood) {
        onSelectQuickMood(mood.id);
      } else if (mood.query && onSearchSubmit) {
        onSearchSubmit(mood.query);
      }
    },
    [activeTab, onSearchSubmit, onSelectQuickMood, onTabChange]
  );

  const handleWordmarkClick = useCallback(() => {
    setDraft("");
    setDesktopSheetOpen(false);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    onTabChange("curate");
    onResetHome?.();
  }, [onResetHome, onTabChange]);

  const themeToggleLabel =
    themeMode === "dark" ? "Switch to light mode" : "Switch to dark mode";

  const renderSearchSheetBody = (compact = false) => (
    <div className={compact ? "space-y-5" : "space-y-4"}>
      {/* Recent Searches */}
      {recentSearches.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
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
                className="wr-press inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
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
        <span className="block text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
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
              className="group relative flex h-7 w-7 items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-90 focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
            >
              <span
                className="h-5 w-5 rounded-full ring-1 ring-inset ring-[var(--border-visible)] transition-shadow group-hover:ring-[var(--ink-secondary)]"
                style={{ backgroundColor: swatch.hex }}
              />
            </button>
          ))}
        </div>
      </div>

      {/* 6 Quick Mood Jumps */}
      <div className="space-y-2">
        <span className="block text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
          Quick Moods
        </span>
        <div className="grid grid-cols-2 gap-1">
          {moods.slice(0, 6).map((mood) => (
            <button
              key={mood.id}
              type="button"
              onClick={() => handleSelectMood(mood)}
              className="wr-press flex flex-col items-start rounded-[6px] px-2.5 py-2 text-left hover:bg-[var(--bg-surface-hover)]"
            >
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {mood.label}
              </span>
              {mood.subtitle && (
                <span className="line-clamp-1 text-[11px] text-[var(--ink-muted)]">
                  {mood.subtitle}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <header
        className={`sticky top-0 z-30 h-[52px] w-full shrink-0 border-b backdrop-blur-xl transition-[background-color,border-color] duration-200 sm:h-14 ${
          isScrolled
            ? "border-[var(--border-subtle)] bg-[var(--bg-glass-strong)]"
            : "border-transparent bg-[var(--bg-glass)]"
        }`}
      >
        <div
          className={`mx-auto flex h-full w-full items-center justify-between gap-2.5 sm:gap-3 ${
            activeTab === "darkroom"
              ? "max-w-none px-4 sm:px-6"
              : "max-w-[1600px] px-4 sm:px-6 lg:px-10"
          }`}
        >
          {/* Left: Standalone Newsreader Wordmark */}
          <button
            type="button"
            onClick={handleWordmarkClick}
            className="wr-press shrink-0 text-left font-serif text-[19px] leading-none font-normal tracking-[-0.02em] text-[var(--ink-primary)] hover:opacity-80 focus:outline-none focus-visible:underline"
          >
            Wallroom
          </button>

          {/* Center (Desktop): Quiet Inline Search Input + Anchored Search Sheet */}
          <div
            ref={desktopSearchContainerRef}
            className="relative hidden min-w-0 flex-1 max-w-[260px] sm:block lg:max-w-[320px]"
          >
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                submitQuery(draft);
              }}
              className="wr-gemini-focus flex h-9 w-full items-center gap-2 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 transition-[border-color,box-shadow,background-color] duration-200"
            >
              <Search
                className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]"
                strokeWidth={1.75}
              />
              <input
                ref={desktopInputRef}
                type="text"
                value={draft}
                onFocus={() => setDesktopSheetOpen(true)}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Search moods, artists, colors…"
                aria-label="Search wallpapers"
                className="w-full min-w-0 bg-transparent text-[13.5px] text-[var(--ink-primary)] caret-[var(--accent-brass)] placeholder:text-[var(--ink-muted)] focus:outline-none"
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
                  className="wr-press wr-press-sm shrink-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="font-mono-tabular shrink-0 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--ink-muted)] select-none"
                >
                  /
                </kbd>
              )}
            </form>

            {desktopSheetOpen && (
              <div
                aria-label="Search suggestions"
                className="wr-popover-enter absolute top-full left-1/2 z-50 mt-2 w-[380px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-[10px] border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] p-4 shadow-[var(--popover-shadow)] backdrop-blur-xl lg:w-[420px]"
              >
                {renderSearchSheetBody(false)}
              </div>
            )}
          </div>

          {/* Right: Plain Text Nav Links + Quiet Taste & Theme Controls */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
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
                className="wr-press wr-press-sm hidden items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)] sm:inline-flex"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} />
                <span>Import</span>
              </button>
            )}

            {/* Mobile search trigger (< 640px) */}
            <button
              type="button"
              onClick={() => setMobileSearchOpen(true)}
              aria-label="Search wallpapers"
              className="wr-press wr-press-sm flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)] sm:hidden"
            >
              <Search className="h-[17px] w-[17px]" strokeWidth={1.65} />
            </button>

            <nav
              aria-label="Primary views"
              className="flex items-center gap-3.5 sm:gap-5"
            >
              <button
                type="button"
                onClick={() => onTabChange("curate")}
                aria-current={activeTab === "curate" ? "page" : undefined}
                className={`wr-press hidden border-b-[1.5px] pb-0.5 text-[13.5px] font-medium sm:inline-flex ${
                  activeTab === "curate"
                    ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                    : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Discover
              </button>

              <button
                type="button"
                onClick={() => onTabChange("saved")}
                aria-current={activeTab === "saved" ? "page" : undefined}
                className={`wr-press inline-flex items-baseline gap-1.5 border-b-[1.5px] pb-0.5 text-[13.5px] font-medium ${
                  activeTab === "saved"
                    ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                    : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span>Saved</span>
                {pinnedCount > 0 && (
                  <span className="font-mono-tabular text-[11px] font-normal text-[var(--ink-muted)]">
                    {pinnedCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => onTabChange("darkroom")}
                aria-current={activeTab === "darkroom" ? "page" : undefined}
                className={`wr-press hidden items-baseline gap-1.5 border-b-[1.5px] pb-0.5 text-[13.5px] font-medium sm:inline-flex ${
                  activeTab === "darkroom"
                    ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                    : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span>Darkroom</span>
                {studioCount > 0 && activeTab !== "darkroom" && (
                  <span className="font-mono-tabular text-[11px] font-normal text-[var(--ink-muted)]">
                    {studioCount}
                  </span>
                )}
              </button>
            </nav>

            {/* Quiet Utility Controls: Your Taste + Light/Dark Toggle */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onOpenLearningInspector}
                aria-label="Your Taste"
                title="Your Taste"
                className="wr-press wr-press-sm relative flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
              >
                <Sparkles className="h-[16px] w-[16px]" strokeWidth={1.6} />
                {feedbackCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-brass)]"
                  />
                )}
              </button>

              {/* Animated Light / Dark Mode Toggle (Desktop & Mobile) */}
              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label={themeToggleLabel}
                title={themeToggleLabel}
                className="wr-press wr-press-sm relative flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-brass)]"
              >
                <span className="relative flex h-4 w-4 items-center justify-center">
                  <Sun
                    aria-hidden="true"
                    className={`absolute h-[16px] w-[16px] transition-[transform,rotate,scale,opacity] duration-300 ease-out ${
                      themeMode === "dark"
                        ? "rotate-0 scale-100 opacity-100"
                        : "rotate-90 scale-50 opacity-0"
                    }`}
                    strokeWidth={1.65}
                  />
                  <Moon
                    aria-hidden="true"
                    className={`absolute h-[16px] w-[16px] transition-[transform,rotate,scale,opacity] duration-300 ease-out ${
                      themeMode === "light"
                        ? "rotate-0 scale-100 opacity-100"
                        : "-rotate-90 scale-50 opacity-0"
                    }`}
                    strokeWidth={1.65}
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
                className="wr-press wr-press-sm flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--ink-primary)]"
              >
                <MoreHorizontal className="h-[18px] w-[18px]" strokeWidth={1.65} />
              </button>

              {mobileMenuOpen && (
                <div className="wr-popover-enter absolute top-full right-0 z-50 mt-1.5 w-44 rounded-[10px] border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] p-1.5 shadow-[var(--popover-shadow)] backdrop-blur-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onTabChange("curate");
                    }}
                    className={`wr-press flex w-full items-center justify-between rounded-[6px] px-3 py-2 text-left text-[13px] ${
                      activeTab === "curate"
                        ? "bg-[var(--bg-surface-hover)] font-medium text-[var(--ink-primary)]"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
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
                    className={`wr-press flex w-full items-center justify-between rounded-[6px] px-3 py-2 text-left text-[13px] ${
                      activeTab === "darkroom"
                        ? "bg-[var(--bg-surface-hover)] font-medium text-[var(--ink-primary)]"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Sliders className="h-3.5 w-3.5" strokeWidth={1.6} />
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
                      className="wr-press flex w-full items-center gap-2 rounded-[6px] px-3 py-2 text-left text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <Upload className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>Import local file</span>
                    </button>
                  )}
                </div>
              )}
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
            className="absolute inset-0 bg-black/50 backdrop-blur-[3px]"
            onClick={() => setMobileSearchOpen(false)}
          />
          <div className="wr-popover-enter relative max-h-[85dvh] overflow-y-auto border-b border-[var(--border-visible)] bg-[var(--bg-surface)] px-4 pt-3 pb-5 shadow-[var(--popover-shadow)]">
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                submitQuery(draft);
              }}
              className="mb-4 flex items-center gap-2.5"
            >
              <div className="wr-gemini-focus flex h-11 flex-1 items-center gap-2 rounded-[7px] border border-[var(--border-visible)] bg-[var(--bg-recessed)] px-3 transition-[border-color,box-shadow] duration-200">
                <Search
                  className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                  strokeWidth={1.7}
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
                    className="wr-press wr-press-sm flex h-7 w-7 items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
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
