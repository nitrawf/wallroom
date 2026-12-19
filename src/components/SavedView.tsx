"use client";

import React, { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  Loader2,
  Sliders,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type { BlocklistState, PinnedRecord } from "@/lib/types";

export interface SavedViewProps {
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  onDownloadPinned: (pin: PinnedRecord) => Promise<void>;
  onOpenPinnedInDarkroom: (pin: PinnedRecord) => void;
  onRemovePin: (uid: string) => void;
  onUnblockUid: (uid: string) => void;
  onUnblockDhash: (dhash: string) => void;
}

function formatReasonLabel(reason?: string): string {
  if (!reason) return "";
  switch (reason) {
    case "ai_slop":
      return "AI-generated";
    case "blurry_upscaled":
      return "Soft or upscaled";
    case "compression_artifacts":
      return "Artifacts";
    case "not_my_taste":
      return "Not for me";
    case "cluttered_wallpaper":
      return "Too cluttered";
    case "off_topic":
      return "Wrong mood";
    default:
      return reason.replace(/_/g, " ");
  }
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

  useEffect(() => {
    if (!previewPin) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewPin(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewPin]);

  const hiddenCount = entries.length + legacyUids.length;

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="mx-auto max-w-[1600px] space-y-12 px-4 py-8 sm:px-6 sm:py-10 lg:px-10">
        {/* Saved Wallpapers */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div className="flex items-baseline gap-3">
              <h1 className="font-serif text-[26px] leading-tight font-normal tracking-[-0.02em] text-[var(--ink-primary)]">
                Saved
              </h1>
              <span className="font-mono-tabular text-xs text-[var(--ink-muted)]">
                {pins.length}
              </span>
            </div>
            <p className="text-[12px] text-[var(--ink-muted)]">
              Stored locally in your browser
            </p>
          </div>

          {pins.length === 0 ? (
            <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 py-14 text-center">
              <p className="font-serif text-[19px] font-normal text-[var(--ink-primary)]">
                No saved wallpapers yet.
              </p>
              <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
                Bookmark any piece while browsing to keep it here across sessions.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 2xl:grid-cols-4">
              {pins.map((pin) => {
                const isDownloading = downloadingUid === pin.uid;
                return (
                  <article
                    key={pin.uid}
                    className="group relative aspect-video overflow-hidden rounded-[4px] bg-[var(--bg-stage)] ring-1 ring-inset ring-white/[0.05] transition-[transform,box-shadow] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:hover:z-10 sm:hover:scale-[1.015] sm:hover:shadow-[0_18px_48px_rgba(0,0,0,0.55)] motion-reduce:sm:hover:scale-100"
                  >
                    {pin.thumbUrl ? (
                      <button
                        type="button"
                        onClick={() => setPreviewPin(pin)}
                        aria-label={`Preview ${pin.name}`}
                        className="block h-full w-full text-left focus:outline-none"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pin.thumbUrl}
                          alt={pin.name}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ) : (
                      <div className="font-mono-tabular flex h-full w-full items-center justify-center bg-[var(--bg-recessed)] text-[11px] text-[var(--ink-muted)]">
                        Local print
                      </div>
                    )}

                    {/* Isolated top-right remove button (hover/focus on desktop; mobile stays unobstructed) */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemovePin(pin.uid);
                      }}
                      aria-label={`Remove ${pin.name} from Saved`}
                      title="Remove from Saved"
                      className="absolute top-2.5 right-2.5 z-10 hidden h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[var(--ink-secondary)] opacity-0 backdrop-blur-sm transition-opacity duration-200 hover:border-white/25 hover:text-[var(--ink-primary)] sm:flex sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>

                    {/* Soft bottom vignette (hover/focus on desktop; mobile stays pure artwork) */}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 hidden items-end justify-between gap-3 bg-gradient-to-t from-[#0D0C0B]/88 via-[#0D0C0B]/30 to-transparent px-3.5 pt-12 pb-3 opacity-0 transition-opacity duration-200 sm:flex sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {pin.name}
                        </div>
                        <div className="font-mono-tabular truncate text-[11px] text-[var(--ink-secondary)]">
                          {pin.width && pin.height
                            ? `${pin.width} × ${pin.height} · `
                            : ""}
                          <span className="capitalize">{pin.provider}</span>
                        </div>
                      </div>

                      <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
                        {pin.remoteUrl && (
                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDownloadingUid(pin.uid);
                              void onDownloadPinned(pin).finally(() =>
                                setDownloadingUid(null)
                              );
                            }}
                            aria-label={`Download ${pin.name}`}
                            title="Download original"
                            className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[var(--ink-primary)] backdrop-blur-sm transition-colors hover:border-white/25 hover:bg-[#181614] disabled:opacity-50"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" strokeWidth={1.7} />
                            )}
                          </button>
                        )}
                        {pin.remoteUrl && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenPinnedInDarkroom(pin);
                            }}
                            aria-label={`Open ${pin.name} in Darkroom`}
                            title="Open in Darkroom"
                            className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[var(--ink-secondary)] backdrop-blur-sm transition-colors hover:border-white/25 hover:text-[var(--ink-primary)]"
                          >
                            <Sliders className="h-3.5 w-3.5" strokeWidth={1.7} />
                          </button>
                        )}
                        {pin.sourceUrl && (
                          <a
                            href={pin.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Open original source for ${pin.name}`}
                            title="Open original source"
                            className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-white/10 bg-[#11100F]/75 text-[var(--ink-secondary)] backdrop-blur-sm transition-colors hover:border-white/25 hover:text-[var(--ink-primary)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.7} />
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Hidden Wallpapers */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <div className="flex items-baseline gap-2.5">
              <h2 className="font-serif text-[20px] font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                Hidden
              </h2>
              <span className="font-mono-tabular text-xs text-[var(--ink-muted)]">
                {hiddenCount}
              </span>
            </div>
            <p className="text-[12px] text-[var(--ink-muted)]">
              Restoring brings back both the image and its duplicate fingerprint
            </p>
          </div>

          {entries.length === 0 && legacyUids.length === 0 && orphanDhashes.length === 0 ? (
            <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 py-8 text-center text-[13px] text-[var(--ink-muted)]">
              Nothing hidden yet. Pieces you hide stay out of your feed automatically.
            </div>
          ) : (
            <div className="space-y-4">
              {entries.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {entries.map((ent) => (
                    <div
                      key={ent.uid}
                      className="flex items-center gap-3 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
                    >
                      {ent.thumbUrl ? (
                        <div className="h-12 w-20 shrink-0 overflow-hidden rounded-[3px] bg-[var(--bg-stage)] opacity-75 ring-1 ring-inset ring-white/[0.05]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={ent.thumbUrl}
                            alt={ent.title || ent.uid}
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="font-mono-tabular flex h-12 w-20 shrink-0 items-center justify-center rounded-[3px] bg-[var(--bg-recessed)] text-[10px] text-[var(--ink-muted)]">
                          Hidden
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {ent.title || ent.uid}
                        </div>
                        {ent.reason && (
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            {formatReasonLabel(ent.reason)}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onUnblockUid(ent.uid)}
                        className="flex shrink-0 items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <Undo2 className="h-3 w-3" strokeWidth={1.7} />
                        <span>Restore</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {(legacyUids.length > 0 || orphanDhashes.length > 0) && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {legacyUids.length > 0 && (
                    <div className="space-y-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                      <div className="font-mono-tabular text-[10px] tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                        Other hidden items ({legacyUids.length})
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto">
                        {legacyUids.map((uid) => (
                          <div
                            key={uid}
                            className="flex items-center justify-between gap-2 rounded-[4px] bg-[var(--bg-recessed)] px-2.5 py-1.5"
                          >
                            <span className="font-mono-tabular truncate text-[11px] text-[var(--ink-secondary)]">
                              {uid}
                            </span>
                            <button
                              type="button"
                              onClick={() => onUnblockUid(uid)}
                              className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent-brass)] hover:underline"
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
                    <div className="space-y-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                      <div className="font-mono-tabular text-[10px] tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                        Visual fingerprints ({orphanDhashes.length})
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto">
                        {orphanDhashes.map((dh) => (
                          <div
                            key={dh}
                            className="flex items-center justify-between gap-2 rounded-[4px] bg-[var(--bg-recessed)] px-2.5 py-1.5"
                          >
                            <span className="font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
                              {dh}
                            </span>
                            <button
                              type="button"
                              onClick={() => onUnblockDhash(dh)}
                              className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent-brass)] hover:underline"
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
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-[var(--bg-stage)]/96 p-6 backdrop-blur-md"
        >
          <button
            type="button"
            aria-label="Close saved preview"
            onClick={() => setPreviewPin(null)}
            className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[#11100F]/80 text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.65} />
          </button>

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewPin.remoteUrl || previewPin.thumbUrl}
            alt={previewPin.name}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[76vh] max-w-[92vw] object-contain shadow-[0_28px_90px_rgba(0,0,0,0.88)]"
          />

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-wrap items-center justify-center gap-3 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-4 py-2.5 text-xs"
          >
            <span className="font-serif text-[16px] font-normal text-[var(--ink-primary)]">
              {previewPin.name}
            </span>
            {previewPin.width && previewPin.height && (
              <span className="font-mono-tabular text-[11.5px] text-[var(--ink-muted)]">
                {previewPin.width} × {previewPin.height}
              </span>
            )}
            <div className="flex items-center gap-1.5 pl-1">
              {previewPin.remoteUrl && (
                <button
                  type="button"
                  disabled={downloadingUid === previewPin.uid}
                  onClick={() => {
                    const target = previewPin;
                    setDownloadingUid(target.uid);
                    void onDownloadPinned(target).finally(() =>
                      setDownloadingUid(null)
                    );
                  }}
                  className="flex items-center gap-1.5 rounded-[5px] bg-[var(--cta-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--cta-ink)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {downloadingUid === previewPin.uid ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  <span>Download</span>
                </button>
              )}
              {previewPin.remoteUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const target = previewPin;
                    setPreviewPin(null);
                    onOpenPinnedInDarkroom(target);
                  }}
                  className="flex items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-visible)] hover:text-[var(--ink-primary)]"
                >
                  <Sliders className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Darkroom</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onRemovePin(previewPin.uid);
                  setPreviewPin(null);
                }}
                aria-label="Remove from Saved"
                className="flex items-center justify-center rounded-[5px] border border-[var(--border-subtle)] p-1.5 text-[var(--ink-muted)] transition-colors hover:border-[var(--danger)]/45 hover:text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
