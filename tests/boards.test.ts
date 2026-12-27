import { beforeEach, describe, expect, it } from "vitest";
import {
  BOARD_COLORS,
  MAX_BOARDS,
  MAX_SHARED_BOARD_ITEMS,
  addPinsToBoard,
  buildSavedLibraryBackup,
  clearBoardsMemoryForTests,
  createBoard,
  decodeSharedBoardParam,
  deleteBoard,
  encodeSharedBoardParam,
  loadBoards,
  mergeImportedBoards,
  parseSavedLibraryImport,
  prunePinFromAllBoards,
  renameBoard,
  sanitizeBoardName,
  togglePinInBoard,
  type SavedBoard,
} from "@/lib/boards";
import {
  buildWallroomUrl,
  parseWallroomSearchParams,
} from "@/lib/navigationHistory";
import type { PinnedRecord } from "@/lib/types";

function makePin(overrides: Partial<PinnedRecord> = {}): PinnedRecord {
  const uid = overrides.uid ?? "wh-6oxgp6";
  return {
    uid,
    name: overrides.name ?? `Wallpaper ${uid}`,
    dhash: overrides.dhash ?? "0123456789abcdef",
    themeId: overrides.themeId ?? "oled-continuum",
    provider: overrides.provider ?? "wallhaven",
    remoteUrl: overrides.remoteUrl ?? `https://w.wallhaven.cc/full/6o/wallhaven-${uid}.jpg`,
    thumbUrl: overrides.thumbUrl ?? `https://th.wallhaven.cc/lg/6o/${uid}.jpg`,
    sourceUrl: overrides.sourceUrl ?? `https://wallhaven.cc/w/${uid}`,
    attribution: overrides.attribution ?? "artist_one",
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    totalScore: overrides.totalScore ?? 92.5,
    mediaProfile: overrides.mediaProfile ?? "photo",
    savedAt: overrides.savedAt ?? 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  clearBoardsMemoryForTests();
});

// ---------------------------------------------------------------------------
// 1. Board CRUD, Sanitization & Cap
// ---------------------------------------------------------------------------

describe("boards: CRUD, sanitizeBoardName & MAX_BOARDS cap", () => {
  it("sanitizes board names by stripping control chars, collapsing whitespace, and capping length at 48", () => {
    expect(sanitizeBoardName("  OLED   Minimal\x00  Prints\x1f  ")).toBe(
      "OLED Minimal Prints"
    );
    expect(sanitizeBoardName("OLED\t\nMinimal")).toBe("OLEDMinimal");
    expect(sanitizeBoardName("   ")).toBe("");
    expect(sanitizeBoardName(null)).toBe("");
    expect(sanitizeBoardName(42)).toBe("");
    expect(sanitizeBoardName("A".repeat(80))).toHaveLength(48);
  });

  it("creates, loads, renames (with optional color), and deletes boards", () => {
    expect(loadBoards()).toEqual([]);

    const created1 = createBoard("  OLED Minimal  ", {
      color: "#34D399",
      initialUids: ["wh-6oxgp6", "../bad/uid", "wh-6oxgp6", "esa-webb-weic2623a"],
    });
    expect(created1).not.toBeNull();
    expect(created1!.board.name).toBe("OLED Minimal");
    expect(created1!.board.color).toBe("#34D399");
    expect(created1!.board.uids).toEqual(["wh-6oxgp6", "esa-webb-weic2623a"]);
    expect(created1!.boards).toHaveLength(1);

    // Invalid/blank names are rejected
    expect(createBoard("   ")).toBeNull();
    expect(createBoard("\x00\x1f")).toBeNull();

    // Default color cycles through BOARD_COLORS when omitted or invalid
    const created2 = createBoard("Kyoto Rain", { color: "not-a-hex" });
    expect(created2).not.toBeNull();
    expect(created2!.board.color).toBe(BOARD_COLORS[1]);
    expect(loadBoards()).toHaveLength(2);

    // Rename without color preserves existing color
    const afterRenameOnly = renameBoard(created1!.board.id, "OLED Sanctuary");
    const b1Renamed = afterRenameOnly.find((b) => b.id === created1!.board.id);
    expect(b1Renamed?.name).toBe("OLED Sanctuary");
    expect(b1Renamed?.color).toBe("#34D399");

    // Rename with blank name is a safe no-op
    const afterBlankRename = renameBoard(created1!.board.id, "   ");
    expect(
      afterBlankRename.find((b) => b.id === created1!.board.id)?.name
    ).toBe("OLED Sanctuary");

    // Rename with valid hex color updates both
    const afterColorUpdate = renameBoard(
      created1!.board.id,
      "Pure Obsidian",
      "#A78BFA"
    );
    const b1Colored = afterColorUpdate.find((b) => b.id === created1!.board.id);
    expect(b1Colored?.name).toBe("Pure Obsidian");
    expect(b1Colored?.color).toBe("#A78BFA");

    // Delete removes only the specified board
    const afterDelete = deleteBoard(created1!.board.id);
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].id).toBe(created2!.board.id);
    expect(loadBoards()).toHaveLength(1);
  });

  it("enforces MAX_BOARDS cap cleanly", () => {
    for (let i = 0; i < MAX_BOARDS; i++) {
      const res = createBoard(`Board ${i + 1}`);
      expect(res).not.toBeNull();
    }
    expect(loadBoards()).toHaveLength(MAX_BOARDS);
    expect(createBoard("Board Overflow")).toBeNull();
    expect(loadBoards()).toHaveLength(MAX_BOARDS);
  });
});

// ---------------------------------------------------------------------------
// 2. Pin Assignment & Global Pruning
// ---------------------------------------------------------------------------

describe("boards: togglePinInBoard, addPinsToBoard & prunePinFromAllBoards", () => {
  it("toggles pins in and out of a board cleanly while ignoring invalid UIDs", () => {
    const b1 = createBoard("Space")!.board;
    const b2 = createBoard("Architecture")!.board;

    let boards = togglePinInBoard(b1.id, "esa-webb-weic2623a");
    expect(boards.find((b) => b.id === b1.id)?.uids).toEqual([
      "esa-webb-weic2623a",
    ]);
    expect(boards.find((b) => b.id === b2.id)?.uids).toEqual([]);

    // Adding a second pin prepends it
    boards = togglePinInBoard(b1.id, "nasa-PIA25000");
    expect(boards.find((b) => b.id === b1.id)?.uids).toEqual([
      "nasa-PIA25000",
      "esa-webb-weic2623a",
    ]);

    // Invalid UID is ignored
    boards = togglePinInBoard(b1.id, "../bad");
    expect(boards.find((b) => b.id === b1.id)?.uids).toEqual([
      "nasa-PIA25000",
      "esa-webb-weic2623a",
    ]);

    // Toggling an existing pin removes it
    boards = togglePinInBoard(b1.id, "esa-webb-weic2623a");
    expect(boards.find((b) => b.id === b1.id)?.uids).toEqual([
      "nasa-PIA25000",
    ]);
  });

  it("adds multiple pins deduplicated and prunes deleted pins across all boards", () => {
    const b1 = createBoard("Editorial")!.board;
    const b2 = createBoard("Favorites")!.board;

    addPinsToBoard(b1.id, ["wh-111111", "wh-222222", "wh-111111", "../evil"]);
    addPinsToBoard(b2.id, ["wh-222222", "ba-render99"]);

    const loadedBefore = loadBoards();
    expect(loadedBefore.find((b) => b.id === b1.id)?.uids).toEqual([
      "wh-111111",
      "wh-222222",
    ]);
    expect(loadedBefore.find((b) => b.id === b2.id)?.uids).toEqual([
      "wh-222222",
      "ba-render99",
    ]);

    const afterPrune = prunePinFromAllBoards("wh-222222");
    expect(afterPrune.find((b) => b.id === b1.id)?.uids).toEqual(["wh-111111"]);
    expect(afterPrune.find((b) => b.id === b2.id)?.uids).toEqual([
      "ba-render99",
    ]);

    // Pruning a non-existent or invalid UID leaves boards intact
    const afterNoop = prunePinFromAllBoards("wh-doesnotexist");
    expect(afterNoop.find((b) => b.id === b1.id)?.uids).toEqual(["wh-111111"]);
    expect(prunePinFromAllBoards("../invalid")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 3. JSON Backup Export, Safe Import Parser & Non-Destructive Board Merging
// ---------------------------------------------------------------------------

describe("boards: buildSavedLibraryBackup, parseSavedLibraryImport & mergeImportedBoards", () => {
  it("exports a versioned backup and round-trips cleanly through parseSavedLibraryImport", () => {
    const pin1 = makePin({
      uid: "wh-6oxgp6",
      name: "Alpine Dusk",
      provider: "wallhaven",
      themeId: "oled-continuum",
      totalScore: 95.2,
      mediaProfile: "photo",
    });
    const pin2 = makePin({
      uid: "wm-a1b2c3d4e5f6",
      name: "Misty Fjord",
      provider: "wikimedia",
      remoteUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Misty_Fjord.jpg",
      thumbUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Misty_Fjord.jpg/640px-Misty_Fjord.jpg",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Misty_Fjord.jpg",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      mediaProfile: "art",
    });
    const b1 = createBoard("Nordic Calm", {
      color: "#60A5FA",
      initialUids: [pin1.uid, pin2.uid],
    })!.board;

    const backup = buildSavedLibraryBackup([pin1, pin2], [b1]);
    expect(backup.version).toBe(1);
    expect(Number.isNaN(Date.parse(backup.exportedAt))).toBe(false);
    expect(backup.pins).toHaveLength(2);
    expect(backup.boards).toHaveLength(1);

    const parsed = parseSavedLibraryImport(JSON.stringify(backup));
    expect(parsed).not.toBeNull();
    expect(parsed!.pins).toHaveLength(2);
    expect(parsed!.pins[0]).toMatchObject({
      uid: "wh-6oxgp6",
      name: "Alpine Dusk",
      provider: "wallhaven",
      themeId: "oled-continuum",
      totalScore: 95.2,
      mediaProfile: "photo",
    });
    expect(parsed!.pins[1]).toMatchObject({
      uid: "wm-a1b2c3d4e5f6",
      provider: "wikimedia",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    });
    expect(parsed!.boards).toHaveLength(1);
    expect(parsed!.boards[0].name).toBe("Nordic Calm");
    expect(parsed!.boards[0].uids).toEqual(["wh-6oxgp6", "wm-a1b2c3d4e5f6"]);
  });

  it("rejects malformed, empty, and oversized JSON payloads", () => {
    expect(parseSavedLibraryImport("")).toBeNull();
    expect(parseSavedLibraryImport("{not valid json")).toBeNull();
    expect(parseSavedLibraryImport("null")).toBeNull();
    expect(parseSavedLibraryImport(JSON.stringify({ pins: [], boards: [] }))).toBeNull();
    expect(parseSavedLibraryImport("x".repeat(5_000_001))).toBeNull();
  });

  it("strips unsafe javascript:/data:/blob: URLs and sanitizes invalid pin fields on import", () => {
    const hostilePayload = JSON.stringify({
      version: 1,
      pins: [
        {
          uid: "../etc/passwd",
          name: "Bad UID",
        },
        {
          uid: "wh-safe123",
          name: "  Safe Title  ",
          dhash: "not-a-valid-dhash",
          provider: "evil-provider",
          remoteUrl: "javascript:alert(1)",
          thumbUrl: "data:image/svg+xml,<svg onload=alert(1)>",
          sourceUrl: "blob:https://wallroom.app/1234",
          artistSourceUrl: "javascript:void(0)",
          authorUrl: "https://example.com/artist",
          licenseUrl: "file:///etc/passwd",
          downloadLocation: "https://api.unsplash.com/photos/abc/download",
          width: 999999,
          height: -20,
          mediaProfile: "hacked",
          savedAt: 1700000000000,
        },
        // Duplicate UID should be ignored
        {
          uid: "wh-safe123",
          name: "Duplicate",
        },
      ],
      boards: [],
    });

    const parsed = parseSavedLibraryImport(hostilePayload);
    expect(parsed).not.toBeNull();
    expect(parsed!.pins).toHaveLength(1);

    const p = parsed!.pins[0];
    expect(p.uid).toBe("wh-safe123");
    expect(p.name).toBe("Safe Title");
    expect(p.dhash).toBe("");
    expect(p.provider).toBe("local");
    expect(p.remoteUrl).toBeUndefined();
    expect(p.thumbUrl).toBeUndefined();
    expect(p.sourceUrl).toBeUndefined();
    expect(p.artistSourceUrl).toBeUndefined();
    expect(p.licenseUrl).toBeUndefined();
    expect(p.authorUrl).toBe("https://example.com/artist");
    expect(p.downloadLocation).toBe("https://api.unsplash.com/photos/abc/download");
    expect(p.width).toBeUndefined();
    expect(p.height).toBeUndefined();
    expect(p.mediaProfile).toBeUndefined();
  });

  it("non-destructively unions imported boards by ID and case-insensitive name", () => {
    const existingById = createBoard("OLED Dark", {
      color: "#60A5FA",
      initialUids: ["wh-aaa111"],
    })!.board;
    const existingByName = createBoard("Studio Prints", {
      color: "#F59E0B",
      initialUids: ["esa-webb-1"],
    })!.board;

    const incoming: SavedBoard[] = [
      // Matches existingById by ID
      {
        id: existingById.id,
        name: "Renamed Externally",
        color: "#F472B6",
        uids: ["wh-aaa111", "wh-bbb222"],
        createdAt: 1000,
        updatedAt: 2000,
      },
      // Matches existingByName by case-insensitive name despite different ID
      {
        id: "board-external-999",
        name: "studio prints",
        color: "#34D399",
        uids: ["esa-webb-1", "ba-glass01"],
        createdAt: 1500,
        updatedAt: 2500,
      },
      // Brand new board
      {
        id: "board-new-space",
        name: "Deep Cosmos",
        color: "#38BDF8",
        uids: ["nasa-PIA25000"],
        createdAt: 3000,
        updatedAt: 3000,
      },
    ];

    const res = mergeImportedBoards(incoming);
    expect(res.addedCount).toBe(1);
    expect(res.mergedCount).toBe(2);
    expect(res.boards).toHaveLength(3);

    const bId = res.boards.find((b) => b.id === existingById.id);
    expect(bId?.name).toBe("OLED Dark"); // existing metadata preserved
    expect(bId?.uids).toEqual(["wh-aaa111", "wh-bbb222"]);

    const bName = res.boards.find((b) => b.id === existingByName.id);
    expect(bName?.uids).toEqual(["esa-webb-1", "ba-glass01"]);

    const bNew = res.boards.find((b) => b.id === "board-new-space");
    expect(bNew?.name).toBe("Deep Cosmos");
    expect(bNew?.uids).toEqual(["nasa-PIA25000"]);
  });
});

// ---------------------------------------------------------------------------
// 4. Stateless Shareable Collection URL Codec (?view=saved&board=<base64url>)
// ---------------------------------------------------------------------------

describe("boards: encodeSharedBoardParam & decodeSharedBoardParam", () => {
  it("round-trips across Wallhaven, ESA, Blender Artists, and Wikimedia (wm-|wf) while skipping local pins", () => {
    const pins: PinnedRecord[] = [
      makePin({
        uid: "wh-6oxgp6",
        provider: "wallhaven",
      }),
      makePin({
        uid: "esa-webb-weic2623a",
        provider: "esa",
        remoteUrl: "https://cdn.esawebb.org/archives/images/large/weic2623a.jpg",
      }),
      makePin({
        uid: "ba-1542091",
        provider: "blenderartists",
        remoteUrl: "https://blenderartists.org/uploads/default/original/4X/render.png",
      }),
      makePin({
        uid: "wm-a1b2c3d4e5f6",
        provider: "wikimedia",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Alpine_Dawn_4K.jpg",
        remoteUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Alpine_Dawn_4K.jpg",
      }),
      // Local print MUST be skipped
      makePin({
        uid: "local-my-photo.png",
        provider: "local",
        remoteUrl: undefined,
      }),
      // Duplicate UID MUST be skipped
      makePin({
        uid: "wh-6oxgp6",
        provider: "wallhaven",
      }),
      // Wikimedia pin without extractable filename MUST be skipped
      makePin({
        uid: "wm-deadbeef0000",
        provider: "wikimedia",
        sourceUrl: "https://example.com/not-wikimedia",
        remoteUrl: "https://example.com/image.jpg",
      }),
    ];

    const token = encodeSharedBoardParam("Kyoto & Cosmos 夜景", pins);
    expect(token).not.toBeNull();
    expect(token!).toMatch(/^[A-Za-z0-9_-]+$/);

    const decoded = decodeSharedBoardParam(token);
    expect(decoded).toEqual({
      name: "Kyoto & Cosmos 夜景",
      items: [
        { uid: "wh-6oxgp6", wf: null },
        { uid: "esa-webb-weic2623a", wf: null },
        { uid: "ba-1542091", wf: null },
        { uid: "wm-a1b2c3d4e5f6", wf: "Alpine_Dawn_4K.jpg" },
      ],
    });

    // Verify full URL round-trip via navigationHistory helpers
    const sharePath = buildWallroomUrl({
      appTab: "saved",
      mode: "collection",
      tab: "for-you",
      collectionId: "for-you-mix",
      searchQuery: "",
      searchProfile: null,
      aspect: "16:9",
      minRes: "4k",
      tone: null,
      color: "",
      wp: null,
      wf: null,
      board: token,
    });
    expect(sharePath).toBe(`/?view=saved&board=${token}`);

    const parsedRoute = parseWallroomSearchParams(`?board=${token}`);
    expect(parsedRoute.appTab).toBe("saved");
    expect(parsedRoute.board).toBe(token);
  });

  it("returns null when encoding a board with only local prints or zero pins", () => {
    expect(encodeSharedBoardParam("Empty", [])).toBeNull();
    expect(
      encodeSharedBoardParam("Locals Only", [
        makePin({ uid: "local-a.png", provider: "local", remoteUrl: undefined }),
      ])
    ).toBeNull();
  });

  it("enforces MAX_SHARED_BOARD_ITEMS on both encode and decode", () => {
    const manyPins = Array.from({ length: MAX_SHARED_BOARD_ITEMS + 10 }, (_, i) =>
      makePin({ uid: `wh-item${String(i).padStart(2, "0")}` })
    );

    const token = encodeSharedBoardParam("Large Board", manyPins);
    expect(token).not.toBeNull();
    const decoded = decodeSharedBoardParam(token);
    expect(decoded?.items).toHaveLength(MAX_SHARED_BOARD_ITEMS);

    // Hand-crafted oversized payload with 30 items must also clamp to MAX_SHARED_BOARD_ITEMS
    const oversizedJson = JSON.stringify({
      n: "Handcrafted",
      i: Array.from({ length: 30 }, (_, i) => `wh-craft${i}`),
    });
    const handcraftedToken = Buffer.from(oversizedJson, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const decodedHandcrafted = decodeSharedBoardParam(handcraftedToken);
    expect(decodedHandcrafted?.items).toHaveLength(MAX_SHARED_BOARD_ITEMS);
  });

  it("returns null on corrupted, invalid base64url, path-traversal wm entries, or oversized tokens", () => {
    expect(decodeSharedBoardParam(null)).toBeNull();
    expect(decodeSharedBoardParam("")).toBeNull();
    expect(decodeSharedBoardParam("not+valid/base64=")).toBeNull();
    expect(decodeSharedBoardParam("%%%invalid%%%")).toBeNull();
    expect(decodeSharedBoardParam("A".repeat(4097))).toBeNull();

    // Valid base64url encoding non-JSON
    const notJson = Buffer.from("hello world", "utf8")
      .toString("base64")
      .replace(/=+$/, "");
    expect(decodeSharedBoardParam(notJson)).toBeNull();

    // Valid base64url JSON with empty items
    const emptyItems = Buffer.from(JSON.stringify({ n: "Empty", i: [] }), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(decodeSharedBoardParam(emptyItems)).toBeNull();

    // Valid base64url JSON with only unsafe/incomplete wm entries
    const badWm = Buffer.from(
      JSON.stringify({
        n: "Bad WM",
        i: ["wm-abc123", "wm-def456|../secret.jpg", "../baduid"],
      }),
      "utf8"
    )
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(decodeSharedBoardParam(badWm)).toBeNull();
  });
});
