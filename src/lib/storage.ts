import type {
  AspectRatioId,
  BlockedRecord,
  BlocklistState,
  CachedAuditRecord,
  DisplayPrefs,
  EntityReputationRecord,
  ExplicitFeedbackReason,
  FeedbackEventRecord,
  LearnedProfileModel,
  MediaProfile,
  MlEmbeddingRecord,
  PairwisePrefRecord,
  PinnedRecord,
  QualityReport,
} from "./types";

const DB_NAME = "wallroom-db";
const DB_VERSION = 4;

const STORE_PINS = "pins";
const STORE_BLOCKLIST = "blocklist";
const STORE_FEEDBACK_EVENTS = "feedback_events";
const STORE_PAIRWISE_PREFS = "pairwise_prefs";
const STORE_ENTITY_REPUTATION = "entity_reputation";
const STORE_LEARNED_MODELS = "learned_models";
const STORE_AUDIT_CACHE = "audit_cache";
const STORE_ML_EMBEDDINGS = "ml_embeddings";

const BLOCKLIST_RECORD_ID = "default";

const LS_PINS_KEY = "wallroom:pins";
const LS_BLOCKLIST_KEY = "wallroom:blocklist";
const LS_FEEDBACK_EVENTS_KEY = "wallroom:feedback_events";
const LS_PAIRWISE_PREFS_KEY = "wallroom:pairwise_prefs";
const LS_ENTITY_REPUTATION_KEY = "wallroom:entity_reputation";
const LS_LEARNED_MODELS_KEY = "wallroom:learned_models";
const LS_DISPLAY_PREFS_KEY = "wallroom:display_prefs_v1";

const MAX_FEEDBACK_EVENTS = 2000;
const MAX_PAIRWISE_PREFS = 1500;
const MAX_AUDIT_CACHE_ENTRIES = 1000;
const AUDIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_ML_EMBEDDINGS = 600;

const VALID_DISPLAY_ASPECTS = new Set<AspectRatioId>(["16:9", "16:10", "21:9", "9:19.5"]);

// In-memory fallback used in SSR, Node tests, or restricted private-browsing contexts
const memoryPins = new Map<string, PinnedRecord>();
let memoryBlocklist: BlocklistState = { uids: [], dhashes: [], entries: [] };
const memoryFeedbackEvents = new Map<string, FeedbackEventRecord>();
const memoryPairwisePrefs = new Map<string, PairwisePrefRecord>();
const memoryEntityReputations = new Map<string, EntityReputationRecord>();
const memoryLearnedModels = new Map<MediaProfile | "global_taste", LearnedProfileModel>();
const memoryAuditCache = new Map<string, CachedAuditRecord>();
const memoryMlEmbeddings = new Map<string, MlEmbeddingRecord>();

let storageResetEpoch = 0;

/**
 * Monotonic counter bumped whenever in-memory storage is reset so caches
 * (such as the learning engine) can cleanly re-hydrate in tests.
 */
export function getStorageResetEpoch(): number {
  return storageResetEpoch;
}

// ---------------------------------------------------------------------------
// Write Serialization Queue (prevents parallel read-modify-write races)
// ---------------------------------------------------------------------------

let writeChain: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Exact 64-bit Hamming distance between two hex dHash strings.
 * Uses BigInt so all 64 bits are compared without 32-bit JS bitwise truncation.
 */
export function hammingDistance(h1: string, h2: string): number {
  const a = (h1 ?? "").trim().toLowerCase();
  const b = (h2 ?? "").trim().toLowerCase();
  if (!a || !b || a.length !== b.length) {
    return 64;
  }
  if (!/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) {
    return 64;
  }
  try {
    let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
    let count = 0;
    while (x !== 0n) {
      x &= x - 1n;
      count++;
    }
    return count;
  } catch {
    return 64;
  }
}

function normalizeBlockedEntries(raw: unknown): BlockedRecord[] {
  if (!Array.isArray(raw)) return [];
  const byUid = new Map<string, BlockedRecord>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<BlockedRecord>;
    const uid = typeof rec.uid === "string" ? rec.uid.trim() : "";
    if (!uid) continue;
    const dhash =
      typeof rec.dhash === "string" && rec.dhash.trim().length > 0
        ? rec.dhash.trim().toLowerCase()
        : undefined;
    const title = typeof rec.title === "string" && rec.title.length > 0 ? rec.title : undefined;
    const thumbUrl =
      typeof rec.thumbUrl === "string" && rec.thumbUrl.length > 0 ? rec.thumbUrl : undefined;
    const reason = typeof rec.reason === "string" ? (rec.reason as ExplicitFeedbackReason) : undefined;
    const blockedAt =
      typeof rec.blockedAt === "number" && Number.isFinite(rec.blockedAt) ? rec.blockedAt : 0;

    const clean: BlockedRecord = {
      uid,
      ...(dhash ? { dhash } : {}),
      ...(title ? { title } : {}),
      ...(thumbUrl ? { thumbUrl } : {}),
      ...(reason ? { reason } : {}),
      blockedAt,
    };
    byUid.set(uid, clean);
  }
  return Array.from(byUid.values()).sort((a, b) => (b.blockedAt ?? 0) - (a.blockedAt ?? 0));
}

function normalizeBlocklist(raw: unknown): BlocklistState {
  if (!raw || typeof raw !== "object") {
    return { uids: [], dhashes: [], entries: [] };
  }
  const rec = raw as { uids?: unknown; dhashes?: unknown; entries?: unknown };
  const entries = normalizeBlockedEntries(rec.entries);

  const uidSet = new Set<string>(
    Array.isArray(rec.uids)
      ? rec.uids.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim())
      : [],
  );
  const dhashSet = new Set<string>(
    Array.isArray(rec.dhashes)
      ? rec.dhashes
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((v) => v.trim().toLowerCase())
      : [],
  );

  for (const entry of entries) {
    uidSet.add(entry.uid);
    if (entry.dhash) {
      dhashSet.add(entry.dhash);
    }
  }

  return {
    uids: Array.from(uidSet),
    dhashes: Array.from(dhashSet),
    entries,
  };
}

function sortPins(pins: PinnedRecord[]): PinnedRecord[] {
  return [...pins].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
}

function sortByCreatedAtAsc<T extends { createdAt: number; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const dt = (a.createdAt ?? 0) - (b.createdAt ?? 0);
    return dt !== 0 ? dt : a.id.localeCompare(b.id);
  });
}

function hasIndexedDB(): boolean {
  return typeof globalThis !== "undefined" && typeof globalThis.indexedDB !== "undefined";
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    if (typeof window.localStorage !== "undefined") {
      const testKey = "__wallroom_ls_probe__";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage
  }
  return null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDB()) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    let settled = false;
    const timer =
      typeof setTimeout !== "undefined"
        ? setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error("IndexedDB open timed out"));
            }
          }, 3000)
        : null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      fn();
    };
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PINS)) {
          db.createObjectStore(STORE_PINS, { keyPath: "uid" });
        }
        if (!db.objectStoreNames.contains(STORE_BLOCKLIST)) {
          db.createObjectStore(STORE_BLOCKLIST, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_FEEDBACK_EVENTS)) {
          db.createObjectStore(STORE_FEEDBACK_EVENTS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_PAIRWISE_PREFS)) {
          db.createObjectStore(STORE_PAIRWISE_PREFS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_ENTITY_REPUTATION)) {
          db.createObjectStore(STORE_ENTITY_REPUTATION, { keyPath: "entityKey" });
        }
        if (!db.objectStoreNames.contains(STORE_LEARNED_MODELS)) {
          db.createObjectStore(STORE_LEARNED_MODELS, { keyPath: "profileKey" });
        }
        if (!db.objectStoreNames.contains(STORE_AUDIT_CACHE)) {
          const auditStore = db.createObjectStore(STORE_AUDIT_CACHE, { keyPath: "uid" });
          auditStore.createIndex("cachedAt", "cachedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_ML_EMBEDDINGS)) {
          const mlStore = db.createObjectStore(STORE_ML_EMBEDDINGS, { keyPath: "uid" });
          mlStore.createIndex("updatedAt", "updatedAt", { unique: false });
        }
      };
      req.onblocked = () => {
        finish(() => reject(new Error("IndexedDB upgrade blocked by another tab")));
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
        };
        finish(() => resolve(db));
      };
      req.onerror = () => finish(() => reject(req.error ?? new Error("Failed to open IndexedDB")));
    } catch (err) {
      finish(() => reject(err));
    }
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let hasResult = false;
    let resultValue!: T;

    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = op(store);

    req.onsuccess = () => {
      hasResult = true;
      resultValue = req.result;
      if (mode === "readonly" && !settled) {
        settled = true;
        resolve(resultValue);
      }
    };
    req.onerror = () => {
      if (!settled) {
        settled = true;
        reject(req.error ?? new Error("IndexedDB request failed"));
      }
    };
    tx.oncomplete = () => {
      db.close();
      if (!settled) {
        settled = true;
        resolve(hasResult ? resultValue : (undefined as T));
      }
    };
    tx.onerror = () => {
      db.close();
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error("IndexedDB transaction failed"));
      }
    };
    tx.onabort = () => {
      db.close();
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      }
    };
  });
}

async function withStoresTx(
  storeNames: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => void,
): Promise<void> {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const tx = db.transaction(storeNames, mode);
    tx.oncomplete = () => {
      db.close();
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    tx.onerror = () => {
      db.close();
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error("IndexedDB transaction failed"));
      }
    };
    tx.onabort = () => {
      db.close();
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      }
    };
    try {
      work(tx);
    } catch (err) {
      db.close();
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Pins API
// ---------------------------------------------------------------------------

export async function loadPins(): Promise<PinnedRecord[]> {
  if (hasIndexedDB()) {
    try {
      const rows = await withStore<PinnedRecord[]>(STORE_PINS, "readonly", (s) => s.getAll());
      return sortPins(Array.isArray(rows) ? rows : []);
    } catch {
      // fall through to localStorage / memory
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      const raw = ls.getItem(LS_PINS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return sortPins(parsed as PinnedRecord[]);
        }
      }
      return [];
    } catch {
      // fall through to memory
    }
  }

  return sortPins(Array.from(memoryPins.values()));
}

export async function savePin(record: PinnedRecord): Promise<void> {
  if (!record || !record.uid) return;
  return enqueueWrite(async () => {
    const copy: PinnedRecord = { ...record, savedAt: record.savedAt || Date.now() };

    if (hasIndexedDB()) {
      try {
        await withStore(STORE_PINS, "readwrite", (s) => s.put(copy));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadPinsFromLocalStorage(ls);
        const filtered = existing.filter((p) => p.uid !== copy.uid);
        filtered.push(copy);
        ls.setItem(LS_PINS_KEY, JSON.stringify(filtered));
        return;
      } catch {
        // fall through
      }
    }

    memoryPins.set(copy.uid, copy);
  });
}

export async function removePin(uid: string): Promise<void> {
  if (!uid) return;
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_PINS, "readwrite", (s) => s.delete(uid));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadPinsFromLocalStorage(ls);
        const filtered = existing.filter((p) => p.uid !== uid);
        ls.setItem(LS_PINS_KEY, JSON.stringify(filtered));
        return;
      } catch {
        // fall through
      }
    }

    memoryPins.delete(uid);
  });
}

function loadPinsFromLocalStorage(ls: Storage): PinnedRecord[] {
  try {
    const raw = ls.getItem(LS_PINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PinnedRecord[]) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Blocklist API (with linked BlockedRecord entries & serialized writes)
// ---------------------------------------------------------------------------

async function persistBlocklist(state: BlocklistState): Promise<void> {
  const normalized = normalizeBlocklist(state);

  if (hasIndexedDB()) {
    try {
      await withStore(STORE_BLOCKLIST, "readwrite", (s) =>
        s.put({ id: BLOCKLIST_RECORD_ID, ...normalized }),
      );
      return;
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.setItem(LS_BLOCKLIST_KEY, JSON.stringify(normalized));
      return;
    } catch {
      // fall through
    }
  }

  memoryBlocklist = {
    uids: [...normalized.uids],
    dhashes: [...normalized.dhashes],
    entries: (normalized.entries ?? []).map((e) => ({ ...e })),
  };
}

export async function loadBlocklist(): Promise<BlocklistState> {
  if (hasIndexedDB()) {
    try {
      const row = await withStore<unknown>(STORE_BLOCKLIST, "readonly", (s) =>
        s.get(BLOCKLIST_RECORD_ID),
      );
      return normalizeBlocklist(row);
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      const raw = ls.getItem(LS_BLOCKLIST_KEY);
      if (raw) {
        return normalizeBlocklist(JSON.parse(raw));
      }
      return { uids: [], dhashes: [], entries: [] };
    } catch {
      // fall through
    }
  }

  return {
    uids: [...memoryBlocklist.uids],
    dhashes: [...memoryBlocklist.dhashes],
    entries: (memoryBlocklist.entries ?? []).map((e) => ({ ...e })),
  };
}

export async function blockEntry(entry: {
  uid?: string;
  dhash?: string;
  title?: string;
  thumbUrl?: string;
  reason?: ExplicitFeedbackReason;
}): Promise<BlocklistState> {
  return enqueueWrite(async () => {
    const current = await loadBlocklist();
    const uidSet = new Set(current.uids);
    const dhashSet = new Set(current.dhashes);
    const entriesMap = new Map<string, BlockedRecord>();
    for (const rec of current.entries ?? []) {
      entriesMap.set(rec.uid, { ...rec });
    }

    const uid = (entry.uid ?? "").trim();
    const dhash = (entry.dhash ?? "").trim().toLowerCase();

    if (uid) {
      uidSet.add(uid);
      const existing = entriesMap.get(uid);
      const linkedDhash = dhash || existing?.dhash;
      const title = entry.title ?? existing?.title;
      const thumbUrl = entry.thumbUrl ?? existing?.thumbUrl;
      const reason = entry.reason ?? existing?.reason;
      const blockedRec: BlockedRecord = {
        uid,
        ...(linkedDhash ? { dhash: linkedDhash } : {}),
        ...(title ? { title } : {}),
        ...(thumbUrl ? { thumbUrl } : {}),
        ...(reason ? { reason } : {}),
        blockedAt: Date.now(),
      };
      entriesMap.set(uid, blockedRec);
    }

    if (dhash) {
      dhashSet.add(dhash);
    }

    const nextEntries = Array.from(entriesMap.values()).sort(
      (a, b) => (b.blockedAt ?? 0) - (a.blockedAt ?? 0),
    );
    const next: BlocklistState = {
      uids: Array.from(uidSet),
      dhashes: Array.from(dhashSet),
      entries: nextEntries,
    };
    await persistBlocklist(next);
    return next;
  });
}

export async function unblockEntry(entry: {
  uid?: string;
  dhash?: string;
}): Promise<BlocklistState> {
  return enqueueWrite(async () => {
    const current = await loadBlocklist();
    const uidToRemove = (entry.uid ?? "").trim();
    const dhashToRemove = (entry.dhash ?? "").trim().toLowerCase();

    const currentEntries = current.entries ?? [];
    const linkedDhashesToRemove = new Set<string>();
    const linkedUidsToRemove = new Set<string>();

    if (uidToRemove) {
      linkedUidsToRemove.add(uidToRemove);
    }
    if (dhashToRemove) {
      linkedDhashesToRemove.add(dhashToRemove);
    }

    const remainingEntries: BlockedRecord[] = [];
    for (const rec of currentEntries) {
      const recHash = rec.dhash?.trim().toLowerCase();
      const matchUid = Boolean(uidToRemove && rec.uid === uidToRemove);
      const matchHash = Boolean(dhashToRemove && recHash === dhashToRemove);

      if (matchUid || matchHash) {
        if (matchUid && recHash) {
          linkedDhashesToRemove.add(recHash);
        }
        if (matchHash) {
          linkedUidsToRemove.add(rec.uid);
        }
      } else {
        remainingEntries.push(rec);
      }
    }

    // Preserve any dhash still referenced by another remaining blocked entry
    const sharedRemainingDhashes = new Set<string>();
    for (const rec of remainingEntries) {
      if (rec.dhash) {
        sharedRemainingDhashes.add(rec.dhash.trim().toLowerCase());
      }
    }

    const nextUids = current.uids.filter((u) => !linkedUidsToRemove.has(u));
    const nextDhashes = current.dhashes.filter((d) => {
      const norm = d.trim().toLowerCase();
      if (dhashToRemove && norm === dhashToRemove) {
        return false;
      }
      if (linkedDhashesToRemove.has(norm) && !sharedRemainingDhashes.has(norm)) {
        return false;
      }
      return true;
    });

    const next: BlocklistState = {
      uids: nextUids,
      dhashes: nextDhashes,
      entries: remainingEntries,
    };
    await persistBlocklist(next);
    return next;
  });
}

export function isEntryBlocked(
  bl: BlocklistState,
  opts: { uid?: string; dhash?: string; threshold?: number },
): boolean {
  if (!bl) return false;
  const uid = (opts.uid ?? "").trim();
  if (uid && bl.uids.includes(uid)) {
    return true;
  }

  const dhash = (opts.dhash ?? "").trim().toLowerCase();
  const threshold = opts.threshold ?? 8;
  if (dhash && bl.dhashes.length > 0) {
    for (const blockedHash of bl.dhashes) {
      if (hammingDistance(dhash, blockedHash) <= threshold) {
        return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Learning Store 1: Feedback Events (cap 2000 oldest-evicted)
// ---------------------------------------------------------------------------

function loadJsonArrayFromLs<T>(ls: Storage, key: string): T[] {
  try {
    const raw = ls.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function loadFeedbackEvents(): Promise<FeedbackEventRecord[]> {
  if (hasIndexedDB()) {
    try {
      const rows = await withStore<FeedbackEventRecord[]>(STORE_FEEDBACK_EVENTS, "readonly", (s) =>
        s.getAll(),
      );
      return sortByCreatedAtAsc(Array.isArray(rows) ? rows : []);
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      return sortByCreatedAtAsc(loadJsonArrayFromLs<FeedbackEventRecord>(ls, LS_FEEDBACK_EVENTS_KEY));
    } catch {
      // fall through
    }
  }

  return sortByCreatedAtAsc(Array.from(memoryFeedbackEvents.values()));
}

export async function saveFeedbackEvent(rec: FeedbackEventRecord): Promise<void> {
  if (!rec || !rec.id) return;
  return enqueueWrite(async () => {
    const copy: FeedbackEventRecord = { ...rec };

    if (hasIndexedDB()) {
      try {
        await withStoresTx([STORE_FEEDBACK_EVENTS], "readwrite", (tx) => {
          const store = tx.objectStore(STORE_FEEDBACK_EVENTS);
          store.put(copy);
          const getAllReq = store.getAll();
          getAllReq.onsuccess = () => {
            const all = sortByCreatedAtAsc((getAllReq.result as FeedbackEventRecord[]) ?? []);
            const excess = all.length - MAX_FEEDBACK_EVENTS;
            for (let i = 0; i < excess; i++) {
              store.delete(all[i].id);
            }
          };
        });
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<FeedbackEventRecord>(ls, LS_FEEDBACK_EVENTS_KEY);
        const byId = new Map<string, FeedbackEventRecord>();
        for (const item of existing) byId.set(item.id, item);
        byId.set(copy.id, copy);
        const sorted = sortByCreatedAtAsc(Array.from(byId.values()));
        const trimmed =
          sorted.length > MAX_FEEDBACK_EVENTS
            ? sorted.slice(sorted.length - MAX_FEEDBACK_EVENTS)
            : sorted;
        ls.setItem(LS_FEEDBACK_EVENTS_KEY, JSON.stringify(trimmed));
        return;
      } catch {
        // fall through
      }
    }

    memoryFeedbackEvents.set(copy.id, copy);
    if (memoryFeedbackEvents.size > MAX_FEEDBACK_EVENTS) {
      const sorted = sortByCreatedAtAsc(Array.from(memoryFeedbackEvents.values()));
      const excess = sorted.length - MAX_FEEDBACK_EVENTS;
      for (let i = 0; i < excess; i++) {
        memoryFeedbackEvents.delete(sorted[i].id);
      }
    }
  });
}

export async function updateFeedbackEventReason(
  id: string,
  reason: ExplicitFeedbackReason,
): Promise<FeedbackEventRecord | null> {
  if (!id) return null;
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        const existing = await withStore<FeedbackEventRecord | undefined>(
          STORE_FEEDBACK_EVENTS,
          "readonly",
          (s) => s.get(id),
        );
        if (!existing) return null;
        const updated: FeedbackEventRecord = {
          ...existing,
          signalKind: "explicit",
          reason,
        };
        await withStore(STORE_FEEDBACK_EVENTS, "readwrite", (s) => s.put(updated));
        return updated;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<FeedbackEventRecord>(ls, LS_FEEDBACK_EVENTS_KEY);
        const idx = existing.findIndex((e) => e.id === id);
        if (idx === -1) return null;
        const updated: FeedbackEventRecord = {
          ...existing[idx],
          signalKind: "explicit",
          reason,
        };
        existing[idx] = updated;
        ls.setItem(LS_FEEDBACK_EVENTS_KEY, JSON.stringify(existing));
        return updated;
      } catch {
        // fall through
      }
    }

    const mem = memoryFeedbackEvents.get(id);
    if (!mem) return null;
    const updated: FeedbackEventRecord = {
      ...mem,
      signalKind: "explicit",
      reason,
    };
    memoryFeedbackEvents.set(id, updated);
    return updated;
  });
}

export async function deleteFeedbackEvent(id: string): Promise<void> {
  if (!id) return;
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_FEEDBACK_EVENTS, "readwrite", (s) => s.delete(id));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<FeedbackEventRecord>(ls, LS_FEEDBACK_EVENTS_KEY);
        const filtered = existing.filter((e) => e.id !== id);
        ls.setItem(LS_FEEDBACK_EVENTS_KEY, JSON.stringify(filtered));
        return;
      } catch {
        // fall through
      }
    }

    memoryFeedbackEvents.delete(id);
  });
}

// ---------------------------------------------------------------------------
// Learning Store 2: Pairwise Preferences (cap 1500 oldest-evicted)
// ---------------------------------------------------------------------------

export async function loadPairwisePrefs(): Promise<PairwisePrefRecord[]> {
  if (hasIndexedDB()) {
    try {
      const rows = await withStore<PairwisePrefRecord[]>(STORE_PAIRWISE_PREFS, "readonly", (s) =>
        s.getAll(),
      );
      return sortByCreatedAtAsc(Array.isArray(rows) ? rows : []);
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      return sortByCreatedAtAsc(loadJsonArrayFromLs<PairwisePrefRecord>(ls, LS_PAIRWISE_PREFS_KEY));
    } catch {
      // fall through
    }
  }

  return sortByCreatedAtAsc(Array.from(memoryPairwisePrefs.values()));
}

export async function savePairwisePrefs(records: PairwisePrefRecord[]): Promise<void> {
  if (!Array.isArray(records) || records.length === 0) return;
  return enqueueWrite(async () => {
    const valid = records.filter((r) => Boolean(r && r.id)).map((r) => ({ ...r }));
    if (valid.length === 0) return;

    if (hasIndexedDB()) {
      try {
        await withStoresTx([STORE_PAIRWISE_PREFS], "readwrite", (tx) => {
          const store = tx.objectStore(STORE_PAIRWISE_PREFS);
          for (const rec of valid) {
            store.put(rec);
          }
          const getAllReq = store.getAll();
          getAllReq.onsuccess = () => {
            const all = sortByCreatedAtAsc((getAllReq.result as PairwisePrefRecord[]) ?? []);
            const excess = all.length - MAX_PAIRWISE_PREFS;
            for (let i = 0; i < excess; i++) {
              store.delete(all[i].id);
            }
          };
        });
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<PairwisePrefRecord>(ls, LS_PAIRWISE_PREFS_KEY);
        const byId = new Map<string, PairwisePrefRecord>();
        for (const item of existing) byId.set(item.id, item);
        for (const rec of valid) byId.set(rec.id, rec);
        const sorted = sortByCreatedAtAsc(Array.from(byId.values()));
        const trimmed =
          sorted.length > MAX_PAIRWISE_PREFS
            ? sorted.slice(sorted.length - MAX_PAIRWISE_PREFS)
            : sorted;
        ls.setItem(LS_PAIRWISE_PREFS_KEY, JSON.stringify(trimmed));
        return;
      } catch {
        // fall through
      }
    }

    for (const rec of valid) {
      memoryPairwisePrefs.set(rec.id, rec);
    }
    if (memoryPairwisePrefs.size > MAX_PAIRWISE_PREFS) {
      const sorted = sortByCreatedAtAsc(Array.from(memoryPairwisePrefs.values()));
      const excess = sorted.length - MAX_PAIRWISE_PREFS;
      for (let i = 0; i < excess; i++) {
        memoryPairwisePrefs.delete(sorted[i].id);
      }
    }
  });
}

export async function clearPairwisePrefs(): Promise<void> {
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_PAIRWISE_PREFS, "readwrite", (s) => s.clear());
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        ls.removeItem(LS_PAIRWISE_PREFS_KEY);
        return;
      } catch {
        // fall through
      }
    }

    memoryPairwisePrefs.clear();
  });
}

// ---------------------------------------------------------------------------
// Learning Store 3: Entity Reputation
// ---------------------------------------------------------------------------

export async function loadEntityReputations(): Promise<EntityReputationRecord[]> {
  if (hasIndexedDB()) {
    try {
      const rows = await withStore<EntityReputationRecord[]>(
        STORE_ENTITY_REPUTATION,
        "readonly",
        (s) => s.getAll(),
      );
      return Array.isArray(rows) ? rows : [];
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      return loadJsonArrayFromLs<EntityReputationRecord>(ls, LS_ENTITY_REPUTATION_KEY);
    } catch {
      // fall through
    }
  }

  return Array.from(memoryEntityReputations.values()).map((r) => ({ ...r }));
}

export async function saveEntityReputation(rec: EntityReputationRecord): Promise<void> {
  if (!rec || !rec.entityKey) return;
  return enqueueWrite(async () => {
    const copy: EntityReputationRecord = { ...rec };

    if (hasIndexedDB()) {
      try {
        await withStore(STORE_ENTITY_REPUTATION, "readwrite", (s) => s.put(copy));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<EntityReputationRecord>(ls, LS_ENTITY_REPUTATION_KEY);
        const filtered = existing.filter((e) => e.entityKey !== copy.entityKey);
        filtered.push(copy);
        ls.setItem(LS_ENTITY_REPUTATION_KEY, JSON.stringify(filtered));
        return;
      } catch {
        // fall through
      }
    }

    memoryEntityReputations.set(copy.entityKey, copy);
  });
}

export async function deleteEntityReputation(entityKey: string): Promise<void> {
  if (!entityKey) return;
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_ENTITY_REPUTATION, "readwrite", (s) => s.delete(entityKey));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const existing = loadJsonArrayFromLs<EntityReputationRecord>(ls, LS_ENTITY_REPUTATION_KEY);
        const filtered = existing.filter((e) => e.entityKey !== entityKey);
        ls.setItem(LS_ENTITY_REPUTATION_KEY, JSON.stringify(filtered));
        return;
      } catch {
        // fall through
      }
    }

    memoryEntityReputations.delete(entityKey);
  });
}

// ---------------------------------------------------------------------------
// Learning Store 4: Learned Profile Models
// ---------------------------------------------------------------------------

export async function loadLearnedModel(
  profileKey: MediaProfile | "global_taste",
): Promise<LearnedProfileModel | null> {
  if (hasIndexedDB()) {
    try {
      const row = await withStore<LearnedProfileModel | undefined>(
        STORE_LEARNED_MODELS,
        "readonly",
        (s) => s.get(profileKey),
      );
      return row ?? null;
    } catch {
      // fall through
    }
  }

  const ls = getLocalStorage();
  if (ls) {
    try {
      const raw = ls.getItem(LS_LEARNED_MODELS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, LearnedProfileModel>;
        return parsed?.[profileKey] ?? null;
      }
      return null;
    } catch {
      // fall through
    }
  }

  return memoryLearnedModels.get(profileKey) ?? null;
}

export async function saveLearnedModel(model: LearnedProfileModel): Promise<void> {
  if (!model || !model.profileKey) return;
  return enqueueWrite(async () => {
    const copy: LearnedProfileModel = {
      ...model,
      thresholds: {
        ...model.thresholds,
        gateEffectiveN: { ...model.thresholds.gateEffectiveN },
      },
      techModel: {
        weights: [...model.techModel.weights],
        precisionDiag: [...model.techModel.precisionDiag],
      },
      tasteModel: {
        weights: [...model.tasteModel.weights],
        precisionDiag: [...model.tasteModel.precisionDiag],
        exemplarsPos: model.tasteModel.exemplarsPos.map((e) => ({ ...e, u: [...e.u] })),
        exemplarsNeg: model.tasteModel.exemplarsNeg.map((e) => ({ ...e, u: [...e.u] })),
      },
    };

    if (hasIndexedDB()) {
      try {
        await withStore(STORE_LEARNED_MODELS, "readwrite", (s) => s.put(copy));
        return;
      } catch {
        // fall through
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        const raw = ls.getItem(LS_LEARNED_MODELS_KEY);
        const map: Record<string, LearnedProfileModel> = raw ? JSON.parse(raw) : {};
        map[copy.profileKey] = copy;
        ls.setItem(LS_LEARNED_MODELS_KEY, JSON.stringify(map));
        return;
      } catch {
        // fall through
      }
    }

    memoryLearnedModels.set(copy.profileKey, copy);
  });
}

// ---------------------------------------------------------------------------
// L1b Client Audit Report Cache (IndexedDB + memory fallback, 1000 LRU, 24h TTL)
// Stores JSON QualityReport ONLY — NEVER Blobs or binary buffers.
// ---------------------------------------------------------------------------

function cloneJsonAuditReport(report: QualityReport): QualityReport {
  const sanitized = JSON.stringify(report, (key, value: unknown) => {
    if (key === "blob" || key === "objectUrl" || key === "imageBitmap" || key === "buffer") {
      return undefined;
    }
    if (typeof Blob !== "undefined" && value instanceof Blob) {
      return undefined;
    }
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return undefined;
    }
    return value;
  });
  return JSON.parse(sanitized) as QualityReport;
}

export async function loadCachedAuditReport(uid: string): Promise<QualityReport | null> {
  const cleanUid = (uid ?? "").trim();
  if (!cleanUid) return null;
  const now = Date.now();

  if (hasIndexedDB()) {
    try {
      const row = await withStore<CachedAuditRecord | undefined>(
        STORE_AUDIT_CACHE,
        "readonly",
        (s) => s.get(cleanUid),
      );
      if (!row || !row.report || typeof row.cachedAt !== "number") {
        return null;
      }
      if (now - row.cachedAt > AUDIT_CACHE_TTL_MS) {
        // Best-effort expire cleanup
        void enqueueWrite(async () => {
          try {
            await withStore(STORE_AUDIT_CACHE, "readwrite", (s) => s.delete(cleanUid));
          } catch {
            // ignore
          }
        });
        return null;
      }
      return row.report;
    } catch {
      // fall through to memory fallback
    }
  }

  const mem = memoryAuditCache.get(cleanUid);
  if (!mem) return null;
  if (now - mem.cachedAt > AUDIT_CACHE_TTL_MS) {
    memoryAuditCache.delete(cleanUid);
    return null;
  }
  return mem.report;
}

export async function saveCachedAuditReport(uid: string, report: QualityReport): Promise<void> {
  const cleanUid = (uid ?? "").trim();
  if (!cleanUid || !report) return;

  return enqueueWrite(async () => {
    const entry: CachedAuditRecord = {
      uid: cleanUid,
      report: cloneJsonAuditReport(report),
      cachedAt: Date.now(),
    };

    if (hasIndexedDB()) {
      try {
        await withStoresTx([STORE_AUDIT_CACHE], "readwrite", (tx) => {
          const store = tx.objectStore(STORE_AUDIT_CACHE);
          store.put(entry);
          const countReq = store.count();
          countReq.onsuccess = () => {
            const excess = (countReq.result ?? 0) - MAX_AUDIT_CACHE_ENTRIES;
            if (excess <= 0) return;
            let removed = 0;
            const idx = store.index("cachedAt");
            const cursorReq = idx.openKeyCursor(null, "next");
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor || removed >= excess) return;
              store.delete(cursor.primaryKey);
              removed++;
              cursor.continue();
            };
          };
        });
        return;
      } catch {
        // fall through to memory fallback
      }
    }

    memoryAuditCache.delete(cleanUid);
    memoryAuditCache.set(cleanUid, entry);
    if (memoryAuditCache.size > MAX_AUDIT_CACHE_ENTRIES) {
      // Stable sort by cachedAt ascending preserves insertion order on ties
      const ordered = Array.from(memoryAuditCache.values()).sort(
        (a, b) => a.cachedAt - b.cachedAt,
      );
      const excess = ordered.length - MAX_AUDIT_CACHE_ENTRIES;
      for (let i = 0; i < excess; i++) {
        memoryAuditCache.delete(ordered[i].uid);
      }
    }
  });
}

export async function clearAuditCache(): Promise<void> {
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_AUDIT_CACHE, "readwrite", (s) => s.clear());
      } catch {
        // fall through to clear memory fallback too
      }
    }
    memoryAuditCache.clear();
  });
}

// ---------------------------------------------------------------------------
// ML Visual Embeddings & AI Vision Cache (IndexedDB + memory fallback, 600 LRU)
// ---------------------------------------------------------------------------

function cloneMlEmbeddingRecord(record: MlEmbeddingRecord): MlEmbeddingRecord {
  return {
    uid: record.uid.trim(),
    modelId: record.modelId,
    vector: Array.isArray(record.vector)
      ? record.vector.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0))
      : [],
    ...(record.mlAi ? { mlAi: { ...record.mlAi } } : {}),
    updatedAt:
      typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : Date.now(),
  };
}

export async function loadMlEmbedding(uid: string): Promise<MlEmbeddingRecord | null> {
  const cleanUid = (uid ?? "").trim();
  if (!cleanUid) return null;

  if (hasIndexedDB()) {
    try {
      const row = await withStore<MlEmbeddingRecord | undefined>(
        STORE_ML_EMBEDDINGS,
        "readonly",
        (s) => s.get(cleanUid),
      );
      return row ? cloneMlEmbeddingRecord(row) : null;
    } catch {
      // fall through to memory fallback
    }
  }

  const mem = memoryMlEmbeddings.get(cleanUid);
  return mem ? cloneMlEmbeddingRecord(mem) : null;
}

export async function saveMlEmbedding(record: MlEmbeddingRecord): Promise<void> {
  const cleanUid = (record?.uid ?? "").trim();
  if (!cleanUid) return;

  return enqueueWrite(async () => {
    const entry = cloneMlEmbeddingRecord({
      ...record,
      uid: cleanUid,
      updatedAt:
        typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) && record.updatedAt > 0
          ? record.updatedAt
          : Date.now(),
    });

    if (hasIndexedDB()) {
      try {
        await withStoresTx([STORE_ML_EMBEDDINGS], "readwrite", (tx) => {
          const store = tx.objectStore(STORE_ML_EMBEDDINGS);
          store.put(entry);
          const countReq = store.count();
          countReq.onsuccess = () => {
            const excess = (countReq.result ?? 0) - MAX_ML_EMBEDDINGS;
            if (excess <= 0) return;
            let removed = 0;
            const idx = store.index("updatedAt");
            const cursorReq = idx.openKeyCursor(null, "next");
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor || removed >= excess) return;
              store.delete(cursor.primaryKey);
              removed++;
              cursor.continue();
            };
          };
        });
        return;
      } catch {
        // fall through to memory fallback
      }
    }

    memoryMlEmbeddings.delete(cleanUid);
    memoryMlEmbeddings.set(cleanUid, entry);
    if (memoryMlEmbeddings.size > MAX_ML_EMBEDDINGS) {
      const ordered = Array.from(memoryMlEmbeddings.values()).sort(
        (a, b) => a.updatedAt - b.updatedAt,
      );
      const excess = ordered.length - MAX_ML_EMBEDDINGS;
      for (let i = 0; i < excess; i++) {
        memoryMlEmbeddings.delete(ordered[i].uid);
      }
    }
  });
}

export async function loadAllMlEmbeddings(): Promise<MlEmbeddingRecord[]> {
  if (hasIndexedDB()) {
    try {
      const rows = await withStore<MlEmbeddingRecord[]>(
        STORE_ML_EMBEDDINGS,
        "readonly",
        (s) => s.getAll(),
      );
      return (Array.isArray(rows) ? rows : [])
        .map(cloneMlEmbeddingRecord)
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    } catch {
      // fall through to memory fallback
    }
  }

  return Array.from(memoryMlEmbeddings.values())
    .map(cloneMlEmbeddingRecord)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function clearMlEmbeddings(): Promise<void> {
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStore(STORE_ML_EMBEDDINGS, "readwrite", (s) => s.clear());
      } catch {
        // fall through to clear memory fallback too
      }
    }
    memoryMlEmbeddings.clear();
  });
}

// ---------------------------------------------------------------------------
// Display Preferences (localStorage with safe SSR/Node guards)
// ---------------------------------------------------------------------------

export function loadDisplayPrefs(): DisplayPrefs | null {
  const ls = getLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(LS_DISPLAY_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const aspectRatio = parsed.aspectRatio;
    const minResolution = parsed.minResolution;
    if (
      typeof aspectRatio !== "string" ||
      !VALID_DISPLAY_ASPECTS.has(aspectRatio as AspectRatioId)
    ) {
      return null;
    }
    if (minResolution !== "4k" && minResolution !== "2k") {
      return null;
    }
    const autoDetected =
      typeof parsed.autoDetected === "boolean" ? parsed.autoDetected : undefined;
    return {
      aspectRatio: aspectRatio as AspectRatioId,
      minResolution,
      ...(autoDetected !== undefined ? { autoDetected } : {}),
    };
  } catch {
    return null;
  }
}

export function saveDisplayPrefs(prefs: DisplayPrefs): void {
  if (!prefs || !VALID_DISPLAY_ASPECTS.has(prefs.aspectRatio)) return;
  if (prefs.minResolution !== "4k" && prefs.minResolution !== "2k") return;
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    const clean = {
      aspectRatio: prefs.aspectRatio,
      minResolution: prefs.minResolution,
      ...(typeof prefs.autoDetected === "boolean" ? { autoDetected: prefs.autoDetected } : {}),
    };
    ls.setItem(LS_DISPLAY_PREFS_KEY, JSON.stringify(clean));
  } catch {
    // Private browsing or quota exceeded
  }
}

export function clearDisplayPrefs(): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.removeItem(LS_DISPLAY_PREFS_KEY);
  } catch {
    // Ignore
  }
}

// ---------------------------------------------------------------------------
// Clear / Reset Helpers
// ---------------------------------------------------------------------------

export async function clearAllLearningStores(): Promise<void> {
  return enqueueWrite(async () => {
    if (hasIndexedDB()) {
      try {
        await withStoresTx(
          [
            STORE_FEEDBACK_EVENTS,
            STORE_PAIRWISE_PREFS,
            STORE_ENTITY_REPUTATION,
            STORE_LEARNED_MODELS,
          ],
          "readwrite",
          (tx) => {
            tx.objectStore(STORE_FEEDBACK_EVENTS).clear();
            tx.objectStore(STORE_PAIRWISE_PREFS).clear();
            tx.objectStore(STORE_ENTITY_REPUTATION).clear();
            tx.objectStore(STORE_LEARNED_MODELS).clear();
          },
        );
      } catch {
        // fall through to clear fallback layers too
      }
    }

    const ls = getLocalStorage();
    if (ls) {
      try {
        ls.removeItem(LS_FEEDBACK_EVENTS_KEY);
        ls.removeItem(LS_PAIRWISE_PREFS_KEY);
        ls.removeItem(LS_ENTITY_REPUTATION_KEY);
        ls.removeItem(LS_LEARNED_MODELS_KEY);
      } catch {
        // ignore
      }
    }

    memoryFeedbackEvents.clear();
    memoryPairwisePrefs.clear();
    memoryEntityReputations.clear();
    memoryLearnedModels.clear();
    storageResetEpoch++;
  });
}

export function resetMemoryStorage(): void {
  memoryPins.clear();
  memoryBlocklist = { uids: [], dhashes: [], entries: [] };
  memoryFeedbackEvents.clear();
  memoryPairwisePrefs.clear();
  memoryEntityReputations.clear();
  memoryLearnedModels.clear();
  memoryAuditCache.clear();
  memoryMlEmbeddings.clear();
  storageResetEpoch++;
}
