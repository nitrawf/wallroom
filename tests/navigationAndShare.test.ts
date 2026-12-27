import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  areRouteStatesEquivalent,
  buildWallroomUrl,
  commitWallroomHistory,
  extractWikimediaShareFilename,
  parseWallroomSearchParams,
  readWallroomHistoryState,
  sanitizeWallpaperUid,
  sanitizeWikimediaFilename,
  type WallroomRouteState,
} from "@/lib/navigationHistory";
import {
  clearResolvedWallpaperCache,
  resolveWallpaperByUid,
} from "@/lib/discovery/resolveWallpaper";
import { GET as wallpaperGet } from "@/app/api/wallpaper/route";

function makeDefaultRouteState(
  overrides: Partial<WallroomRouteState> = {},
): WallroomRouteState {
  return {
    appTab: "curate",
    drawer: null,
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
    board: null,
    similarUid: null,
    depth: 0,
    overlayKind: null,
    ...overrides,
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// 1. Navigation History & Shareable URL Helpers
// ---------------------------------------------------------------------------

describe("navigationHistory: sanitizers", () => {
  it("validates wallpaper UIDs and rejects unsafe inputs", () => {
    expect(sanitizeWallpaperUid("wh-6oxgp6")).toBe("wh-6oxgp6");
    expect(sanitizeWallpaperUid("  esa-webb-weic2623a  ")).toBe("esa-webb-weic2623a");
    expect(sanitizeWallpaperUid("nasa-PIA25000")).toBe("nasa-PIA25000");
    expect(sanitizeWallpaperUid("wm-a1b2c3d4e5f6")).toBe("wm-a1b2c3d4e5f6");

    expect(sanitizeWallpaperUid("")).toBeNull();
    expect(sanitizeWallpaperUid("a")).toBeNull();
    expect(sanitizeWallpaperUid("../etc/passwd")).toBeNull();
    expect(sanitizeWallpaperUid("wh-abc/def")).toBeNull();
    expect(sanitizeWallpaperUid("wh-abc?x=1")).toBeNull();
    expect(sanitizeWallpaperUid("a".repeat(97))).toBeNull();
  });

  it("sanitizes Wikimedia filenames and blocks path traversal", () => {
    expect(sanitizeWikimediaFilename("Alpine_Dawn.jpg")).toBe("Alpine_Dawn.jpg");
    expect(sanitizeWikimediaFilename("File:Misty_Peaks.jpg")).toBe("Misty_Peaks.jpg");
    expect(sanitizeWikimediaFilename("  file:Starry Night.png  ")).toBe("Starry Night.png");

    expect(sanitizeWikimediaFilename("")).toBeNull();
    expect(sanitizeWikimediaFilename("../secret.jpg")).toBeNull();
    expect(sanitizeWikimediaFilename("dir/file.jpg")).toBeNull();
    expect(sanitizeWikimediaFilename("dir\\file.jpg")).toBeNull();
    expect(sanitizeWikimediaFilename("a".repeat(241))).toBeNull();
  });
});

describe("navigationHistory: buildWallroomUrl & parseWallroomSearchParams", () => {
  it("omits all default parameters and returns '/' for the default curate landing state", () => {
    const url = buildWallroomUrl(makeDefaultRouteState());
    expect(url).toBe("/");
  });

  it("emits tab/mood/filter params cleanly while omitting default collection for a tab", () => {
    // Non-default tab with its default collection omits mood
    expect(
      buildWallroomUrl(
        makeDefaultRouteState({
          tab: "anime",
          collectionId: "anime-all",
        }),
      ),
    ).toBe("/?tab=anime");

    // Non-default tab + non-default collection emits both tab and mood
    expect(
      buildWallroomUrl(
        makeDefaultRouteState({
          tab: "anime",
          collectionId: "anime-shinkai-skies",
          aspect: "21:9",
          minRes: "2k",
          tone: "dark",
          color: "#0066CC",
        }),
      ),
    ).toBe(
      "/?tab=anime&mood=anime-shinkai-skies&aspect=21%3A9&res=2k&tone=dark&color=0066cc",
    );
  });

  it("emits q in search mode, preserves explicit type=<profile>, and omits type for auto/null", () => {
    const plainSearchUrl = buildWallroomUrl(
      makeDefaultRouteState({
        mode: "search",
        tab: "photo",
        collectionId: "photo-nordic-mist",
        searchQuery: "  brutalist architecture  ",
        searchProfile: null,
        tone: "dark",
      }),
    );
    expect(plainSearchUrl).toBe("/?q=brutalist+architecture&tone=dark");

    const autoProfileUrl = buildWallroomUrl(
      makeDefaultRouteState({
        mode: "search",
        tab: "for-you",
        searchQuery: "anime night sky",
        searchProfile: "auto",
      }),
    );
    expect(autoProfileUrl).toBe("/?q=anime+night+sky");

    const explicitAnimeUrl = buildWallroomUrl(
      makeDefaultRouteState({
        mode: "search",
        tab: "anime",
        collectionId: "anime-all",
        searchQuery: "anime night sky",
        searchProfile: "anime",
      }),
    );
    expect(explicitAnimeUrl).toBe("/?q=anime+night+sky&type=anime");
  });

  it("parses ?q=...&type=<profile> preserving explicit searchProfile and category tab", () => {
    const parsed = parseWallroomSearchParams("?q=anime+night+sky&type=anime");
    expect(parsed.mode).toBe("search");
    expect(parsed.searchQuery).toBe("anime night sky");
    expect(parsed.tab).toBe("anime");
    expect(parsed.collectionId).toBe("anime-all");
    expect(parsed.searchProfile).toBe("anime");

    const parsedWithTabOnly = parseWallroomSearchParams("?q=alpine+peaks&tab=photo");
    expect(parsedWithTabOnly.mode).toBe("search");
    expect(parsedWithTabOnly.searchQuery).toBe("alpine peaks");
    expect(parsedWithTabOnly.tab).toBe("photo");
    expect(parsedWithTabOnly.collectionId).toBe("photo-all");
    expect(parsedWithTabOnly.searchProfile).toBeNull();
  });

  it("emits view=saved and omits curate-only parameters", () => {
    const url = buildWallroomUrl(
      makeDefaultRouteState({
        appTab: "saved",
        mode: "search",
        searchQuery: "mountains",
        tab: "photo",
        collectionId: "photo-nordic-mist",
        aspect: "21:9",
        wp: "wh-6oxgp6",
      }),
    );
    expect(url).toBe("/?view=saved&wp=wh-6oxgp6");
  });

  it("emits wf ONLY when wp starts with wm-", () => {
    const wmUrl = buildWallroomUrl(
      makeDefaultRouteState({
        wp: "wm-abc123def456",
        wf: "File:Alpine_Dawn.jpg",
      }),
    );
    expect(wmUrl).toBe("/?wp=wm-abc123def456&wf=Alpine_Dawn.jpg");

    const whUrl = buildWallroomUrl(
      makeDefaultRouteState({
        wp: "wh-6oxgp6",
        wf: "Should_Not_Appear.jpg",
      }),
    );
    expect(whUrl).toBe("/?wp=wh-6oxgp6");
  });

  it("round-trips buildWallroomUrl and parseWallroomSearchParams across route shapes", () => {
    const cases: WallroomRouteState[] = [
      makeDefaultRouteState(),
      makeDefaultRouteState({
        tab: "art",
        collectionId: "art-edo-woodblocks",
        aspect: "16:10",
        minRes: "2k",
        tone: "light",
        color: "#996633",
      }),
      makeDefaultRouteState({
        mode: "search",
        searchQuery: "webb nebula",
        tone: "oled",
        wp: "esa-webb-weic2623a",
      }),
      makeDefaultRouteState({
        mode: "search",
        tab: "anime",
        collectionId: "anime-all",
        searchQuery: "anime night sky",
        searchProfile: "anime",
      }),
      makeDefaultRouteState({
        appTab: "saved",
        wp: "wm-deadbeef1234",
        wf: "Misty_Fjord_Norway.jpg",
      }),
      makeDefaultRouteState({
        appTab: "saved",
        board: "eyJuIjoiT0xFRCIsImkiOlsid2gtZDUzeWVtIl19",
      }),
      makeDefaultRouteState({
        tab: "oled",
        collectionId: "oled-all",
        wp: "ba-1543210",
      }),
    ];

    for (const expected of cases) {
      const url = buildWallroomUrl(expected);
      const query = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      const parsed = parseWallroomSearchParams(query);
      expect(parsed).toEqual(expected);
    }
  });

  it("resolves mood to its owning tab and ignores wf for non-wm UIDs on parse", () => {
    const parsed = parseWallroomSearchParams(
      "?mood=anime-shinkai-skies&wp=wh-6oxgp6&wf=Ignored.jpg",
    );
    expect(parsed.tab).toBe("anime");
    expect(parsed.collectionId).toBe("anime-shinkai-skies");
    expect(parsed.wp).toBe("wh-6oxgp6");
    expect(parsed.wf).toBeNull();
  });
});

describe("navigationHistory: extractWikimediaShareFilename", () => {
  it("extracts filename from /wiki/File:... URLs including URL-encoded characters", () => {
    expect(
      extractWikimediaShareFilename(
        "https://commons.wikimedia.org/wiki/File:Milky_Way_over_Mount_Cook_%28NZ%29.jpg",
      ),
    ).toBe("Milky_Way_over_Mount_Cook_(NZ).jpg");
  });

  it("extracts filename from /wikipedia/commons/... original and thumb URLs", () => {
    expect(
      extractWikimediaShareFilename(
        null,
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/Alpine_Dawn.jpg",
      ),
    ).toBe("Alpine_Dawn.jpg");

    expect(
      extractWikimediaShareFilename(
        undefined,
        "https://upload.wikimedia.org/wikipedia/commons/thumb/4/4f/Night_Sky_%C3%96land.jpg/960px-Night_Sky_%C3%96land.jpg",
      ),
    ).toBe("Night_Sky_Öland.jpg");
  });

  it("returns null for non-Wikimedia or malformed URLs", () => {
    expect(
      extractWikimediaShareFilename(
        "https://wallhaven.cc/w/6oxgp6",
        "https://w.wallhaven.cc/full/6o/wallhaven-6oxgp6.jpg",
      ),
    ).toBeNull();
    expect(extractWikimediaShareFilename("not-a-url", "")).toBeNull();
  });
});

describe("navigationHistory: areRouteStatesEquivalent", () => {
  it("returns true for equivalent states even when depth or overlayKind differ", () => {
    const a = makeDefaultRouteState({ depth: 0, overlayKind: null });
    const b = makeDefaultRouteState({ depth: 3, overlayKind: "lightbox" });
    expect(areRouteStatesEquivalent(a, b)).toBe(true);
  });

  it("returns false when any route field differs or either state is null", () => {
    const base = makeDefaultRouteState();
    expect(areRouteStatesEquivalent(base, null)).toBe(false);
    expect(areRouteStatesEquivalent(null, base)).toBe(false);
    expect(
      areRouteStatesEquivalent(base, makeDefaultRouteState({ wp: "wh-6oxgp6" })),
    ).toBe(false);
    expect(
      areRouteStatesEquivalent(base, makeDefaultRouteState({ drawer: "taste" })),
    ).toBe(false);
    expect(
      areRouteStatesEquivalent(base, makeDefaultRouteState({ similarUid: "wh-123456" })),
    ).toBe(false);
    expect(
      areRouteStatesEquivalent(
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: null }),
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: "auto" }),
      ),
    ).toBe(true);
    expect(
      areRouteStatesEquivalent(
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: "anime" }),
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: null }),
      ),
    ).toBe(false);
    expect(
      areRouteStatesEquivalent(
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: "anime" }),
        makeDefaultRouteState({ mode: "search", searchQuery: "sky", searchProfile: "photo" }),
      ),
    ).toBe(false);
  });
});

describe("navigationHistory: commitWallroomHistory & readWallroomHistoryState", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  function installMockWindow(initialState: Record<string, unknown>, pathname = "/") {
    let currentState: unknown = initialState;
    let currentUrl = pathname;
    const pushState = vi.fn((state: unknown, _unused: string, url?: string | URL | null) => {
      currentState = state;
      if (url != null) currentUrl = String(url);
    });
    const replaceState = vi.fn((state: unknown, _unused: string, url?: string | URL | null) => {
      currentState = state;
      if (url != null) currentUrl = String(url);
    });

    const mockWin = {
      location: { pathname },
      history: {
        get state() {
          return currentState;
        },
        pushState,
        replaceState,
      },
    };
    (globalThis as { window?: unknown }).window = mockWin;
    return {
      pushState,
      replaceState,
      getState: () => currentState as Record<string, unknown>,
      getUrl: () => currentUrl,
    };
  }

  it("pushes, replaces, deduplicates identical pushes, and preserves Next.js history.state keys", () => {
    const nextTree = ["", { children: ["__PAGE__", {}] }];
    const mock = installMockWindow({ __NA: true, tree: nextTree });

    // Initial replace seeds depth 0 while keeping Next.js __NA and tree keys
    const { depth: _d0, ...basePayload } = makeDefaultRouteState();
    const s0 = commitWallroomHistory(basePayload, "replace");
    expect(s0.depth).toBe(0);
    expect(mock.replaceState).toHaveBeenCalledTimes(1);
    expect(mock.pushState).not.toHaveBeenCalled();
    expect(mock.getState().__NA).toBe(true);
    expect(mock.getState().tree).toEqual(nextTree);
    expect(readWallroomHistoryState(mock.getState())).toEqual(s0);

    // Push a different state -> increments depth and calls pushState
    const { depth: _d1, ...lightboxPayload } = makeDefaultRouteState({
      tab: "photo",
      collectionId: "photo-nordic-mist",
      wp: "wh-6oxgp6",
      overlayKind: "lightbox",
    });
    const s1 = commitWallroomHistory(lightboxPayload, "push");
    expect(s1.depth).toBe(1);
    expect(mock.pushState).toHaveBeenCalledTimes(1);
    expect(mock.getUrl()).toBe("/?tab=photo&mood=photo-nordic-mist&wp=wh-6oxgp6");
    expect(mock.getState().__NA).toBe(true);
    expect(mock.getState().tree).toEqual(nextTree);

    // Pushing an equivalent state deduplicates into replaceState without incrementing depth
    const s1Dup = commitWallroomHistory(lightboxPayload, "push");
    expect(s1Dup.depth).toBe(1);
    expect(mock.pushState).toHaveBeenCalledTimes(1);
    expect(mock.replaceState).toHaveBeenCalledTimes(2);
    expect(mock.getState().__NA).toBe(true);
    expect(mock.getState().tree).toEqual(nextTree);

    // Explicit replace updates current head without incrementing depth
    const { depth: _d2, ...savedPayload } = makeDefaultRouteState({
      appTab: "saved",
    });
    const s2 = commitWallroomHistory(savedPayload, "replace");
    expect(s2.depth).toBe(1);
    expect(mock.replaceState).toHaveBeenCalledTimes(3);
    expect(mock.getUrl()).toBe("/?view=saved");
    expect(readWallroomHistoryState(mock.getState())?.appTab).toBe("saved");

    // Search with explicit searchProfile preserves &type=anime in URL and history.state
    const { depth: _d3, ...animeSearchPayload } = makeDefaultRouteState({
      mode: "search",
      tab: "anime",
      collectionId: "anime-all",
      searchQuery: "anime night sky",
      searchProfile: "anime",
    });
    const s3 = commitWallroomHistory(animeSearchPayload, "push");
    expect(s3.depth).toBe(2);
    expect(s3.searchProfile).toBe("anime");
    expect(mock.getUrl()).toBe("/?q=anime+night+sky&type=anime");
    expect(readWallroomHistoryState(mock.getState())?.searchProfile).toBe("anime");
  });

  it("returns null from readWallroomHistoryState for missing or malformed state", () => {
    expect(readWallroomHistoryState(null)).toBeNull();
    expect(readWallroomHistoryState({ __NA: true })).toBeNull();
    expect(readWallroomHistoryState({ wallroom: { appTab: "invalid" } })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. Shareable Wallpaper Resolver & GET /api/wallpaper
// ---------------------------------------------------------------------------

describe("resolveWallpaperByUid & GET /api/wallpaper", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "WALLHAVEN_API_KEY",
    "PEXELS_API_KEY",
    "UNSPLASH_ACCESS_KEY",
    "PIXABAY_API_KEY",
    "FLICKR_API_KEY",
  ];

  beforeEach(() => {
    clearResolvedWallpaperCache();
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearResolvedWallpaperCache();
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
  });

  it("resolves Wallhaven (wh-) with clean title from tags, API key query param, and provenance", async () => {
    process.env.WALLHAVEN_API_KEY = "wh-secret-key";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse({
        data: {
          id: "6oxgp6",
          url: "https://wallhaven.cc/w/6oxgp6",
          uploader: { username: "alpine_lens" },
          category: "general",
          dimension_x: 3840,
          dimension_y: 2160,
          resolution: "3840x2160",
          file_size: 4_200_000,
          created_at: "2021-08-15 12:30:00",
          colors: ["#000000", "#424153"],
          path: "https://w.wallhaven.cc/full/6o/wallhaven-6oxgp6.jpg",
          thumbs: {
            large: "https://th.wallhaven.cc/lg/6o/6oxgp6.jpg",
            original: "https://th.wallhaven.cc/orig/6o/6oxgp6.jpg",
          },
          tags: [
            { id: 1, name: "4k" },
            { id: 2, name: "misty mountains" },
            { id: 3, name: "night sky" },
          ],
          source: "http://example.org/artist/alpine",
        },
      }),
    );

    const cand = await resolveWallpaperByUid("wh-6oxgp6");
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("wh-6oxgp6");
    expect(cand!.provider).toBe("wallhaven");
    expect(cand!.title).toBe("Misty Mountains · Night Sky");
    expect(cand!.url).toBe("https://w.wallhaven.cc/full/6o/wallhaven-6oxgp6.jpg");
    expect(cand!.thumbUrl).toBe("https://th.wallhaven.cc/lg/6o/6oxgp6.jpg");
    expect(cand!.width).toBe(3840);
    expect(cand!.height).toBe(2160);
    expect(cand!.fileSize).toBe(4_200_000);
    expect(cand!.colors).toEqual(["#000000", "#424153"]);
    expect(cand!.attribution).toBe("alpine_lens");
    expect(cand!.sourceUrl).toBe("https://wallhaven.cc/w/6oxgp6");
    expect(cand!.artistSourceUrl).toBe("https://example.org/artist/alpine");
    expect(cand!.provenance?.tags).toEqual(["4k", "misty mountains", "night sky"]);
    expect(cand!.provenance?.isPreAiEra).toBe(true);

    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe(
      "https://wallhaven.cc/api/v1/w/6oxgp6?apikey=wh-secret-key",
    );
    expect((calledInit?.headers as Record<string, string>)["User-Agent"]).toContain(
      "Wallroom/1.0",
    );
  });

  it("resolves Blender Artists (ba-) with Discourse tag objects (never [object Object]) and largest lightbox image", async () => {
    const cookedHtml = `
      <p>Small preview:</p>
      <a class="lightbox" href="/uploads/default/original/4X/1/1/1/small.jpg">
        <img src="/uploads/default/optimized/4X/1/1/1/small_2_690x388.jpg" />
        <span class="informations">1920×1080 850 KB</span>
      </a>
      <p>Full 4K render:</p>
      <a class="lightbox" href="/uploads/default/original/4X/9/8/7/obsidian_arch.png">
        <img src="https://blenderartists.org/uploads/default/optimized/4X/9/8/7/obsidian_arch_2_690x388.jpeg" />
        <span class="informations">3840×2160 6.5 MB</span>
      </a>
    `;

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse({
        id: 1543210,
        title: "Obsidian Archway Cycles Study",
        slug: "obsidian-archway-cycles-study",
        tags: [
          "cycles",
          { id: 10, name: "architecture", slug: "architecture" },
          { id: 11, slug: "dark-mood" },
          { id: 12, name: "Cycles", slug: "cycles" }, // case-insensitive duplicate
        ],
        post_stream: {
          posts: [
            {
              username: "render_smith",
              name: "Elena Vance",
              created_at: "2025-03-10T18:00:00Z",
              cooked: cookedHtml,
            },
          ],
        },
      }),
    );

    const cand = await resolveWallpaperByUid("ba-1543210");
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("ba-1543210");
    expect(cand!.provider).toBe("blenderartists");
    expect(cand!.url).toBe(
      "https://blenderartists.org/uploads/default/original/4X/9/8/7/obsidian_arch.png",
    );
    expect(cand!.thumbUrl).toBe(
      "https://blenderartists.org/uploads/default/optimized/4X/9/8/7/obsidian_arch_2_690x388.jpeg",
    );
    expect(cand!.width).toBe(3840);
    expect(cand!.height).toBe(2160);
    expect(cand!.attribution).toBe("Elena Vance");
    expect(cand!.authorUrl).toBe("https://blenderartists.org/u/render_smith");
    expect(cand!.sourceUrl).toBe(
      "https://blenderartists.org/t/obsidian-archway-cycles-study/1543210",
    );
    expect(cand!.provenance?.createdYear).toBe(2025);
    expect(cand!.provenance?.tags).toEqual(["cycles", "architecture", "dark-mood"]);
    for (const tag of cand!.provenance?.tags ?? []) {
      expect(tag).not.toContain("[object Object]");
    }
  });

  it("resolves ESA/Webb via HEAD, falls back to /screen/ on 404, and maps ESO base URLs accurately", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    // 1. ESA/Webb /large/ succeeds
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 200, headers: { "content-length": "5242880" } }),
    );
    const webb = await resolveWallpaperByUid("esa-webb-weic2623a");
    expect(webb).not.toBeNull();
    expect(webb!.uid).toBe("esa-webb-weic2623a");
    expect(webb!.provider).toBe("esa");
    expect(webb!.url).toBe(
      "https://cdn.esawebb.org/archives/images/large/weic2623a.jpg",
    );
    expect(webb!.thumbUrl).toBe(
      "https://cdn.esawebb.org/archives/images/screen/weic2623a.jpg",
    );
    expect(webb!.fileSize).toBe(5242880);
    expect(webb!.license).toBe("CC BY 4.0");
    expect(webb!.attribution).toBe("ESA/Webb, NASA & CSA");
    expect(webb!.sourceUrl).toBe("https://esawebb.org/images/weic2623a/");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("HEAD");

    // 2. ESO /large/ 404 -> falls back to /screen/
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    const eso = await resolveWallpaperByUid("esa-eso-eso2616d");
    expect(eso).not.toBeNull();
    expect(eso!.url).toBe("https://cdn.eso.org/images/screen/eso2616d.jpg");
    expect(eso!.sourceUrl).toBe("https://www.eso.org/public/images/eso2616d/");
    expect(eso!.attribution).toBe("ESO");

    // 3. Both /large/ and /screen/ 404 -> returns null
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const missing = await resolveWallpaperByUid("esa-hubble-notfound99");
    expect(missing).toBeNull();
  });

  it("resolves Wikimedia (wm- + wf) preserving the requested uid, camera EXIF, and attribution", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse({
        query: {
          pages: {
            "12345": {
              title: "File:Alpine_Dawn_Dolomites.jpg",
              imageinfo: [
                {
                  url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Alpine_Dawn_Dolomites.jpg",
                  thumburl:
                    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Alpine_Dawn_Dolomites.jpg/960px-Alpine_Dawn_Dolomites.jpg",
                  descriptionurl:
                    "https://commons.wikimedia.org/wiki/File:Alpine_Dawn_Dolomites.jpg",
                  width: 5472,
                  height: 3648,
                  size: 8_400_000,
                  mime: "image/jpeg",
                  extmetadata: {
                    LicenseShortName: { value: "CC BY-SA 4.0" },
                    LicenseUrl: {
                      value: "https://creativecommons.org/licenses/by-sa/4.0/",
                    },
                    Artist: {
                      value:
                        '<a href="https://commons.wikimedia.org/wiki/User:MarcoPhoto">Marco Rossi</a>',
                    },
                    Categories: {
                      value: "Featured pictures of mountains|Dolomites",
                    },
                    DateTimeOriginal: { value: "2020:07:14 05:42:10" },
                  },
                  metadata: [
                    { name: "Make", value: "NIKON CORPORATION" },
                    { name: "Model", value: "NIKON Z 7" },
                  ],
                },
              ],
            },
          },
        },
      }),
    );

    const cand = await resolveWallpaperByUid("wm-99aa88bb77cc", {
      wf: "Alpine_Dawn_Dolomites.jpg",
    });
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("wm-99aa88bb77cc");
    expect(cand!.provider).toBe("wikimedia");
    expect(cand!.title).toBe("Alpine Dawn Dolomites");
    expect(cand!.url).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Alpine_Dawn_Dolomites.jpg",
    );
    expect(cand!.sourceUrl).toBe(
      "https://commons.wikimedia.org/wiki/File:Alpine_Dawn_Dolomites.jpg",
    );
    expect(cand!.attribution).toBe("Marco Rossi");
    expect(cand!.authorUrl).toBe(
      "https://commons.wikimedia.org/wiki/User:MarcoPhoto",
    );
    expect(cand!.license).toBe("CC BY-SA 4.0");
    expect(cand!.provenance?.camera).toBe("NIKON Z 7");
    expect(cand!.provenance?.isHumanJuried).toBe(true);
    expect(cand!.provenance?.createdYear).toBe(2020);

    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toContain("titles=File:Alpine_Dawn_Dolomites.jpg");
    expect((calledInit?.headers as Record<string, string>)["User-Agent"]).toContain(
      "Wallroom/1.0",
    );

    // Without wf, wm- returns null without making any upstream fetch
    const callsBefore = fetchMock.mock.calls.length;
    expect(await resolveWallpaperByUid("wm-missingwf123")).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("resolves Konachan (kn-), preferring jpeg_url when file_size > 8_000_000", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse([
        {
          id: 365432,
          tags: "wallpaper sky_clouds starry_night makoto_shinkai",
          created_at: 1620000000,
          author: "booru_uploader",
          source: "http://www.pixiv.net/artworks/88112233",
          file_size: 14_500_000,
          file_url: "https://konachan.net/image/abc/Konachan.com%20-%20365432.png",
          jpeg_url: "https://konachan.net/jpeg/abc/Konachan.com%20-%20365432.jpg",
          jpeg_width: 3840,
          jpeg_height: 2160,
          jpeg_file_size: 2_100_000,
          sample_url: "https://konachan.net/sample/abc/sample.jpg",
          width: 3840,
          height: 2160,
          rating: "s",
        },
      ]),
    );

    const cand = await resolveWallpaperByUid("kn-365432");
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("kn-365432");
    expect(cand!.provider).toBe("konachan");
    expect(cand!.url).toBe(
      "https://konachan.net/jpeg/abc/Konachan.com%20-%20365432.jpg",
    );
    expect(cand!.fileSize).toBe(2_100_000);
    expect(cand!.width).toBe(3840);
    expect(cand!.height).toBe(2160);
    expect(cand!.sourceUrl).toBe("https://konachan.net/post/show/365432");
    expect(cand!.artistSourceUrl).toBe("https://www.pixiv.net/artworks/88112233");
    expect(cand!.provenance?.uploader).toBe("booru_uploader");
    expect(cand!.provenance?.tags).toContain("starry night");
  });

  it("resolves Cleveland Museum of Art (cma-) with print image, CC0 1.0 license, and attribution", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse({
        data: {
          id: 94979,
          title: "Water Lilies (Agapanthus)",
          creation_date: "c. 1915–26",
          creation_date_earliest: 1915,
          url: "https://www.clevelandart.org/art/1960.81",
          creators: [{ description: "Claude Monet (French, 1840–1926)" }],
          images: {
            print: {
              url: "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_print.jpg",
              width: "3400",
              height: "1712",
              filesize: "3200000",
            },
            web: {
              url: "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_web.jpg",
              width: "1200",
              height: "604",
            },
          },
        },
      }),
    );

    const cand = await resolveWallpaperByUid("cma-94979");
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("cma-94979");
    expect(cand!.provider).toBe("cleveland");
    expect(cand!.title).toBe("Water Lilies (Agapanthus)");
    expect(cand!.url).toBe(
      "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_print.jpg",
    );
    expect(cand!.thumbUrl).toBe(
      "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_web.jpg",
    );
    expect(cand!.width).toBe(3400);
    expect(cand!.height).toBe(1712);
    expect(cand!.attribution).toBe("Claude Monet (French, 1840–1926)");
    expect(cand!.license).toBe("CC0 1.0");
    expect(cand!.licenseUrl).toBe(
      "https://creativecommons.org/publicdomain/zero/1.0/",
    );
    expect(cand!.provenance?.createdYear).toBe(1915);
  });

  it("resolves NASA (nasa-) via search + asset endpoints and upgrades asset URLs to HTTPS", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/search?nasa_id=PIA25000")) {
        return makeJsonResponse({
          collection: {
            items: [
              {
                data: [
                  {
                    nasa_id: "PIA25000",
                    title: "NASA: Carina Nebula Cosmic Cliffs",
                    photographer: "JWST Science Team",
                    center: "GSFC",
                    date_created: "2022-07-12T14:30:00Z",
                  },
                ],
              },
            ],
          },
        });
      }
      if (url.includes("/asset/PIA25000")) {
        return makeJsonResponse({
          collection: {
            items: [
              { href: "http://images-assets.nasa.gov/image/PIA25000/PIA25000~orig.tif" },
              { href: "http://images-assets.nasa.gov/image/PIA25000/PIA25000~large.jpg" },
              { href: "http://images-assets.nasa.gov/image/PIA25000/PIA25000~thumb.jpg" },
            ],
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    const cand = await resolveWallpaperByUid("nasa-PIA25000");
    expect(cand).not.toBeNull();
    expect(cand!.uid).toBe("nasa-PIA25000");
    expect(cand!.provider).toBe("nasa");
    expect(cand!.title).toBe("Carina Nebula Cosmic Cliffs");
    expect(cand!.url).toBe(
      "https://images-assets.nasa.gov/image/PIA25000/PIA25000~large.jpg",
    );
    expect(cand!.thumbUrl).toBe(
      "https://images-assets.nasa.gov/image/PIA25000/PIA25000~thumb.jpg",
    );
    expect(cand!.attribution).toBe("JWST Science Team");
    expect(cand!.sourceUrl).toBe("https://images.nasa.gov/details/PIA25000");
  });

  it("supports keyed providers (Unsplash UTM + downloadLocation, Pexels, Pixabay, Flickr) and returns null when unconfigured", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    // Without API keys, returns null cleanly with 0 network calls
    expect(await resolveWallpaperByUid("px-12345")).toBeNull();
    expect(await resolveWallpaperByUid("un-abc12345")).toBeNull();
    expect(await resolveWallpaperByUid("pxb-77777")).toBeNull();
    expect(await resolveWallpaperByUid("flk-53123456789")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // With PEXELS_API_KEY set (supports both px- and pexels- prefixes)
    process.env.PEXELS_API_KEY = "px-test-key";
    fetchMock.mockResolvedValueOnce(
      makeJsonResponse({
        id: 12345,
        width: 4000,
        height: 2250,
        alt: "Dark pine ridge in fog",
        photographer: "Nora Berg",
        photographer_url: "https://www.pexels.com/@noraberg",
        url: "https://www.pexels.com/photo/dark-pine-12345/",
        src: {
          original: "https://images.pexels.com/photos/12345/pexels-photo-12345.jpeg",
          large: "https://images.pexels.com/photos/12345/pexels-photo-12345.jpeg?auto=compress",
        },
      }),
    );

    const pxCand = await resolveWallpaperByUid("px-12345");
    expect(pxCand).not.toBeNull();
    expect(pxCand!.uid).toBe("px-12345");
    expect(pxCand!.provider).toBe("pexels");
    expect(pxCand!.attribution).toBe("Nora Berg");
    expect(
      (fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization,
    ).toBe("px-test-key");

    // With PIXABAY_API_KEY set
    process.env.PIXABAY_API_KEY = "pxb-test-key";
    fetchMock.mockResolvedValueOnce(
      makeJsonResponse({
        hits: [
          {
            id: 77777,
            pageURL: "https://pixabay.com/photos/aurora-77777/",
            tags: "aurora, arctic, night",
            imageURL: "https://cdn.pixabay.com/photo/2025/01/01/aurora-77777.jpg",
            webformatURL: "https://cdn.pixabay.com/photo/2025/01/01/aurora-77777_640.jpg",
            imageWidth: 3840,
            imageHeight: 2160,
            imageSize: 2_500_000,
            user: "nordic_sky",
          },
        ],
      }),
    );

    const pxbCand = await resolveWallpaperByUid("pxb-77777");
    expect(pxbCand).not.toBeNull();
    expect(pxbCand!.uid).toBe("pxb-77777");
    expect(pxbCand!.provider).toBe("pixabay");
    expect(pxbCand!.title).toBe("Aurora · Arctic · Night");

    // With UNSPLASH_ACCESS_KEY set
    process.env.UNSPLASH_ACCESS_KEY = "un-test-key";
    fetchMock.mockResolvedValueOnce(
      makeJsonResponse({
        id: "abc12345",
        width: 5000,
        height: 3000,
        alt_description: "Misty fjord at dawn",
        urls: {
          raw: "https://images.unsplash.com/photo-1234567890",
          small: "https://images.unsplash.com/photo-1234567890?w=400",
        },
        links: {
          html: "https://unsplash.com/photos/abc12345",
          download_location: "https://api.unsplash.com/photos/abc12345/download?ixid=1",
        },
        user: {
          name: "Ansel Test",
          username: "anseltest",
          links: { html: "https://unsplash.com/@anseltest" },
        },
      }),
    );

    const unCand = await resolveWallpaperByUid("un-abc12345");
    expect(unCand).not.toBeNull();
    expect(unCand!.uid).toBe("un-abc12345");
    expect(unCand!.authorUrl).toContain("utm_source=wallroom");
    expect(unCand!.sourceUrl).toContain("utm_medium=referral");
    expect(unCand!.downloadLocation).toBe(
      "https://api.unsplash.com/photos/abc12345/download?ixid=1",
    );

    // With FLICKR_API_KEY set
    process.env.FLICKR_API_KEY = "flk-test-key";
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("flickr.photos.getInfo")) {
        return makeJsonResponse({
          stat: "ok",
          photo: {
            id: "53123456789",
            license: "4",
            owner: { nsid: "999@N01", realname: "Jane Lens" },
            title: { _content: "Icelandic Basalt Coast" },
            dates: { taken: "2019-10-05 08:12:00" },
          },
        });
      }
      if (url.includes("flickr.photos.getSizes")) {
        return makeJsonResponse({
          stat: "ok",
          sizes: {
            size: [
              {
                label: "Large",
                width: 1024,
                height: 683,
                source: "https://live.staticflickr.com/65535/53123456789_abc_b.jpg",
              },
              {
                label: "Original",
                width: 6000,
                height: 4000,
                source: "https://live.staticflickr.com/65535/53123456789_abc_o.jpg",
              },
            ],
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    const flkCand = await resolveWallpaperByUid("flk-53123456789");
    expect(flkCand).not.toBeNull();
    expect(flkCand!.url).toBe(
      "https://live.staticflickr.com/65535/53123456789_abc_o.jpg",
    );
    expect(flkCand!.thumbUrl).toBe(
      "https://live.staticflickr.com/65535/53123456789_abc_b.jpg",
    );
    expect(flkCand!.license).toBe("CC BY 2.0");
  });

  it("rejects untrusted upstream image URLs via isAllowedProxyUrl SSRF guard", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeJsonResponse({
        data: {
          id: "evil01",
          path: "https://evil.example.com/ssrf-payload.jpg",
          resolution: "3840x2160",
        },
      }),
    );

    const cand = await resolveWallpaperByUid("wh-evil01");
    expect(cand).toBeNull();
  });

  it("serves repeat calls from the in-memory cache without re-fetching upstream", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeJsonResponse({
        data: {
          id: "cache1",
          url: "https://wallhaven.cc/w/cache1",
          path: "https://w.wallhaven.cc/full/ca/wallhaven-cache1.jpg",
          thumbs: { large: "https://th.wallhaven.cc/lg/ca/cache1.jpg" },
          dimension_x: 3840,
          dimension_y: 2160,
          resolution: "3840x2160",
        },
      }),
    );

    const first = await resolveWallpaperByUid("wh-cache1");
    const second = await resolveWallpaperByUid("wh-cache1");
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clearResolvedWallpaperCache();
    await resolveWallpaperByUid("wh-cache1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("GET /api/wallpaper returns 400 for invalid/missing uid, 404 on unknown/not-found, and 200 with cache headers on hit", async () => {
    // 1. Missing uid -> 400
    const resMissing = await wallpaperGet(
      new NextRequest("http://localhost/api/wallpaper"),
    );
    expect(resMissing.status).toBe(400);
    expect(await resMissing.json()).toEqual({ error: "Invalid wallpaper id" });

    // 2. Invalid uid -> 400
    const resInvalid = await wallpaperGet(
      new NextRequest("http://localhost/api/wallpaper?uid=..%2Fetc%2Fpasswd"),
    );
    expect(resInvalid.status).toBe(400);
    expect(await resInvalid.json()).toEqual({ error: "Invalid wallpaper id" });

    // 3. Unknown provider prefix -> 404 with 60s cache header
    const resUnknown = await wallpaperGet(
      new NextRequest("http://localhost/api/wallpaper?uid=zz-999999"),
    );
    expect(resUnknown.status).toBe(404);
    expect(await resUnknown.json()).toEqual({ error: "Wallpaper not found" });
    expect(resUnknown.headers.get("Cache-Control")).toBe("public, max-age=60");

    // 4. Upstream 404 -> 404
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const resNotFound = await wallpaperGet(
      new NextRequest("http://localhost/api/wallpaper?uid=wh-missing1"),
    );
    expect(resNotFound.status).toBe(404);
    expect(resNotFound.headers.get("Cache-Control")).toBe("public, max-age=60");

    // 5. Successful resolve -> 200 { candidate } with CDN cache headers
    fetchMock.mockResolvedValueOnce(
      makeJsonResponse({
        data: {
          id: "ok9999",
          url: "https://wallhaven.cc/w/ok9999",
          path: "https://w.wallhaven.cc/full/ok/wallhaven-ok9999.jpg",
          thumbs: { large: "https://th.wallhaven.cc/lg/ok/ok9999.jpg" },
          dimension_x: 3840,
          dimension_y: 2160,
          resolution: "3840x2160",
          tags: [{ name: "minimalism" }, { name: "mountains" }],
        },
      }),
    );

    const resOk = await wallpaperGet(
      new NextRequest("http://localhost/api/wallpaper?uid=wh-ok9999"),
    );
    expect(resOk.status).toBe(200);
    expect(resOk.headers.get("Cache-Control")).toBe(
      "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
    );
    const body = (await resOk.json()) as {
      candidate: { uid: string; title: string; url: string };
    };
    expect(body.candidate.uid).toBe("wh-ok9999");
    expect(body.candidate.title).toBe("Minimalism · Mountains");
    expect(body.candidate.url).toBe(
      "https://w.wallhaven.cc/full/ok/wallhaven-ok9999.jpg",
    );

    // 6. Wikimedia GET /api/wallpaper forwards wf query param
    fetchMock.mockResolvedValueOnce(
      makeJsonResponse({
        query: {
          pages: {
            "42": {
              title: "File:Misty_Peak.jpg",
              imageinfo: [
                {
                  url: "https://upload.wikimedia.org/wikipedia/commons/1/12/Misty_Peak.jpg",
                  thumburl:
                    "https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Misty_Peak.jpg/960px-Misty_Peak.jpg",
                  descriptionurl:
                    "https://commons.wikimedia.org/wiki/File:Misty_Peak.jpg",
                  width: 4096,
                  height: 2304,
                  size: 3_400_000,
                  mime: "image/jpeg",
                },
              ],
            },
          },
        },
      }),
    );

    const resWm = await wallpaperGet(
      new NextRequest(
        "http://localhost/api/wallpaper?uid=wm-112233445566&wf=Misty_Peak.jpg",
      ),
    );
    expect(resWm.status).toBe(200);
    const wmBody = (await resWm.json()) as {
      candidate: { uid: string; provider: string; url: string };
    };
    expect(wmBody.candidate.uid).toBe("wm-112233445566");
    expect(wmBody.candidate.provider).toBe("wikimedia");
  });
});
