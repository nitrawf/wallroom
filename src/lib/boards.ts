import {
  extractWikimediaShareFilename,
  sanitizeWallpaperUid,
  sanitizeWikimediaFilename,
} from "@/lib/navigationHistory";
import type { PinnedRecord } from "@/lib/types";

export interface SavedBoard {
  id: string;
  name: string;
  color: string;
  uids: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SharedBoardItemRef {
  uid: string;
  wf: string | null;
}

export interface DecodedSharedBoard {
  name: string;
  items: SharedBoardItemRef[];
}

export interface SavedLibraryBackupV1 {
  version: 1;
  exportedAt: string;
  pins: PinnedRecord[];
  boards: SavedBoard[];
}

export interface ParsedLibraryImport {
  pins: PinnedRecord[];
  boards: SavedBoard[];
}

export const BOARD_COLORS = [
  "#60A5FA", // Sapphire
  "#A78BFA", // Dusk Violet
  "#34D399", // Glacier Mint
  "#F59E0B", // Burnished Amber
  "#F472B6", // Sakura Rose
  "#38BDF8", // Electric Cyan
  "#E5E7EB", // Pure Silver
] as const;

export const MAX_BOARDS = 32;
export const MAX_SHARED_BOARD_ITEMS = 24;
const LS_BOARDS_KEY = "wallroom:saved_boards_v1";

// In-memory fallback for SSR / Node tests / private browsing
let memoryBoards: SavedBoard[] = [];
let boardsHydrated = false;
let lastStorageRef: Storage | null = null;
let lastRawValue: string | null = null;

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    if (typeof window.localStorage !== "undefined") {
      const probe = "__wallroom_boards_probe__";
      window.localStorage.setItem(probe, "1");
      window.localStorage.removeItem(probe);
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage
  }
  return null;
}

export function sanitizeBoardName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

function sanitizeBoardColor(raw: unknown, fallbackIndex = 0): string {
  if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw.trim())) {
    return raw.trim();
  }
  return BOARD_COLORS[Math.abs(fallbackIndex) % BOARD_COLORS.length];
}

function sanitizeBoardId(raw: unknown): string {
  if (typeof raw === "string") {
    const clean = raw.trim();
    if (/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(clean)) return clean;
  }
  return `board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeBoardsArray(raw: unknown): SavedBoard[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, SavedBoard>();
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Partial<SavedBoard>;
    const name = sanitizeBoardName(obj.name);
    if (!name) continue;
    const id = sanitizeBoardId(obj.id);
    const uidSet = new Set<string>();
    if (Array.isArray(obj.uids)) {
      for (const rawUid of obj.uids) {
        const cleanUid = sanitizeWallpaperUid(typeof rawUid === "string" ? rawUid : null);
        if (cleanUid) uidSet.add(cleanUid);
      }
    }
    const now = Date.now();
    const createdAt =
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
        ? obj.createdAt
        : now;
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : createdAt;
    byId.set(id, {
      id,
      name,
      color: sanitizeBoardColor(obj.color, i),
      uids: Array.from(uidSet),
      createdAt,
      updatedAt,
    });
    if (byId.size >= MAX_BOARDS) break;
  }
  return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt);
}

function cloneBoards(boards: SavedBoard[]): SavedBoard[] {
  return boards.map((b) => ({ ...b, uids: [...b.uids] }));
}

function persistBoards(boards: SavedBoard[]): SavedBoard[] {
  const normalized = normalizeBoardsArray(boards);
  memoryBoards = normalized;
  const ls = getLocalStorage();
  if (ls) {
    try {
      const serialized = JSON.stringify(normalized);
      ls.setItem(LS_BOARDS_KEY, serialized);
      lastStorageRef = ls;
      lastRawValue = serialized;
      boardsHydrated = true;
    } catch {
      // Ignore quota errors; memory fallback remains consistent
    }
  } else {
    boardsHydrated = true;
  }
  return cloneBoards(normalized);
}

export function loadBoards(): SavedBoard[] {
  const ls = getLocalStorage();
  if (!ls) {
    boardsHydrated = true;
    return cloneBoards(memoryBoards);
  }
  let raw: string | null = null;
  try {
    raw = ls.getItem(LS_BOARDS_KEY);
  } catch {
    return cloneBoards(memoryBoards);
  }
  if (boardsHydrated && lastStorageRef === ls && raw === lastRawValue) {
    return cloneBoards(memoryBoards);
  }
  lastStorageRef = ls;
  lastRawValue = raw;
  boardsHydrated = true;
  if (!raw) {
    memoryBoards = [];
    return [];
  }
  try {
    memoryBoards = normalizeBoardsArray(JSON.parse(raw));
  } catch {
    memoryBoards = [];
  }
  return cloneBoards(memoryBoards);
}

export function clearBoardsMemoryForTests(): void {
  memoryBoards = [];
  boardsHydrated = false;
  lastStorageRef = null;
  lastRawValue = null;
  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.removeItem(LS_BOARDS_KEY);
    } catch {
      // Ignore
    }
  }
}

export function createBoard(
  rawName: string,
  opts?: { color?: string; initialUids?: string[] }
): { board: SavedBoard; boards: SavedBoard[] } | null {
  const name = sanitizeBoardName(rawName);
  if (!name) return null;
  const current = loadBoards();
  if (current.length >= MAX_BOARDS) return null;

  const now = Date.now();
  const initialSet = new Set<string>();
  for (const rawUid of opts?.initialUids ?? []) {
    const clean = sanitizeWallpaperUid(rawUid);
    if (clean) initialSet.add(clean);
  }

  const board: SavedBoard = {
    id: `board-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    color: sanitizeBoardColor(opts?.color, current.length),
    uids: Array.from(initialSet),
    createdAt: now,
    updatedAt: now,
  };

  const next = persistBoards([...current, board]);
  return { board: { ...board, uids: [...board.uids] }, boards: next };
}

export function renameBoard(
  boardId: string,
  rawName: string,
  color?: string
): SavedBoard[] {
  const name = sanitizeBoardName(rawName);
  const current = loadBoards();
  if (!name) return current;
  const now = Date.now();
  const updated = current.map((b, idx) =>
    b.id === boardId
      ? {
          ...b,
          name,
          color: color ? sanitizeBoardColor(color, idx) : b.color,
          updatedAt: now,
        }
      : b
  );
  return persistBoards(updated);
}

export function deleteBoard(boardId: string): SavedBoard[] {
  const current = loadBoards();
  const next = current.filter((b) => b.id !== boardId);
  return persistBoards(next);
}

export function togglePinInBoard(boardId: string, uid: string): SavedBoard[] {
  const cleanUid = sanitizeWallpaperUid(uid);
  const current = loadBoards();
  if (!cleanUid) return current;
  const now = Date.now();
  const next = current.map((b) => {
    if (b.id !== boardId) return b;
    const exists = b.uids.includes(cleanUid);
    const uids = exists
      ? b.uids.filter((u) => u !== cleanUid)
      : [cleanUid, ...b.uids];
    return { ...b, uids, updatedAt: now };
  });
  return persistBoards(next);
}

export function addPinsToBoard(boardId: string, uids: string[]): SavedBoard[] {
  const current = loadBoards();
  const cleanUids = uids
    .map((u) => sanitizeWallpaperUid(u))
    .filter((u): u is string => Boolean(u));
  if (cleanUids.length === 0) return current;
  const now = Date.now();
  const next = current.map((b) => {
    if (b.id !== boardId) return b;
    const merged = Array.from(new Set([...cleanUids, ...b.uids]));
    return { ...b, uids: merged, updatedAt: now };
  });
  return persistBoards(next);
}

export function prunePinFromAllBoards(uid: string): SavedBoard[] {
  const cleanUid = sanitizeWallpaperUid(uid);
  const current = loadBoards();
  if (!cleanUid) return current;
  let changed = false;
  const now = Date.now();
  const next = current.map((b) => {
    if (!b.uids.includes(cleanUid)) return b;
    changed = true;
    return {
      ...b,
      uids: b.uids.filter((u) => u !== cleanUid),
      updatedAt: now,
    };
  });
  return changed ? persistBoards(next) : current;
}

export function mergeImportedBoards(imported: SavedBoard[]): {
  boards: SavedBoard[];
  addedCount: number;
  mergedCount: number;
} {
  const current = loadBoards();
  const byNameLower = new Map<string, SavedBoard>(
    current.map((b) => [b.name.toLowerCase(), { ...b, uids: [...b.uids] }])
  );
  const byId = new Map<string, SavedBoard>(
    current.map((b) => [b.id, { ...b, uids: [...b.uids] }])
  );

  let addedCount = 0;
  let mergedCount = 0;
  const now = Date.now();

  for (const incoming of normalizeBoardsArray(imported)) {
    const existing =
      byId.get(incoming.id) ?? byNameLower.get(incoming.name.toLowerCase());
    if (existing) {
      const mergedUids = Array.from(new Set([...existing.uids, ...incoming.uids]));
      existing.uids = mergedUids;
      existing.updatedAt = now;
      byId.set(existing.id, existing);
      byNameLower.set(existing.name.toLowerCase(), existing);
      mergedCount++;
    } else if (byId.size < MAX_BOARDS) {
      const copy: SavedBoard = {
        ...incoming,
        id: byId.has(incoming.id)
          ? `board-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
          : incoming.id,
        uids: [...incoming.uids],
      };
      byId.set(copy.id, copy);
      byNameLower.set(copy.name.toLowerCase(), copy);
      addedCount++;
    }
  }

  return {
    boards: persistBoards(Array.from(byId.values())),
    addedCount,
    mergedCount,
  };
}

// ---------------------------------------------------------------------------
// JSON Backup Export & Safe Non-Destructive Import Parser
// ---------------------------------------------------------------------------

const VALID_PROVIDERS = new Set<string>([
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
  "local",
]);

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:") {
      return u.toString();
    }
  } catch {
    // Ignore non-URL strings (e.g. blob: URLs)
  }
  return undefined;
}

export function buildSavedLibraryBackup(
  pins: PinnedRecord[],
  boards: SavedBoard[]
): SavedLibraryBackupV1 {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    pins: pins.map((p) => ({
      uid: p.uid,
      name: p.name,
      dhash: p.dhash,
      themeId: p.themeId || "oled-continuum",
      provider: p.provider || "local",
      savedAt: p.savedAt,
      ...(p.remoteUrl ? { remoteUrl: p.remoteUrl } : {}),
      ...(p.thumbUrl ? { thumbUrl: p.thumbUrl } : {}),
      ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
      ...(p.artistSourceUrl ? { artistSourceUrl: p.artistSourceUrl } : {}),
      ...(p.attribution ? { attribution: p.attribution } : {}),
      ...(p.authorUrl ? { authorUrl: p.authorUrl } : {}),
      ...(p.license ? { license: p.license } : {}),
      ...(p.licenseUrl ? { licenseUrl: p.licenseUrl } : {}),
      ...(p.downloadLocation ? { downloadLocation: p.downloadLocation } : {}),
      ...(p.width ? { width: p.width } : {}),
      ...(p.height ? { height: p.height } : {}),
      ...(typeof p.totalScore === "number" ? { totalScore: p.totalScore } : {}),
      ...(p.mediaProfile ? { mediaProfile: p.mediaProfile } : {}),
    })),
    boards: normalizeBoardsArray(boards),
  };
}

export function parseSavedLibraryImport(rawJson: string): ParsedLibraryImport | null {
  if (!rawJson || typeof rawJson !== "string" || rawJson.length > 5_000_000) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as {
    pins?: unknown;
    boards?: unknown;
  };

  const pins: PinnedRecord[] = [];
  const seenUids = new Set<string>();
  if (Array.isArray(obj.pins)) {
    for (const item of obj.pins) {
      if (!item || typeof item !== "object") continue;
      const p = item as Partial<PinnedRecord>;
      const uid = sanitizeWallpaperUid(typeof p.uid === "string" ? p.uid : null);
      if (!uid || seenUids.has(uid)) continue;
      seenUids.add(uid);

      const name =
        typeof p.name === "string" && p.name.trim()
          ? p.name.trim().slice(0, 140)
          : uid;
      const provider =
        typeof p.provider === "string" && VALID_PROVIDERS.has(p.provider)
          ? p.provider
          : "local";
      const themeId =
        typeof p.themeId === "string" && p.themeId.trim()
          ? p.themeId.trim().slice(0, 64)
          : "oled-continuum";
      const cleanPin: PinnedRecord = {
        uid,
        name,
        dhash:
          typeof p.dhash === "string" && /^[0-9a-f]{16}$/i.test(p.dhash.trim())
            ? p.dhash.trim().toLowerCase()
            : "",
        themeId,
        provider,
        savedAt:
          typeof p.savedAt === "number" && Number.isFinite(p.savedAt)
            ? p.savedAt
            : Date.now(),
        ...(sanitizeHttpUrl(p.remoteUrl)
          ? { remoteUrl: sanitizeHttpUrl(p.remoteUrl) }
          : {}),
        ...(sanitizeHttpUrl(p.thumbUrl)
          ? { thumbUrl: sanitizeHttpUrl(p.thumbUrl) }
          : {}),
        ...(sanitizeHttpUrl(p.sourceUrl)
          ? { sourceUrl: sanitizeHttpUrl(p.sourceUrl) }
          : {}),
        ...(sanitizeHttpUrl(p.artistSourceUrl)
          ? { artistSourceUrl: sanitizeHttpUrl(p.artistSourceUrl) }
          : {}),
        ...(typeof p.attribution === "string" && p.attribution.trim()
          ? { attribution: p.attribution.trim().slice(0, 160) }
          : {}),
        ...(sanitizeHttpUrl(p.authorUrl)
          ? { authorUrl: sanitizeHttpUrl(p.authorUrl) }
          : {}),
        ...(typeof p.license === "string" && p.license.trim()
          ? { license: p.license.trim().slice(0, 120) }
          : {}),
        ...(sanitizeHttpUrl(p.licenseUrl)
          ? { licenseUrl: sanitizeHttpUrl(p.licenseUrl) }
          : {}),
        ...(sanitizeHttpUrl(p.downloadLocation)
          ? { downloadLocation: sanitizeHttpUrl(p.downloadLocation) }
          : {}),
        ...(typeof p.width === "number" && p.width > 0 && p.width <= 32000
          ? { width: Math.round(p.width) }
          : {}),
        ...(typeof p.height === "number" && p.height > 0 && p.height <= 32000
          ? { height: Math.round(p.height) }
          : {}),
        ...(typeof p.totalScore === "number" && Number.isFinite(p.totalScore)
          ? { totalScore: p.totalScore }
          : {}),
        ...(p.mediaProfile &&
        ["photo", "anime", "art", "digital"].includes(p.mediaProfile)
          ? { mediaProfile: p.mediaProfile }
          : {}),
      };
      pins.push(cleanPin);
      if (pins.length >= 2000) break;
    }
  }

  const boards = normalizeBoardsArray(obj.boards);
  if (pins.length === 0 && boards.length === 0) return null;
  return { pins, boards };
}

// ---------------------------------------------------------------------------
// Stateless Shareable Collection URL Codec (?view=saved&board=<base64url>)
// ---------------------------------------------------------------------------

function toBase64Url(input: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(input, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string | null {
  if (!token || typeof token !== "string" || token.length > 4096) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const padded =
    token.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (token.length % 4)) % 4);
  try {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(padded, "base64").toString("utf8");
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Encodes a named board (up to 24 remote wallpapers) into a compact stateless URL token.
 * Wikimedia items embed their filename (`wm-hash|Filename.jpg`) so fresh tabs resolve them 100%.
 */
export function encodeSharedBoardParam(
  boardName: string,
  pins: PinnedRecord[]
): string | null {
  const name = sanitizeBoardName(boardName) || "Wallroom Collection";
  const packedItems: string[] = [];
  const seen = new Set<string>();

  for (const pin of pins) {
    if (pin.provider === "local") continue;
    const cleanUid = sanitizeWallpaperUid(pin.uid);
    if (!cleanUid || seen.has(cleanUid)) continue;
    if (cleanUid.startsWith("wm-")) {
      const wf = extractWikimediaShareFilename(pin.sourceUrl, pin.remoteUrl);
      if (!wf) continue;
      packedItems.push(`${cleanUid}|${wf}`);
    } else {
      packedItems.push(cleanUid);
    }
    seen.add(cleanUid);
    if (packedItems.length >= MAX_SHARED_BOARD_ITEMS) break;
  }

  if (packedItems.length === 0) return null;
  const payload = JSON.stringify({ n: name, i: packedItems });
  return toBase64Url(payload);
}

/**
 * Decodes a `?board=<token>` query param cleanly on both server (OG metadata) and client.
 */
export function decodeSharedBoardParam(
  rawToken?: string | null
): DecodedSharedBoard | null {
  if (!rawToken || typeof rawToken !== "string") return null;
  const decodedStr = fromBase64Url(rawToken.trim());
  if (!decodedStr) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedStr);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as { n?: unknown; i?: unknown };
  if (!Array.isArray(obj.i)) return null;

  const name = sanitizeBoardName(obj.n) || "Shared Collection";
  const items: SharedBoardItemRef[] = [];
  const seen = new Set<string>();

  for (const entry of obj.i) {
    if (typeof entry !== "string") continue;
    const pipeIdx = entry.indexOf("|");
    const rawUid = pipeIdx >= 0 ? entry.slice(0, pipeIdx) : entry;
    const rawWf = pipeIdx >= 0 ? entry.slice(pipeIdx + 1) : null;
    const uid = sanitizeWallpaperUid(rawUid);
    if (!uid || seen.has(uid)) continue;
    const wf = uid.startsWith("wm-") ? sanitizeWikimediaFilename(rawWf) : null;
    if (uid.startsWith("wm-") && !wf) continue;
    seen.add(uid);
    items.push({ uid, wf });
    if (items.length >= MAX_SHARED_BOARD_ITEMS) break;
  }

  if (items.length === 0) return null;
  return { name, items };
}
