"use client";

import React, { useRef } from "react";
import {
  Aperture,
  Bookmark,
  Compass,
  Monitor,
  Sliders,
  Upload,
} from "lucide-react";
import type { LayoutPreset, ThemePaletteSpec } from "@/lib/types";

export type AppTab = "studio" | "discover" | "saved";

interface TopBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  activeTheme: ThemePaletteSpec;
  activeLayout: LayoutPreset;
  studioCount: number;
  pinnedCount: number;
  blockedCount: number;
  onUploadFiles: (files: FileList | File[]) => void;
}

export function TopBar({
  activeTab,
  onTabChange,
  activeTheme,
  activeLayout,
  studioCount,
  pinnedCount,
  blockedCount,
  onUploadFiles,
}: TopBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3.5">
      {/* Brand */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-recessed)] text-[var(--accent)]">
          <Aperture className="h-4 w-4" strokeWidth={1.8} />
        </div>
        <div className="flex items-baseline gap-2">
          <span className="font-display text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
            Wallroom
          </span>
          <span className="font-mono-tabular hidden text-[10px] tracking-wider text-[var(--ink-muted)] uppercase sm:inline">
            OKLab · WebGL2
          </span>
        </div>
      </div>

      {/* Mode Switcher */}
      <nav
        aria-label="Primary views"
        className="flex items-center gap-0.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5"
      >
        <button
          type="button"
          onClick={() => onTabChange("studio")}
          className={`flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors ${
            activeTab === "studio"
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <Sliders className="h-3.5 w-3.5" />
          <span>Studio</span>
          {studioCount > 0 && (
            <span className="font-mono-tabular rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--ink-muted)]">
              {studioCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onTabChange("discover")}
          className={`flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors ${
            activeTab === "discover"
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <Compass className="h-3.5 w-3.5" />
          <span>Discover 4K</span>
        </button>

        <button
          type="button"
          onClick={() => onTabChange("saved")}
          className={`flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors ${
            activeTab === "saved"
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <Bookmark className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Saved</span>
          {(pinnedCount > 0 || blockedCount > 0) && (
            <span className="font-mono-tabular rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--ink-muted)]">
              {pinnedCount}
            </span>
          )}
        </button>
      </nav>

      {/* Active Theme / Layout Telemetry + Upload CTA */}
      <div className="flex items-center gap-2">
        <div
          className="hidden items-center gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 lg:flex"
          title={`Active palette: ${activeTheme.name}`}
        >
          <div className="flex items-center gap-0.5">
            {activeTheme.palette.slice(0, 5).map((hex, i) => (
              <span
                key={`${hex}-${i}`}
                className="h-2.5 w-2.5 rounded-[2px] border border-white/15"
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
          <span className="max-w-[115px] truncate text-[11px] text-[var(--ink-secondary)]">
            {activeTheme.name}
          </span>
        </div>

        <div
          className="hidden items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] xl:flex"
          title={`Layout preset: ${activeLayout.name}`}
        >
          <Monitor className="h-3 w-3 text-[var(--ink-muted)]" />
          <span>{activeLayout.shortName}</span>
        </div>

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
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1.5 rounded-[4px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)]/20"
          title="Import one or multiple wallpapers (or press Ctrl+V to paste)"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>Import</span>
        </button>
      </div>
    </header>
  );
}
