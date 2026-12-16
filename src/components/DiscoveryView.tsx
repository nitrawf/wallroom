"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Ban,
  Bookmark,
  BookmarkCheck,
  Compass,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Sliders,
} from "lucide-react";
import type {
  AspectRatioId,
  BlocklistState,
  DiscoverResponse,
  DiscoveryCandidate,
  ProviderId,
  ThemePaletteSpec,
} from "@/lib/types";

interface DiscoveryViewProps {
  theme: ThemePaletteSpec;
  defaultAspectRatio: AspectRatioId;
  pinnedUids: Set<string>;
  blocklist: BlocklistState;
  inspectingUid: string | null;
  onInspectCandidate: (candidate: DiscoveryCandidate) => void;
  onPinCandidate: (candidate: DiscoveryCandidate) => void;
  onBlockCandidate: (candidate: DiscoveryCandidate) => void;
}

const ALL_SOURCES: Array<{ id: ProviderId; label: string; keyed?: boolean }> = [
  { id: "wallhaven", label: "Wallhaven 4K" },
  { id: "wikimedia", label: "Wikimedia Featured" },
  { id: "nasa", label: "NASA" },
  { id: "pexels", label: "Pexels", keyed: true },
  { id: "unsplash", label: "Unsplash", keyed: true },
];

const ASPECT_OPTIONS: AspectRatioId[] = ["16:9", "16:10", "21:9", "9:19.5"];

export function DiscoveryView({
  theme,
  defaultAspectRatio,
  pinnedUids,
  blocklist,
  inspectingUid,
  onInspectCandidate,
  onPinCandidate,
  onBlockCandidate,
}: DiscoveryViewProps) {
  const [query, setQuery] = useState("");
  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>(defaultAspectRatio);
  const [selectedSource, setSelectedSource] = useState<ProviderId | "all">("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<DiscoverResponse | null>(null);
  const lastAutoThemeIdRef = useRef<string>("");

  const runDiscover = useCallback(
    async (overrideQuery?: string, overrideSource?: ProviderId | "all", overrideAspect?: AspectRatioId) => {
      const effQuery = (overrideQuery !== undefined ? overrideQuery : query).trim();
      const effSource = overrideSource !== undefined ? overrideSource : selectedSource;
      const effAspect = overrideAspect !== undefined ? overrideAspect : aspectRatio;

      setLoading(true);
      setError(null);

      try {
        const sources: ProviderId[] =
          effSource === "all"
            ? ["wallhaven", "wikimedia", "nasa", "pexels", "unsplash"]
            : [effSource];

        const res = await fetch("/api/discover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            palette: theme.palette,
            polarity: theme.polarity,
            lumaRange: theme.lumaRange,
            sources,
            query: effQuery || undefined,
            wallhavenQueries: effQuery ? undefined : theme.wallhavenQueries,
            wikimediaCategories: theme.wikimediaCategories,
            nasaQuery: effQuery || theme.nasaQuery || undefined,
            optionalQuery: effQuery || theme.optionalQuery,
            aspectRatio: effAspect,
            limit: 24,
            excludeUids: blocklist.uids,
          }),
        });

        if (!res.ok) {
          throw new Error(`Discovery API returned ${res.status}`);
        }
        const data = (await res.json()) as DiscoverResponse;
        setResponse(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load candidates.");
      } finally {
        setLoading(false);
      }
    },
    [aspectRatio, blocklist.uids, query, selectedSource, theme]
  );

  // Auto-run once when opening Discover or when active theme changes
  useEffect(() => {
    if (lastAutoThemeIdRef.current !== theme.id) {
      lastAutoThemeIdRef.current = theme.id;
      setQuery("");
      void runDiscover("", selectedSource, aspectRatio);
    }
  }, [theme.id, aspectRatio, runDiscover, selectedSource]);

  const blockedUidSet = new Set(blocklist.uids);
  const visibleCandidates = (response?.candidates || []).filter(
    (c) => !blockedUidSet.has(c.uid)
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-void)]">
      {/* Discovery Search & Filter Bar */}
      <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-3">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Active Theme Chip */}
            <div className="flex items-center gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2.5 py-1.5">
              <div className="flex items-center gap-0.5">
                {theme.palette.slice(0, 5).map((hx, i) => (
                  <span
                    key={`${hx}-${i}`}
                    className="h-3 w-3 rounded-[2px] border border-white/15"
                    style={{ backgroundColor: hx }}
                  />
                ))}
              </div>
              <span className="text-xs font-medium text-[var(--ink-primary)]">
                {theme.name}
              </span>
              <span className="font-mono-tabular text-[10px] text-[var(--ink-muted)] uppercase">
                {theme.polarity}
              </span>
            </div>

            {/* Keyword Search */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runDiscover();
              }}
              className="flex min-w-[240px] flex-1 items-center gap-1.5"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={`Keywords (blank = "${theme.mood.slice(0, 56)}…")`}
                  className="w-full rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] py-1.5 pr-3 pl-8 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <select
                aria-label="Target aspect ratio"
                value={aspectRatio}
                onChange={(e) => {
                  const next = e.target.value as AspectRatioId;
                  setAspectRatio(next);
                  void runDiscover(query, selectedSource, next);
                }}
                className="font-mono-tabular rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1.5 text-xs text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
              >
                {ASPECT_OPTIONS.map((ar) => (
                  <option key={ar} value={ar}>
                    {ar}
                  </option>
                ))}
              </select>

              <button
                type="submit"
                disabled={loading}
                className="flex items-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Discover 4K</span>
              </button>
            </form>
          </div>

          {/* Source Filter Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedSource("all");
                  void runDiscover(query, "all", aspectRatio);
                }}
                className={`rounded-[3px] border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  selectedSource === "all"
                    ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] text-[var(--accent)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                All Balanced Sources
              </button>

              {ALL_SOURCES.map((src) => {
                const keyAvailable =
                  !src.keyed ||
                  (src.id === "pexels" && response?.keyedProvidersAvailable.pexels) ||
                  (src.id === "unsplash" && response?.keyedProvidersAvailable.unsplash);
                return (
                  <button
                    key={src.id}
                    type="button"
                    disabled={Boolean(src.keyed && response && !keyAvailable)}
                    onClick={() => {
                      setSelectedSource(src.id);
                      void runDiscover(query, src.id, aspectRatio);
                    }}
                    className={`rounded-[3px] border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      selectedSource === src.id
                        ? "border-[var(--accent)]/70 bg-[var(--accent-dim)] text-[var(--accent)]"
                        : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                    title={
                      src.keyed && !keyAvailable
                        ? `Set ${src.id.toUpperCase()} API key on Vercel to unlock`
                        : `Filter to ${src.label}`
                    }
                  >
                    {src.label}
                    {src.keyed && !keyAvailable ? " (key)" : ""}
                  </button>
                );
              })}
            </div>

            <div className="font-mono-tabular text-[11px] text-[var(--ink-muted)]">
              {visibleCandidates.length} candidates · round-robin · AI-tag filtered
            </div>
          </div>
        </div>
      </div>

      {/* Results Grid */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-[1600px] space-y-3">
          {error && (
            <div className="flex items-center gap-2 rounded-[4px] border border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3 py-2 text-xs text-[var(--danger)]">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {response && response.warnings.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11px] text-[var(--ink-muted)]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" />
              <span>{response.warnings.join(" · ")}</span>
            </div>
          )}

          {loading && visibleCandidates.length === 0 ? (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="overflow-hidden rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
                >
                  <div className="aspect-video animate-pulse bg-[var(--bg-raised)]" />
                  <div className="space-y-2 p-2.5">
                    <div className="h-3 w-2/3 animate-pulse rounded bg-[var(--bg-raised)]" />
                    <div className="h-7 w-full animate-pulse rounded bg-[var(--bg-recessed)]" />
                  </div>
                </div>
              ))}
            </div>
          ) : visibleCandidates.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] py-16 text-center">
              <Compass className="h-7 w-7 text-[var(--ink-muted)]" />
              <p className="text-sm font-medium text-[var(--ink-primary)]">
                No matching 4K candidates found
              </p>
              <p className="max-w-md text-xs text-[var(--ink-muted)]">
                Try clearing your keyword filter, switching to All Balanced Sources, or changing aspect ratio.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {visibleCandidates.map((cand) => {
                const isPinned = pinnedUids.has(cand.uid);
                const isInspecting = inspectingUid === cand.uid;
                return (
                  <article
                    key={cand.uid}
                    className="group flex flex-col overflow-hidden rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] transition-colors hover:border-[var(--border-strong)]"
                  >
                    {/* Direct thumbnail (0 Vercel proxy bandwidth!) */}
                    <div className="relative aspect-video overflow-hidden bg-black">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={cand.thumbUrl || cand.url}
                        alt={cand.title}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                      <div className="absolute top-2 left-2 flex items-center gap-1">
                        <span className="font-mono-tabular rounded-[3px] border border-white/15 bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-white/90 uppercase backdrop-blur-sm">
                          {cand.provider}
                        </span>
                        <span className="font-mono-tabular rounded-[3px] border border-white/15 bg-black/80 px-1.5 py-0.5 text-[10px] text-white/80 backdrop-blur-sm">
                          {cand.resolutionHint}
                        </span>
                      </div>

                      <div
                        className="font-mono-tabular absolute top-2 right-2 rounded-[3px] border border-[var(--accent)]/40 bg-black/85 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)] backdrop-blur-sm"
                        title="OKLab metadata pre-score"
                      >
                        {cand.preScore.toFixed(0)}
                      </div>

                      {cand.colors && cand.colors.length > 0 && (
                        <div className="absolute right-2 bottom-2 flex items-center gap-0.5 rounded-[3px] bg-black/75 p-0.5">
                          {cand.colors.slice(0, 5).map((hx, idx) => (
                            <span
                              key={`${hx}-${idx}`}
                              className="h-2.5 w-2.5 rounded-[1px]"
                              style={{ backgroundColor: hx }}
                            />
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Metadata & Actions */}
                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <div className="space-y-0.5">
                        <div className="flex items-start justify-between gap-1.5">
                          <h3 className="line-clamp-1 text-xs font-medium text-[var(--ink-primary)]">
                            {cand.title}
                          </h3>
                          {cand.sourceUrl && (
                            <a
                              href={cand.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 text-[var(--ink-muted)] hover:text-[var(--accent)]"
                              title="Open original source"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <p className="line-clamp-1 text-[10px] text-[var(--ink-muted)]">
                          {[cand.attribution, cand.license].filter(Boolean).join(" · ") ||
                            "4K verified candidate"}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isInspecting}
                          onClick={() => onInspectCandidate(cand)}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-[4px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20 disabled:opacity-50"
                        >
                          {isInspecting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Sliders className="h-3.5 w-3.5" />
                          )}
                          <span>{isInspecting ? "Loading…" : "Audit in Studio"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onPinCandidate(cand)}
                          className={`rounded-[4px] border p-1.5 transition-colors ${
                            isPinned
                              ? "border-[var(--ok)]/60 bg-[var(--ok-dim)] text-[var(--ok)]"
                              : "border-[var(--border-hairline)] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                          }`}
                          title={isPinned ? "Unpin" : "Pin to Saved"}
                        >
                          {isPinned ? (
                            <BookmarkCheck className="h-3.5 w-3.5" />
                          ) : (
                            <Bookmark className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => onBlockCandidate(cand)}
                          className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-1.5 text-[var(--ink-secondary)] transition-colors hover:border-[var(--danger)]/60 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                          title="Block permanently"
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
