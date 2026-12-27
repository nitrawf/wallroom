import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { generateMetadata } from "@/app/page";
import { GET as ogGet } from "@/app/api/og/route";
import { encodeSharedBoardParam } from "@/lib/boards";
import { clearResolvedWallpaperCache } from "@/lib/discovery/resolveWallpaper";
import type { PinnedRecord } from "@/lib/types";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function makeTinyPngFixture(rgb: {
  r: number;
  g: number;
  b: number;
}): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 36,
      channels: 3,
      background: rgb,
    },
  })
    .png()
    .toBuffer();
}

function makePin(uid: string, name: string): PinnedRecord {
  return {
    uid,
    name,
    dhash: "0123456789abcdef",
    themeId: "oled-continuum",
    provider: "wallhaven",
    savedAt: Date.now(),
  };
}

function firstOgImageUrl(
  images:
    | NonNullable<Awaited<ReturnType<typeof generateMetadata>>["openGraph"]>["images"]
    | undefined,
): string | undefined {
  if (!images) return undefined;
  const list = Array.isArray(images) ? images : [images];
  const first = list[0];
  if (!first) return undefined;
  if (typeof first === "string") return first;
  if (first instanceof URL) return first.toString();
  return typeof first.url === "string" ? first.url : first.url.toString();
}

describe("Dynamic generateMetadata (src/app/page.tsx)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearResolvedWallpaperCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    clearResolvedWallpaperCache();
  });

  it("generates dynamic OG & Twitter metadata for a shared Wallhaven wallpaper (?wp=wh-6lykzx)", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("wallhaven.cc/api/v1/w/6lykzx")) {
        return makeJsonResponse({
          data: {
            id: "6lykzx",
            url: "https://wallhaven.cc/w/6lykzx",
            uploader: { username: "studio_k" },
            category: "general",
            dimension_x: 3840,
            dimension_y: 2160,
            resolution: "3840x2160",
            file_size: 2_400_000,
            path: "https://w.wallhaven.cc/full/6l/wallhaven-6lykzx.jpg",
            thumbs: {
              large: "https://th.wallhaven.cc/lg/6l/6lykzx.jpg",
              original: "https://th.wallhaven.cc/orig/6l/6lykzx.jpg",
            },
            tags: [
              { id: 1, name: "nordic mountains" },
              { id: 2, name: "mist" },
              { id: 3, name: "4k" },
            ],
          },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const meta = await generateMetadata({
      searchParams: Promise.resolve({ wp: "wh-6lykzx" }),
    });

    expect(meta.title).toBe("Nordic Mountains · Mist · 4K — Wallroom");
    expect(meta.description).toBe(
      "3840 × 2160 · Wallhaven · by studio_k · Curated on Wallroom",
    );
    expect(meta.openGraph?.title).toBe(meta.title);
    expect(meta.openGraph?.description).toBe(meta.description);
    expect(meta.openGraph?.siteName).toBe("Wallroom");
    expect(firstOgImageUrl(meta.openGraph?.images)).toBe("/api/og?wp=wh-6lykzx");
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      title: meta.title,
      description: meta.description,
      images: ["/api/og?wp=wh-6lykzx"],
    });
  });

  it("includes &wf=Mountain.jpg in the OG URL for shared Wikimedia deep links", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("commons.wikimedia.org/w/api.php") && url.includes("Mountain.jpg")) {
        return makeJsonResponse({
          query: {
            pages: {
              "12345": {
                title: "File:Mountain.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Mountain.jpg",
                    thumburl:
                      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Mountain.jpg/960px-Mountain.jpg",
                    descriptionurl: "https://commons.wikimedia.org/wiki/File:Mountain.jpg",
                    width: 5472,
                    height: 3648,
                    size: 9_100_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      Artist: { value: "Jane Doe" },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                    },
                  },
                ],
              },
            },
          },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const meta = await generateMetadata({
      searchParams: Promise.resolve({
        wp: "wm-abc123",
        wf: "Mountain.jpg",
      }),
    });

    expect(meta.title).toBe("Mountain · 5K+ — Wallroom");
    expect(meta.description).toContain("5472 × 3648");
    expect(meta.description).toContain("Wikimedia Commons");
    expect(meta.description).toContain("by Jane Doe");
    expect(firstOgImageUrl(meta.openGraph?.images)).toBe(
      "/api/og?wp=wm-abc123&wf=Mountain.jpg",
    );
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: ["/api/og?wp=wm-abc123&wf=Mountain.jpg"],
    });
  });

  it("generates dynamic collection metadata for a shared ?board=<token>", async () => {
    const token = encodeSharedBoardParam("OLED Nightscapes", [
      makePin("wh-aaa111", "Night 1"),
      makePin("wh-bbb222", "Night 2"),
      makePin("wh-ccc333", "Night 3"),
    ]);
    expect(token).toBeTruthy();

    const meta = await generateMetadata({
      searchParams: Promise.resolve({
        view: "saved",
        board: token!,
      }),
    });

    const expectedOgUrl = `/api/og?board=${encodeURIComponent(token!)}`;
    expect(meta.title).toBe("OLED Nightscapes (3 wallpapers) — Wallroom");
    expect(meta.description).toBe(
      "Explore this curated 3-wallpaper collection shared from Wallroom.",
    );
    expect(firstOgImageUrl(meta.openGraph?.images)).toBe(expectedOgUrl);
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: [expectedOgUrl],
    });
  });

  it("generates contextual titles with default /api/og image for ?tab=anime, ?q=cyberpunk, and ?view=saved", async () => {
    const animeMeta = await generateMetadata({
      searchParams: Promise.resolve({ tab: "anime" }),
    });
    expect(animeMeta.title).toBe("Anime Wallpapers — Wallroom");
    expect(firstOgImageUrl(animeMeta.openGraph?.images)).toBe("/api/og");

    const searchMeta = await generateMetadata({
      searchParams: Promise.resolve({ q: "cyberpunk" }),
    });
    expect(searchMeta.title).toBe("“cyberpunk” — Wallroom");
    expect(firstOgImageUrl(searchMeta.openGraph?.images)).toBe("/api/og");

    const savedMeta = await generateMetadata({
      searchParams: Promise.resolve({ view: "saved" }),
    });
    expect(savedMeta.title).toBe("Saved Collections — Wallroom");
    expect(firstOgImageUrl(savedMeta.openGraph?.images)).toBe("/api/og");
  });

  it("falls back gracefully without throwing for unresolvable ?wp=wh-404", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const meta = await generateMetadata({
      searchParams: Promise.resolve({ wp: "wh-404" }),
    });

    expect(meta.title).toBe("Wallroom — Curated 4K Wallpapers");
    expect(firstOgImageUrl(meta.openGraph?.images)).toBe("/api/og");
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: ["/api/og"],
    });
  });

  it("strips raw #id fallback titles when tags are missing", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("wallhaven.cc/api/v1/w/abc999")) {
        return makeJsonResponse({
          data: {
            id: "abc999",
            url: "https://wallhaven.cc/w/abc999",
            dimension_x: 2560,
            dimension_y: 1440,
            resolution: "2560x1440",
            path: "https://w.wallhaven.cc/full/ab/wallhaven-abc999.jpg",
            thumbs: {
              large: "https://th.wallhaven.cc/lg/ab/abc999.jpg",
            },
            tags: [],
          },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const meta = await generateMetadata({
      searchParams: Promise.resolve({ wp: "wh-abc999" }),
    });

    expect(meta.title).toBe("Wallhaven Wallpaper · 2K — Wallroom");
    expect(meta.description).toBe("2560 × 1440 · Wallhaven · Curated on Wallroom");
  });
});

describe("Dynamic OG Image Route (GET /api/og)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearResolvedWallpaperCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    clearResolvedWallpaperCache();
  });

  it("renders the default branded fallback card as 200 image/png with 1200x630 dimensions", async () => {
    const req = new NextRequest("https://wallroom.vercel.app/api/og");
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect(res.headers.get("cache-control")).toContain("s-maxage=604800");

    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });

  it("renders a 1200x630 progressive JPEG with 7-day s-maxage for /api/og?wp=wh-test123", async () => {
    const pngFixture = await makeTinyPngFixture({ r: 34, g: 88, b: 164 });

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("wallhaven.cc/api/v1/w/test123")) {
        return makeJsonResponse({
          data: {
            id: "test123",
            url: "https://wallhaven.cc/w/test123",
            dimension_x: 3840,
            dimension_y: 2160,
            resolution: "3840x2160",
            file_size: 1_500_000,
            path: "https://w.wallhaven.cc/full/te/wallhaven-test123.png",
            thumbs: {
              large: "https://th.wallhaven.cc/lg/te/test123.jpg",
              original: "https://th.wallhaven.cc/orig/te/test123.jpg",
            },
            tags: [{ id: 1, name: "ocean" }],
          },
        });
      }
      if (url === "https://w.wallhaven.cc/full/te/wallhaven-test123.png") {
        return new Response(new Uint8Array(pngFixture), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const req = new NextRequest(
      "https://wallroom.vercel.app/api/og?wp=wh-test123",
    );
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("s-maxage=604800");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");

    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });

  it("composites a 1200x630 4-tile moodboard collage JPEG for /api/og?board=<token>", async () => {
    const tileColors = [
      { id: "tile01", rgb: { r: 210, g: 55, b: 60 } },
      { id: "tile02", rgb: { r: 45, g: 165, b: 220 } },
      { id: "tile03", rgb: { r: 65, g: 185, b: 110 } },
      { id: "tile04", rgb: { r: 160, g: 95, b: 230 } },
    ];
    const fixtureByUrl = new Map<string, Buffer>();
    for (const tile of tileColors) {
      const png = await makeTinyPngFixture(tile.rgb);
      fixtureByUrl.set(`https://th.wallhaven.cc/orig/ti/${tile.id}.jpg`, png);
      fixtureByUrl.set(`https://th.wallhaven.cc/lg/ti/${tile.id}.jpg`, png);
      fixtureByUrl.set(`https://w.wallhaven.cc/full/ti/wallhaven-${tile.id}.png`, png);
    }

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      for (const tile of tileColors) {
        if (url.includes(`wallhaven.cc/api/v1/w/${tile.id}`)) {
          return makeJsonResponse({
            data: {
              id: tile.id,
              url: `https://wallhaven.cc/w/${tile.id}`,
              dimension_x: 3840,
              dimension_y: 2160,
              resolution: "3840x2160",
              file_size: 1_200_000,
              path: `https://w.wallhaven.cc/full/ti/wallhaven-${tile.id}.png`,
              thumbs: {
                large: `https://th.wallhaven.cc/lg/ti/${tile.id}.jpg`,
                original: `https://th.wallhaven.cc/orig/ti/${tile.id}.jpg`,
              },
              tags: [{ id: 1, name: "abstract" }],
            },
          });
        }
      }
      const fixture = fixtureByUrl.get(url);
      if (fixture) {
        return new Response(new Uint8Array(fixture), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const token = encodeSharedBoardParam(
      "Gallery Collage",
      tileColors.map((t) => makePin(`wh-${t.id}`, t.id)),
    );
    expect(token).toBeTruthy();

    const req = new NextRequest(
      `https://wallroom.vercel.app/api/og?board=${encodeURIComponent(token!)}`,
    );
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("s-maxage=604800");

    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);

    // Verify 2x2 tile quadrants & obsidian #0D0D10 center gutter pixels
    const { data, info } = await sharp(buf)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const rgbAt = (x: number, y: number) => {
      const idx = (y * info.width + x) * info.channels;
      return [data[idx], data[idx + 1], data[idx + 2]];
    };
    const [r0, g0, b0] = rgbAt(120, 120); // Top-left red tile
    expect(r0).toBeGreaterThan(150);
    expect(g0).toBeLessThan(100);
    const [r1, , b1] = rgbAt(900, 120); // Top-right cyan/blue tile
    expect(b1).toBeGreaterThan(150);
    expect(r1).toBeLessThan(100);
    const [, g2] = rgbAt(120, 450); // Bottom-left green tile
    expect(g2).toBeGreaterThan(140);
    const [r3, , b3] = rgbAt(900, 450); // Bottom-right purple tile
    expect(b3).toBeGreaterThan(170);
    expect(r3).toBeGreaterThan(110);
    const [gr, gg, gb] = rgbAt(600, 315); // Center obsidian gutter
    expect(gr).toBeLessThan(35);
    expect(gg).toBeLessThan(35);
    expect(gb).toBeLessThan(35);
    void b0;
  });

  it("falls back to candidate thumbUrl when primary image URL fails for /api/og?wp=...", async () => {
    const thumbFixture = await makeTinyPngFixture({ r: 40, g: 120, b: 90 });

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("wallhaven.cc/api/v1/w/fb1234")) {
        return makeJsonResponse({
          data: {
            id: "fb1234",
            url: "https://wallhaven.cc/w/fb1234",
            dimension_x: 3840,
            dimension_y: 2160,
            file_size: 1_500_000,
            path: "https://w.wallhaven.cc/full/fb/wallhaven-fb1234.jpg",
            thumbs: {
              large: "https://th.wallhaven.cc/lg/fb/fb1234.jpg",
              original: "https://th.wallhaven.cc/orig/fb/fb1234.jpg",
            },
            tags: [{ id: 1, name: "forest" }],
          },
        });
      }
      if (url === "https://w.wallhaven.cc/full/fb/wallhaven-fb1234.jpg") {
        return new Response("Upstream Error", { status: 503 });
      }
      if (url === "https://th.wallhaven.cc/orig/fb/fb1234.jpg") {
        return new Response(new Uint8Array(thumbFixture), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const req = new NextRequest("https://wallroom.vercel.app/api/og?wp=wh-fb1234");
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });

  it("composites a 3-tile gallery layout when 3 board items resolve", async () => {
    const tiles = [
      { id: "tr0001", rgb: { r: 200, g: 80, b: 60 } },
      { id: "tr0002", rgb: { r: 60, g: 180, b: 210 } },
      { id: "tr0003", rgb: { r: 90, g: 200, b: 100 } },
    ];
    const fixtureByUrl = new Map<string, Buffer>();
    for (const tile of tiles) {
      const png = await makeTinyPngFixture(tile.rgb);
      fixtureByUrl.set(`https://th.wallhaven.cc/orig/tr/${tile.id}.jpg`, png);
    }

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      for (const tile of tiles) {
        if (url.includes(`wallhaven.cc/api/v1/w/${tile.id}`)) {
          return makeJsonResponse({
            data: {
              id: tile.id,
              url: `https://wallhaven.cc/w/${tile.id}`,
              dimension_x: 3840,
              dimension_y: 2160,
              path: `https://w.wallhaven.cc/full/tr/wallhaven-${tile.id}.jpg`,
              thumbs: {
                large: `https://th.wallhaven.cc/lg/tr/${tile.id}.jpg`,
                original: `https://th.wallhaven.cc/orig/tr/${tile.id}.jpg`,
              },
              tags: [{ id: 1, name: "minimal" }],
            },
          });
        }
      }
      const fixture = fixtureByUrl.get(url);
      if (fixture) {
        return new Response(new Uint8Array(fixture), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const token = encodeSharedBoardParam(
      "Triptych",
      tiles.map((t) => makePin(`wh-${t.id}`, t.id)),
    );
    const req = new NextRequest(
      `https://wallroom.vercel.app/api/og?board=${encodeURIComponent(token!)}`,
    );
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });

  it("falls back cleanly to the branded PNG card when ?wp=wh-404 cannot be resolved", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const req = new NextRequest("https://wallroom.vercel.app/api/og?wp=wh-404");
    const res = await ogGet(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });
});
