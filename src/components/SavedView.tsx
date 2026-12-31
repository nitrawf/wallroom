"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  Check,
  Compass,
  Download,
  ExternalLink,
  FolderPlus,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Share2,
  Sliders,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  BOARD_COLORS,
  MAX_BOARDS,
  decodeSharedBoardParam,
  encodeSharedBoardParam,
  type SavedBoard,
} from "@/lib/boards";
import {
  buildWallroomUrl,
  extractWikimediaShareFilename,
} from "@/lib/navigationHistory";
import { normalizeDisplayThumbUrl } from "@/lib/smartCrop";
import type {
  BlocklistState,
  DiscoveryCandidate,
  PinnedRecord,
} from "@/lib/types";

export interface SavedViewProps {
  pins: PinnedRecord[];
  boards: SavedBoard[];
  selectedBoardId: string | null;
  onSelectBoardId: (boardId: string | null) => void;
  sharedBoardToken: string | null;
  blocklist: BlocklistState;
  externalPreviewUid?: string | null;
  onPreviewPinChange?: (pin: PinnedRecord | null) => void;
  onDownloadPinned: (pin: PinnedRecord) => Promise<void>;
  onOpenPinnedInDarkroom: (pin: PinnedRecord) => void;
  onRemovePin: (uid: string) => void;
  onUnblockUid: (uid: string) => void;
  onUnblockDhash: (dhash: string) => void;
  onCreateBoard: (
    name: string,
    color?: string,
    initialUids?: string[]
  ) => SavedBoard | null;
  onRenameBoard: (boardId: string, name: string, color?: string) => void;
  onDeleteBoard: (boardId: string) => void;
  onTogglePinInBoard: (boardId: string, uid: string) => void;
  onExportLibrary: () => void;
  onImportLibrary: (fileText: string) => Promise<void> | void;
  onImportSharedBoard: (
    boardName: string,
    sharedPins: PinnedRecord[]
  ) => Promise<void> | void;
  onDismissSharedBoard: () => void;
  onBrowseDiscover?: () => void;
  onNotify: (message: string) => void;
}

const UNSPLASH_HOME_URL =
  "https://unsplash.com/?utm_source=wallroom&utm_medium=referral";
const PEXELS_HOME_URL = "https://www.pexels.com";
const CMA_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  let copied = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied && typeof document !== "undefined") {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = document.execCommand("copy");
      ta.remove();
    } catch {
      copied = false;
    }
  }
  return copied;
}

function candidateToPinnedRecord(cand: DiscoveryCandidate): PinnedRecord {
  return {
    uid: cand.uid,
    name: cand.title || cand.filename || cand.uid,
    dhash: cand.thumbDhash || "",
    themeId: "curated",
    provider: cand.provider,
    remoteUrl: cand.url,
    thumbUrl: cand.thumbUrl || cand.url,
    sourceUrl: cand.sourceUrl,
    artistSourceUrl: cand.artistSourceUrl,
    attribution:
      cand.attribution ||
      (cand.provider === "konachan" || cand.provider === "wallhaven"
        ? cand.provenance?.uploader
        : undefined),
    authorUrl: cand.authorUrl,
    license: cand.license,
    licenseUrl: cand.licenseUrl,
    downloadLocation: cand.downloadLocation,
    width: cand.width,
    height: cand.height,
    totalScore: cand.preScore,
    mediaProfile: cand.provenance?.detectedProfile,
    savedAt: Date.now(),
  };
}

function buildWallpaperShareUrl(pin: PinnedRecord): string | null {
  if (typeof window === "undefined") return null;
  if (!pin.remoteUrl || pin.provider === "local") return null;
  const wf =
    pin.provider === "wikimedia"
      ? extractWikimediaShareFilename(pin.sourceUrl, pin.remoteUrl)
      : null;
  if (pin.uid.startsWith("wm-") && !wf) return null;
  const path = buildWallroomUrl({
    appTab: "curate",
    mode: "collection",
    tab: "for-you",
    collectionId: "for-you-mix",
    searchQuery: "",
    searchProfile: null,
    aspect: "16:9",
    minRes: "4k",
    tone: null,
    color: "",
    wp: pin.uid,
    wf,
    board: null,
  });
  return `${window.location.origin}${path}`;
}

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

interface BoardAssignPopoverProps {
  pinUid: string;
  triggerKey: string;
  boards: SavedBoard[];
  onTogglePinInBoard: (boardId: string, uid: string) => void;
  onCreateBoard: (
    name: string,
    color?: string,
    initialUids?: string[]
  ) => SavedBoard | null;
  onClose: () => void;
  className?: string;
}

function BoardAssignPopover({
  pinUid,
  triggerKey,
  boards,
  onTogglePinInBoard,
  onCreateBoard,
  onClose,
  className = "",
}: BoardAssignPopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [newBoardDraft, setNewBoardDraft] = useState("");

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      const el = target instanceof Element ? target : null;
      const triggerEl = el?.closest("[data-board-trigger]");
      if (
        triggerEl &&
        triggerEl.getAttribute("data-board-trigger") === triggerKey
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose, triggerKey]);

  const handleQuickCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newBoardDraft.trim();
    if (!trimmed) return;
    const created = onCreateBoard(trimmed, undefined, [pinUid]);
    if (created) {
      setNewBoardDraft("");
    }
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Assign wallpaper to boards"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={`wr-popover-enter wr-glass-dock z-40 w-[232px] max-w-[calc(100vw-2rem)] rounded-[12px] p-2.5 text-left shadow-[var(--popover-shadow)] ${className}`}
    >
      <div className="mb-1.5 flex items-center justify-between px-1.5">
        <span className="text-[11px] font-medium text-[var(--ink-muted)]">
          Boards
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close boards menu"
          className="wr-press-sm flex h-5 w-5 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
        >
          <X className="h-3 w-3" strokeWidth={1.8} />
        </button>
      </div>

      <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
        {boards.length === 0 ? (
          <p className="px-1.5 py-2 text-[11.5px] text-[var(--ink-muted)]">
            No boards yet — create one below.
          </p>
        ) : (
          boards.map((board) => {
            const isMember = board.uids.includes(pinUid);
            return (
              <button
                key={board.id}
                type="button"
                onClick={() => onTogglePinInBoard(board.id, pinUid)}
                className={`wr-press-sm flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-[12px] transition-colors ${
                  isMember
                    ? "bg-[var(--bg-chip)] text-[var(--ink-primary)]"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: board.color }}
                />
                <span className="min-w-0 flex-1 truncate text-left">
                  {board.name}
                </span>
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                    isMember
                      ? "border-[var(--accent-brass)]/60 bg-[var(--accent-brass-dim)] text-[var(--accent-brass)]"
                      : "border-[var(--border-visible)] text-transparent"
                  }`}
                >
                  <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                </span>
              </button>
            );
          })
        )}
      </div>

      {boards.length < MAX_BOARDS && (
        <form
          onSubmit={handleQuickCreate}
          className="mt-2 flex items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2"
        >
          <input
            type="text"
            value={newBoardDraft}
            onChange={(e) => setNewBoardDraft(e.target.value)}
            placeholder="+ New board…"
            maxLength={48}
            className="min-w-0 flex-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-2.5 py-1 text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-visible)] focus:outline-none sm:text-[11.5px]"
          />
          <button
            type="submit"
            disabled={!newBoardDraft.trim()}
            aria-label="Create board and add wallpaper"
            className="wr-press-sm flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] bg-[var(--cta-bg)] text-[var(--cta-ink)] disabled:opacity-35"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </form>
      )}
    </div>
  );
}

export function SavedView({
  pins,
  boards,
  selectedBoardId,
  onSelectBoardId,
  sharedBoardToken,
  blocklist,
  externalPreviewUid,
  onPreviewPinChange,
  onDownloadPinned,
  onOpenPinnedInDarkroom,
  onRemovePin,
  onUnblockUid,
  onUnblockDhash,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
  onTogglePinInBoard,
  onExportLibrary,
  onImportLibrary,
  onImportSharedBoard,
  onDismissSharedBoard,
  onBrowseDiscover,
  onNotify,
}: SavedViewProps) {
  const [downloadingUid, setDownloadingUid] = useState<string | null>(null);
  const [internalPreviewUid, setInternalPreviewUid] = useState<string | null>(
    null
  );

  // Board creator & inline rename state
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  const [newBoardColor, setNewBoardColor] = useState<string>(BOARD_COLORS[0]);
  const [editingBoardId, setEditingBoardId] = useState<string | null>(null);
  const [editBoardName, setEditBoardName] = useState("");
  const [editBoardColor, setEditBoardColor] = useState<string>(BOARD_COLORS[0]);

  // Board assignment popovers (card & fullscreen modal)
  const [cardBoardPopoverUid, setCardBoardPopoverUid] = useState<string | null>(
    null
  );
  const [modalBoardPopoverOpen, setModalBoardPopoverOpen] = useState(false);

  // Share copy feedback
  const [boardLinkCopied, setBoardLinkCopied] = useState(false);
  const [pinLinkCopied, setPinLinkCopied] = useState(false);
  const boardCopyTimerRef = useRef<number | null>(null);
  const pinCopyTimerRef = useRef<number | null>(null);

  // Hidden JSON import input
  const importInputRef = useRef<HTMLInputElement>(null);
  const newBoardInputRef = useRef<HTMLInputElement>(null);
  const editBoardInputRef = useRef<HTMLInputElement>(null);

  // Shared Collection live resolution state
  const decodedSharedBoard = useMemo(
    () => (sharedBoardToken ? decodeSharedBoardParam(sharedBoardToken) : null),
    [sharedBoardToken]
  );
  const [sharedPins, setSharedPins] = useState<PinnedRecord[]>([]);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedResolvedCount, setSharedResolvedCount] = useState(0);
  const [savingSharedBoard, setSavingSharedBoard] = useState(false);

  useEffect(() => {
    if (!sharedBoardToken || !decodedSharedBoard) {
      setSharedPins([]);
      setSharedLoading(false);
      setSharedResolvedCount(0);
      return;
    }

    const controller = new AbortController();
    const items = decodedSharedBoard.items;
    setSharedPins([]);
    setSharedResolvedCount(0);
    setSharedLoading(true);

    const slots: Array<PinnedRecord | null> = new Array(items.length).fill(null);
    let nextIdx = 0;
    let finishedCount = 0;

    async function worker() {
      while (!controller.signal.aborted) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        const item = items[idx];
        try {
          const qs = new URLSearchParams({ uid: item.uid });
          if (item.wf) qs.set("wf", item.wf);
          const res = await fetch(`/api/wallpaper?${qs.toString()}`, {
            signal: controller.signal,
          });
          if (res.ok) {
            const data = (await res.json()) as {
              candidate?: DiscoveryCandidate;
            };
            if (data?.candidate) {
              slots[idx] = candidateToPinnedRecord(data.candidate);
            }
          }
        } catch {
          // Ignore individual failures or cancellation
        } finally {
          if (!controller.signal.aborted) {
            finishedCount += 1;
            setSharedResolvedCount(finishedCount);
            setSharedPins(slots.filter((p): p is PinnedRecord => p !== null));
          }
        }
      }
    }

    const concurrency = Math.min(4, items.length);
    void Promise.all(
      Array.from({ length: concurrency }, () => worker())
    ).finally(() => {
      if (!controller.signal.aborted) {
        setSharedLoading(false);
      }
    });

    return () => {
      controller.abort();
    };
  }, [sharedBoardToken, decodedSharedBoard]);

  // Cleanup copy timers on unmount
  useEffect(() => {
    return () => {
      if (boardCopyTimerRef.current !== null) {
        window.clearTimeout(boardCopyTimerRef.current);
      }
      if (pinCopyTimerRef.current !== null) {
        window.clearTimeout(pinCopyTimerRef.current);
      }
    };
  }, []);

  // Auto-focus inline inputs when opened
  useEffect(() => {
    if (creatingBoard) {
      newBoardInputRef.current?.focus();
    }
  }, [creatingBoard]);

  useEffect(() => {
    if (editingBoardId) {
      editBoardInputRef.current?.focus();
      editBoardInputRef.current?.select();
    }
  }, [editingBoardId]);

  // Lookup maps
  const pinByUid = useMemo(() => {
    const map = new Map<string, PinnedRecord>();
    for (const p of pins) map.set(p.uid, p);
    return map;
  }, [pins]);

  const boardsByPinUid = useMemo(() => {
    const map = new Map<string, SavedBoard[]>();
    for (const board of boards) {
      for (const uid of board.uids) {
        const list = map.get(uid);
        if (list) {
          list.push(board);
        } else {
          map.set(uid, [board]);
        }
      }
    }
    return map;
  }, [boards]);

  const activeBoard = useMemo(
    () =>
      selectedBoardId
        ? boards.find((b) => b.id === selectedBoardId) ?? null
        : null,
    [boards, selectedBoardId]
  );

  // Close rename bar if active board changes or disappears
  useEffect(() => {
    if (editingBoardId && (!activeBoard || activeBoard.id !== editingBoardId)) {
      setEditingBoardId(null);
    }
    setBoardLinkCopied(false);
  }, [activeBoard, editingBoardId]);

  const activeBoardPins = useMemo(() => {
    if (!activeBoard) return pins;
    return activeBoard.uids
      .map((uid) => pinByUid.get(uid))
      .filter((p): p is PinnedRecord => Boolean(p));
  }, [activeBoard, pinByUid, pins]);

  const activeBoardShareToken = useMemo(
    () =>
      activeBoard
        ? encodeSharedBoardParam(activeBoard.name, activeBoardPins)
        : null,
    [activeBoard, activeBoardPins]
  );

  // Preview modal state (supports both personal Saved pins AND Shared Collection pins!)
  const isPreviewControlled = externalPreviewUid !== undefined;
  const activePreviewUid = isPreviewControlled
    ? externalPreviewUid
    : internalPreviewUid;

  const previewPin = useMemo(() => {
    if (!activePreviewUid) return null;
    if (sharedBoardToken) {
      return (
        sharedPins.find((p) => p.uid === activePreviewUid) ??
        pinByUid.get(activePreviewUid) ??
        null
      );
    }
    return pinByUid.get(activePreviewUid) ?? null;
  }, [activePreviewUid, pinByUid, sharedBoardToken, sharedPins]);

  const setPreviewPin = useCallback(
    (pin: PinnedRecord | null) => {
      setModalBoardPopoverOpen(false);
      setPinLinkCopied(false);
      if (!isPreviewControlled) {
        setInternalPreviewUid(pin?.uid ?? null);
      }
      onPreviewPinChange?.(pin);
    },
    [isPreviewControlled, onPreviewPinChange]
  );

  useEffect(() => {
    if (!previewPin) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (modalBoardPopoverOpen) {
          setModalBoardPopoverOpen(false);
          return;
        }
        setPreviewPin(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalBoardPopoverOpen, previewPin, setPreviewPin]);

  // Handlers
  const handleStartCreateBoard = () => {
    setEditingBoardId(null);
    setNewBoardName("");
    setNewBoardColor(BOARD_COLORS[boards.length % BOARD_COLORS.length]);
    setCreatingBoard((prev) => !prev);
  };

  const handleSubmitCreateBoard = (e: React.FormEvent) => {
    e.preventDefault();
    const created = onCreateBoard(newBoardName, newBoardColor);
    if (created) {
      setNewBoardName("");
      setCreatingBoard(false);
    }
  };

  const handleStartRenameBoard = () => {
    if (!activeBoard) return;
    setCreatingBoard(false);
    if (editingBoardId === activeBoard.id) {
      setEditingBoardId(null);
      return;
    }
    setEditBoardName(activeBoard.name);
    setEditBoardColor(activeBoard.color);
    setEditingBoardId(activeBoard.id);
  };

  const handleSubmitRenameBoard = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBoard || !editBoardName.trim()) return;
    onRenameBoard(activeBoard.id, editBoardName, editBoardColor);
    setEditingBoardId(null);
  };

  const handleShareActiveBoard = useCallback(async () => {
    if (!activeBoardShareToken || typeof window === "undefined") return;
    const shareUrl = `${window.location.origin}/?view=saved&board=${activeBoardShareToken}`;
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) {
      setBoardLinkCopied(true);
      if (boardCopyTimerRef.current !== null) {
        window.clearTimeout(boardCopyTimerRef.current);
      }
      boardCopyTimerRef.current = window.setTimeout(() => {
        setBoardLinkCopied(false);
        boardCopyTimerRef.current = null;
      }, 1800);
      onNotify("Board link copied — includes preview card!");
    } else {
      onNotify("Could not copy board link");
    }
  }, [activeBoardShareToken, onNotify]);

  const handleCopyPreviewPinLink = useCallback(async () => {
    if (!previewPin) return;
    const url = buildWallpaperShareUrl(previewPin);
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setPinLinkCopied(true);
      if (pinCopyTimerRef.current !== null) {
        window.clearTimeout(pinCopyTimerRef.current);
      }
      pinCopyTimerRef.current = window.setTimeout(() => {
        setPinLinkCopied(false);
        pinCopyTimerRef.current = null;
      }, 1800);
      onNotify("Shareable link copied");
    } else {
      onNotify("Could not copy link");
    }
  }, [onNotify, previewPin]);

  const handleImportFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      void file
        .text()
        .then((text) => onImportLibrary(text))
        .catch(() => onNotify("Could not read selected file"));
    },
    [onImportLibrary, onNotify]
  );

  const handleSaveSharedBoard = useCallback(async () => {
    if (!decodedSharedBoard || sharedPins.length === 0 || savingSharedBoard) {
      return;
    }
    setSavingSharedBoard(true);
    try {
      await onImportSharedBoard(decodedSharedBoard.name, sharedPins);
    } finally {
      setSavingSharedBoard(false);
    }
  }, [decodedSharedBoard, onImportSharedBoard, savingSharedBoard, sharedPins]);

  const entries = blocklist.entries ?? [];
  const coveredUids = new Set(entries.map((e) => e.uid));
  const legacyUids = blocklist.uids.filter((u) => !coveredUids.has(u));
  const coveredDhashes = new Set(entries.map((e) => e.dhash).filter(Boolean));
  const orphanDhashes = blocklist.dhashes.filter((d) => !coveredDhashes.has(d));
  const hiddenCount = entries.length + legacyUids.length + orphanDhashes.length;

  const renderWallpaperGrid = (
    list: PinnedRecord[],
    opts: { readOnlyShared?: boolean } = {}
  ) => {
    const portraitPinCount = list.filter((p) =>
      Boolean(p.width && p.height && p.height > p.width)
    ).length;
    const mostlyPortrait = portraitPinCount > list.length / 2;
    const savedGridClass = mostlyPortrait
      ? "grid grid-cols-2 items-start gap-3 sm:grid-cols-3 sm:gap-5 lg:grid-cols-4 xl:grid-cols-5"
      : "grid grid-cols-1 items-start gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 2xl:grid-cols-4";

    return (
      <div className={savedGridClass}>
        {list.map((pin, idx) => {
          const isDownloading = downloadingUid === pin.uid;
          const isPortraitPin = Boolean(
            pin.width && pin.height && pin.height > pin.width
          );
          const pinRatio = pin.width && pin.height ? pin.width / pin.height : 0;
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
          const pinBoards = opts.readOnlyShared
            ? []
            : boardsByPinUid.get(pin.uid) ?? [];
          const isBoardPopoverOpen =
            !opts.readOnlyShared && cardBoardPopoverUid === pin.uid;

          const popoverAlignClass =
            mostlyPortrait && idx % 2 === 0
              ? "left-2 sm:left-auto sm:right-2.5"
              : "right-2.5";

          return (
            <article
              key={pin.uid}
              className={`wr-press group relative ${pinAspectClass} ${
                isBoardPopoverOpen ? "z-30" : "sm:hover:z-10"
              }`}
            >
              <div className="relative h-full w-full overflow-hidden rounded-[8px] bg-[var(--card-bg)] ring-1 ring-inset ring-[var(--card-ring)] transition-[transform,box-shadow,border-color] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:group-hover:-translate-y-1 sm:group-hover:ring-[var(--card-hover-ring)] sm:group-hover:shadow-[var(--popover-shadow)] motion-reduce:sm:group-hover:translate-y-0">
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

                {/* Whisper-quiet board membership dots (zero text clutter) */}
                {pinBoards.length > 0 && (
                  <div
                    aria-label={`In ${pinBoards.map((b) => b.name).join(", ")}`}
                    title={pinBoards.map((b) => b.name).join(" · ")}
                    className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex items-center gap-1 rounded-full bg-black/45 px-1.5 py-1 backdrop-blur-sm"
                  >
                    {pinBoards.slice(0, 4).map((b) => (
                      <span
                        key={b.id}
                        className="h-1.5 w-1.5 rounded-full ring-1 ring-black/30"
                        style={{ backgroundColor: b.color }}
                      />
                    ))}
                  </div>
                )}

                {/* Top-right tactile actions: Boards (FolderPlus) + Remove (X) */}
                {!opts.readOnlyShared && (
                  <div
                    className={`absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5 transition-opacity duration-200 ${
                      isBoardPopoverOpen
                        ? "pointer-events-auto opacity-100"
                        : "opacity-90 sm:pointer-events-none sm:opacity-0 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100"
                    }`}
                  >
                    <button
                      type="button"
                      data-board-trigger={`card:${pin.uid}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCardBoardPopoverUid((curr) =>
                          curr === pin.uid ? null : pin.uid
                        );
                      }}
                      aria-label={`Add ${pin.name} to board`}
                      aria-expanded={isBoardPopoverOpen}
                      title="Add to board"
                      className={`wr-press-sm flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
                        isBoardPopoverOpen || pinBoards.length > 0
                          ? "border-[var(--accent-brass)]/55 bg-[var(--bg-glass-strong)] text-[var(--ink-primary)]"
                          : "border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (cardBoardPopoverUid === pin.uid) {
                          setCardBoardPopoverUid(null);
                        }
                        onRemovePin(pin.uid);
                      }}
                      aria-label={`Remove ${pin.name} from Saved`}
                      title="Remove from Saved"
                      className="wr-press-sm hidden h-7 w-7 items-center justify-center rounded-full border border-[var(--border-visible)] bg-[var(--bg-glass-strong)] text-[var(--ink-secondary)] backdrop-blur-md hover:border-[var(--card-hover-ring)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] sm:flex"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                )}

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
                        <ExternalLink
                          className="h-3.5 w-3.5"
                          strokeWidth={1.7}
                        />
                      </a>
                    )}
                  </div>
                </div>
              </div>

              {/* Per-card Board Assignment Popover (outside overflow-hidden frame so never clipped!) */}
              {isBoardPopoverOpen && (
                <BoardAssignPopover
                  pinUid={pin.uid}
                  triggerKey={`card:${pin.uid}`}
                  boards={boards}
                  onTogglePinInBoard={onTogglePinInBoard}
                  onCreateBoard={onCreateBoard}
                  onClose={() => setCardBoardPopoverUid(null)}
                  className={`absolute top-11 ${popoverAlignClass}`}
                />
              )}
            </article>
          );
        })}
      </div>
    );
  };

  const previewPinIsSaved = previewPin ? pinByUid.has(previewPin.uid) : false;
  const previewPinBoards = previewPin
    ? boardsByPinUid.get(previewPin.uid) ?? []
    : [];
  const previewPinCanShare = Boolean(
    previewPin && buildWallpaperShareUrl(previewPin)
  );

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <div className="mx-auto max-w-[1600px] space-y-12 px-4 py-7 sm:px-6 sm:py-10 lg:px-10">
        {/* Shared Collection Live Viewer */}
        {sharedBoardToken ? (
          <section className="space-y-6">
            {!decodedSharedBoard ? (
              <div className="wr-glass-dock rounded-[16px] px-6 py-12 text-center">
                <p className="font-serif text-[21px] font-normal text-[var(--ink-primary)]">
                  This shared collection link could not be opened.
                </p>
                <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
                  The link appears invalid or incomplete.
                </p>
                <button
                  type="button"
                  onClick={onDismissSharedBoard}
                  className="wr-glass-pill wr-press mt-5 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium text-[var(--ink-primary)]"
                >
                  <span>Back to your Saved</span>
                </button>
              </div>
            ) : (
              <>
                <div className="wr-glass-dock rounded-[16px] p-4 sm:p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <span className="wr-glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium tracking-[0.04em] text-[var(--accent-brass)] uppercase">
                        <Share2 className="h-3 w-3" strokeWidth={1.8} />
                        <span>Shared Collection</span>
                      </span>
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h1 className="font-serif text-[24px] leading-tight font-normal tracking-[-0.02em] text-[var(--ink-primary)] sm:text-[28px]">
                          {decodedSharedBoard.name}
                        </h1>
                        <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[12px] text-[var(--ink-muted)]">
                          {sharedLoading ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-brass)]" />
                              <span>
                                {sharedResolvedCount}/
                                {decodedSharedBoard.items.length} wallpapers
                              </span>
                            </>
                          ) : (
                            <span>
                              {sharedPins.length} wallpaper
                              {sharedPins.length === 1 ? "" : "s"}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          sharedLoading ||
                          savingSharedBoard ||
                          sharedPins.length === 0
                        }
                        onClick={() => void handleSaveSharedBoard()}
                        className="wr-cta-shine wr-press inline-flex items-center gap-1.5 rounded-full bg-[var(--cta-bg)] px-4 py-2 text-[12.5px] font-medium text-[var(--cta-ink)] hover:opacity-92 disabled:opacity-45"
                      >
                        {savingSharedBoard ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
                        )}
                        <span>Save board to library</span>
                      </button>

                      <button
                        type="button"
                        onClick={onDismissSharedBoard}
                        className="wr-glass-pill wr-press inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>Close</span>
                      </button>
                    </div>
                  </div>
                </div>

                {sharedLoading && sharedPins.length === 0 ? (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 2xl:grid-cols-4">
                    {Array.from(
                      { length: Math.min(decodedSharedBoard.items.length, 6) },
                      (_, i) => (
                        <div
                          key={i}
                          className="wr-shimmer aspect-video rounded-[8px] ring-1 ring-inset ring-[var(--card-ring)]"
                        />
                      )
                    )}
                  </div>
                ) : sharedPins.length === 0 ? (
                  <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 py-12 text-center">
                    <p className="font-serif text-[19px] font-normal text-[var(--ink-primary)]">
                      No wallpapers could be loaded from this board.
                    </p>
                    <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
                      The original sources may be temporarily unavailable.
                    </p>
                    <button
                      type="button"
                      onClick={onDismissSharedBoard}
                      className="wr-glass-pill wr-press mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium text-[var(--ink-primary)]"
                    >
                      <span>Back to your Saved</span>
                    </button>
                  </div>
                ) : (
                  renderWallpaperGrid(sharedPins, { readOnlyShared: true })
                )}
              </>
            )}
          </section>
        ) : (
          <>
            {/* Personal Saved Library & Named Boards */}
            <section className="space-y-5">
              {/* Header row with always-visible Export / Import */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
                <div className="flex items-baseline gap-3">
                  <h1 className="font-serif text-[26px] leading-tight font-normal tracking-[-0.02em] text-[var(--ink-primary)]">
                    Saved
                  </h1>
                  <span className="font-mono-tabular text-xs text-[var(--ink-muted)]">
                    {pins.length}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onExportLibrary}
                    title="Export Saved & Boards JSON"
                    aria-label="Export Saved & Boards JSON"
                    className="wr-glass-pill wr-press inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] sm:h-auto sm:w-auto sm:px-3 sm:py-1.5"
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span className="hidden sm:inline">Export</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    title="Import Saved & Boards JSON"
                    aria-label="Import Saved & Boards JSON"
                    className="wr-glass-pill wr-press inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] sm:h-auto sm:w-auto sm:px-3 sm:py-1.5"
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span className="hidden sm:inline">Import</span>
                  </button>

                  <input
                    ref={importInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFileChange}
                    className="hidden"
                  />
                </div>
              </div>

              {/* Named Boards Scrollable Pill Row + Board Actions Toolbar */}
              <div className="space-y-2.5">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div
                    role="tablist"
                    aria-label="Saved boards"
                    className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 scrollbar-none"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeBoard === null}
                      onClick={() => onSelectBoardId(null)}
                      className={`wr-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                        activeBoard === null
                          ? "wr-glass-active-pill text-[var(--ink-primary)]"
                          : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span>All Saved</span>
                      <span className="font-mono-tabular text-[11px] opacity-70">
                        {pins.length}
                      </span>
                    </button>

                    {boards.map((board) => {
                      const validCount = board.uids.filter((u) =>
                        pinByUid.has(u)
                      ).length;
                      const isActive = activeBoard?.id === board.id;
                      return (
                        <button
                          key={board.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => onSelectBoardId(board.id)}
                          className={`wr-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                            isActive
                              ? "wr-glass-active-pill text-[var(--ink-primary)]"
                              : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: board.color }}
                          />
                          <span className="max-w-[140px] truncate">
                            {board.name}
                          </span>
                          <span className="font-mono-tabular text-[11px] opacity-70">
                            {validCount}
                          </span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      disabled={boards.length >= MAX_BOARDS}
                      onClick={handleStartCreateBoard}
                      title={
                        boards.length >= MAX_BOARDS
                          ? `Maximum ${MAX_BOARDS} boards reached`
                          : "Create a new board"
                      }
                      className={`wr-press inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12px] transition-colors disabled:opacity-40 ${
                        creatingBoard
                          ? "wr-glass-active-pill text-[var(--ink-primary)]"
                          : "wr-glass-pill text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.85} />
                      <span>New board</span>
                    </button>
                  </div>

                  {/* Active Named Board Actions */}
                  {activeBoard && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!activeBoardShareToken}
                        onClick={() => void handleShareActiveBoard()}
                        title={
                          activeBoardPins.length === 0
                            ? "Add wallpapers to this board to share it"
                            : !activeBoardShareToken
                              ? "Only remote wallpapers can be shared in a collection link"
                              : "Copy shareable board link"
                        }
                        className="wr-glass-pill wr-press inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {boardLinkCopied ? (
                          <Check
                            className="wr-pop h-3.5 w-3.5 text-[var(--ok)]"
                            strokeWidth={2}
                          />
                        ) : (
                          <Share2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                        )}
                        <span>{boardLinkCopied ? "Copied" : "Share"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleStartRenameBoard}
                        aria-label={`Rename ${activeBoard.name}`}
                        title="Rename & color"
                        className={`wr-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[12px] ${
                          editingBoardId === activeBoard.id
                            ? "wr-glass-active-pill text-[var(--ink-primary)]"
                            : "wr-glass-pill text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.7} />
                        <span className="hidden md:inline">Rename</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteBoard(activeBoard.id)}
                        aria-label={`Delete board ${activeBoard.name}`}
                        title="Delete board (wallpapers kept in All Saved)"
                        className="wr-glass-pill wr-press inline-flex items-center justify-center rounded-full px-2.5 py-1.5 text-[12px] text-[var(--ink-muted)] hover:border-[var(--danger)]/45 hover:text-[var(--danger)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                      </button>
                    </div>
                  )}
                </div>

                {/* Inline Compact Board Creator */}
                {creatingBoard && (
                  <form
                    onSubmit={handleSubmitCreateBoard}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setCreatingBoard(false);
                      }
                    }}
                    className="wr-popover-enter wr-sheet-surface flex flex-wrap items-center gap-2.5 rounded-[12px] px-3 py-2.5 sm:inline-flex"
                  >
                    <input
                      ref={newBoardInputRef}
                      type="text"
                      value={newBoardName}
                      onChange={(e) => setNewBoardName(e.target.value)}
                      placeholder="Board name…"
                      maxLength={48}
                      className="min-w-[160px] flex-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-2.5 py-1.5 text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-visible)] focus:outline-none sm:w-52 sm:flex-none sm:text-[12.5px]"
                    />

                    <div
                      role="radiogroup"
                      aria-label="Board color"
                      className="flex items-center gap-1.5"
                    >
                      {BOARD_COLORS.map((hex) => {
                        const selected = newBoardColor === hex;
                        return (
                          <button
                            key={hex}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={`Color ${hex}`}
                            onClick={() => setNewBoardColor(hex)}
                            className={`wr-press-sm h-4 w-4 rounded-full transition-transform ${
                              selected
                                ? "scale-110 ring-2 ring-[var(--ink-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]"
                                : "opacity-75 hover:opacity-100"
                            }`}
                            style={{ backgroundColor: hex }}
                          />
                        );
                      })}
                    </div>

                    <div className="ml-auto flex items-center gap-1.5 sm:ml-1">
                      <button
                        type="submit"
                        disabled={!newBoardName.trim()}
                        className="wr-cta-shine wr-press rounded-full bg-[var(--cta-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--cta-ink)] disabled:opacity-40"
                      >
                        Create
                      </button>
                      <button
                        type="button"
                        onClick={() => setCreatingBoard(false)}
                        aria-label="Cancel creating board"
                        className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </form>
                )}

                {/* Inline Compact Board Rename & Color Editor */}
                {activeBoard && editingBoardId === activeBoard.id && (
                  <form
                    onSubmit={handleSubmitRenameBoard}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setEditingBoardId(null);
                      }
                    }}
                    className="wr-popover-enter wr-glass-dock flex flex-wrap items-center gap-2.5 rounded-[12px] px-3 py-2.5 sm:inline-flex"
                  >
                    <input
                      ref={editBoardInputRef}
                      type="text"
                      value={editBoardName}
                      onChange={(e) => setEditBoardName(e.target.value)}
                      placeholder="Board name…"
                      maxLength={48}
                      className="min-w-[160px] flex-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-2.5 py-1.5 text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-visible)] focus:outline-none sm:w-52 sm:flex-none sm:text-[12.5px]"
                    />

                    <div
                      role="radiogroup"
                      aria-label="Board color"
                      className="flex items-center gap-1.5"
                    >
                      {BOARD_COLORS.map((hex) => {
                        const selected =
                          editBoardColor.toLowerCase() === hex.toLowerCase();
                        return (
                          <button
                            key={hex}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={`Color ${hex}`}
                            onClick={() => setEditBoardColor(hex)}
                            className={`wr-press-sm h-4 w-4 rounded-full transition-transform ${
                              selected
                                ? "scale-110 ring-2 ring-[var(--ink-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]"
                                : "opacity-75 hover:opacity-100"
                            }`}
                            style={{ backgroundColor: hex }}
                          />
                        );
                      })}
                    </div>

                    <div className="ml-auto flex items-center gap-1.5 sm:ml-1">
                      <button
                        type="submit"
                        disabled={!editBoardName.trim()}
                        className="wr-cta-shine wr-press rounded-full bg-[var(--cta-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--cta-ink)] disabled:opacity-40"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingBoardId(null)}
                        aria-label="Cancel renaming board"
                        className="wr-press-sm flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Saved Grid or Contextual Empty State */}
              {pins.length === 0 ? (
                <div className="flex flex-col items-center rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 py-16 text-center">
                  <div className="wr-glass-pill mb-4 flex h-12 w-12 items-center justify-center rounded-full text-[var(--accent-brass)]">
                    <Bookmark className="h-5 w-5" strokeWidth={1.65} />
                  </div>
                  <p className="font-serif text-[22px] font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                    Your gallery is empty
                  </p>
                  <p className="mt-2 max-w-[420px] text-[13px] leading-relaxed text-[var(--ink-muted)]">
                    Bookmark wallpapers while exploring to collect favorites,
                    organize named boards, or share a board link.
                  </p>
                  {onBrowseDiscover && (
                    <button
                      type="button"
                      onClick={onBrowseDiscover}
                      className="wr-cta-shine wr-press mt-6 inline-flex items-center gap-2 rounded-full bg-[var(--cta-bg)] px-5 py-2.5 text-[13px] font-medium text-[var(--cta-ink)] shadow-sm"
                    >
                      <Compass className="h-3.5 w-3.5" strokeWidth={1.85} />
                      <span>Explore Wallpapers</span>
                    </button>
                  )}
                </div>
              ) : activeBoard && activeBoardPins.length === 0 ? (
                <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-6 py-12 text-center">
                  <p className="font-serif text-[19px] font-normal text-[var(--ink-primary)]">
                    &ldquo;{activeBoard.name}&rdquo; is empty.
                  </p>
                  <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
                    Click the folder icon on any saved wallpaper to add it to
                    this board.
                  </p>
                  <button
                    type="button"
                    onClick={() => onSelectBoardId(null)}
                    className="wr-glass-pill wr-press mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium text-[var(--ink-primary)]"
                  >
                    <span>View All Saved</span>
                  </button>
                </div>
              ) : (
                renderWallpaperGrid(activeBoardPins)
              )}
            </section>

            {/* Hidden Wallpapers (only shown when at least one item is hidden) */}
            {hiddenCount > 0 && (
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
                    Restoring brings back both the image and its duplicate
                    fingerprint
                  </p>
                </div>

                <div className="space-y-4">
                  {entries.length > 0 && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {entries.map((ent) => (
                        <div
                          key={ent.uid}
                          className="flex items-center gap-3 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 transition-colors hover:border-[var(--border-visible)]"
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
                        <div className="space-y-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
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
                        <div className="space-y-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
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
              </section>
            )}
          </>
        )}
      </div>

      {/* Quick Lightbox Preview for Saved & Shared Wallpapers */}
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
                const safeThumb = normalizeDisplayThumbUrl(
                  previewPin.thumbUrl,
                  {
                    provider: previewPin.provider,
                    width: previewPin.width,
                    height: previewPin.height,
                  }
                );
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
            className="wr-glass-dock flex max-w-[92vw] flex-wrap items-center justify-between gap-x-5 gap-y-2.5 rounded-[12px] px-4 py-3 text-xs shadow-[var(--popover-shadow)]"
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

            <div className="flex flex-wrap shrink-0 items-center gap-1.5">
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
                  className="wr-cta-shine wr-press flex items-center gap-1.5 rounded-[7px] bg-[var(--cta-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--cta-ink)] hover:opacity-90 disabled:opacity-50"
                >
                  {downloadingUid === previewPin.uid ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  <span>Download</span>
                </button>
              )}

              {previewPinCanShare && (
                <button
                  type="button"
                  onClick={() => void handleCopyPreviewPinLink()}
                  title="Copy shareable link"
                  className="wr-press flex items-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  {pinLinkCopied ? (
                    <Check
                      className="wr-pop h-3.5 w-3.5 text-[var(--ok)]"
                      strokeWidth={2}
                    />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                  )}
                  <span>{pinLinkCopied ? "Copied" : "Share"}</span>
                </button>
              )}

              {previewPinIsSaved && (
                <div className="relative">
                  <button
                    type="button"
                    data-board-trigger={`modal:${previewPin.uid}`}
                    onClick={() => setModalBoardPopoverOpen((v) => !v)}
                    aria-expanded={modalBoardPopoverOpen}
                    title="Boards"
                    className={`wr-press flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1.5 text-[12px] transition-colors ${
                      modalBoardPopoverOpen || previewPinBoards.length > 0
                        ? "border-[var(--accent-brass)]/50 bg-[var(--accent-brass-dim)] text-[var(--ink-primary)]"
                        : "border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span>Boards</span>
                    {previewPinBoards.length > 0 && (
                      <span className="font-mono-tabular text-[10.5px] opacity-80">
                        {previewPinBoards.length}
                      </span>
                    )}
                  </button>

                  {modalBoardPopoverOpen && (
                    <BoardAssignPopover
                      pinUid={previewPin.uid}
                      triggerKey={`modal:${previewPin.uid}`}
                      boards={boards}
                      onTogglePinInBoard={onTogglePinInBoard}
                      onCreateBoard={onCreateBoard}
                      onClose={() => setModalBoardPopoverOpen(false)}
                      className={`absolute bottom-full mb-2 ${
                        previewPin.remoteUrl ? "right-0" : "left-0"
                      }`}
                    />
                  )}
                </div>
              )}

              {previewPin.remoteUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const target = previewPin;
                    setModalBoardPopoverOpen(false);
                    if (!isPreviewControlled) {
                      setInternalPreviewUid(null);
                    }
                    onOpenPinnedInDarkroom(target);
                  }}
                  className="wr-press flex items-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Sliders className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Darkroom</span>
                </button>
              )}

              {previewPinIsSaved && (
                <button
                  type="button"
                  onClick={() => {
                    onRemovePin(previewPin.uid);
                    setPreviewPin(null);
                  }}
                  aria-label="Remove from Saved"
                  title="Remove from Saved"
                  className="wr-press-sm flex items-center justify-center rounded-[7px] border border-[var(--border-subtle)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--danger)]/45 hover:bg-[var(--danger-dim)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
