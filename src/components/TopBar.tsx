"use client";

import React, { useRef } from "react";
import {
  Aperture,
  Bookmark,
  Brain,
  Search,
  Sliders,
  Upload,
} from "lucide-react";

export type AppTab = "curate" | "saved" | "darkroom";

interface TopBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  pinnedCount: number;
  blockedCount: number;
  studioCount: number;
  feedbackCount: number;
  onOpenLearningInspector: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
}

export function TopBar({
  activeTab,
  onTabChange,
  pinnedCount,
  blockedCount,
  studioCount,
  feedbackCount,
  onOpenLearningInspector,
  onUploadFiles,
}: TopBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)]/95 px-4 backdrop-blur-md">
      {/* Brand */}
      <button
        type="button"
        onClick={() => onTabChange("curate")}
        className="flex items-center gap-2.5 text-left transition-opacity hover:opacity-90"
      >
        <div className="flex h-7 w-7 items-center justify-center rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-recessed)] text-[var(--accent)]">
          <Aperture className="h-4 w-4" strokeWidth={1.8} />
        </div>
        <div className="flex items-baseline gap-2">
          <span className="font-display text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
            Wallroom
          </span>
          <span className="hidden text-[11px] text-[var(--ink-muted)] sm:inline">
            4K Human-Grade Curator
          </span>
        </div>
      </button>

      {/* Primary Navigation */}
      <nav
        aria-label="Primary views"
        className="flex items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5"
      >
        <button
          type="button"
          onClick={() => onTabChange("curate")}
          aria-pressed={activeTab === "curate"}
          className={`flex items-center gap-1.5 rounded-[4px] px-3 py-1 text-xs font-medium transition-colors ${
            activeTab === "curate"
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <Search className="h-3.5 w-3.5" />
          <span>Curate</span>
        </button>

        <button
          type="button"
          onClick={() => onTabChange("saved")}
          aria-pressed={activeTab === "saved"}
          className={`flex items-center gap-1.5 rounded-[4px] px-3 py-1 text-xs font-medium transition-colors ${
            activeTab === "saved"
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <Bookmark className="h-3.5 w-3.5" />
          <span>Saved</span>
          {(pinnedCount > 0 || blockedCount > 0) && (
            <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--ink-muted)]">
              {pinnedCount}
            </span>
          )}
        </button>
      </nav>

      {/* Secondary Controls: Learning Inspector + Darkroom (in the back) */}
      <div className="flex items-center gap-1.5">
        {activeTab === "darkroom" && (
          <>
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
              className="flex items-center gap-1.5 rounded-[5px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)]/20"
              title="Import local wallpaper files (or Ctrl+V to paste)"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Import</span>
            </button>
          </>
        )}

        <button
          type="button"
          onClick={onOpenLearningInspector}
          className="flex items-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          title="Inspect & calibrate what Wallroom learned from your feedback"
        >
          <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="hidden md:inline">Learned</span>
          {feedbackCount > 0 && (
            <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--accent)]">
              {feedbackCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() =>
            onTabChange(activeTab === "darkroom" ? "curate" : "darkroom")
          }
          aria-pressed={activeTab === "darkroom"}
          className={`flex items-center gap-1.5 rounded-[5px] border px-2.5 py-1 text-xs font-medium transition-colors ${
            activeTab === "darkroom"
              ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] text-[var(--accent)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink-secondary)]"
          }`}
          title="Optional color-grading & LUT darkroom"
        >
          <Sliders className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Darkroom</span>
          {studioCount > 0 && activeTab !== "darkroom" && (
            <span className="font-mono-tabular hidden text-[10px] opacity-75 sm:inline">
              ({studioCount})
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
