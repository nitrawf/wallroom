import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CuratedCardItem } from "@/components/WallpaperLightbox";
import { getCollectionById, type ForYouMixSlot } from "@/lib/discovery/collections";
import {
  VIEW_SNAPSHOT_MAX_ENTRIES,
  buildViewSnapshotKey,
  clearLastCollectionMemory,
  clearViewSnapshots,
  deleteViewSnapshot,
  getLastCollectionForTab,
  getViewSnapshot,
  getViewSnapshotCount,
  pruneSnapshotWithBlocklist,
  setLastCollectionForTab,
  setViewSnapshot,
  type ViewSnapshot,
  type ViewSnapshotKeyParams,
} from "@/lib/discovery/viewSnapshotCache";
import type {
  BlocklistState,
  DiscoveryCandidate,
  QualityReport,
} from "@/lib/types";

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

function makeCandidate(
  overrides: Partial<DiscoveryCandidate> = {},
): DiscoveryCandidate {
  const uid = overrides.uid ?? "wh-abc123";
  return {
    uid,
    title: overrides.title ?? `Wallpaper ${uid}`,
    filename: overrides.filename ?? `${uid}.jpg`,
    url: overrides.url ?? `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
    thumbUrl: overrides.thumbUrl ?? `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
    provider: overrides.provider ?? "wallhaven",
    resolutionHint: overrides.resolutionHint ?? "3840x2160",
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 2_400_000,
    preScore: overrides.preScore ?? 85,
    thumbDhash: overrides.thumbDhash,
  };
}

function makeReport(overrides: Partial<QualityReport> = {}): QualityReport {
  return {
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 2_400_000,
    dhash: overrides.dhash ?? "1111222233334444",
    totalScore: overrides.totalScore ?? 88,
    qualityScore: overrides.qualityScore ?? 90,
    conformityScore: overrides.conformityScore ?? 84,
    gradedConformity: overrides.gradedConformity ?? 86,
    barLegibility: overrides.barLegibility ?? 82,
    widgetQuietScore: overrides.widgetQuietScore ?? 80,
    sharpness: overrides.sharpness ?? 0.84,
    activeTileRatio: overrides.activeTileRatio ?? 0.56,
    uniqueColorBins: overrides.uniqueColorBins ?? 120,
    meanLuma: overrides.meanLuma ?? 0.3,
    darkRatio: overrides.darkRatio ?? 0.65,
    pureBlackPct: overrides.pureBlackPct ?? 8,
    meanChroma: overrides.meanChroma ?? 0.05,
    oledBandingPct: overrides.oledBandingPct ?? 0.6,
    lightGlarePct: overrides.lightGlarePct ?? 1.0,
    mediaProfile: overrides.mediaProfile ?? "photo",
    verdict: overrides.verdict ?? "verified",
    rejected: overrides.rejected ?? false,
    rejectReason: overrides.rejectReason ?? "",
    badges: overrides.badges ?? [],
    hygieneNotes: overrides.hygieneNotes ?? [],
    dominantHex: overrides.dominantHex ?? ["#1b2b3b"],
  };
}

function makeCard(
  uid: string,
  opts: {
    status?: CuratedCardItem["status"];
    reportDhash?: string;
    thumbDhash?: string;
    curatedByMetadata?: boolean;
  } = {},
): CuratedCardItem {
  return {
    candidate: makeCandidate({ uid, thumbDhash: opts.thumbDhash }),
    status: opts.status ?? "verified",
    ...(opts.reportDhash ? { report: makeReport({ dhash: opts.reportDhash }) } : {}),
    ...(opts.curatedByMetadata ? { curatedByMetadata: true } : {}),
  };
}

function makeKeyParams(
  overrides: Partial<ViewSnapshotKeyParams> = {},
): ViewSnapshotKeyParams {
  return {
    collectionId: overrides.collectionId ?? "photo-all",
    aspectRatio: overrides.aspectRatio ?? "16:9",
    minResolution: overrides.minResolution ?? "4k",
    toneOverride: overrides.toneOverride !== undefined ? overrides.toneOverride : null,
    colorOverride: overrides.colorOverride ?? "",
    sourceFilter: overrides.sourceFilter ?? "all",
    allowSketchy: overrides.allowSketchy ?? false,
    strictVerify: overrides.strictVerify ?? true,
  };
}

function makeSnapshot(overrides: Partial<ViewSnapshot> = {}): ViewSnapshot {
  const defaultCard = makeCard("wh-seed-1", { reportDhash: "aaaaaaaaaaaaaaaa" });
  const photoCol = getCollectionById("photo-nordic-mist")!;
  const defaultSlots: ForYouMixSlot[] = [
    { collection: photoCol, weight: 0.6, page: 1 },
  ];
  return {
    cards: overrides.cards ?? [defaultCard],
    revealedOrder: overrides.revealedOrder ?? [[defaultCard.candidate.uid, 1]],
    revealedSeqCounter: overrides.revealedSeqCounter ?? 1,
    poolBuffer: overrides.poolBuffer ?? [makeCandidate({ uid: "wh-buf-1" })],
    activeMixSlots: overrides.activeMixSlots ?? defaultSlots,
    mixNetworkPageOffset: overrides.mixNetworkPageOffset ?? 0,
    localShufflesSinceFetch: overrides.localShufflesSinceFetch ?? 0,
    page: overrides.page ?? 1,
    hasMore: overrides.hasMore ?? true,
    resolvedProfile: overrides.resolvedProfile ?? "photo",
    scrollTop: overrides.scrollTop ?? 420,
    savedAt: overrides.savedAt ?? 1_750_000_000_000,
  };
}

// ---------------------------------------------------------------------------
// 1. Canonical Snapshot Key Builder
// ---------------------------------------------------------------------------

describe("viewSnapshotCache — buildViewSnapshotKey", () => {
  it("produces deterministic keys and normalizes whitespace & hex casing", () => {
    const keyA = buildViewSnapshotKey(
      makeKeyParams({
        collectionId: " photo-nordic-mist ",
        colorOverride: " #FF9900 ",
        sourceFilter: "wallhaven",
      }),
    );
    const keyB = buildViewSnapshotKey(
      makeKeyParams({
        collectionId: "photo-nordic-mist",
        colorOverride: "ff9900",
        sourceFilter: "wallhaven",
      }),
    );

    expect(keyA).toBe(keyB);

    // Invalid or blank color overrides normalize to empty
    const emptyColorA = buildViewSnapshotKey(makeKeyParams({ colorOverride: "" }));
    const emptyColorB = buildViewSnapshotKey(makeKeyParams({ colorOverride: "  #  " }));
    const emptyColorC = buildViewSnapshotKey(makeKeyParams({ colorOverride: "not-hex" }));
    expect(emptyColorA).toBe(emptyColorB);
    expect(emptyColorA).toBe(emptyColorC);
  });

  it("produces distinct keys when any of the 8 view parameters change", () => {
    const base = buildViewSnapshotKey(makeKeyParams());

    const variants = [
      buildViewSnapshotKey(makeKeyParams({ collectionId: "anime-all" })),
      buildViewSnapshotKey(makeKeyParams({ aspectRatio: "21:9" })),
      buildViewSnapshotKey(makeKeyParams({ aspectRatio: "9:19.5" })),
      buildViewSnapshotKey(makeKeyParams({ minResolution: "2k" })),
      buildViewSnapshotKey(makeKeyParams({ toneOverride: "any" })), // distinct from null ("default")
      buildViewSnapshotKey(makeKeyParams({ toneOverride: "dark" })),
      buildViewSnapshotKey(makeKeyParams({ toneOverride: "oled" })),
      buildViewSnapshotKey(makeKeyParams({ colorOverride: "#000000" })),
      buildViewSnapshotKey(makeKeyParams({ sourceFilter: "nasa" })),
      buildViewSnapshotKey(makeKeyParams({ allowSketchy: true })),
      buildViewSnapshotKey(makeKeyParams({ strictVerify: false })),
    ];

    const uniqueKeys = new Set([base, ...variants]);
    expect(uniqueKeys.size).toBe(variants.length + 1);
  });
});

// ---------------------------------------------------------------------------
// 2. Session LRU Cache & Defensive Cloning
// ---------------------------------------------------------------------------

describe("viewSnapshotCache — In-Memory Session LRU Cache", () => {
  beforeEach(() => {
    clearViewSnapshots();
    clearLastCollectionMemory();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stores and restores all snapshot fields faithfully and clones mutable arrays", () => {
    const key = buildViewSnapshotKey(makeKeyParams({ collectionId: "for-you-mix" }));
    const snap = makeSnapshot({
      cards: [
        makeCard("wh-1", { reportDhash: "0123456789abcdef" }),
        makeCard("wh-2", { status: "pending", curatedByMetadata: true }),
      ],
      revealedOrder: [
        ["wh-1", 1],
        ["wh-2", 2],
      ],
      revealedSeqCounter: 2,
      poolBuffer: [makeCandidate({ uid: "wh-surplus-1" }), makeCandidate({ uid: "wh-surplus-2" })],
      mixNetworkPageOffset: 2,
      localShufflesSinceFetch: 1,
      page: 3,
      hasMore: true,
      resolvedProfile: "anime",
      scrollTop: 912,
      savedAt: 1_750_000_123_456,
    });

    setViewSnapshot(key, snap);
    const restored = getViewSnapshot(key);
    expect(restored).not.toBeNull();
    expect(restored).toEqual(snap);

    // Mutating returned arrays (e.g. poolBuffer.splice during Load More) must NOT corrupt cached snapshot
    restored!.poolBuffer.splice(0, 2);
    restored!.cards.pop();
    restored!.revealedOrder.push(["wh-injected", 99]);

    const restoredAgain = getViewSnapshot(key);
    expect(restoredAgain!.poolBuffer).toHaveLength(2);
    expect(restoredAgain!.cards).toHaveLength(2);
    expect(restoredAgain!.revealedOrder).toHaveLength(2);
  });

  it("clamps negative or NaN scrollTop to 0 and returns null for missing keys", () => {
    expect(getViewSnapshot("")).toBeNull();
    expect(getViewSnapshot("missing-key")).toBeNull();

    const key = buildViewSnapshotKey(makeKeyParams());
    setViewSnapshot(key, makeSnapshot({ scrollTop: -50 }));
    expect(getViewSnapshot(key)?.scrollTop).toBe(0);

    setViewSnapshot(key, makeSnapshot({ scrollTop: Number.NaN }));
    expect(getViewSnapshot(key)?.scrollTop).toBe(0);
  });

  it("enforces max 16 LRU entries and refreshes recency on getViewSnapshot", () => {
    expect(VIEW_SNAPSHOT_MAX_ENTRIES).toBe(16);

    const keys: string[] = [];
    for (let i = 0; i < VIEW_SNAPSHOT_MAX_ENTRIES; i++) {
      const k = buildViewSnapshotKey(makeKeyParams({ collectionId: `col-${i}` }));
      keys.push(k);
      setViewSnapshot(k, makeSnapshot({ scrollTop: i * 100 }));
    }
    expect(getViewSnapshotCount()).toBe(16);

    // Touch col-0 so it becomes most-recently-used; col-1 is now oldest
    expect(getViewSnapshot(keys[0])?.scrollTop).toBe(0);

    // Insert 17th entry -> should evict col-1 (not col-0!)
    const key17 = buildViewSnapshotKey(makeKeyParams({ collectionId: "col-16" }));
    setViewSnapshot(key17, makeSnapshot({ scrollTop: 1600 }));

    expect(getViewSnapshotCount()).toBe(16);
    expect(getViewSnapshot(keys[1])).toBeNull();
    expect(getViewSnapshot(keys[0])?.scrollTop).toBe(0);
    expect(getViewSnapshot(key17)?.scrollTop).toBe(1600);

    // Updating an existing key refreshes recency without increasing size
    setViewSnapshot(keys[2], makeSnapshot({ scrollTop: 2222 }));
    const key18 = buildViewSnapshotKey(makeKeyParams({ collectionId: "col-17" }));
    setViewSnapshot(key18, makeSnapshot({ scrollTop: 1700 }));

    expect(getViewSnapshotCount()).toBe(16);
    expect(getViewSnapshot(keys[2])?.scrollTop).toBe(2222);
    expect(getViewSnapshot(keys[3])).toBeNull();
  });

  it("stays strictly in-memory without touching localStorage or sessionStorage", () => {
    const setItemSpy = vi.fn();
    vi.stubGlobal("window", {
      localStorage: { setItem: setItemSpy, getItem: vi.fn(), removeItem: vi.fn() },
      sessionStorage: { setItem: setItemSpy, getItem: vi.fn(), removeItem: vi.fn() },
    });

    const key = buildViewSnapshotKey(makeKeyParams({ collectionId: "photo-all" }));
    setViewSnapshot(key, makeSnapshot());
    setLastCollectionForTab("photo", "photo-nordic-mist");

    expect(getViewSnapshot(key)).not.toBeNull();
    expect(getLastCollectionForTab("photo")).toBe("photo-nordic-mist");
    expect(setItemSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. Blocklist Pruning (UID + Perceptual dHash)
// ---------------------------------------------------------------------------

describe("viewSnapshotCache — pruneSnapshotWithBlocklist", () => {
  it("filters blocked UIDs and perceptual dHashes from cards, revealedOrder, and poolBuffer", () => {
    const blockedDhash = "0000000000000000";
    const nearDupDhash = "000000000000000f"; // Hamming distance = 4 (<= 8 -> blocked!)
    const distinctDhash = "ffffffffffffffff"; // Hamming distance = 64 (> 8 -> kept!)

    const snap = makeSnapshot({
      cards: [
        makeCard("wh-keep-1", { reportDhash: distinctDhash }),
        makeCard("wh-blocked-uid", { reportDhash: "fedcba9876543210" }),
        makeCard("wh-blocked-report-dhash", { reportDhash: nearDupDhash }),
        makeCard("wh-blocked-thumb-dhash", {
          status: "pending",
          curatedByMetadata: true,
          thumbDhash: blockedDhash,
        }),
        makeCard("wh-blocked-thumb-fallback", {
          reportDhash: distinctDhash,
          thumbDhash: nearDupDhash,
        }),
      ],
      revealedOrder: [
        ["wh-keep-1", 1],
        ["wh-blocked-uid", 2],
        ["wh-blocked-report-dhash", 3],
        ["wh-blocked-thumb-dhash", 4],
        ["wh-blocked-thumb-fallback", 5],
      ],
      revealedSeqCounter: 5,
      poolBuffer: [
        makeCandidate({ uid: "wh-buf-keep", thumbDhash: distinctDhash }),
        makeCandidate({ uid: "wh-blocked-uid" }),
        makeCandidate({ uid: "wh-buf-dhash-dup", thumbDhash: nearDupDhash }),
      ],
    });

    const blocklist: BlocklistState = {
      uids: ["wh-blocked-uid"],
      dhashes: [blockedDhash],
      entries: [
        { uid: "wh-blocked-uid", blockedAt: 1000 },
        { uid: "wh-other-tab", dhash: blockedDhash, blockedAt: 2000 },
      ],
    };

    const pruned = pruneSnapshotWithBlocklist(snap, blocklist);

    expect(pruned.cards.map((c) => c.candidate.uid)).toEqual(["wh-keep-1"]);
    expect(pruned.revealedOrder).toEqual([["wh-keep-1", 1]]);
    expect(pruned.revealedSeqCounter).toBe(5);
    expect(pruned.poolBuffer.map((c) => c.uid)).toEqual(["wh-buf-keep"]);

    // Original input snapshot remains unmutated
    expect(snap.cards).toHaveLength(5);
    expect(snap.poolBuffer).toHaveLength(3);
  });

  it("returns a clean clone with all cards intact when blocklist is empty", () => {
    const snap = makeSnapshot({
      cards: [makeCard("wh-a"), makeCard("wh-b")],
      revealedOrder: [
        ["wh-a", 1],
        ["wh-b", 2],
      ],
    });
    const emptyBlocklist: BlocklistState = { uids: [], dhashes: [], entries: [] };

    const pruned = pruneSnapshotWithBlocklist(snap, emptyBlocklist);
    expect(pruned.cards.map((c) => c.candidate.uid)).toEqual(["wh-a", "wh-b"]);
    expect(pruned.cards).not.toBe(snap.cards);
  });
});

// ---------------------------------------------------------------------------
// 4. Snapshot Deletion on Explicit Shuffle
// ---------------------------------------------------------------------------

describe("viewSnapshotCache — deleteViewSnapshot (Shuffle Fresh-Deal Lifecycle)", () => {
  beforeEach(() => {
    clearViewSnapshots();
  });

  it("deletes only the shuffled view's snapshot key and persists the fresh deal cleanly", () => {
    const photoKey = buildViewSnapshotKey(makeKeyParams({ collectionId: "photo-all" }));
    const animeKey = buildViewSnapshotKey(makeKeyParams({ collectionId: "anime-all" }));

    const initialPhoto = makeSnapshot({
      cards: [makeCard("wh-photo-1"), makeCard("wh-photo-2")],
      scrollTop: 780,
      page: 1,
      localShufflesSinceFetch: 0,
    });
    const animeSnap = makeSnapshot({
      cards: [makeCard("kn-anime-1")],
      scrollTop: 310,
      resolvedProfile: "anime",
    });

    setViewSnapshot(photoKey, initialPhoto);
    setViewSnapshot(animeKey, animeSnap);

    // Shuffle deletes ONLY the active photo snapshot
    expect(deleteViewSnapshot(photoKey)).toBe(true);
    expect(deleteViewSnapshot(photoKey)).toBe(false);
    expect(getViewSnapshot(photoKey)).toBeNull();

    // Unrelated tab snapshot remains untouched
    expect(getViewSnapshot(animeKey)?.cards.map((c) => c.candidate.uid)).toEqual([
      "kn-anime-1",
    ]);

    // Once Shuffle deals a fresh batch, saving it preserves the new gallery on subsequent tab switches
    const shuffledPhoto = makeSnapshot({
      cards: [makeCard("wh-photo-2"), makeCard("wh-photo-1")],
      revealedOrder: [
        ["wh-photo-2", 1],
        ["wh-photo-1", 2],
      ],
      revealedSeqCounter: 2,
      scrollTop: 0,
      page: 1,
      localShufflesSinceFetch: 1,
    });
    setViewSnapshot(photoKey, shuffledPhoto);

    const restoredAfterTabSwitch = getViewSnapshot(photoKey);
    expect(restoredAfterTabSwitch?.cards.map((c) => c.candidate.uid)).toEqual([
      "wh-photo-2",
      "wh-photo-1",
    ]);
    expect(restoredAfterTabSwitch?.scrollTop).toBe(0);
    expect(restoredAfterTabSwitch?.localShufflesSinceFetch).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 5. Per-Tab Last-Subcategory Memory
// ---------------------------------------------------------------------------

describe("viewSnapshotCache — Per-Tab Last-Subcategory Memory", () => {
  beforeEach(() => {
    clearLastCollectionMemory();
  });

  it("remembers each tab's last-selected subcategory independently and supports toggle-to-default & clear", () => {
    expect(getLastCollectionForTab("photo")).toBeNull();
    expect(getLastCollectionForTab("anime")).toBeNull();

    setLastCollectionForTab("photo", "photo-nordic-mist");
    setLastCollectionForTab("anime", "anime-rainy-windows");
    setLastCollectionForTab("for-you", "for-you-mix");

    expect(getLastCollectionForTab("photo")).toBe("photo-nordic-mist");
    expect(getLastCollectionForTab("anime")).toBe("anime-rainy-windows");
    expect(getLastCollectionForTab("for-you")).toBe("for-you-mix");
    expect(getLastCollectionForTab("art")).toBeNull();

    // Toggling active tab back to its default updates that tab only
    setLastCollectionForTab("photo", "  photo-all  ");
    expect(getLastCollectionForTab("photo")).toBe("photo-all");
    expect(getLastCollectionForTab("anime")).toBe("anime-rainy-windows");

    // Empty collectionId removes the tab's remembered entry
    setLastCollectionForTab("anime", "   ");
    expect(getLastCollectionForTab("anime")).toBeNull();

    // Full clear wipes remaining tabs
    clearLastCollectionMemory();
    expect(getLastCollectionForTab("photo")).toBeNull();
    expect(getLastCollectionForTab("for-you")).toBeNull();
  });
});
