import type { DiscoverQueryPayload, DiscoverResponse, ProviderId } from "../types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const FEED_CACHE_MAX_ENTRIES = 30;
export const FEED_CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
export const RECENTLY_SEEN_MAX_UIDS = 500;
export const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MOOD_PAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MOOD_PAGE_MAX_DEFAULT = 5;
export const RECENT_SEARCHES_MAX = 8;

const SS_FEED_CACHE_KEY = "wallroom:l1a_discover_cache_v1";
const SS_RECENTLY_SEEN_KEY = "wallroom:recently_seen_uids_v1";
export const LS_SEEN_KEY = "wallroom:seen_uids_v2";
export const LS_MOOD_PAGES_KEY = "wallroom:mood_pages_v1";
const LS_RECENT_SEARCHES_KEY = "wallroom:recent_searches_v1";

const VALID_PROVIDERS = new Set<ProviderId>([
  "wallhaven",
  "wikimedia",
  "nasa",
  "esa",
  "blenderartists",
  "pexels",
  "unsplash",
  "pixabay",
  "flickr",
  "cleveland",
  "konachan",
]);

export type DiscoverUrlParams = DiscoverQueryPayload & {
  intent?: "curated" | "search";
};

// ---------------------------------------------------------------------------
// Safe Storage Accessors (SSR / Node / Private-Browsing Safe)
// ---------------------------------------------------------------------------

function getSessionStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    if (typeof window.sessionStorage !== "undefined") {
      const probe = "__wallroom_ss_probe__";
      window.sessionStorage.setItem(probe, "1");
      window.sessionStorage.removeItem(probe);
      return window.sessionStorage;
    }
  } catch {
    // Blocked or unavailable
  }
  return null;
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    if (typeof window.localStorage !== "undefined") {
      const probe = "__wallroom_ls_probe__";
      window.localStorage.setItem(probe, "1");
      window.localStorage.removeItem(probe);
      return window.localStorage;
    }
  } catch {
    // Blocked or unavailable
  }
  return null;
}

// ---------------------------------------------------------------------------
// Canonical Edge-Cacheable /api/discover URL Builder
// ---------------------------------------------------------------------------

/**
 * Builds a deterministic, alphabetically sorted `/api/discover` GET URL.
 * Omits empty/default values and NEVER includes user-private state (`excludeUids`)
 * so Edge CDN cache keys stay 100% canonical across clients.
 */
export function buildCanonicalDiscoverUrl(params: DiscoverQueryPayload): string {
  const entries: Array<[string, string]> = [];

  if (params.allowSketchy === true) {
    entries.push(["allowSketchy", "true"]);
  }

  if (params.aspectRatio && params.aspectRatio !== "16:9") {
    entries.push(["aspectRatio", params.aspectRatio]);
  }

  if (typeof params.colorHex === "string") {
    const cleanHex = params.colorHex.trim().replace(/^#/, "").toLowerCase();
    if (/^[0-9a-f]{6}$/.test(cleanHex)) {
      entries.push(["colorHex", cleanHex]);
    }
  }

  if (params.intent === "curated" || params.intent === "search") {
    entries.push(["intent", params.intent]);
  }

  if (typeof params.likeWallhavenId === "string") {
    const wid = params.likeWallhavenId.trim();
    if (/^[a-z0-9]{4,16}$/i.test(wid)) {
      entries.push(["likeWallhavenId", wid]);
    }
  }

  if (typeof params.limit === "number" && Number.isFinite(params.limit)) {
    const clamped = Math.max(1, Math.min(60, Math.floor(params.limit)));
    entries.push(["limit", String(clamped)]);
  }

  if (params.mediaProfile && params.mediaProfile !== "auto") {
    entries.push(["mediaProfile", params.mediaProfile]);
  }

  if (params.minResolution && params.minResolution !== "4k") {
    entries.push(["minResolution", params.minResolution]);
  }

  if (typeof params.page === "number" && Number.isFinite(params.page)) {
    const clampedPage = Math.max(1, Math.min(10, Math.floor(params.page)));
    if (clampedPage > 1) {
      entries.push(["page", String(clampedPage)]);
    }
  }

  if (params.polarity === "dark" || params.polarity === "light") {
    entries.push(["polarity", params.polarity]);
  }

  if (typeof params.query === "string") {
    const q = params.query
      .trim()
      .replace(/[\x00-\x1f\x7f]/g, "")
      .replace(/\s+/g, " ")
      .slice(0, 120);
    if (q) {
      entries.push(["q", q]);
    }
  }

  if (Array.isArray(params.sources) && params.sources.length > 0) {
    const uniqueValid: ProviderId[] = [];
    for (const s of params.sources) {
      if (VALID_PROVIDERS.has(s) && !uniqueValid.includes(s)) {
        uniqueValid.push(s);
      }
    }
    if (uniqueValid.length > 0) {
      uniqueValid.sort((a, b) => a.localeCompare(b));
      entries.push(["sources", uniqueValid.join(",")]);
    }
  }

  if (params.strictAiFilter === false) {
    entries.push(["strictAiFilter", "false"]);
  }

  if (params.tone && params.tone !== "any") {
    entries.push(["tone", params.tone]);
  }

  entries.sort(([a], [b]) => a.localeCompare(b));

  if (entries.length === 0) {
    return "/api/discover";
  }

  const sp = new URLSearchParams();
  for (const [k, v] of entries) {
    sp.set(k, v);
  }
  return `/api/discover?${sp.toString()}`;
}

// ---------------------------------------------------------------------------
// L1a Feed Response Cache (In-Memory Map + sessionStorage, 30-entry LRU, 20m TTL)
// ---------------------------------------------------------------------------

interface FeedCacheEntry {
  url: string;
  data: DiscoverResponse;
  cachedAt: number;
  lastAccessedAt: number;
}

const memoryFeedCache = new Map<string, FeedCacheEntry>();
let feedCacheHydrated = false;

function hydrateFeedCacheIfNeeded(nowMs: number): void {
  if (feedCacheHydrated) return;
  feedCacheHydrated = true;
  const ss = getSessionStorage();
  if (!ss) return;
  try {
    const raw = ss.getItem(SS_FEED_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;

    const valid: FeedCacheEntry[] = [];
    for (const item of parsed) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.url !== "string" ||
        !item.data ||
        typeof item.cachedAt !== "number"
      ) {
        continue;
      }
      if (nowMs - item.cachedAt > FEED_CACHE_TTL_MS) continue;
      valid.push({
        url: item.url,
        data: item.data as DiscoverResponse,
        cachedAt: item.cachedAt,
        lastAccessedAt:
          typeof item.lastAccessedAt === "number" ? item.lastAccessedAt : item.cachedAt,
      });
    }

    // Oldest accessed first so Map insertion order reflects LRU recency
    valid.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    const trimmed = valid.slice(-FEED_CACHE_MAX_ENTRIES);
    for (const entry of trimmed) {
      memoryFeedCache.set(entry.url, entry);
    }
  } catch {
    // Corrupt or blocked sessionStorage — keep memory cache clean
  }
}

function persistFeedCacheToSessionStorage(): void {
  const ss = getSessionStorage();
  if (!ss) return;
  const entries = Array.from(memoryFeedCache.values());
  try {
    ss.setItem(SS_FEED_CACHE_KEY, JSON.stringify(entries));
  } catch {
    // QuotaExceededError: keep newest half in sessionStorage best-effort
    try {
      const half = entries.slice(-Math.max(1, Math.floor(entries.length / 2)));
      ss.setItem(SS_FEED_CACHE_KEY, JSON.stringify(half));
    } catch {
      // Ignore; in-memory Map still serves hits cleanly
    }
  }
}

export function getCachedDiscoverResponse(
  url: string,
  nowMs: number = Date.now(),
): DiscoverResponse | null {
  if (!url) return null;
  hydrateFeedCacheIfNeeded(nowMs);

  const entry = memoryFeedCache.get(url);
  if (!entry) return null;

  if (nowMs - entry.cachedAt > FEED_CACHE_TTL_MS) {
    memoryFeedCache.delete(url);
    persistFeedCacheToSessionStorage();
    return null;
  }

  // Refresh LRU recency by reinserting at tail
  memoryFeedCache.delete(url);
  const refreshed: FeedCacheEntry = {
    ...entry,
    lastAccessedAt: nowMs,
  };
  memoryFeedCache.set(url, refreshed);
  return refreshed.data;
}

export function setCachedDiscoverResponse(
  url: string,
  data: DiscoverResponse,
  nowMs: number = Date.now(),
): void {
  if (!url || !data) return;
  hydrateFeedCacheIfNeeded(nowMs);

  // Prune expired entries first
  for (const [k, v] of memoryFeedCache) {
    if (nowMs - v.cachedAt > FEED_CACHE_TTL_MS) {
      memoryFeedCache.delete(k);
    }
  }

  // Refresh/insert at tail (most recently used)
  memoryFeedCache.delete(url);
  memoryFeedCache.set(url, {
    url,
    data,
    cachedAt: nowMs,
    lastAccessedAt: nowMs,
  });

  // Evict least-recently-used entries beyond 30-entry cap
  while (memoryFeedCache.size > FEED_CACHE_MAX_ENTRIES) {
    const oldestKey = memoryFeedCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryFeedCache.delete(oldestKey);
  }

  persistFeedCacheToSessionStorage();
}

export function clearClientDiscoverCache(): void {
  memoryFeedCache.clear();
  feedCacheHydrated = false;
  const ss = getSessionStorage();
  if (ss) {
    try {
      ss.removeItem(SS_FEED_CACHE_KEY);
    } catch {
      // Ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Persistent Recently Seen UID Memory (500 UIDs, 7-day TTL in localStorage + memory fallback)
// ---------------------------------------------------------------------------

interface SeenUidEntry {
  uid: string;
  ts: number;
}

let memoryRecentlySeen: SeenUidEntry[] = [];
let recentlySeenHydrated = false;
let recentlySeenStorageRef: Storage | null = null;
let recentlySeenLastRaw: string | null = null;

function persistRecentlySeenToLocalStorage(): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    const serialized = JSON.stringify(memoryRecentlySeen);
    ls.setItem(LS_SEEN_KEY, serialized);
    recentlySeenStorageRef = ls;
    recentlySeenLastRaw = serialized;
    recentlySeenHydrated = true;
  } catch {
    // QuotaExceededError: keep newest half in localStorage best-effort
    if (memoryRecentlySeen.length > 1) {
      try {
        const half = memoryRecentlySeen.slice(
          -Math.max(1, Math.floor(memoryRecentlySeen.length / 2)),
        );
        const serialized = JSON.stringify(half);
        ls.setItem(LS_SEEN_KEY, serialized);
        recentlySeenStorageRef = ls;
        recentlySeenLastRaw = serialized;
        recentlySeenHydrated = true;
      } catch {
        // Ignore; in-memory array still serves hits cleanly
      }
    }
  }
}

function hydrateRecentlySeenIfNeeded(nowMs: number): void {
  const ls = getLocalStorage();
  if (!ls) {
    if (recentlySeenStorageRef !== null) {
      recentlySeenStorageRef = null;
      recentlySeenLastRaw = null;
    }
    recentlySeenHydrated = true;
    return;
  }

  let raw: string | null = null;
  try {
    raw = ls.getItem(LS_SEEN_KEY);
  } catch {
    recentlySeenHydrated = true;
    return;
  }

  if (
    recentlySeenHydrated &&
    recentlySeenStorageRef === ls &&
    raw === recentlySeenLastRaw
  ) {
    return;
  }

  recentlySeenStorageRef = ls;
  recentlySeenLastRaw = raw;
  recentlySeenHydrated = true;

  if (raw !== null) {
    let pruned = false;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        memoryRecentlySeen = [];
        return;
      }
      const map = new Map<string, SeenUidEntry>();
      for (const item of parsed) {
        if (!item || typeof item !== "object") {
          pruned = true;
          continue;
        }
        const rawUid = (item as { uid?: unknown }).uid;
        const rawTs = (item as { ts?: unknown }).ts;
        if (
          typeof rawUid !== "string" ||
          typeof rawTs !== "number" ||
          !Number.isFinite(rawTs)
        ) {
          pruned = true;
          continue;
        }
        const uid = rawUid.trim();
        if (!uid) {
          pruned = true;
          continue;
        }
        if (nowMs - rawTs > SEEN_TTL_MS) {
          pruned = true;
          continue;
        }
        const existing = map.get(uid);
        if (existing) {
          pruned = true;
          map.delete(uid);
          map.set(uid, { uid, ts: Math.max(existing.ts, rawTs) });
        } else {
          map.set(uid, { uid, ts: rawTs });
        }
      }
      const all = Array.from(map.values());
      if (all.length > RECENTLY_SEEN_MAX_UIDS) {
        pruned = true;
        memoryRecentlySeen = all.slice(all.length - RECENTLY_SEEN_MAX_UIDS);
      } else {
        memoryRecentlySeen = all;
      }
      if (pruned) {
        persistRecentlySeenToLocalStorage();
      }
    } catch {
      memoryRecentlySeen = [];
    }
    return;
  }

  // No v2 key yet — gracefully migrate legacy v1 sessionStorage entries if present
  memoryRecentlySeen = [];
  const ss = getSessionStorage();
  if (!ss) return;
  try {
    const legacyRaw = ss.getItem(SS_RECENTLY_SEEN_KEY);
    if (!legacyRaw) return;
    const parsed = JSON.parse(legacyRaw);
    if (!Array.isArray(parsed)) return;
    const map = new Map<string, SeenUidEntry>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const uid = item.trim();
      if (!uid) continue;
      map.delete(uid);
      map.set(uid, { uid, ts: nowMs });
    }
    const migrated = Array.from(map.values()).slice(-RECENTLY_SEEN_MAX_UIDS);
    if (migrated.length > 0) {
      memoryRecentlySeen = migrated;
      persistRecentlySeenToLocalStorage();
    }
    try {
      ss.removeItem(SS_RECENTLY_SEEN_KEY);
    } catch {
      // Ignore
    }
  } catch {
    // Ignore corrupt legacy sessionStorage
  }
}

export function getRecentlySeenUids(nowMs: number = Date.now()): string[] {
  hydrateRecentlySeenIfNeeded(nowMs);
  const valid: SeenUidEntry[] = [];
  let expiredCount = 0;
  for (const entry of memoryRecentlySeen) {
    if (nowMs - entry.ts > SEEN_TTL_MS) {
      expiredCount += 1;
      continue;
    }
    valid.push(entry);
  }
  if (expiredCount > 0) {
    memoryRecentlySeen = valid;
    persistRecentlySeenToLocalStorage();
  }
  return memoryRecentlySeen.map((entry) => entry.uid);
}

export function markUidsSeen(uids: string[], nowMs: number = Date.now()): void {
  if (!Array.isArray(uids) || uids.length === 0) return;
  hydrateRecentlySeenIfNeeded(nowMs);

  const map = new Map<string, SeenUidEntry>();
  for (const entry of memoryRecentlySeen) {
    if (nowMs - entry.ts > SEEN_TTL_MS) continue;
    map.set(entry.uid, entry);
  }

  for (const raw of uids) {
    if (typeof raw !== "string") continue;
    const uid = raw.trim();
    if (!uid) continue;
    map.delete(uid);
    map.set(uid, { uid, ts: nowMs });
  }

  const list = Array.from(map.values());
  memoryRecentlySeen =
    list.length > RECENTLY_SEEN_MAX_UIDS
      ? list.slice(list.length - RECENTLY_SEEN_MAX_UIDS)
      : list;

  persistRecentlySeenToLocalStorage();
}

export function clearRecentlySeenUids(): void {
  memoryRecentlySeen = [];
  recentlySeenHydrated = false;
  recentlySeenStorageRef = null;
  recentlySeenLastRaw = null;
  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.removeItem(LS_SEEN_KEY);
    } catch {
      // Ignore
    }
  }
  const ss = getSessionStorage();
  if (ss) {
    try {
      ss.removeItem(SS_RECENTLY_SEEN_KEY);
    } catch {
      // Ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Per-Mood Auto-Advance Page Cursor (1..5, 7-day TTL in localStorage + memory fallback)
// ---------------------------------------------------------------------------

interface MoodPageCursorEntry {
  page: number;
  ts: number;
}

const MOOD_PAGES_MAX_ENTRIES = 100;

let memoryMoodPages = new Map<string, MoodPageCursorEntry>();
let moodPagesHydrated = false;
let moodPagesStorageRef: Storage | null = null;
let moodPagesLastRaw: string | null = null;

function clampMoodPage(page: number, maxPage: number = MOOD_PAGE_MAX_DEFAULT): number {
  const safeMax = Number.isFinite(maxPage)
    ? Math.max(1, Math.min(MOOD_PAGE_MAX_DEFAULT, Math.floor(maxPage)))
    : MOOD_PAGE_MAX_DEFAULT;
  if (typeof page !== "number" || !Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(safeMax, Math.floor(page)));
}

function persistMoodPagesToLocalStorage(nowMs: number): void {
  for (const [key, entry] of memoryMoodPages) {
    if (nowMs - entry.ts > MOOD_PAGE_TTL_MS) {
      memoryMoodPages.delete(key);
    }
  }

  if (memoryMoodPages.size > MOOD_PAGES_MAX_ENTRIES) {
    const oldestFirst = Array.from(memoryMoodPages.entries()).sort(
      (a, b) => a[1].ts - b[1].ts,
    );
    const excess = oldestFirst.length - MOOD_PAGES_MAX_ENTRIES;
    for (let i = 0; i < excess; i++) {
      memoryMoodPages.delete(oldestFirst[i][0]);
    }
  }

  const ls = getLocalStorage();
  if (!ls) return;

  const payload: Record<string, MoodPageCursorEntry> = {};
  for (const [key, entry] of memoryMoodPages) {
    payload[key] = entry;
  }

  try {
    const serialized = JSON.stringify(payload);
    ls.setItem(LS_MOOD_PAGES_KEY, serialized);
    moodPagesStorageRef = ls;
    moodPagesLastRaw = serialized;
    moodPagesHydrated = true;
  } catch {
    // Ignore; in-memory Map still serves hits cleanly
  }
}

function hydrateMoodPagesIfNeeded(nowMs: number): void {
  const ls = getLocalStorage();
  if (!ls) {
    if (moodPagesStorageRef !== null) {
      moodPagesStorageRef = null;
      moodPagesLastRaw = null;
    }
    moodPagesHydrated = true;
    return;
  }

  let raw: string | null = null;
  try {
    raw = ls.getItem(LS_MOOD_PAGES_KEY);
  } catch {
    moodPagesHydrated = true;
    return;
  }

  if (
    moodPagesHydrated &&
    moodPagesStorageRef === ls &&
    raw === moodPagesLastRaw
  ) {
    return;
  }

  memoryMoodPages = new Map();
  moodPagesStorageRef = ls;
  moodPagesLastRaw = raw;
  moodPagesHydrated = true;

  if (!raw) return;

  let pruned = false;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    for (const [rawKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (!key || !value || typeof value !== "object" || Array.isArray(value)) {
        pruned = true;
        continue;
      }
      const rawPage = (value as { page?: unknown }).page;
      const rawTs = (value as { ts?: unknown }).ts;
      if (
        typeof rawPage !== "number" ||
        !Number.isFinite(rawPage) ||
        typeof rawTs !== "number" ||
        !Number.isFinite(rawTs)
      ) {
        pruned = true;
        continue;
      }
      if (nowMs - rawTs > MOOD_PAGE_TTL_MS) {
        pruned = true;
        continue;
      }
      const clampedPage = clampMoodPage(rawPage);
      if (clampedPage !== rawPage) {
        pruned = true;
      }
      memoryMoodPages.set(key, { page: clampedPage, ts: rawTs });
    }
    if (pruned) {
      persistMoodPagesToLocalStorage(nowMs);
    }
  } catch {
    memoryMoodPages = new Map();
  }
}

export function getMoodStartPage(
  moodKey: string,
  nowMs: number = Date.now(),
): number {
  const key = typeof moodKey === "string" ? moodKey.trim() : "";
  if (!key) return 1;

  hydrateMoodPagesIfNeeded(nowMs);

  const entry = memoryMoodPages.get(key);
  if (!entry) return 1;

  if (nowMs - entry.ts > MOOD_PAGE_TTL_MS) {
    memoryMoodPages.delete(key);
    persistMoodPagesToLocalStorage(nowMs);
    return 1;
  }

  return clampMoodPage(entry.page);
}

export function setMoodStartPage(
  moodKey: string,
  page: number,
  nowMs: number = Date.now(),
): void {
  const key = typeof moodKey === "string" ? moodKey.trim() : "";
  if (!key) return;

  hydrateMoodPagesIfNeeded(nowMs);

  const clamped = clampMoodPage(page);
  memoryMoodPages.set(key, { page: clamped, ts: nowMs });
  persistMoodPagesToLocalStorage(nowMs);
}

export function advanceMoodStartPage(
  moodKey: string,
  maxPage: number = MOOD_PAGE_MAX_DEFAULT,
  nowMs: number = Date.now(),
): number {
  const key = typeof moodKey === "string" ? moodKey.trim() : "";
  if (!key) return 1;

  const safeMax = Number.isFinite(maxPage)
    ? Math.max(1, Math.min(MOOD_PAGE_MAX_DEFAULT, Math.floor(maxPage)))
    : MOOD_PAGE_MAX_DEFAULT;

  const current = getMoodStartPage(key, nowMs);
  const next = current >= safeMax ? 1 : current + 1;

  memoryMoodPages.set(key, { page: next, ts: nowMs });
  persistMoodPagesToLocalStorage(nowMs);
  return next;
}

export function clearMoodStartPages(): void {
  memoryMoodPages.clear();
  moodPagesHydrated = false;
  moodPagesStorageRef = null;
  moodPagesLastRaw = null;
  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.removeItem(LS_MOOD_PAGES_KEY);
    } catch {
      // Ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Recent Searches Store (8 entries in localStorage + memory fallback)
// ---------------------------------------------------------------------------

let memoryRecentSearches: string[] = [];
let recentSearchesHydrated = false;

function hydrateRecentSearchesIfNeeded(): void {
  if (recentSearchesHydrated) return;
  recentSearchesHydrated = true;
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    const raw = ls.getItem(LS_RECENT_SEARCHES_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const clean: string[] = [];
    const seenLower = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const q = item.trim().replace(/\s+/g, " ").slice(0, 120);
      const lower = q.toLowerCase();
      if (!q || seenLower.has(lower)) continue;
      seenLower.add(lower);
      clean.push(q);
      if (clean.length >= RECENT_SEARCHES_MAX) break;
    }
    memoryRecentSearches = clean;
  } catch {
    // Ignore
  }
}

export function loadRecentSearches(): string[] {
  hydrateRecentSearchesIfNeeded();
  return [...memoryRecentSearches];
}

export function pushRecentSearch(q: string): string[] {
  hydrateRecentSearchesIfNeeded();
  const cleaned =
    typeof q === "string"
      ? q
          .trim()
          .replace(/[\x00-\x1f\x7f]/g, "")
          .replace(/\s+/g, " ")
          .slice(0, 120)
      : "";
  if (!cleaned) {
    return [...memoryRecentSearches];
  }

  const lower = cleaned.toLowerCase();
  const next = [
    cleaned,
    ...memoryRecentSearches.filter((item) => item.toLowerCase() !== lower),
  ].slice(0, RECENT_SEARCHES_MAX);

  memoryRecentSearches = next;

  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.setItem(LS_RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  }

  return [...next];
}

export function clearRecentSearches(): void {
  memoryRecentSearches = [];
  recentSearchesHydrated = false;
  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.removeItem(LS_RECENT_SEARCHES_KEY);
    } catch {
      // Ignore
    }
  }
}
