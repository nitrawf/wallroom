import type { BlocklistState, PinnedRecord } from "@/lib/types";

const DB_NAME = "wallroom-db";
const DB_VERSION = 1;
const STORE_PINS = "pins";
const STORE_BLOCKLIST = "blocklist";
const BLOCKLIST_RECORD_ID = "default";

const LS_PINS_KEY = "wallroom:pins";
const LS_BLOCKLIST_KEY = "wallroom:blocklist";

// In-memory fallback used in SSR, Node tests, or restricted private-browsing contexts
const memoryPins = new Map<string, PinnedRecord>();
let memoryBlocklist: BlocklistState = { uids: [], dhashes: [] };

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

function normalizeBlocklist(raw: unknown): BlocklistState {
  if (!raw || typeof raw !== "object") {
    return { uids: [], dhashes: [] };
  }
  const rec = raw as { uids?: unknown; dhashes?: unknown };
  const uids = Array.isArray(rec.uids)
    ? Array.from(new Set(rec.uids.filter((v): v is string => typeof v === "string" && v.length > 0)))
    : [];
  const dhashes = Array.isArray(rec.dhashes)
    ? Array.from(
        new Set(
          rec.dhashes
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim().toLowerCase()),
        ),
      )
    : [];
  return { uids, dhashes };
}

function sortPins(pins: PinnedRecord[]): PinnedRecord[] {
  return [...pins].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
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
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
    } catch (err) {
      reject(err);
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
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = op(store);

    req.onsuccess = () => {
      if (!settled) {
        settled = true;
        resolve(req.result);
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
      const existing = await loadPinsFromLocalStorage(ls);
      const filtered = existing.filter((p) => p.uid !== copy.uid);
      filtered.push(copy);
      ls.setItem(LS_PINS_KEY, JSON.stringify(filtered));
      return;
    } catch {
      // fall through
    }
  }

  memoryPins.set(copy.uid, copy);
}

export async function removePin(uid: string): Promise<void> {
  if (!uid) return;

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
      const existing = await loadPinsFromLocalStorage(ls);
      const filtered = existing.filter((p) => p.uid !== uid);
      ls.setItem(LS_PINS_KEY, JSON.stringify(filtered));
      return;
    } catch {
      // fall through
    }
  }

  memoryPins.delete(uid);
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
// Blocklist API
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
      return { uids: [], dhashes: [] };
    } catch {
      // fall through
    }
  }

  return {
    uids: [...memoryBlocklist.uids],
    dhashes: [...memoryBlocklist.dhashes],
  };
}

export async function blockEntry(entry: {
  uid?: string;
  dhash?: string;
}): Promise<BlocklistState> {
  const current = await loadBlocklist();
  const uidSet = new Set(current.uids);
  const dhashSet = new Set(current.dhashes);

  const uid = (entry.uid ?? "").trim();
  if (uid) {
    uidSet.add(uid);
  }
  const dhash = (entry.dhash ?? "").trim().toLowerCase();
  if (dhash) {
    dhashSet.add(dhash);
  }

  const next: BlocklistState = {
    uids: Array.from(uidSet),
    dhashes: Array.from(dhashSet),
  };
  await persistBlocklist(next);
  return next;
}

export async function unblockEntry(entry: {
  uid?: string;
  dhash?: string;
}): Promise<BlocklistState> {
  const current = await loadBlocklist();
  const uidToRemove = (entry.uid ?? "").trim();
  const dhashToRemove = (entry.dhash ?? "").trim().toLowerCase();

  const next: BlocklistState = {
    uids: uidToRemove ? current.uids.filter((u) => u !== uidToRemove) : [...current.uids],
    dhashes: dhashToRemove
      ? current.dhashes.filter((d) => d.toLowerCase() !== dhashToRemove)
      : [...current.dhashes],
  };
  await persistBlocklist(next);
  return next;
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

export function resetMemoryStorage(): void {
  memoryPins.clear();
  memoryBlocklist = { uids: [], dhashes: [] };
}
