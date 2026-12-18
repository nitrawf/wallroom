"use client";

import React, { useState } from "react";
import {
  Ban,
  Bookmark,
  Download,
  ExternalLink,
  Loader2,
  Sliders,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type { BlocklistState, PinnedRecord } from "@/lib/types";

interface SavedViewProps {
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  onDownloadPinned: (pin: PinnedRecord) => Promise<void>;
  onOpenPinnedInDarkroom: (pin: PinnedRecord) => void;
  onRemovePin: (uid: string) => void;
  onUnblockUid: (uid: string) => void;
  onUnblockDhash: (dhash: string) => void;
}

export function SavedView({
  pins,
  blocklist,
  onDownloadPinned,
  onOpenPinnedInDarkroom,
  onRemovePin,
  onUnblockUid,
  onUnblockDhash,
}: SavedViewProps) {
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);
  const [previewPin, setPreviewPin] = useState<PinnedRecord | null>(null);

  const entries = blocklist.entries ?? [];
  const coveredUids = new Set(entries.map((e) => e.uid));
  const legacyUids = blocklist.uids.filter((u) => !coveredUids.has(u));
  const coveredDhashes = new Set(entries.map((e) => e.dhash).filter(Boolean));
  const orphanDhashes = blocklist.dhashes.filter((d) => !coveredDhashes.has(d));

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-void)] p-5">
      <div className="mx-auto max-w-[1200px] space-y-8">
        {/* Saved Wallpapers */}
        <section className="space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
            <div className="flex items-center gap-2">
              <Bookmark className="h-4 w-4 text-[var(--ok)]" />
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                Saved Wallpapers
              </h2>
              <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                {pins.length}
              </span>
            </div>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Stored locally in your browser · click any image to preview
            </span>
          </div>

          {pins.length === 0 ? (
            <div className="rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-8 text-center text-xs text-[var(--ink-muted)]">
              No saved wallpapers yet. Bookmark any wallpaper while curating to keep it here across sessions.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {pins.map((pin) => {
                const isDownloading = downloadingUid === pin.uid;
                return (
                  <article
                    key={pin.uid}
                    className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
                  >
                    {pin.thumbUrl ? (
                      <button
                        type="button"
                        onClick={() => setPreviewPin(pin)}
                        className="relative block aspect-video w-full overflow-hidden bg-black text-left"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pin.thumbUrl}
                          alt={pin.name}
                          className="h-full w-full object-cover transition-transform duration-300 hover:scale-[1.03]"
                        />
                        {pin.totalScore !== undefined && (
                          <span className="font-mono-tabular absolute top-2 right-2 rounded-full bg-black/80 px-2 py-0.5 text-[10px] font-semibold text-[var(--ok)]">
                            {Math.round(pin.totalScore)}
                          </span>
                        )}
                      </button>
                    ) : (
                      <div className="flex aspect-video items-center justify-center bg-[var(--bg-recessed)] font-mono-tabular text-[11px] text-[var(--ink-muted)]">
                        Local import
                      </div>
                    )}

                    <div className="space-y-2.5 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-[var(--ink-primary)]">
                            {pin.name}
                          </div>
                          <div className="font-mono-tabular truncate text-[10px] text-[var(--ink-muted)]">
                            {pin.provider}
                            {pin.width && pin.height
                              ? ` · ${pin.width}×${pin.height}`
                              : ""}
                          </div>
                        </div>
                        {pin.sourceUrl && (
                          <a
                            href={pin.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[var(--ink-muted)] hover:text-[var(--accent)]"
                            title="Open original source"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {pin.remoteUrl && (
                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={() => {
                              setDownloadingUid(pin.uid);
                              void onDownloadPinned(pin).finally(() =>
                                setDownloadingUid(null)
                              );
                            }}
                            className="flex flex-1 items-center justify-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            <span>Download</span>
                          </button>
                        )}
                        {pin.remoteUrl && (
                          <button
                            type="button"
                            onClick={() => onOpenPinnedInDarkroom(pin)}
                            className="flex items-center justify-center rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-1.5 text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                            title="Open in Darkroom"
                          >
                            <Sliders className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemovePin(pin.uid)}
                          className="flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--danger)]/60 hover:text-[var(--danger)]"
                          title="Remove from Saved"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Human-Readable Hidden Wallpapers */}
        <section className="space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
            <div className="flex items-center gap-2">
              <Ban className="h-4 w-4 text-[var(--danger)]" />
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                Hidden Wallpapers
              </h2>
              <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                {entries.length + legacyUids.length} hidden
              </span>
            </div>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Restoring unblocks both the wallpaper and its duplicate fingerprint
            </span>
          </div>

          {entries.length === 0 && legacyUids.length === 0 && orphanDhashes.length === 0 ? (
            <div className="rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-6 text-center text-xs text-[var(--ink-muted)]">
              Nothing hidden yet. Wallpapers you hide are remembered by both ID and visual fingerprint so reposts never reappear.
            </div>
          ) : (
            <div className="space-y-3">
              {entries.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {entries.map((ent) => (
                    <div
                      key={ent.uid}
                      className="flex items-center gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2"
                    >
                      {ent.thumbUrl ? (
                        <div className="h-12 w-20 shrink-0 overflow-hidden rounded-[3px] bg-black opacity-70">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={ent.thumbUrl}
                            alt={ent.title || ent.uid}
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="flex h-12 w-20 shrink-0 items-center justify-center rounded-[3px] bg-[var(--bg-recessed)] font-mono-tabular text-[9px] text-[var(--ink-muted)]">
                          Hidden
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="truncate text-xs font-medium text-[var(--ink-primary)]">
                          {ent.title || ent.uid}
                        </div>
                        {ent.reason && (
                          <div className="text-[10px] text-[var(--ink-muted)] capitalize">
                            Reason: {ent.reason.replace(/_/g, " ")}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onUnblockUid(ent.uid)}
                        className="flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]/60"
                      >
                        <Undo2 className="h-3 w-3" />
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {(legacyUids.length > 0 || orphanDhashes.length > 0) && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {legacyUids.length > 0 && (
                    <div className="space-y-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-3">
                      <div className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
                        Other Hidden IDs ({legacyUids.length})
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto">
                        {legacyUids.map((uid) => (
                          <div
                            key={uid}
                            className="flex items-center justify-between gap-2 rounded-[3px] bg-[var(--bg-recessed)] px-2 py-1"
                          >
                            <span className="font-mono-tabular truncate text-[11px] text-[var(--ink-secondary)]">
                              {uid}
                            </span>
                            <button
                              type="button"
                              onClick={() => onUnblockUid(uid)}
                              className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--accent)] hover:underline"
                            >
                              <Undo2 className="h-3 w-3" />
                              Restore
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {orphanDhashes.length > 0 && (
                    <div className="space-y-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-3">
                      <div className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
                        Visual Fingerprints ({orphanDhashes.length})
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto">
                        {orphanDhashes.map((dh) => (
                          <div
                            key={dh}
                            className="flex items-center justify-between gap-2 rounded-[3px] bg-[var(--bg-recessed)] px-2 py-1"
                          >
                            <span className="font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
                              {dh}
                            </span>
                            <button
                              type="button"
                              onClick={() => onUnblockDhash(dh)}
                              className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--accent)] hover:underline"
                            >
                              <Undo2 className="h-3 w-3" />
                              Restore
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Quick Lightbox Preview for Saved Wallpapers */}
      {previewPin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewPin.name}
          onClick={() => setPreviewPin(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/92 p-6 backdrop-blur-md"
        >
          <button
            type="button"
            aria-label="Close saved preview"
            onClick={() => setPreviewPin(null)}
            className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-white/40"
          >
            <X className="h-4 w-4" />
          </button>

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewPin.remoteUrl || previewPin.thumbUrl}
            alt={previewPin.name}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[78vh] max-w-[92vw] rounded-[6px] border border-white/15 object-contain shadow-2xl"
          />

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-wrap items-center gap-3 rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-2 text-xs"
          >
            <span className="font-medium text-[var(--ink-primary)]">
              {previewPin.name}
            </span>
            {previewPin.width && previewPin.height && (
              <span className="font-mono-tabular text-[var(--ink-muted)]">
                {previewPin.width}×{previewPin.height}
              </span>
            )}
            {previewPin.remoteUrl && (
              <button
                type="button"
                onClick={() => void onDownloadPinned(previewPin)}
                className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 font-semibold text-black"
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
