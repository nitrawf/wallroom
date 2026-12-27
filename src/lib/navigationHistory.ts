import {
  getCollectionById,
  getDefaultCollectionForTab,
  type InterestTabId,
} from "@/lib/discovery/collections";
import type {
  AspectRatioId,
  MediaProfile,
  MediaProfileFilter,
  ResolutionTier,
  ToneFilter,
} from "@/lib/types";

export type AppViewTab = "curate" | "saved" | "darkroom";
export type DiscoveryMode = "collection" | "search" | "similar";
export type OverlayDrawerId = "taste" | "mobile-search" | null;

export interface WallroomRouteState {
  appTab: AppViewTab;
  drawer: OverlayDrawerId;
  mode: DiscoveryMode;
  tab: InterestTabId;
  collectionId: string;
  searchQuery: string;
  /** Optional explicit media profile filter for search mode (`?q=...&type=anime`) */
  searchProfile?: MediaProfileFilter | null;
  aspect: AspectRatioId;
  minRes: ResolutionTier;
  tone: ToneFilter | null;
  color: string;
  /** Shareable open wallpaper UID (Discover Lightbox or Saved preview) */
  wp: string | null;
  /** Optional Wikimedia Commons filename (`File:...` without prefix) to resolve hash-based `wm-*` deep links */
  wf: string | null;
  /** Optional stateless shared Saved Board token (`?view=saved&board=<base64url>`) */
  board?: string | null;
  /** Optional "More Like This" seed UID for back/forward restoration */
  similarUid?: string | null;
  /** Monotonic session stack depth (0 on initial landing entry) */
  depth: number;
  /** Marker identifying entries created by opening an overlay (so X/Esc pops via history.back() cleanly) */
  overlayKind?: "lightbox" | "saved-preview" | "taste" | "mobile-search" | null;
}

const VALID_APP_TABS = new Set<AppViewTab>(["curate", "saved", "darkroom"]);
const VALID_TABS = new Set<InterestTabId>([
  "for-you",
  "photo",
  "anime",
  "art",
  "digital",
  "oled",
]);
const VALID_ASPECTS = new Set<AspectRatioId>(["16:9", "16:10", "21:9", "9:19.5"]);
const VALID_RESOLUTIONS = new Set<ResolutionTier>(["4k", "2k"]);
const VALID_TONES = new Set<ToneFilter>(["any", "dark", "oled", "light"]);
const VALID_SEARCH_PROFILES = new Set<MediaProfile>([
  "photo",
  "anime",
  "art",
  "digital",
]);

function normalizeSearchProfile(raw: unknown): MediaProfile | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (VALID_SEARCH_PROFILES.has(trimmed as MediaProfile)) {
    return trimmed as MediaProfile;
  }
  return null;
}

/**
 * Extracts a clean Wikimedia Commons filename (`Foo_Bar.jpg`) from a Wikimedia `sourceUrl`
 * or `url` so shared `?wp=wm-...&wf=...` URLs resolve reliably in a brand-new browser tab.
 */
export function extractWikimediaShareFilename(
  sourceUrl?: string | null,
  imageUrl?: string | null
): string | null {
  const candidates = [sourceUrl, imageUrl];
  for (const raw of candidates) {
    if (!raw || typeof raw !== "string") continue;
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (host.endsWith("wikimedia.org")) {
        const fileMatch = /\/wiki\/File:([^?#]+)$/i.exec(parsed.pathname);
        if (fileMatch) {
          return decodeURIComponent(fileMatch[1]).slice(0, 220);
        }
        const rawMatch =
          /\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i.exec(
            parsed.pathname
          );
        if (rawMatch) {
          return decodeURIComponent(rawMatch[1]).slice(0, 220);
        }
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return null;
}

export function sanitizeWallpaperUid(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return null;
  if (!/^[a-z0-9][a-z0-9._:-]{1,95}$/i.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeWikimediaFilename(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^File:/i, "");
  if (!trimmed || trimmed.length > 240) return null;
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
    return null;
  }
  return trimmed;
}

export function sanitizeSharedBoardToken(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Builds a clean, shareable address-bar URL for any Wallroom route state.
 * Never embeds private user data.
 */
export function buildWallroomUrl(
  state: Pick<
    WallroomRouteState,
    | "appTab"
    | "mode"
    | "tab"
    | "collectionId"
    | "searchQuery"
    | "searchProfile"
    | "aspect"
    | "minRes"
    | "tone"
    | "color"
    | "wp"
    | "wf"
    | "board"
  >,
  pathname = "/"
): string {
  const sp = new URLSearchParams();
  const cleanBoard = sanitizeSharedBoardToken(state.board);
  const effectiveAppTab: AppViewTab = cleanBoard ? "saved" : state.appTab;

  if (effectiveAppTab !== "curate") {
    sp.set("view", effectiveAppTab);
  }

  if (effectiveAppTab === "curate") {
    if (state.mode === "search" && state.searchQuery.trim()) {
      sp.set("q", state.searchQuery.trim());
      const cleanProfile = normalizeSearchProfile(state.searchProfile);
      if (cleanProfile) {
        sp.set("type", cleanProfile);
      }
    } else if (state.mode === "collection") {
      if (state.tab !== "for-you") {
        sp.set("tab", state.tab);
      }
      const defCol = getDefaultCollectionForTab(state.tab);
      if (state.collectionId && state.collectionId !== defCol.id) {
        sp.set("mood", state.collectionId);
      }
    }
    if (state.aspect !== "16:9") sp.set("aspect", state.aspect);
    if (state.minRes !== "4k") sp.set("res", state.minRes);
    if (state.tone && state.tone !== "any") sp.set("tone", state.tone);
    if (state.color) sp.set("color", state.color.replace(/^#/, "").toLowerCase());
  } else if (effectiveAppTab === "saved" && cleanBoard) {
    sp.set("board", cleanBoard);
  }

  const cleanWp = sanitizeWallpaperUid(state.wp);
  if (cleanWp) {
    sp.set("wp", cleanWp);
    if (cleanWp.startsWith("wm-")) {
      const cleanWf = sanitizeWikimediaFilename(state.wf);
      if (cleanWf) {
        sp.set("wf", cleanWf);
      }
    }
  }

  const qs = sp.toString();
  const basePath = pathname || "/";
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * Parses a URL query string into partial Wallroom route parameters.
 */
export function parseWallroomSearchParams(
  search: string,
  defaults: { aspect: AspectRatioId; minRes: ResolutionTier } = {
    aspect: "16:9",
    minRes: "4k",
  }
): WallroomRouteState {
  const sp = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);

  const rawView = sp.get("view") as AppViewTab | null;
  const board = sanitizeSharedBoardToken(sp.get("board"));
  const appTab: AppViewTab =
    rawView && VALID_APP_TABS.has(rawView)
      ? rawView
      : board
        ? "saved"
        : "curate";

  const urlQ = (sp.get("q") || "").trim();
  const urlTabRaw = sp.get("tab") as InterestTabId | null;
  const urlMood = sp.get("mood") || "";
  const urlType = normalizeSearchProfile(sp.get("type"));

  const rawAspect = sp.get("aspect");
  const aspect: AspectRatioId =
    rawAspect && VALID_ASPECTS.has(rawAspect as AspectRatioId)
      ? (rawAspect as AspectRatioId)
      : defaults.aspect;

  const rawRes = sp.get("res");
  const minRes: ResolutionTier =
    rawRes && VALID_RESOLUTIONS.has(rawRes as ResolutionTier)
      ? (rawRes as ResolutionTier)
      : defaults.minRes;

  const rawTone = sp.get("tone");
  const urlTone =
    rawTone && VALID_TONES.has(rawTone as ToneFilter)
      ? (rawTone as ToneFilter)
      : null;

  const rawColor = (sp.get("color") || "").trim().replace(/^#/, "").toLowerCase();
  const color = /^[0-9a-f]{6}$/.test(rawColor) ? `#${rawColor}` : "";

  let tab: InterestTabId = "for-you";
  let collectionId = "for-you-mix";
  let mode: DiscoveryMode = "collection";
  let tone: ToneFilter | null = null;
  let searchProfile: MediaProfile | null = null;

  if (urlQ) {
    mode = "search";
    tone = urlTone && urlTone !== "any" ? urlTone : null;
    if (urlType) {
      tab = urlType;
      collectionId = getDefaultCollectionForTab(urlType).id;
      searchProfile = urlType;
    } else if (urlTabRaw && VALID_TABS.has(urlTabRaw)) {
      tab = urlTabRaw;
      collectionId = getDefaultCollectionForTab(urlTabRaw).id;
    }
  } else {
    if (urlMood) {
      const foundCol = getCollectionById(urlMood);
      if (foundCol) {
        tab = foundCol.tab;
        collectionId = foundCol.id;
      }
    } else if (urlTabRaw && VALID_TABS.has(urlTabRaw)) {
      tab = urlTabRaw;
      collectionId = getDefaultCollectionForTab(urlTabRaw).id;
    } else if (urlType) {
      const mapped = urlType as InterestTabId;
      if (VALID_TABS.has(mapped)) {
        tab = mapped;
        collectionId = getDefaultCollectionForTab(mapped).id;
      }
    } else if (urlTone === "oled") {
      tab = "oled";
      collectionId = getDefaultCollectionForTab("oled").id;
    }

    if (urlTone && urlTone !== "any" && tab !== "oled") {
      tone = urlTone;
    }
  }

  const wp = sanitizeWallpaperUid(sp.get("wp"));
  const wf = wp && wp.startsWith("wm-") ? sanitizeWikimediaFilename(sp.get("wf")) : null;

  return {
    appTab,
    drawer: null,
    mode,
    tab,
    collectionId,
    searchQuery: urlQ,
    searchProfile,
    aspect,
    minRes,
    tone,
    color,
    wp,
    wf,
    board,
    similarUid: null,
    depth: 0,
    overlayKind: null,
  };
}

/**
 * Reads our namespaced route state from a browser `history.state` object, if present.
 */
export function readWallroomHistoryState(rawState: unknown): WallroomRouteState | null {
  if (!rawState || typeof rawState !== "object") return null;
  const wrapped = (rawState as { wallroom?: unknown }).wallroom;
  if (!wrapped || typeof wrapped !== "object") return null;
  const s = wrapped as Partial<WallroomRouteState>;
  if (!s.appTab || !VALID_APP_TABS.has(s.appTab)) return null;
  return {
    appTab: s.appTab,
    drawer: s.drawer ?? null,
    mode: s.mode ?? "collection",
    tab: s.tab && VALID_TABS.has(s.tab) ? s.tab : "for-you",
    collectionId: s.collectionId || getDefaultCollectionForTab(s.tab || "for-you").id,
    searchQuery: typeof s.searchQuery === "string" ? s.searchQuery : "",
    searchProfile: normalizeSearchProfile(s.searchProfile),
    aspect: s.aspect && VALID_ASPECTS.has(s.aspect) ? s.aspect : "16:9",
    minRes: s.minRes && VALID_RESOLUTIONS.has(s.minRes) ? s.minRes : "4k",
    tone: s.tone ?? null,
    color: typeof s.color === "string" ? s.color : "",
    wp: sanitizeWallpaperUid(s.wp),
    wf: sanitizeWikimediaFilename(s.wf),
    board: sanitizeSharedBoardToken(s.board),
    similarUid: typeof s.similarUid === "string" ? s.similarUid : null,
    depth: typeof s.depth === "number" && Number.isFinite(s.depth) ? s.depth : 0,
    overlayKind: s.overlayKind ?? null,
  };
}

function getCurrentBrowserStateObject(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  const curr = window.history.state;
  return curr && typeof curr === "object" ? { ...(curr as Record<string, unknown>) } : {};
}

export function getCurrentHistoryRoute(): WallroomRouteState | null {
  if (typeof window === "undefined") return null;
  return readWallroomHistoryState(window.history.state);
}

/**
 * Compares two route states to avoid pushing duplicate identical back-stack entries.
 */
export function areRouteStatesEquivalent(
  a: WallroomRouteState | null,
  b: WallroomRouteState | null
): boolean {
  if (!a || !b) return false;
  return (
    a.appTab === b.appTab &&
    a.drawer === b.drawer &&
    a.mode === b.mode &&
    a.tab === b.tab &&
    a.collectionId === b.collectionId &&
    a.searchQuery === b.searchQuery &&
    normalizeSearchProfile(a.searchProfile) ===
      normalizeSearchProfile(b.searchProfile) &&
    a.aspect === b.aspect &&
    a.minRes === b.minRes &&
    a.tone === b.tone &&
    a.color === b.color &&
    a.wp === b.wp &&
    a.wf === b.wf &&
    (sanitizeSharedBoardToken(a.board) ?? null) ===
      (sanitizeSharedBoardToken(b.board) ?? null) &&
    (a.similarUid ?? null) === (b.similarUid ?? null)
  );
}

/**
 * Safely writes to `window.history.pushState` or `replaceState` while preserving
 * Next.js App Router's internal `history.state` fields.
 */
export function commitWallroomHistory(
  next: Omit<WallroomRouteState, "depth">,
  action: "push" | "replace"
): WallroomRouteState {
  const current = getCurrentHistoryRoute();
  const baseDepth = current?.depth ?? 0;

  // Never push a duplicate entry identical to the current history head
  const effectiveAction: "push" | "replace" =
    action === "push" &&
    current &&
    areRouteStatesEquivalent(current, { ...next, depth: baseDepth })
      ? "replace"
      : action;

  const nextState: WallroomRouteState = {
    ...next,
    searchProfile: normalizeSearchProfile(next.searchProfile),
    board: sanitizeSharedBoardToken(next.board),
    depth: effectiveAction === "push" ? baseDepth + 1 : baseDepth,
  };

  if (typeof window !== "undefined") {
    const url = buildWallroomUrl(nextState, window.location.pathname);
    const mergedState = {
      ...getCurrentBrowserStateObject(),
      wallroom: nextState,
    };
    if (effectiveAction === "push") {
      window.history.pushState(mergedState, "", url);
    } else {
      window.history.replaceState(mergedState, "", url);
    }
  }

  return nextState;
}
