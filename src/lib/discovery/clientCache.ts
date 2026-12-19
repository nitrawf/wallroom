import type { DiscoverQueryPayload, DiscoverResponse, ProviderId } from "../types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const FEED_CACHE_MAX_ENTRIES = 30;
export const FEED_CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
export const RECENTLY_SEEN_MAX_UIDS = 120;
export const RECENT_SEARCHES_MAX = 8;

const SS_FEED_CACHE_KEY = "wallroom:l1a_discover_cache_v1";
const SS_RECENTLY_SEEN_KEY = "wallroom:recently_seen_uids_v1";
const LS_RECENT_SEARCHES_KEY = "wallroom:recent_searches_v1";

const VALID_PROVIDERS = new Set<ProviderId>([
  "wallhaven",
  "wikimedia",
  "nasa",
  "pexels",
  "unsplash",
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
// Recently Seen UID Ring Buffer (120 UIDs in sessionStorage + memory fallback)
// ---------------------------------------------------------------------------

let memoryRecentlySeen: string[] = [];
let recentlySeenHydrated = false;

function hydrateRecentlySeenIfNeeded(): void {
  if (recentlySeenHydrated) return;
  recentlySeenHydrated = true;
  const ss = getSessionStorage();
  if (!ss) return;
  try {
    const raw = ss.getItem(SS_RECENTLY_SEEN_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const uid = item.trim();
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      clean.push(uid);
    }
    memoryRecentlySeen = clean.slice(-RECENTLY_SEEN_MAX_UIDS);
  } catch {
    // Ignore
  }
}

export function getRecentlySeenUids(): string[] {
  hydrateRecentlySeenIfNeeded();
  return [...memoryRecentlySeen];
}

export function markUidsSeen(uids: string[]): void {
  if (!Array.isArray(uids) || uids.length === 0) return;
  hydrateRecentlySeenIfNeeded();

  const list = [...memoryRecentlySeen];
  for (const raw of uids) {
    if (typeof raw !== "string") continue;
    const uid = raw.trim();
    if (!uid) continue;
    const existingIdx = list.indexOf(uid);
    if (existingIdx !== -1) {
      list.splice(existingIdx, 1);
    }
    list.push(uid);
  }

  memoryRecentlySeen =
    list.length > RECENTLY_SEEN_MAX_UIDS
      ? list.slice(list.length - RECENTLY_SEEN_MAX_UIDS)
      : list;

  const ss = getSessionStorage();
  if (ss) {
    try {
      ss.setItem(SS_RECENTLY_SEEN_KEY, JSON.stringify(memoryRecentlySeen));
    } catch {
      // Ignore
    }
  }
}

export function clearRecentlySeenUids(): void {
  memoryRecentlySeen = [];
  recentlySeenHydrated = false;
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
