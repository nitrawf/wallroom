import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DiscoverResponse,
  DiscoveryCandidate,
  MediaProfile,
  PinnedRecord,
  ProviderId,
  QualityReport,
  ToneFilter,
} from "@/lib/types";
import type { LearningSummary, ProfileThresholdSummary } from "@/lib/learning/engine";
import {
  CURATED_COLLECTIONS,
  CURATED_COLOR_SWATCHES,
  INTEREST_TABS,
  buildForYouMixPlan,
  buildMoreLikeThisRecipe,
  getCollectionById,
  getCollectionsForTab,
  getDailySeed,
  getDefaultCollectionForTab,
  getInterestTabLabel,
  getQuickMoodCollections,
  seededShuffle,
  type InterestTabId,
} from "@/lib/discovery/collections";
import {
  FEED_CACHE_MAX_ENTRIES,
  FEED_CACHE_TTL_MS,
  LS_MOOD_PAGES_KEY,
  LS_SEEN_KEY,
  MOOD_PAGE_TTL_MS,
  RECENTLY_SEEN_MAX_UIDS,
  RECENT_SEARCHES_MAX,
  SEEN_TTL_MS,
  advanceMoodStartPage,
  buildCanonicalDiscoverUrl,
  clearClientDiscoverCache,
  clearMoodStartPages,
  clearRecentSearches,
  clearRecentlySeenUids,
  getCachedDiscoverResponse,
  getMoodStartPage,
  getRecentlySeenUids,
  loadRecentSearches,
  markUidsSeen,
  pushRecentSearch,
  setCachedDiscoverResponse,
  setMoodStartPage,
} from "@/lib/discovery/clientCache";
import {
  clearAuditCache,
  clearDisplayPrefs,
  loadCachedAuditReport,
  loadDisplayPrefs,
  resetMemoryStorage,
  saveCachedAuditReport,
  saveDisplayPrefs,
} from "@/lib/storage";

// ---------------------------------------------------------------------------
// Fixtures & Helpers
// ---------------------------------------------------------------------------

function makeProfileSummary(
  profile: MediaProfile,
  overrides: Partial<ProfileThresholdSummary> = {},
): ProfileThresholdSummary {
  const defaults = {
    sharpnessMin: 0.42,
    blockinessMax: 1.28,
    aiSlopMax: 42,
    kbPerMpMin: 40,
  };
  return {
    profile,
    thresholds: { ...defaults },
    defaults: { ...defaults },
    learnedThresholds: { ...defaults },
    defaultThresholds: { ...defaults },
    gateEffectiveN: {
      sharpnessMin: 0,
      blockinessMax: 0,
      aiSlopMax: 0,
      kbPerMpMin: 0,
    },
    techEffectiveN: overrides.techEffectiveN ?? 0,
    tasteEffectiveN: overrides.tasteEffectiveN ?? 0,
    techN: overrides.techN ?? 0,
    tasteN: overrides.tasteN ?? 0,
    topTasteTendencies: overrides.topTasteTendencies ?? [],
    eventCount: overrides.eventCount ?? 0,
  };
}

function makeLearningSummary(overrides: Partial<LearningSummary> = {}): LearningSummary {
  return {
    paused: false,
    totalFeedback: overrides.totalFeedback ?? 0,
    totalPairwise: overrides.totalPairwise ?? 0,
    explicitCount: overrides.explicitCount ?? 0,
    implicitCount: overrides.implicitCount ?? 0,
    pairwiseCount: overrides.pairwiseCount ?? 0,
    profiles: overrides.profiles ?? {
      photo: makeProfileSummary("photo"),
      anime: makeProfileSummary("anime"),
      art: makeProfileSummary("art"),
      digital: makeProfileSummary("digital"),
    },
    topTasteLikes: overrides.topTasteLikes ?? [],
    topTasteDislikes: overrides.topTasteDislikes ?? [],
    entities: overrides.entities ?? [],
    flaggedEntities: overrides.flaggedEntities ?? [],
    allEntities: overrides.allEntities ?? overrides.entities ?? [],
    lastUpdatedAt: overrides.lastUpdatedAt ?? Date.now(),
  };
}

function makePin(overrides: Partial<PinnedRecord> = {}): PinnedRecord {
  const uid = overrides.uid ?? "wh-abc123";
  return {
    uid,
    name: overrides.name ?? "Nordic Fog Ridge",
    dhash: overrides.dhash ?? "0123456789abcdef",
    themeId: overrides.themeId ?? "photo-nordic-mist",
    provider: overrides.provider ?? "wallhaven",
    mediaProfile: overrides.mediaProfile,
    savedAt: overrides.savedAt ?? Date.now(),
  };
}

function makeCandidate(overrides: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate {
  const uid = overrides.uid ?? "wh-9xyz88";
  return {
    uid,
    title: overrides.title ?? "Misty Alpine Ridge",
    filename: overrides.filename ?? `${uid}.jpg`,
    url: overrides.url ?? `https://w.wallhaven.cc/full/9x/${uid}.jpg`,
    thumbUrl: overrides.thumbUrl ?? `https://th.wallhaven.cc/lg/9x/${uid}.jpg`,
    provider: overrides.provider ?? "wallhaven",
    resolutionHint: overrides.resolutionHint ?? "3840x2160",
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 3_200_000,
    preScore: overrides.preScore ?? 88,
    colors: overrides.colors,
    provenance: overrides.provenance,
  };
}

function makeReport(overrides: Partial<QualityReport> = {}): QualityReport {
  return {
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 3_200_000,
    dhash: overrides.dhash ?? "fedcba9876543210",
    totalScore: overrides.totalScore ?? 86,
    qualityScore: overrides.qualityScore ?? 88,
    conformityScore: overrides.conformityScore ?? 82,
    gradedConformity: overrides.gradedConformity ?? 86,
    barLegibility: overrides.barLegibility ?? 84,
    widgetQuietScore: overrides.widgetQuietScore ?? 80,
    sharpness: overrides.sharpness ?? 0.85,
    activeTileRatio: overrides.activeTileRatio ?? 0.58,
    uniqueColorBins: overrides.uniqueColorBins ?? 120,
    meanLuma: overrides.meanLuma ?? 0.34,
    darkRatio: overrides.darkRatio ?? 0.6,
    pureBlackPct: overrides.pureBlackPct ?? 5,
    meanChroma: overrides.meanChroma ?? 0.05,
    oledBandingPct: overrides.oledBandingPct ?? 0.8,
    lightGlarePct: overrides.lightGlarePct ?? 1.2,
    mediaProfile: overrides.mediaProfile ?? "photo",
    verdict: overrides.verdict ?? "verified",
    rejected: overrides.rejected ?? false,
    rejectReason: overrides.rejectReason ?? "",
    badges: overrides.badges ?? [],
    hygieneNotes: overrides.hygieneNotes ?? [],
    dominantHex: overrides.dominantHex ?? ["#1b3b6f", "#0c1420"],
  };
}

function makeDiscoverResponse(tag: string): DiscoverResponse {
  return {
    candidates: [makeCandidate({ uid: `wh-${tag}`, title: `Item ${tag}` })],
    enabledProviders: ["wallhaven", "wikimedia"],
    resolvedMediaProfile: "photo",
    keyedProvidersAvailable: {
      wallhavenKey: false,
      pexels: false,
      unsplash: false,
    },
    warnings: [],
    page: 1,
    hasMore: true,
  };
}

function createFakeStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Curated Taxonomy & 43+ Mood Recipes
// ---------------------------------------------------------------------------

describe("collections.ts — Curated Discovery Taxonomy & Recipes", () => {
  const VALID_PROFILES = new Set<MediaProfile>(["photo", "anime", "art", "digital"]);
  const VALID_TONES = new Set<ToneFilter>(["any", "dark", "oled", "light"]);
  const CURATED_ALLOWED_PROVIDERS = new Set<ProviderId>([
    "wallhaven",
    "wikimedia",
    "nasa",
    "esa",
    "blenderartists",
    "cleveland",
    "konachan",
    "pexels",
    "pixabay",
    "flickr",
  ]);

  it("defines all 6 interest tabs in exact order without an Auto browse tab", () => {
    expect(INTEREST_TABS.map((t) => t.id)).toEqual([
      "for-you",
      "photo",
      "anime",
      "art",
      "digital",
      "oled",
    ]);
    expect(INTEREST_TABS.map((t) => t.label)).toEqual([
      "For You",
      "Photography",
      "Anime",
      "Fine Art",
      "Digital & 3D",
      "OLED Black",
    ]);
    expect(INTEREST_TABS.find((t) => t.id === "oled")?.defaultTone).toBe("oled");
    expect(CURATED_COLOR_SWATCHES.length).toBe(8);
  });

  it("returns readable labels for every interest tab via getInterestTabLabel", () => {
    expect(getInterestTabLabel("for-you")).toBe("For You");
    expect(getInterestTabLabel("photo")).toBe("Photography");
    expect(getInterestTabLabel("anime")).toBe("Anime");
    expect(getInterestTabLabel("art")).toBe("Fine Art");
    expect(getInterestTabLabel("digital")).toBe("Digital & 3D");
    expect(getInterestTabLabel("oled")).toBe("OLED Black");
  });

  it("contains all curated collections per tab with valid profiles, unique IDs, multi-provider diversity, and ZERO Unsplash burn", () => {
    const expectedCounts: Record<InterestTabId, number> = {
      "for-you": 8, // Your Mix + 7 flagships
      photo: 9, // All + 8 moods
      anime: 9, // All + 8 moods
      art: 8, // All + 7 moods
      digital: 8, // All + 7 moods
      oled: 8, // All + 7 moods
    };

    for (const [tab, count] of Object.entries(expectedCounts) as Array<[InterestTabId, number]>) {
      const list = getCollectionsForTab(tab);
      expect(list.length).toBe(count);
      expect(list.every((c) => c.tab === tab)).toBe(true);
    }

    const concreteRecipes = CURATED_COLLECTIONS.filter((c) => !c.isYourMix && !c.isCategoryAll);
    expect(concreteRecipes.length).toBeGreaterThanOrEqual(43);
    expect(concreteRecipes.length).toBe(44);

    const categoryAllCollections = CURATED_COLLECTIONS.filter((c) => c.isCategoryAll);
    expect(categoryAllCollections.map((c) => c.id)).toEqual([
      "photo-all",
      "anime-all",
      "art-all",
      "digital-all",
      "oled-all",
    ]);

    const ids = new Set<string>();
    for (const col of CURATED_COLLECTIONS) {
      expect(ids.has(col.id)).toBe(false);
      ids.add(col.id);
      expect(getCollectionById(col.id)).toEqual(col);
      expect(col.label.trim().length).toBeGreaterThan(0);
      expect(col.subtitle.trim().length).toBeGreaterThan(0);

      expect(VALID_PROFILES.has(col.recipe.profile)).toBe(true);
      expect(VALID_TONES.has(col.recipe.tone)).toBe(true);
      if (col.isCategoryAll) {
        expect(col.recipe.query).toBe("");
        expect(col.label).toBe("All");
      } else {
        expect(col.recipe.query.trim().length).toBeGreaterThan(0);
      }
      expect(col.recipe.sources.length).toBeGreaterThan(0);

      // Hard curated policy: NEVER burn Unsplash's 50 req/hr demo quota on curated browse tabs;
      // allow zero-key providers + optional curated-safe providers (Pexels, Pixabay, Flickr).
      for (const src of col.recipe.sources) {
        expect(src).not.toBe("unsplash");
        expect(CURATED_ALLOWED_PROVIDERS.has(src)).toBe(true);
      }

      if (col.recipe.colorHex) {
        expect(col.recipe.colorHex).toMatch(/^#[0-9a-f]{6}$/);
      }
    }

    // Multi-provider diversity guarantees across every curated tab
    expect(getCollectionById("photo-all")?.recipe.sources).toEqual(
      expect.arrayContaining(["wallhaven", "wikimedia", "pexels", "pixabay", "flickr", "esa"]),
    );
    for (const id of [
      "photo-nordic-mist",
      "photo-brutalist-concrete",
      "photo-midnight-tokyo",
      "photo-desert-sculptures",
      "photo-deep-forest",
      "photo-aerial-ocean",
      "photo-silver-monochrome",
      "for-you-mix",
      "for-you-quiet-fog",
      "for-you-after-rain",
      "for-you-warm-paper",
    ]) {
      expect(getCollectionById(id)?.recipe.sources).toEqual(
        expect.arrayContaining(["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"]),
      );
    }
    expect(getCollectionById("for-you-obsidian-form")?.recipe.sources).toEqual(
      expect.arrayContaining(["wallhaven", "blenderartists", "pexels"]),
    );
    for (const col of getCollectionsForTab("digital")) {
      expect(col.recipe.sources).toEqual(
        expect.arrayContaining(["wallhaven", "blenderartists", "pexels", "pixabay"]),
      );
    }
    expect(getCollectionById("oled-all")?.recipe.sources).toEqual(
      expect.arrayContaining(["wallhaven", "blenderartists", "pexels", "esa"]),
    );
    for (const id of ["oled-pure-minimal", "oled-obsidian-3d"]) {
      expect(getCollectionById(id)?.recipe.sources).toEqual(
        expect.arrayContaining(["wallhaven", "blenderartists", "pexels"]),
      );
    }
    for (const id of ["oled-noir-architecture", "oled-dark-botanicals", "oled-night-peaks"]) {
      expect(getCollectionById(id)?.recipe.sources).toEqual(
        expect.arrayContaining(["wallhaven", "pexels", "wikimedia"]),
      );
    }
    expect(getCollectionById("oled-anime-shadows")?.recipe.sources).toEqual(
      expect.arrayContaining(["wallhaven", "konachan"]),
    );

    // All OLED Black tab collections enforce pure #000000 OLED tone
    for (const col of getCollectionsForTab("oled")) {
      expect(col.recipe.tone).toBe("oled");
      expect(col.recipe.colorHex).toBe("#000000");
    }

    // Default collections & quick moods
    expect(getDefaultCollectionForTab("for-you").isYourMix).toBe(true);
    expect(getDefaultCollectionForTab("for-you").id).toBe("for-you-mix");
    for (const tab of ["photo", "anime", "art", "digital", "oled"] as const) {
      const def = getDefaultCollectionForTab(tab);
      expect(def.isCategoryAll).toBe(true);
      expect(def.id).toBe(`${tab}-all`);
    }
    expect(getQuickMoodCollections().length).toBe(6);
  });

  it("generates deterministic daily seeds and pure seeded Fisher-Yates shuffles", () => {
    const day1Morning = getDailySeed(new Date("2026-06-15T01:15:00Z"));
    const day1Night = getDailySeed(new Date("2026-06-15T23:55:00Z"));
    const day2 = getDailySeed(new Date("2026-06-16T00:05:00Z"));

    expect(day1Morning).toBe(day1Night);
    expect(day1Morning).not.toBe(day2);
    expect(day1Morning).toBeGreaterThan(0);

    const original = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const shuffledA = seededShuffle(original, day1Morning);
    const shuffledB = seededShuffle(original, day1Morning);
    const shuffledC = seededShuffle(original, day2);

    // Original never mutated
    expect(original).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(shuffledA).toEqual(shuffledB);
    expect(shuffledA).not.toEqual(shuffledC);
    expect([...shuffledA].sort((a, b) => a - b)).toEqual(original);
  });
});

// ---------------------------------------------------------------------------
// 2. "For You" 3-Stage Local Mix Planner
// ---------------------------------------------------------------------------

describe("collections.ts — buildForYouMixPlan", () => {
  it("cold-start returns 2 complementary flagship collections rotating deterministically across days", () => {
    const seed1 = getDailySeed(new Date("2026-06-01T12:00:00Z"));
    const seed2 = getDailySeed(new Date("2026-06-02T12:00:00Z"));
    const seed3 = getDailySeed(new Date("2026-06-03T12:00:00Z"));

    const plan1 = buildForYouMixPlan({ summary: null, pins: [], daySeed: seed1 });
    const plan1Repeat = buildForYouMixPlan({ summary: null, pins: [], daySeed: seed1 });
    const plan2 = buildForYouMixPlan({
      summary: makeLearningSummary({ totalFeedback: 2 }),
      pins: [],
      daySeed: seed2,
    });
    const plan3 = buildForYouMixPlan({ summary: null, pins: [], daySeed: seed3 });

    expect(plan1).toEqual(plan1Repeat);
    expect(plan1).toHaveLength(2);
    expect(plan2).toHaveLength(2);
    expect(plan1[0].collection.isYourMix).toBeFalsy();
    expect(plan1[1].collection.isYourMix).toBeFalsy();
    expect(plan1.every((s) => !s.collection.isCategoryAll)).toBe(true);
    expect(plan2.every((s) => !s.collection.isCategoryAll)).toBe(true);
    expect(plan3.every((s) => !s.collection.isCategoryAll)).toBe(true);
    expect(plan1[0].collection.id).not.toBe(plan1[1].collection.id);
    expect(plan1[0].weight + plan1[1].weight).toBeCloseTo(1.0, 5);

    // Group A (photo/art) + Group B (anime/digital/oled-cosmos) are complementary
    expect(["photo", "art"]).toContain(plan1[0].collection.recipe.profile);
    expect(
      plan1[1].collection.recipe.tone === "oled" ||
        ["anime", "digital"].includes(plan1[1].collection.recipe.profile),
    ).toBe(true);

    // Rotation across days produces different flagship combinations
    const pairs = new Set([
      `${plan1[0].collection.id}|${plan1[1].collection.id}`,
      `${plan2[0].collection.id}|${plan2[1].collection.id}`,
      `${plan3[0].collection.id}|${plan3[1].collection.id}`,
    ]);
    expect(pairs.size).toBeGreaterThanOrEqual(2);
  });

  it("warm-state scores all recipes with 70/30 exploit/explore split and adapts to profile + taste + tags", () => {
    const animeSummary = makeLearningSummary({
      totalFeedback: 8,
      profiles: {
        photo: makeProfileSummary("photo", { eventCount: 0, tasteEffectiveN: 0 }),
        anime: makeProfileSummary("anime", { eventCount: 7, tasteEffectiveN: 5 }),
        art: makeProfileSummary("art", { eventCount: 0, tasteEffectiveN: 0 }),
        digital: makeProfileSummary("digital", { eventCount: 1, tasteEffectiveN: 0 }),
      },
      topTasteLikes: [
        {
          key: "darkRatio",
          name: "Shadow Depth",
          label: "Moody / dark shadows",
          weight: 1.4,
          direction: "positive",
        },
      ],
      allEntities: [
        {
          entityKey: "tag:rain",
          kind: "tag",
          displayName: "rain",
          meanRisk: 0.05,
          lb90: 0.01,
          shouldCaution: false,
          shouldAutoFilter: false,
          aiSlopWeight: 0,
          cleanWeight: 5.0,
          eventCount: 5,
          userPinnedTrust: "trusted",
        },
      ],
    });

    const plan = buildForYouMixPlan({
      summary: animeSummary,
      pins: [],
      daySeed: 12345,
      shuffleOffset: 0,
    });

    expect(plan).toHaveLength(3);
    expect(plan.every((s) => !s.collection.isYourMix && !s.collection.isCategoryAll)).toBe(true);
    expect(plan.map((s) => s.weight)).toEqual([0.45, 0.35, 0.2]);
    // Slot 1 exploits anime + dark + rain tag
    expect(plan[0].collection.recipe.profile).toBe("anime");
    expect(plan[0].collection.id).toBe("anime-rainy-windows");
    expect([1, 2]).toContain(plan[0].page);

    // Slot 3 explores an under-explored profile (NOT anime!)
    expect(plan[2].collection.recipe.profile).not.toBe("anime");

    // All 3 slots have distinct recipes
    const queries = new Set(
      plan.map((s) => `${s.collection.recipe.profile}:${s.collection.recipe.query}`),
    );
    expect(queries.size).toBe(3);

    // OLED preference boosts OLED collections to top
    const oledSummary = makeLearningSummary({
      totalFeedback: 6,
      profiles: {
        photo: makeProfileSummary("photo", { eventCount: 2, tasteEffectiveN: 1 }),
        anime: makeProfileSummary("anime", { eventCount: 0, tasteEffectiveN: 0 }),
        art: makeProfileSummary("art", { eventCount: 0, tasteEffectiveN: 0 }),
        digital: makeProfileSummary("digital", { eventCount: 4, tasteEffectiveN: 3 }),
      },
      topTasteLikes: [
        {
          key: "pureBlackPct",
          name: "OLED True Black",
          label: "OLED pure black expanses",
          weight: 1.8,
          direction: "positive",
        },
      ],
    });
    const oledPlan = buildForYouMixPlan({ summary: oledSummary, pins: [], daySeed: 100 });
    expect(oledPlan[0].collection.recipe.tone).toBe("oled");
    expect(oledPlan.every((s) => !s.collection.isYourMix && !s.collection.isCategoryAll)).toBe(true);

    // Exhaustively verify no shuffle offset or profile preference ever picks an isCategoryAll slot
    for (let offset = 0; offset < 12; offset++) {
      const p = buildForYouMixPlan({
        summary: oledSummary,
        pins: [],
        daySeed: 100 + offset,
        shuffleOffset: offset,
      });
      expect(p.every((s) => !s.collection.isYourMix && !s.collection.isCategoryAll)).toBe(true);
    }
  });

  it("triggers warm state from pins alone (>= 2) and pivots Slot 2 to likeWallhavenId on 1-in-3 days", () => {
    const pins = [
      makePin({ uid: "wh-p9k8m2", name: "Obsidian Glass", mediaProfile: "digital", savedAt: 2000 }),
      makePin({ uid: "wh-z4x5c6", name: "Minimal Vector", mediaProfile: "digital", savedAt: 1000 }),
    ];

    // (daySeed + shuffleOffset) % 3 === 0 triggers Wallhaven similarity pivot
    const pivotPlan = buildForYouMixPlan({
      summary: null,
      pins,
      daySeed: 300,
      shuffleOffset: 0,
    });
    expect(pivotPlan).toHaveLength(3);
    expect(pivotPlan[1].likeWallhavenId).toMatch(/^(?:p9k8m2|z4x5c6)$/);

    // Non-multiple of 3 uses normal secondary curated collection
    const regularPlan = buildForYouMixPlan({
      summary: null,
      pins,
      daySeed: 301,
      shuffleOffset: 0,
    });
    expect(regularPlan).toHaveLength(3);
    expect(regularPlan[1].likeWallhavenId).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 3. Multi-Provider "More Like This" Builder
// ---------------------------------------------------------------------------

describe("collections.ts — buildMoreLikeThisRecipe (all 11 providers)", () => {
  it("handles Wallhaven via native likeWallhavenId", () => {
    const recipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "wh-7p3v9q",
        provider: "wallhaven",
        title: "Obsidian Monolith",
        provenance: { detectedProfile: "digital" },
      }),
      report: makeReport({ mediaProfile: "digital" }),
    });
    expect(recipe.likeWallhavenId).toBe("7p3v9q");
    expect(recipe.sources).toEqual(["wallhaven"]);
    expect(recipe.profile).toBe("digital");
    expect(recipe.intent).toBe("curated");
    expect(recipe.limit).toBe(36);
  });

  it("handles Konachan using top non-generic Moebooru tags", () => {
    const recipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "kn-345678",
        provider: "konachan",
        title: "Starlit Train Platform",
        provenance: {
          tags: ["highres", "1girl", "wallpaper", "night_sky", "cherry_blossoms", "clouds"],
          detectedProfile: "anime",
        },
      }),
      report: makeReport({ mediaProfile: "anime", darkRatio: 0.68, meanLuma: 0.25 }),
    });
    expect(recipe.profile).toBe("anime");
    expect(recipe.sources).toEqual(["konachan", "wallhaven"]);
    expect(recipe.query).toBe("anime night sky cherry blossoms");
    expect(recipe.tone).toBe("dark");
    expect(recipe.likeWallhavenId).toBeUndefined();
  });

  it("handles Cleveland & Wikimedia Fine Art with canonical art terms and non-OLED tone", () => {
    const cmaRecipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "cma-9012",
        provider: "cleveland",
        title: "The Great Wave off Kanagawa (Woodblock Print)",
        provenance: { providerCategory: "fine-art", detectedProfile: "art" },
      }),
      report: makeReport({ mediaProfile: "art", pureBlackPct: 18, meanLuma: 0.18 }),
    });
    expect(cmaRecipe.profile).toBe("art");
    expect(cmaRecipe.query).toBe("ukiyo-e woodblock");
    expect(cmaRecipe.sources).toEqual(["cleveland", "wikimedia", "wallhaven"]);
    expect(cmaRecipe.tone).toBe("dark"); // Never OLED for fine art

    const wikiArtRecipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "wm-5511",
        provider: "wikimedia",
        title: "Claude Monet Water Lilies Pond",
        provenance: {
          providerCategory: "fine-art",
          detectedProfile: "art",
          wikimediaCategories: ["Impressionist paintings"],
        },
      }),
    });
    expect(wikiArtRecipe.profile).toBe("art");
    expect(wikiArtRecipe.query).toBe("impressionist landscape");
    expect(wikiArtRecipe.sources).toEqual(["cleveland", "wikimedia", "wallhaven"]);
  });

  it("handles NASA & ESA/ESO candidates with celestial terms and OLED/dark tone", () => {
    const recipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "nasa-jwst-carina",
        provider: "nasa",
        title: "James Webb Space Telescope Carina Nebula Cliffs",
      }),
      report: makeReport({ pureBlackPct: 22, darkRatio: 0.78, meanLuma: 0.16 }),
    });
    expect(recipe.profile).toBe("photo");
    expect(recipe.tone).toBe("oled");
    expect(recipe.colorHex).toBe("#000000");
    expect(recipe.sources).toEqual(["nasa", "esa", "wallhaven", "wikimedia"]);
    expect(recipe.query).toContain("nebula");
    expect(recipe.query).toContain("webb");

    const esaWebbRecipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "esa-webb-weic2623a",
        provider: "esa",
        title: "Webb Captures Spiral Galaxy Starbirth",
        provenance: { providerCategory: "space", detectedProfile: "photo" },
      }),
      report: makeReport({ pureBlackPct: 16, darkRatio: 0.82, meanLuma: 0.14 }),
    });
    expect(esaWebbRecipe.profile).toBe("photo");
    expect(esaWebbRecipe.tone).toBe("oled");
    expect(esaWebbRecipe.colorHex).toBe("#000000");
    expect(esaWebbRecipe.sources).toEqual(["nasa", "esa", "wallhaven", "wikimedia"]);
    expect(esaWebbRecipe.query).toContain("galaxy");
    expect(esaWebbRecipe.query).toContain("webb");

    const esoParanalRecipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "esa-eso-eso2616d",
        provider: "esa",
        title: "Milky Way Arch over Paranal Observatory",
        provenance: { providerCategory: "space", detectedProfile: "photo" },
      }),
      report: makeReport({ pureBlackPct: 4, darkRatio: 0.58, meanLuma: 0.28 }),
    });
    expect(esoParanalRecipe.profile).toBe("photo");
    expect(esoParanalRecipe.tone).toBe("dark");
    expect(esoParanalRecipe.sources).toEqual(["nasa", "esa", "wallhaven", "wikimedia"]);
    expect(esoParanalRecipe.query).toContain("galaxy");
    expect(esoParanalRecipe.query).toContain("eso");
  });

  it("handles Photo/Wikimedia/Unsplash/Pexels nouns + snapped colorHex ONLY when meanChroma > 0.08", () => {
    const vividUnsplash = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "un-8899",
        provider: "unsplash",
        title: "Sunset Canyon Desert 3840x2160 Sony Wallpaper",
        provenance: { tags: ["canyon", "amber"], detectedProfile: "photo" },
      }),
      report: makeReport({
        mediaProfile: "photo",
        meanChroma: 0.14,
        meanLuma: 0.48,
        darkRatio: 0.35,
        dominantHex: ["#ff9604"],
      }),
    });
    expect(vividUnsplash.profile).toBe("photo");
    expect(vividUnsplash.query).toBe("canyon amber");
    expect(vividUnsplash.sources).toEqual(["wallhaven", "wikimedia"]);
    expect(vividUnsplash.colorHex).toMatch(/^#[0-9a-f]{6}$/);
    expect(vividUnsplash.colorHex).toBe("#ff9900"); // Snapped to Wallhaven orange swatch

    const mutedPexels = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "px-4422",
        provider: "pexels",
        title: "Foggy Pine Mountains Photograph 4K",
        provenance: { detectedProfile: "photo" },
      }),
      report: makeReport({
        mediaProfile: "photo",
        meanChroma: 0.04,
        meanLuma: 0.3,
        darkRatio: 0.62,
        dominantHex: ["#2b3a4a"],
      }),
    });
    expect(mutedPexels.query).toBe("foggy pine");
    expect(mutedPexels.tone).toBe("dark");
    expect(mutedPexels.colorHex).toBeUndefined(); // meanChroma <= 0.08 -> no color constraint
    expect(mutedPexels.sources).toEqual(["wallhaven", "wikimedia"]);
  });

  it("handles Blender Artists, Pixabay & Flickr candidates with strictly zero-key curated recipes", () => {
    const baRecipe = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "ba-1543210",
        provider: "blenderartists",
        title: "Obsidian Glass Monolith 3D Render",
        provenance: { detectedProfile: "digital" },
      }),
      report: makeReport({ mediaProfile: "digital", meanChroma: 0.04, darkRatio: 0.72, meanLuma: 0.26 }),
    });
    expect(baRecipe.profile).toBe("digital");
    expect(baRecipe.tone).toBe("dark");
    expect(baRecipe.sources).toEqual(["blenderartists", "wallhaven"]);
    expect(baRecipe.query).toBe("obsidian glass");

    const pixabayDigital = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "pxb-987654",
        provider: "pixabay",
        title: "Geometric Prism Abstract",
        provenance: { tags: ["prism", "geometric"], detectedProfile: "digital" },
      }),
      report: makeReport({ mediaProfile: "digital", meanChroma: 0.05, meanLuma: 0.45, darkRatio: 0.4 }),
    });
    expect(pixabayDigital.profile).toBe("digital");
    expect(pixabayDigital.sources).toEqual(["wallhaven", "blenderartists"]);
    expect(pixabayDigital.query).toBe("prism geometric");

    const flickrPhoto = buildMoreLikeThisRecipe({
      candidate: makeCandidate({
        uid: "flk-53123456",
        provider: "flickr",
        title: "Lofoten Basalt Dusk",
        provenance: { tags: ["lofoten", "fjord"], detectedProfile: "photo" },
      }),
      report: makeReport({ mediaProfile: "photo", meanChroma: 0.05, darkRatio: 0.65, meanLuma: 0.25 }),
    });
    expect(flickrPhoto.profile).toBe("photo");
    expect(flickrPhoto.tone).toBe("dark");
    expect(flickrPhoto.sources).toEqual(["wallhaven", "wikimedia"]);
    expect(flickrPhoto.query).toBe("lofoten fjord");
  });
});

// ---------------------------------------------------------------------------
// 4. Client Caching, Canonical URL Builder, Ring Buffer & Recent Searches
// ---------------------------------------------------------------------------

describe("clientCache.ts — Canonical URL, L1a LRU/TTL, Ring Buffer & Recent Searches", () => {
  beforeEach(() => {
    clearClientDiscoverCache();
    clearRecentlySeenUids();
    clearMoodStartPages();
    clearRecentSearches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("buildCanonicalDiscoverUrl produces identical alphabetically sorted URLs and omits defaults & excludeUids", () => {
    const urlA = buildCanonicalDiscoverUrl({
      query: "  misty   mountains ",
      mediaProfile: "photo",
      tone: "dark",
      sources: ["wikimedia", "wallhaven", "wikimedia"],
      aspectRatio: "16:9",
      minResolution: "4k",
      page: 1,
      strictAiFilter: true,
      allowSketchy: false,
      limit: 42,
      intent: "curated",
      excludeUids: ["wh-secret-1", "wh-secret-2"],
    });

    const urlB = buildCanonicalDiscoverUrl({
      intent: "curated",
      limit: 42,
      sources: ["wallhaven", "wikimedia"],
      tone: "dark",
      mediaProfile: "photo",
      query: "misty mountains",
    });

    expect(urlA).toBe(urlB);
    expect(urlA).not.toContain("excludeUids");
    expect(urlA).not.toContain("aspectRatio=");
    expect(urlA).not.toContain("minResolution=");
    expect(urlA).not.toContain("page=1");
    expect(urlA).not.toContain("strictAiFilter");
    expect(urlA).not.toContain("allowSketchy");

    // Verify exact alphabetical key ordering
    const parsed = new URL(`https://wallroom.local${urlA}`);
    const keys = Array.from(parsed.searchParams.keys());
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
    expect(parsed.searchParams.get("sources")).toBe("wallhaven,wikimedia");

    // Non-default params are preserved cleanly
    const customUrl = buildCanonicalDiscoverUrl({
      aspectRatio: "21:9",
      minResolution: "2k",
      page: 3,
      strictAiFilter: false,
      allowSketchy: true,
      colorHex: "#0066CC",
      likeWallhavenId: "ab12cd",
      sources: ["nasa", "esa", "blenderartists", "pixabay", "flickr"],
      intent: "search",
    });
    expect(customUrl).toContain("allowSketchy=true");
    expect(customUrl).toContain("aspectRatio=21%3A9");
    expect(customUrl).toContain("colorHex=0066cc");
    expect(customUrl).toContain("intent=search");
    expect(customUrl).toContain("likeWallhavenId=ab12cd");
    expect(customUrl).toContain("minResolution=2k");
    expect(customUrl).toContain("page=3");
    expect(customUrl).toContain("sources=blenderartists%2Cesa%2Cflickr%2Cnasa%2Cpixabay");
    expect(customUrl).toContain("strictAiFilter=false");
  });

  it("L1a cache enforces 30-entry LRU eviction, 20-minute TTL, and sessionStorage backup", () => {
    const fakeSession = createFakeStorage();
    vi.stubGlobal("window", { sessionStorage: fakeSession, localStorage: createFakeStorage() });
    clearClientDiscoverCache();

    const t0 = 1_700_000_000_000;
    for (let i = 0; i < FEED_CACHE_MAX_ENTRIES; i++) {
      setCachedDiscoverResponse(`/api/discover?q=item${i}`, makeDiscoverResponse(`i${i}`), t0 + i);
    }

    // Touch item0 so it becomes most-recently-used; item1 becomes LRU
    expect(getCachedDiscoverResponse("/api/discover?q=item0", t0 + 50)?.candidates[0].uid).toBe(
      "wh-i0",
    );

    // Inserting 31st entry evicts item1 (LRU), NOT item0
    setCachedDiscoverResponse("/api/discover?q=item30", makeDiscoverResponse("i30"), t0 + 60);
    expect(getCachedDiscoverResponse("/api/discover?q=item1", t0 + 61)).toBeNull();
    expect(getCachedDiscoverResponse("/api/discover?q=item0", t0 + 61)?.candidates[0].uid).toBe(
      "wh-i0",
    );
    expect(getCachedDiscoverResponse("/api/discover?q=item30", t0 + 61)?.candidates[0].uid).toBe(
      "wh-i30",
    );

    // TTL expiry after 20 minutes
    expect(
      getCachedDiscoverResponse("/api/discover?q=item30", t0 + 60 + FEED_CACHE_TTL_MS + 1),
    ).toBeNull();

    // Verify sessionStorage backup was written
    expect(fakeSession.length).toBeGreaterThan(0);

    clearClientDiscoverCache();
    expect(getCachedDiscoverResponse("/api/discover?q=item0", t0 + 62)).toBeNull();
  });

  it("recently-seen ring buffer deduplicates and caps at 500 UIDs", () => {
    expect(RECENTLY_SEEN_MAX_UIDS).toBe(500);
    const batch = Array.from({ length: 520 }, (_, i) => `wh-seen-${i}`);
    markUidsSeen(batch);
    const seen = getRecentlySeenUids();
    expect(seen).toHaveLength(RECENTLY_SEEN_MAX_UIDS);
    expect(seen[0]).toBe("wh-seen-20");
    expect(seen[seen.length - 1]).toBe("wh-seen-519");

    // Re-marking an older UID moves it to most recent without duplicating
    markUidsSeen(["wh-seen-20"]);
    const afterReMark = getRecentlySeenUids();
    expect(afterReMark).toHaveLength(RECENTLY_SEEN_MAX_UIDS);
    expect(afterReMark[afterReMark.length - 1]).toBe("wh-seen-20");
    expect(afterReMark.filter((u) => u === "wh-seen-20")).toHaveLength(1);

    clearRecentlySeenUids();
    expect(getRecentlySeenUids()).toEqual([]);
  });

  it("recently-seen memory prunes entries older than 7 days via nowMs and refreshes timestamps on re-mark", () => {
    const fakeLs = createFakeStorage();
    vi.stubGlobal("window", { localStorage: fakeLs, sessionStorage: createFakeStorage() });
    clearRecentlySeenUids();

    const dayMs = 24 * 60 * 60 * 1000;
    expect(SEEN_TTL_MS).toBe(7 * dayMs);
    const t0 = 1_750_000_000_000;

    markUidsSeen(["wh-old-1", "wh-old-2"], t0);
    markUidsSeen(["wh-mid-1"], t0 + 3 * dayMs);
    // Re-marking wh-old-1 at day 4 refreshes its timestamp and promotes it to tail
    markUidsSeen(["wh-old-1"], t0 + 4 * dayMs);

    // At exact 7-day boundary, all entries are still valid
    expect(getRecentlySeenUids(t0 + SEEN_TTL_MS)).toEqual([
      "wh-old-2",
      "wh-mid-1",
      "wh-old-1",
    ]);

    // 1ms past 7 days since t0 -> wh-old-2 expires; mid & refreshed old-1 survive
    expect(getRecentlySeenUids(t0 + SEEN_TTL_MS + 1)).toEqual(["wh-mid-1", "wh-old-1"]);

    // Verify pruned list was persisted back to localStorage
    const persisted = JSON.parse(fakeLs.getItem(LS_SEEN_KEY) ?? "[]") as Array<{
      uid: string;
      ts: number;
    }>;
    expect(persisted).toEqual([
      { uid: "wh-mid-1", ts: t0 + 3 * dayMs },
      { uid: "wh-old-1", ts: t0 + 4 * dayMs },
    ]);

    // After day 11+, remaining entries expire completely
    expect(getRecentlySeenUids(t0 + 4 * dayMs + SEEN_TTL_MS + 1)).toEqual([]);
  });

  it("persists seen UIDs across sessions in localStorage (wallroom:seen_uids_v2) and migrates legacy sessionStorage", async () => {
    const fakeLs = createFakeStorage();
    const fakeSs = createFakeStorage();
    vi.stubGlobal("window", { localStorage: fakeLs, sessionStorage: fakeSs });
    clearRecentlySeenUids();

    const t0 = 1_760_000_000_000;
    markUidsSeen(["wh-persist-1", "wh-persist-2"], t0);

    // Compact { uid, ts }[] stored in localStorage under LS_SEEN_KEY (not sessionStorage)
    expect(LS_SEEN_KEY).toBe("wallroom:seen_uids_v2");
    expect(fakeSs.getItem("wallroom:recently_seen_uids_v1")).toBeNull();
    expect(JSON.parse(fakeLs.getItem(LS_SEEN_KEY) ?? "null")).toEqual([
      { uid: "wh-persist-1", ts: t0 },
      { uid: "wh-persist-2", ts: t0 },
    ]);

    // Simulate brand-new browser session (fresh module state, same localStorage)
    vi.resetModules();
    const freshSession = await import("@/lib/discovery/clientCache");
    expect(freshSession.getRecentlySeenUids(t0 + 60_000)).toEqual([
      "wh-persist-1",
      "wh-persist-2",
    ]);
    // Expired entries are pruned on reload as well
    expect(freshSession.getRecentlySeenUids(t0 + SEEN_TTL_MS + 1)).toEqual([]);

    // Gracefully migrate legacy v1 sessionStorage key when v2 localStorage key is absent
    const legacyLs = createFakeStorage();
    const legacySs = createFakeStorage();
    legacySs.setItem("wallroom:recently_seen_uids_v1", JSON.stringify(["wh-leg-1", "wh-leg-2"]));
    vi.stubGlobal("window", { localStorage: legacyLs, sessionStorage: legacySs });
    vi.resetModules();
    const migratedSession = await import("@/lib/discovery/clientCache");
    expect(migratedSession.getRecentlySeenUids(t0)).toEqual(["wh-leg-1", "wh-leg-2"]);
    expect(JSON.parse(legacyLs.getItem(LS_SEEN_KEY) ?? "[]")).toEqual([
      { uid: "wh-leg-1", ts: t0 },
      { uid: "wh-leg-2", ts: t0 },
    ]);
    expect(legacySs.getItem("wallroom:recently_seen_uids_v1")).toBeNull();
  });

  it("per-mood page cursor cycles 1..5 -> 1, persists in localStorage, supports custom maxPage, and resets after 7 days", async () => {
    const t0 = 1_770_000_000_000;
    const dayMs = 24 * 60 * 60 * 1000;
    expect(LS_MOOD_PAGES_KEY).toBe("wallroom:mood_pages_v1");
    expect(MOOD_PAGE_TTL_MS).toBe(7 * dayMs);

    // SSR / Node safe in-memory fallback (no window)
    expect(getMoodStartPage("photo-nordic-mist", t0)).toBe(1);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(2);
    expect(getMoodStartPage("photo-nordic-mist", t0)).toBe(2);
    clearMoodStartPages();
    expect(getMoodStartPage("photo-nordic-mist", t0)).toBe(1);

    // Browser localStorage persistence & full 1 -> 2 -> 3 -> 4 -> 5 -> 1 cycle
    const fakeLs = createFakeStorage();
    vi.stubGlobal("window", { localStorage: fakeLs, sessionStorage: createFakeStorage() });
    clearMoodStartPages();

    expect(getMoodStartPage("photo-nordic-mist", t0)).toBe(1);
    expect(getMoodStartPage("   ", t0)).toBe(1);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(2);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(3);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(4);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(5);
    expect(advanceMoodStartPage("photo-nordic-mist", 5, t0)).toBe(1);

    // Custom maxPage (e.g. 3) cycles 1 -> 2 -> 3 -> 1
    expect(advanceMoodStartPage("anime-rainy-windows", 3, t0)).toBe(2);
    expect(advanceMoodStartPage("anime-rainy-windows", 3, t0)).toBe(3);
    expect(advanceMoodStartPage("anime-rainy-windows", 3, t0)).toBe(1);

    // setMoodStartPage clamps out-of-range inputs and isolates moods independently
    setMoodStartPage("photo-nordic-mist", 99, t0);
    expect(getMoodStartPage("photo-nordic-mist", t0)).toBe(5);
    setMoodStartPage("art-ukiyo-e", 0, t0);
    expect(getMoodStartPage("art-ukiyo-e", t0)).toBe(1);
    setMoodStartPage("art-ukiyo-e", 3, t0 + 2 * dayMs);
    expect(getMoodStartPage("art-ukiyo-e", t0 + 2 * dayMs)).toBe(3);

    // Cross-session localStorage reload restores mood cursors
    vi.resetModules();
    const freshSession = await import("@/lib/discovery/clientCache");
    expect(freshSession.getMoodStartPage("photo-nordic-mist", t0 + 1000)).toBe(5);
    expect(freshSession.getMoodStartPage("art-ukiyo-e", t0 + 2 * dayMs + 1000)).toBe(3);

    // 7-day TTL reset expires old mood back to 1 while keeping fresher mood intact
    expect(freshSession.getMoodStartPage("photo-nordic-mist", t0 + MOOD_PAGE_TTL_MS)).toBe(5);
    expect(freshSession.getMoodStartPage("photo-nordic-mist", t0 + MOOD_PAGE_TTL_MS + 1)).toBe(1);
    expect(freshSession.getMoodStartPage("art-ukiyo-e", t0 + MOOD_PAGE_TTL_MS + 1)).toBe(3);
    // Advancing after expiry starts cleanly from 1 -> 2
    expect(
      freshSession.advanceMoodStartPage("photo-nordic-mist", 5, t0 + MOOD_PAGE_TTL_MS + 1),
    ).toBe(2);

    freshSession.clearMoodStartPages();
    expect(fakeLs.getItem(LS_MOOD_PAGES_KEY)).toBeNull();
    expect(freshSession.getMoodStartPage("art-ukiyo-e", t0 + 2 * dayMs)).toBe(1);
  });

  it("recent searches store deduplicates case-insensitively and caps at 8 entries", () => {
    const fakeLs = createFakeStorage();
    vi.stubGlobal("window", { localStorage: fakeLs, sessionStorage: createFakeStorage() });
    clearRecentSearches();

    for (let i = 1; i <= 10; i++) {
      pushRecentSearch(`query ${i}`);
    }
    const list = loadRecentSearches();
    expect(list).toHaveLength(RECENT_SEARCHES_MAX);
    expect(list[0]).toBe("query 10");
    expect(list[list.length - 1]).toBe("query 3");

    // Case-insensitive dedupe promotes existing term to front with latest casing
    pushRecentSearch("QUERY 5");
    const promoted = loadRecentSearches();
    expect(promoted).toHaveLength(RECENT_SEARCHES_MAX);
    expect(promoted[0]).toBe("QUERY 5");
    expect(promoted.filter((q) => q.toLowerCase() === "query 5")).toHaveLength(1);

    // Blank queries ignored
    pushRecentSearch("   ");
    expect(loadRecentSearches()).toEqual(promoted);

    clearRecentSearches();
    expect(loadRecentSearches()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 5. storage.ts — L1b audit_cache & Display Prefs
// ---------------------------------------------------------------------------

describe("storage.ts — audit_cache & displayPrefs", () => {
  beforeEach(async () => {
    resetMemoryStorage();
    await clearAuditCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("saves, loads, strips Blobs, respects 24h TTL, and clears audit_cache cleanly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T10:00:00Z"));

    const reportWithBlob = {
      ...makeReport({ totalScore: 91, sharpness: 0.92 }),
      blob: new Blob(["fake-image-bytes"], { type: "image/jpeg" }),
      objectUrl: "blob:https://wallroom.local/123",
    } as QualityReport & { blob?: Blob; objectUrl?: string };

    await saveCachedAuditReport("wh-audit-1", reportWithBlob);
    const loaded = (await loadCachedAuditReport("wh-audit-1")) as
      | (QualityReport & { blob?: unknown; objectUrl?: unknown })
      | null;

    expect(loaded).not.toBeNull();
    expect(loaded?.totalScore).toBe(91);
    expect(loaded?.sharpness).toBe(0.92);
    expect(loaded?.blob).toBeUndefined();
    expect(loaded?.objectUrl).toBeUndefined();

    // Still valid just before 24h
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 1000);
    expect(await loadCachedAuditReport("wh-audit-1")).not.toBeNull();

    // Expired after 24h
    vi.advanceTimersByTime(2000);
    expect(await loadCachedAuditReport("wh-audit-1")).toBeNull();

    // Clear removes stored entries
    await saveCachedAuditReport("wh-audit-2", makeReport());
    expect(await loadCachedAuditReport("wh-audit-2")).not.toBeNull();
    await clearAuditCache();
    expect(await loadCachedAuditReport("wh-audit-2")).toBeNull();
  });

  it("prunes oldest audit_cache entries beyond the 1,000-entry LRU cap", async () => {
    const baseReport = makeReport();
    for (let i = 0; i < 1020; i++) {
      await saveCachedAuditReport(`wh-cap-${i}`, { ...baseReport, totalScore: i });
    }

    // Oldest 20 evicted, newest 1,000 retained
    expect(await loadCachedAuditReport("wh-cap-0")).toBeNull();
    expect(await loadCachedAuditReport("wh-cap-19")).toBeNull();
    expect((await loadCachedAuditReport("wh-cap-20"))?.totalScore).toBe(20);
    expect((await loadCachedAuditReport("wh-cap-1019"))?.totalScore).toBe(1019);
  });

  it("loadDisplayPrefs & saveDisplayPrefs are SSR/Node safe and persist valid prefs in localStorage", () => {
    // In Node without window, safely returns null and never throws
    expect(() =>
      saveDisplayPrefs({ aspectRatio: "21:9", minResolution: "4k", autoDetected: true }),
    ).not.toThrow();
    expect(loadDisplayPrefs()).toBeNull();

    // With browser localStorage, persists and validates cleanly
    const fakeLs = createFakeStorage();
    vi.stubGlobal("window", { localStorage: fakeLs });

    saveDisplayPrefs({ aspectRatio: "21:9", minResolution: "2k", autoDetected: true });
    expect(loadDisplayPrefs()).toEqual({
      aspectRatio: "21:9",
      minResolution: "2k",
      autoDetected: true,
    });

    // Rejects corrupted localStorage payload gracefully
    fakeLs.setItem("wallroom:display_prefs_v1", JSON.stringify({ aspectRatio: "4:3", minResolution: "8k" }));
    expect(loadDisplayPrefs()).toBeNull();

    clearDisplayPrefs();
    expect(loadDisplayPrefs()).toBeNull();
  });
});
