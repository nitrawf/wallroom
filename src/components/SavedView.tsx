"use client";

import React from "react";
import {
  Ban,
  Bookmark,
  ExternalLink,
  Sliders,
  Trash2,
  Undo2,
} from "lucide-react";
import type { BlocklistState, PinnedRecord } from "@/lib/types";

interface SavedViewProps {
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  onOpenPinned: (pin: PinnedRecord) => void;
  onRemovePin: (uid: string) => void;
  onUnblockUid: (uid: string) => void;
  onUnblockDhash: (dhash: string) => void;
}

export function SavedView({
  pins,
  blocklist,
  onOpenPinned,
  onRemovePin,
  onUnblockUid,
  onUnblockDhash,
}: SavedViewProps) {
  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-void)] p-5">
      <div className="mx-auto max-w-[1200px] space-y-8">
        {/* Pinned Collection */}
        <section className="space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
            <div className="flex items-center gap-2">
              <Bookmark className="h-4 w-4 text-[var(--ok)]" />
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                Pinned Collection
              </h2>
              <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                {pins.length}
              </span>
            </div>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Stored locally in IndexedDB
            </span>
          </div>

          {pins.length === 0 ? (
            <div className="rounded-[5px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-8 text-center text-xs text-[var(--ink-muted)]">
              No pinned wallpapers yet. Pin any audited or discovered wallpaper to keep it here across sessions.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {pins.map((pin) => (
                <article
                  key={pin.uid}
                  className="overflow-hidden rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
                >
                  {pin.thumbUrl ? (
                    <div className="relative aspect-video bg-black">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={pin.thumbUrl}
                        alt={pin.name}
                        className="h-full w-full object-cover"
                      />
                      {pin.totalScore !== undefined && (
                        <span className="font-mono-tabular absolute top-2 right-2 rounded-[3px] bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ok)]">
                          {pin.totalScore.toFixed(1)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="flex aspect-video items-center justify-center bg-[var(--bg-recessed)] font-mono-tabular text-[11px] text-[var(--ink-muted)]">
                      Local import · dHash {pin.dhash || "—"}
                    </div>
                  )}

                  <div className="space-y-2 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[var(--ink-primary)]">
                          {pin.name}
                        </div>
                        <div className="font-mono-tabular truncate text-[10px] text-[var(--ink-muted)]">
                          {pin.provider}
                          {pin.width && pin.height ? ` · ${pin.width}×${pin.height}` : ""}
                        </div>
                      </div>
                      {pin.sourceUrl && (
                        <a
                          href={pin.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--ink-muted)] hover:text-[var(--accent)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {pin.remoteUrl && (
                        <button
                          type="button"
                          onClick={() => onOpenPinned(pin)}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-[4px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]"
                        >
                          <Sliders className="h-3 w-3" />
                          <span>Open in Studio</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemovePin(pin.uid)}
                        className="flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--danger)]/60 hover:text-[var(--danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Blocklist (UIDs + 64-bit dHashes) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
            <div className="flex items-center gap-2">
              <Ban className="h-4 w-4 text-[var(--danger)]" />
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                Perceptual Blocklist (UID + 64-bit dHash)
              </h2>
              <span className="font-mono-tabular rounded-[3px] bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                {blocklist.uids.length} UIDs · {blocklist.dhashes.length} hashes
              </span>
            </div>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Hamming distance ≤ 8 auto-filtered
            </span>
          </div>

          {blocklist.uids.length === 0 && blocklist.dhashes.length === 0 ? (
            <div className="rounded-[5px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-6 text-center text-xs text-[var(--ink-muted)]">
              Blocklist is empty. Rejected wallpapers are tracked by both UID and 64-bit perceptual dHash so duplicates never reappear.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-3">
                <div className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
                  Blocked UIDs ({blocklist.uids.length})
                </div>
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {blocklist.uids.map((uid) => (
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
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-3">
                <div className="font-mono-tabular text-[10px] tracking-wider text-[var(--ink-muted)] uppercase">
                  Blocked Perceptual dHashes ({blocklist.dhashes.length})
                </div>
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {blocklist.dhashes.map((dh) => (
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
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
