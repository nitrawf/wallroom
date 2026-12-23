"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Download,
  ExternalLink,
  Loader2,
  Sliders,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type { BlocklistState, PinnedRecord } from "@/lib/types";

export interface SavedViewProps {
  pins: PinnedRecord[];
  blocklist: BlocklistState;
  externalPreviewUid?: string | null;
  onPreviewPinChange?: (pin: PinnedRecord | null) => void;
  onDownloadPinned: (pin: PinnedRecord) => Promise<void>;
  onOpenPinnedInDarkroom: (pin: PinnedRecord) => void;
  onRemovePin: (uid: string) => void;
  onUnblockUid: (uid: string) => void;
  onUnblockDhash: (dhash: string) => void;
}

const UNSPLASH_HOME_URL =
  "https://unsplash.com/?utm_source=wallroom&utm_medium=referral";
const PEXELS_HOME_URL = "https://www.pexels.com";
const CMA_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";

function ensureUnsplashUtm(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === "unsplash.com" ||
      parsed.hostname.endsWith(".unsplash.com")
    ) {
      if (!parsed.searchParams.has("utm_source")) {
        parsed.searchParams.set("utm_source", "wallroom");
      }
      if (!parsed.searchParams.has("utm_medium")) {
        parsed.searchParams.set("utm_medium", "referral");
      }
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

function joinWithMidDot(
  parts: React.ReactNode[],
  onDarkOverlay?: boolean
): React.ReactNode {
  return parts.map((part, idx) => (
    <React.Fragment key={idx}>
      {idx > 0 && (
        <span
          aria-hidden="true"
          className={onDarkOverlay ? "text-white/50" : "text-[var(--ink-faint)]"}
        >
          {" · "}
        </span>
      )}
      {part}
    </React.Fragment>
  ));
}

function renderPinAttribution(
  pin: PinnedRecord,
  opts?: { stopPropagation?: boolean; compact?: boolean; onDarkOverlay?: boolean }
): React.ReactNode {
  const stop = opts?.stopPropagation
    ? (e: React.MouseEvent) => e.stopPropagation()
    : undefined;
  const pointerClass = opts?.stopPropagation
    ? "pointer-events-none sm:group-hover:pointer-events-auto sm:group-focus-within:pointer-events-auto "
    : "";
  const linkClass = opts?.onDarkOverlay
    ? `${pointerClass}text-white/85 underline decoration-white/30 underline-offset-[3px] transition-colors hover:text-white hover:decoration-white/75`
    : `${pointerClass}text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-[3px] transition-colors hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-primary)]`;
  const emphasisClass = opts?.onDarkOverlay
    ? "text-white/90"
    : "text-[var(--ink-secondary)]";
  const authorName = pin.attribution?.trim();
  const provider = (pin.provider || "").toLowerCase();

  switch (provider) {
    case "unsplash": {
      const authorHref = ensureUnsplashUtm(pin.authorUrl);
      return (
        <>
          {authorName ? (
            <>
              Photo by{" "}
              {authorHref ? (
                <a
                  href={authorHref}
                  target="_blank"
                  rel="noopener"
                  onClick={stop}
                  className={linkClass}
                >
                  {authorName}
                </a>
              ) : (
                <span className={emphasisClass}>{authorName}</span>
              )}{" "}
              on{" "}
            </>
          ) : (
            "Photo on "
          )}
          <a
            href={UNSPLASH_HOME_URL}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            Unsplash
          </a>
        </>
      );
    }

    case "pexels": {
      return (
        <>
          {authorName ? (
            <>
              Photo by{" "}
              {pin.authorUrl ? (
                <a
                  href={pin.authorUrl}
                  target="_blank"
                  rel="noopener"
                  onClick={stop}
                  className={linkClass}
                >
                  {authorName}
                </a>
              ) : (
                <span className={emphasisClass}>{authorName}</span>
              )}{" "}
              on{" "}
            </>
          ) : (
            "Photo on "
          )}
          <a
            href={PEXELS_HOME_URL}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            Pexels
          </a>
        </>
      );
    }

    case "wikimedia": {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          pin.authorUrl ? (
            <a
              key="author"
              href={pin.authorUrl}
              target="_blank"
              rel="noopener"
              onClick={stop}
              className={linkClass}
            >
              {authorName}
            </a>
          ) : (
            <span key="author" className={emphasisClass}>
              {authorName}
            </span>
          )
        );
      }
      if (pin.license || pin.licenseUrl) {
        parts.push(
          pin.licenseUrl ? (
            <a
              key="license"
              href={pin.licenseUrl}
              target="_blank"
              rel="noopener"
              onClick={stop}
              className={linkClass}
            >
              {pin.license || "License"}
            </a>
          ) : (
            <span key="license">{pin.license}</span>
          )
        );
      }
      parts.push(
        pin.sourceUrl ? (
          <a
            key="source"
            href={pin.sourceUrl}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            Wikimedia Commons
          </a>
        ) : (
          <span key="source">Wikimedia Commons</span>
        )
      );
      return joinWithMidDot(parts, opts?.onDarkOverlay);
    }

    case "cleveland": {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          pin.authorUrl ? (
            <a
              key="artist"
              href={pin.authorUrl}
              target="_blank"
              rel="noopener"
              onClick={stop}
              className={linkClass}
            >
              {authorName}
            </a>
          ) : (
            <span key="artist" className={emphasisClass}>
              {authorName}
            </span>
          )
        );
      }
      parts.push(
        <a
          key="cc0"
          href={pin.licenseUrl || CMA_CC0_URL}
          target="_blank"
          rel="noopener"
          onClick={stop}
          className={linkClass}
        >
          CC0 1.0
        </a>
      );
      parts.push(
        <a
          key="cma"
          href={pin.sourceUrl || "https://www.clevelandart.org/open-access"}
          target="_blank"
          rel="noopener"
          onClick={stop}
          className={linkClass}
        >
          {opts?.compact ? "Cleveland Museum" : "Cleveland Museum of Art"}
        </a>
      );
      return joinWithMidDot(parts, opts?.onDarkOverlay);
    }

    case "nasa": {
      const courtesyLabel = authorName
        ? /\bnasa\b/i.test(authorName)
          ? authorName
          : `${authorName} / NASA`
        : "NASA";
      return joinWithMidDot(
        [
          <span key="courtesy">
            Image courtesy of{" "}
            <span className={emphasisClass}>{courtesyLabel}</span>
          </span>,
          <a
            key="nasa-lib"
            href={pin.sourceUrl || "https://images.nasa.gov"}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            NASA Library
          </a>,
        ],
        opts?.onDarkOverlay
      );
    }

    case "konachan":
    case "wallhaven": {
      const hostName = provider === "konachan" ? "Konachan" : "Wallhaven";
      const parts: React.ReactNode[] = [];
      if (pin.artistSourceUrl) {
        parts.push(
          <a
            key="artist-source"
            href={pin.artistSourceUrl}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            Artist source ↗
          </a>
        );
      }
      if (authorName) {
        parts.push(
          <span key="uploader">
            Uploaded by{" "}
            <span className={emphasisClass}>{authorName}</span>
          </span>
        );
      }
      parts.push(
        pin.sourceUrl ? (
          <a
            key="host"
            href={pin.sourceUrl}
            target="_blank"
            rel="noopener"
            onClick={stop}
            className={linkClass}
          >
            {hostName}
          </a>
        ) : (
          <span key="host">{hostName}</span>
        )
      );
      return joinWithMidDot(parts, opts?.onDarkOverlay);
    }

    default: {
      const parts: React.ReactNode[] = [];
      if (authorName) {
        parts.push(
          pin.authorUrl ? (
            <a
              key="author"
              href={pin.authorUrl}
              target="_blank"
              rel="noopener"
              onClick={stop}
              className={linkClass}
            >
              {authorName}
            </a>
          ) : (
            <span key="author" className={emphasisClass}>
              {authorName}
            </span>
          )
        );
      }
      if (pin.license || pin.licenseUrl) {
        parts.push(
          pin.licenseUrl ? (
            <a
              key="license"
              href={pin.licenseUrl}
              target="_blank"
              rel="noopener"
              onClick={stop}
              className={linkClass}
            >
              {pin.license || "License"}
            </a>
          ) : (
            <span key="license">{pin.license}</span>
          )
        );
      }
      if (parts.length === 0 && pin.provider) {
        parts.push(
          <span key="provider" className="capitalize">
            {pin.provider}
          </span>
        );
      }
      return joinWithMidDot(parts, opts?.onDarkOverlay);
    }
  }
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
  externalPreviewUid,
  onPreviewPinChange,
  onDownloadPinned,
  onOpenPinnedInDarkroom,
  onRemovePin,
  onUnblockUid,
  onUnblockDhash,
}: SavedViewProps) {
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);
  const [internalPreviewUid, setInternalPreviewUid] = useState<string | null>(
    null
  );

  const isPreviewControlled = externalPreviewUid !== undefined;
  const activePreviewUid = isPreviewControlled
    ? externalPreviewUid
    : internalPreviewUid;

  const previewPin = useMemo(
    () =>
      activePreviewUid
        ? pins.find((p) => p.uid === activePreviewUid) ?? null
        : null,
    [activePreviewUid, pins]
  );

  const setPreviewPin = useCallback(
    (pin: PinnedRecord | null) => {
      if (!isPreviewControlled) {
        setInternalPreviewUid(pin?.uid ?? null);
      }
      onPreviewPinChange?.(pin);
    },
    [isPreviewControlled, onPreviewPinChange]
  );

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
  }, [previewPin, setPreviewPin]);

  const hiddenCount = entries.length + legacyUids.length + orphanDhashes.length;

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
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
          ) : (() => {
            const portraitPinCount = pins.filter(
              (p) => Boolean(p.width && p.height && p.height > p.width)
            ).length;
            const mostlyPortrait = portraitPinCount > pins.length / 2;
            const savedGridClass = mostlyPortrait
              ? "grid grid-cols-2 items-start gap-3 sm:grid-cols-3 sm:gap-5 lg:grid-cols-4 xl:grid-cols-5"
              : "grid grid-cols-1 items-start gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 2xl:grid-cols-4";
            return (
            <div className={savedGridClass}>
              {pins.map((pin) => {
                const isDownloading = downloadingUid === pin.uid;
                const isPortraitPin = Boolean(
                  pin.width && pin.height && pin.height > pin.width
                );
                const pinRatio =
                  pin.width && pin.height ? pin.width / pin.height : 0;
                const pinAspectClass = isPortraitPin
                  ? "aspect-[9/16]"
                  : pinRatio >= 2.08
                    ? "aspect-[21/9]"
                    : "aspect-video";
                const pinObjectPosClass =
                  isPortraitPin && pinRatio > 0 && pinRatio < 0.55
                    ? "object-[50%_28%]"
                    : "object-center";
                const pinThumbUrl = normalizeDisplayThumbUrl(pin.thumbUrl, {
                  provider: pin.provider,
                  width: pin.width,
                  height: pin.height,
                });
                return (
                  <article
                    key={pin.uid}
                    className={`wr-press group relative ${pinAspectClass} overflow-hidden rounded-[8px] bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] transition-[transform,box-shadow,border-color] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:hover:z-10 sm:hover:-translate-y-1 sm:hover:ring-[var(--card-hover-ring)] sm:hover:shadow-[var(--popover-shadow)] motion-reduce:sm:hover:translate-y-0`}
                  >
                    {pinThumbUrl ? (
                      <button
                        type="button"
                        onClick={() => setPreviewPin(pin)}
                        aria-label={`Preview ${pin.name}`}
                        className="block h-full w-full overflow-hidden text-left focus:outline-none"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pinThumbUrl}
                          alt={pin.name}
                          loading="lazy"
                          className={`h-full w-full object-cover ${pinObjectPosClass} transition-transform duration-[480ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:scale-[1.04] motion-reduce:sm:group-hover:scale-100`}
                        />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPreviewPin(pin)}
                        aria-label={`Inspect ${pin.name}`}
                        className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[var(--bg-recessed)] px-3 text-center transition-colors hover:bg-[var(--bg-surface-hover)] focus:outline-none"
                      >
                        <span className="font-mono-tabular text-[10px] tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                          Local print
                        </span>
                        <span className="line-clamp-2 text-[12px] text-[var(--ink-secondary)]">
                          {pin.name}
                        </span>
                      </button>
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
                      className="wr-press-sm pointer-events-none absolute top-2.5 right-2.5 z-10 hidden h-7 w-7 items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] opacity-0 backdrop-blur-md transition-opacity duration-200 hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] sm:flex sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>

                    {/* Soft bottom vignette (hover/focus on desktop; mobile stays pure artwork) */}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 hidden items-end justify-between gap-3 bg-gradient-to-t from-black/82 via-black/32 to-transparent px-3.5 pt-12 pb-3 opacity-0 transition-opacity duration-200 sm:flex sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="truncate text-[13px] font-medium text-white">
                          {pin.name}
                        </div>
                        <div className="truncate text-[11px] leading-snug text-white/75">
                          {pin.width && pin.height ? (
                            <>
                              <span className="font-mono-tabular text-white/90">
                                {pin.width} × {pin.height}
                              </span>
                              <span aria-hidden="true" className="text-white/50">
                                {" · "}
                              </span>
                            </>
                          ) : null}
                          {renderPinAttribution(pin, {
                            stopPropagation: true,
                            compact: true,
                            onDarkOverlay: true,
                          })}
                        </div>
                      </div>

                      <div className="pointer-events-none flex shrink-0 items-center gap-1.5 sm:group-focus-within:pointer-events-auto sm:group-hover:pointer-events-auto">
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
                            className="wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-primary)] backdrop-blur-md hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] disabled:opacity-50"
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
                            className="wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] backdrop-blur-md hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
                          >
                            <Sliders className="h-3.5 w-3.5" strokeWidth={1.7} />
                          </button>
                        )}
                        {pin.sourceUrl && (
                          <a
                            href={
                              pin.provider === "unsplash"
                                ? ensureUnsplashUtm(pin.sourceUrl)
                                : pin.sourceUrl
                            }
                            target="_blank"
                            rel="noopener"
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Open original source for ${pin.name}`}
                            title="Open original source"
                            className="wr-press-sm flex h-[30px] w-[30px] items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] backdrop-blur-md hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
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
            );
          })()}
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
                      className="flex items-center gap-3 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 transition-colors hover:border-[var(--border-visible)]"
                    >
                      {ent.thumbUrl ? (
                        <div className="h-12 w-20 shrink-0 overflow-hidden rounded-[4px] bg-[var(--card-bg)] opacity-80 ring-1 ring-inset ring-[var(--card-ring)]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={ent.thumbUrl}
                            alt={ent.title || ent.uid}
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="font-mono-tabular flex h-12 w-20 shrink-0 items-center justify-center rounded-[4px] bg-[var(--bg-recessed)] text-[10px] text-[var(--ink-muted)]">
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
                        className="wr-press flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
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
                              className="wr-press-sm flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent-brass)] hover:underline"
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
                              className="wr-press-sm flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent-brass)] hover:underline"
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
          className="wr-lightbox-enter fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 overflow-y-auto bg-[var(--bg-stage)]/96 p-4 pt-14 backdrop-blur-md sm:gap-6 sm:p-6"
        >
          <button
            type="button"
            aria-label="Close saved preview"
            onClick={() => setPreviewPin(null)}
            className="wr-press fixed top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] backdrop-blur-md hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.65} />
          </button>

          {previewPin.remoteUrl || previewPin.thumbUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              key={previewPin.uid}
              src={
                previewPin.remoteUrl ||
                normalizeDisplayThumbUrl(previewPin.thumbUrl, {
                  provider: previewPin.provider,
                  width: previewPin.width,
                  height: previewPin.height,
                })
              }
              alt={previewPin.name}
              onClick={(e) => e.stopPropagation()}
              onError={(e) => {
                const img = e.currentTarget;
                const stage = img.dataset.fallbackStage || "0";
                const safeThumb = normalizeDisplayThumbUrl(previewPin.thumbUrl, {
                  provider: previewPin.provider,
                  width: previewPin.width,
                  height: previewPin.height,
                });
                if (stage === "0" && previewPin.remoteUrl) {
                  img.dataset.fallbackStage = "1";
                  img.src = `/api/proxy?url=${encodeURIComponent(previewPin.remoteUrl)}`;
                } else if (stage !== "2" && safeThumb && img.src !== safeThumb) {
                  img.dataset.fallbackStage = "2";
                  img.src = safeThumb;
                }
              }}
              className="max-h-[54dvh] max-w-[92vw] shrink-0 object-contain shadow-[0_28px_90px_rgba(0,0,0,0.88)] sm:max-h-[72dvh]"
            />
          ) : (
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex h-36 w-full max-w-sm items-center justify-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 text-center text-xs text-[var(--ink-muted)]"
            >
              Local file preview unavailable across reloads.
            </div>
          )}

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-w-[92vw] flex-wrap items-center justify-between gap-x-5 gap-y-2.5 rounded-[8px] border border-[var(--border-visible)] bg-[var(--bg-recessed)] px-4 py-3 text-xs shadow-[var(--popover-shadow)]"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="font-serif text-[16px] font-normal text-[var(--ink-primary)]">
                  {previewPin.name}
                </span>
                {previewPin.width && previewPin.height && (
                  <span className="font-mono-tabular text-[11.5px] text-[var(--ink-muted)]">
                    {previewPin.width} × {previewPin.height}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                <span>{renderPinAttribution(previewPin)}</span>
                {previewPin.sourceUrl && (
                  <>
                    <span aria-hidden="true" className="text-[var(--ink-faint)]">
                      ·
                    </span>
                    <a
                      href={
                        previewPin.provider === "unsplash"
                          ? ensureUnsplashUtm(previewPin.sourceUrl)
                          : previewPin.sourceUrl
                      }
                      target="_blank"
                      rel="noopener"
                      className="inline-flex items-center gap-1 text-[var(--ink-secondary)] underline decoration-[var(--border-visible)] underline-offset-[3px] transition-colors hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-primary)]"
                    >
                      <span>Original source</span>
                      <ExternalLink className="h-3 w-3" strokeWidth={1.65} />
                    </a>
                  </>
                )}
              </div>

              {previewPin.provider === "nasa" && (
                <p className="text-[10.5px] text-[var(--ink-muted)]">
                  NASA imagery does not imply endorsement.
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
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
                  className="wr-cta-shine wr-press flex items-center gap-1.5 rounded-[5px] bg-[var(--cta-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--cta-ink)] hover:opacity-90 disabled:opacity-50"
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
                    if (!isPreviewControlled) {
                      setInternalPreviewUid(null);
                    }
                    onOpenPinnedInDarkroom(target);
                  }}
                  className="wr-press flex items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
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
                className="wr-press-sm flex items-center justify-center rounded-[5px] border border-[var(--border-subtle)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--danger)]/45 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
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
