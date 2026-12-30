import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DiscoveryCandidate, PinnedRecord } from "@/lib/types";
import {
  DIRECT_CORS_HOSTS,
  fetchImageBlobDirectOrProxy,
  isDirectCorsUrl,
} from "@/lib/directCors";
import {
  AI_SOURCE_HOST_PATTERNS,
  AI_TAG_PATTERNS,
  ALWAYS_BANNED_PATTERNS,
  BANNED_NAME_PATTERNS,
  MAX_IMAGE_BYTES,
  MIN_IMAGE_BYTES,
  NON_WALLPAPER_CATEGORY_PATTERNS,
  RAW_CAMERA_DUMP_TITLE_RE,
  SCREENSHOT_TAG_PATTERNS,
  detectMediaProfileFromQuery,
  hasScreenshotTag,
  inferWallhavenProfileFromTags,
  isAllowedImageContentType,
  isAllowedProxyUrl,
  isAllowedUnsplashTrackUrl,
  isBannedTitle,
  isSpaceQuery,
  isValidImageMagic,
  normalizeTypography,
  stripHtml,
} from "@/lib/discovery/filters";
import {
  clearResolvedWallpaperCache,
  resolveWallpaperByUid,
} from "@/lib/discovery/resolveWallpaper";
import {
  WALLHAVEN_COLOR_SWATCHES,
  WALLROOM_USER_AGENT,
  appendUnsplashUtm,
  buildRelaxedQueries,
  buildWallhavenQueryString,
  clearDiscoveryCache,
  clearWallhavenMetaCache,
  collectBlenderArtistsCandidates,
  collectClevelandCandidates,
  collectEsaCandidates,
  collectFlickrCandidates,
  collectKonachanCandidates,
  collectNasaCandidates,
  collectPexelsCandidates,
  collectPixabayCandidates,
  collectUnsplashCandidates,
  collectWikimediaCandidates,
  computeWallhavenAuditBudget,
  discoverWallpapers,
  fetchWallhavenMeta,
  getUnsplashRecentRequestCount,
  getWallhavenRecentRequestCount,
  getWallroomUserAgent,
  getWikimediaCooldownUntil,
  interleaveRoundRobin,
  isKonachanInCooldown,
  isPexelsInCooldown,
  isPixabayInCooldown,
  isUnsplashInCooldown,
  isWikimediaInCooldown,
  oklabPreScoreSwatches,
  resetProviderGovernors,
  snapToWallhavenColor,
} from "@/lib/discovery/providers";
import {
  blockEntry,
  hammingDistance,
  isEntryBlocked,
  loadBlocklist,
  loadPins,
  removePin,
  resetMemoryStorage,
  savePin,
  unblockEntry,
} from "@/lib/storage";
import { GET as proxyGet } from "@/app/api/proxy/route";
import { GET as discoverGet, POST as discoverPost } from "@/app/api/discover/route";
import { POST as trackDownloadPost } from "@/app/api/track-download/route";

describe("filters: isAllowedProxyUrl", () => {
  it("allows HTTPS URLs on all approved wallpaper CDNs", () => {
    const allowed = [
      "https://w.wallhaven.cc/full/ab/wallhaven-ab1234.jpg",
      "https://th.wallhaven.cc/lg/ab/ab1234.jpg",
      "https://upload.wikimedia.org/wikipedia/commons/1/12/Alpine_Dawn.jpg",
      "https://images-assets.nasa.gov/image/PIA25000/PIA25000~orig.jpg",
      "https://images.pexels.com/photos/12345/pexels-photo-12345.jpeg",
      "https://images.unsplash.com/photo-1234567890?w=3840&q=92&fm=jpg",
      "https://openaccess-cdn.clevelandart.org/1916.1034/1916.1034_print.jpg",
      "https://konachan.net/image/abc123/Konachan.com%20-%2012345.jpg",
      "https://konachan.com/image/abc123/Konachan.com%20-%2012345.png",
      "https://cdn.esawebb.org/archives/images/large/weic2623a.jpg",
      "https://cdn.esahubble.org/archives/images/large/heic2501a.jpg",
      "https://cdn.eso.org/images/large/eso2616d.jpg",
      "https://blenderartists.org/uploads/default/original/4X/a/b/c/render.jpeg",
      "https://cdn.pixabay.com/photo/2025/01/01/12/00/mountain-123456.jpg",
      "https://pixabay.com/get/g1234567890_1920.jpg",
      "https://live.staticflickr.com/65535/53123456789_abc_o.jpg",
    ];
    for (const raw of allowed) {
      const res = isAllowedProxyUrl(raw);
      expect(res.ok, `expected ${raw} to be allowed, got: ${res.reason}`).toBe(true);
      expect(res.url?.hostname).toBeTruthy();
    }
  });

  it("blocks HTTP, localhost, private/metadata IPs, arbitrary domains, credentials, and ports", () => {
    const blocked = [
      "http://w.wallhaven.cc/full/ab/wallhaven-ab1234.jpg",
      "http://upload.wikimedia.org/wikipedia/commons/a.jpg",
      "https://localhost/secret.jpg",
      "https://sub.localhost/secret.jpg",
      "https://127.0.0.1/secret.jpg",
      "https://[::1]/secret.jpg",
      "https://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/internal.png",
      "https://192.168.1.10/router.png",
      "https://evil.example.com/wallpaper.jpg",
      "https://raw.githubusercontent.com/dharmx/walls/main/calm/mist.png",
      "https://w.wallhaven.cc.evil.com/full/ab.jpg",
      "https://fake-w.wallhaven.cc/full/ab.jpg",
      "https://user:pass@w.wallhaven.cc/full/ab/wallhaven-ab1234.jpg",
      "https://user@images.unsplash.com/photo-1.jpg",
      "https://w.wallhaven.cc:8443/full/ab/wallhaven-ab1234.jpg",
      "https://w.wallhaven.cc:443/full/ab/wallhaven-ab1234.jpg",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "",
    ];
    for (const raw of blocked) {
      const res = isAllowedProxyUrl(raw);
      expect(res.ok, `expected ${raw} to be blocked`).toBe(false);
    }
  });

  it("validates Unsplash download tracking URLs strictly", () => {
    expect(
      isAllowedUnsplashTrackUrl("https://api.unsplash.com/photos/abc123/download?ixid=foo").ok,
    ).toBe(true);
    expect(isAllowedUnsplashTrackUrl("http://api.unsplash.com/photos/abc/download").ok).toBe(false);
    expect(isAllowedUnsplashTrackUrl("https://evil.com/photos/abc/download").ok).toBe(false);
    expect(isAllowedUnsplashTrackUrl("https://user:pw@api.unsplash.com/photos/abc/download").ok).toBe(
      false,
    );
  });
});

describe("filters: image magic bytes, content-types, and HTML stripping", () => {
  it("exposes expected size constants", () => {
    expect(MAX_IMAGE_BYTES).toBe(40 * 1024 * 1024);
    expect(MIN_IMAGE_BYTES).toBe(20_000);
  });

  it("accepts valid PNG, JPEG, and WebP headers", () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00,
      0x48,
    ]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
      0x20,
    ]);

    expect(isValidImageMagic(png)).toBe(true);
    expect(isValidImageMagic(jpeg)).toBe(true);
    expect(isValidImageMagic(webp)).toBe(true);
  });

  it("rejects HTML, SVG, JSON, and short buffers", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(isValidImageMagic(enc("<!DOCTYPE html><html><body>404</body></html>"))).toBe(false);
    expect(isValidImageMagic(enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(false);
    expect(isValidImageMagic(enc('{"error":"rate limited"}'))).toBe(false);
    expect(isValidImageMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(isValidImageMagic(new Uint8Array([]))).toBe(false);
  });

  it("checks allowed image content types and blocks SVG/HTML/JSON", () => {
    expect(isAllowedImageContentType("image/jpeg")).toBe(true);
    expect(isAllowedImageContentType("image/png; charset=binary")).toBe(true);
    expect(isAllowedImageContentType("image/webp")).toBe(true);
    expect(isAllowedImageContentType("application/octet-stream")).toBe(true);
    expect(isAllowedImageContentType(null)).toBe(true);
    expect(isAllowedImageContentType("image/svg+xml")).toBe(false);
    expect(isAllowedImageContentType("text/html; charset=utf-8")).toBe(false);
    expect(isAllowedImageContentType("application/json")).toBe(false);
  });

  it("strips HTML tags and decodes common entities", () => {
    expect(stripHtml('<a href="https://example.org">Jane &amp; John &copy; 2026</a>')).toBe(
      "Jane & John © 2026",
    );
    expect(stripHtml("  <b>CC BY-SA 4.0</b> &mdash; Wiki&#39;s Featured  ")).toBe(
      "CC BY-SA 4.0 — Wiki's Featured",
    );
    expect(stripHtml("")).toBe("");
  });
});

describe("filters: BANNED_NAME_PATTERNS & AI_TAG_PATTERNS", () => {
  it("catches AI, logo, anime, car, and portrait junk", () => {
    const bannedTitles = [
      "midjourney_cyberpunk_city.png",
      "stable-diffusion-forest-4k.jpg",
      "ai_generated_mountains.png",
      "archlinux-minimal-logo.png",
      "brand-logo-dark.jpg",
      "porsche-911-gt3-night.jpg",
      "hatsune-miku-neon.png",
      "phone-vertical-wallpaper-1080x1920.jpg",
      "portrait-study-minimal.jpg",
    ];
    for (const title of bannedTitles) {
      expect(BANNED_NAME_PATTERNS.test(title), `expected banned match for "${title}"`).toBe(true);
    }

    const aiTags = [
      "AI Generated",
      "ai art",
      "Midjourney",
      "Stable Diffusion",
      "DALL-E 3",
      "ComfyUI",
      "Flux.1",
      "Flux Pro",
      "Generative AI",
    ];
    for (const tag of aiTags) {
      expect(AI_TAG_PATTERNS.test(tag), `expected AI tag match for "${tag}"`).toBe(true);
    }
  });

  it("allows clean landscape, astronomy, and architecture titles & tags", () => {
    const cleanTitles = [
      "Nordic Twilight Fjord 4K",
      "Misty Alpine Lake at Dawn",
      "Webb Carina Nebula Cliffs",
      "Kyoto Cedar Courtyard Rain",
      "Minimalist Brutalist Concrete Shadow",
      "Sumi-e Mountain Ink Wash Parchment",
    ];
    for (const title of cleanTitles) {
      expect(BANNED_NAME_PATTERNS.test(title), `unexpected banned match for "${title}"`).toBe(false);
    }

    const cleanTags = ["landscape", "minimalism", "astronomy", "architecture", "watercolor"];
    for (const tag of cleanTags) {
      expect(AI_TAG_PATTERNS.test(tag), `unexpected AI match for "${tag}"`).toBe(false);
    }
  });
});

describe("providers: oklabPreScoreSwatches", () => {
  it("ranks palette-matching dark swatches much higher than clashing bright swatches", () => {
    const oledPalette = ["#000000", "#080912", "#6775e4", "#8c5cd6", "#00d4ff"];
    const matching = ["#010104", "#060812", "#0c0f20", "#5d6de0", "#08c7ee"];
    const clashing = ["#fff4cc", "#ff9900", "#88cc00", "#f0e8d0", "#ffdd33"];

    const matchScore = oklabPreScoreSwatches(matching, oledPalette, [0.04, 0.34]);
    const clashScore = oklabPreScoreSwatches(clashing, oledPalette, [0.04, 0.34]);

    expect(matchScore).toBeGreaterThan(80);
    expect(clashScore).toBeLessThan(20);
    expect(matchScore - clashScore).toBeGreaterThan(65);
  });

  it("ranks light parchment swatches higher than pure dark swatches for light polarity", () => {
    const lightPalette = ["#f8f1ee", "#f3efe2", "#ede4df", "#8f3d38", "#c59e74"];
    const matching = ["#f6efe8", "#efe9de", "#e7dcd5", "#94423c", "#bfa07a"];
    const darkClash = ["#000000", "#05070e", "#00e5ff", "#111528", "#0022ff"];

    const matchScore = oklabPreScoreSwatches(matching, lightPalette, [0.54, 0.94]);
    const clashScore = oklabPreScoreSwatches(darkClash, lightPalette, [0.54, 0.94]);

    expect(matchScore).toBeGreaterThan(75);
    expect(clashScore).toBeLessThan(20);
  });

  it("returns neutral 62 fallback when swatches are empty", () => {
    expect(oklabPreScoreSwatches([], ["#000000", "#6775e4"])).toBe(62);
  });
});

describe("providers: interleaveRoundRobin", () => {
  const makeCand = (uid: string, provider: DiscoveryCandidate["provider"]): DiscoveryCandidate => ({
    uid,
    title: uid,
    filename: `${uid}.jpg`,
    url: `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
    thumbUrl: `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
    provider,
    resolutionHint: "3840x2160",
    preScore: 80,
  });

  it("balances buckets fairly in round-robin order and respects limit", () => {
    const wh = [makeCand("wh-1", "wallhaven"), makeCand("wh-2", "wallhaven"), makeCand("wh-3", "wallhaven")];
    const wm = [makeCand("wm-1", "wikimedia"), makeCand("wm-2", "wikimedia")];
    const nasa = [makeCand("nasa-1", "nasa"), makeCand("nasa-2", "nasa")];

    const result = interleaveRoundRobin([wh, wm, nasa], { limit: 5 });
    expect(result.map((c) => c.uid)).toEqual(["wh-1", "wm-1", "nasa-1", "wh-2", "wm-2"]);
  });

  it("skips duplicate UIDs and excludeUids", () => {
    const b1 = [makeCand("wh-1", "wallhaven"), makeCand("wh-2", "wallhaven"), makeCand("wh-3", "wallhaven")];
    const b2 = [makeCand("wh-1", "wikimedia"), makeCand("wm-2", "wikimedia"), makeCand("wm-3", "wikimedia")];

    const result = interleaveRoundRobin([b1, b2], {
      limit: 10,
      excludeUids: new Set(["wh-2", "wm-3"]),
    });
    expect(result.map((c) => c.uid)).toEqual(["wh-1", "wm-2", "wh-3"]);
  });
});

describe("storage: pins, blocklist, and 64-bit dHash Hamming detection", () => {
  beforeEach(() => {
    resetMemoryStorage();
  });

  it("saves, updates, sorts, and removes pins", async () => {
    const p1: PinnedRecord = {
      uid: "wh-111",
      name: "First Pin",
      dhash: "0123456789abcdef",
      themeId: "oled-continuum",
      provider: "wallhaven",
      savedAt: 1000,
    };
    const p2: PinnedRecord = {
      uid: "wm-222",
      name: "Second Pin",
      dhash: "fedcba9876543210",
      themeId: "caelestia",
      provider: "wikimedia",
      savedAt: 2000,
    };

    await savePin(p1);
    await savePin(p2);
    let pins = await loadPins();
    expect(pins.map((p) => p.uid)).toEqual(["wm-222", "wh-111"]);

    // Upsert existing UID
    await savePin({ ...p1, name: "Updated First Pin", savedAt: 3000 });
    pins = await loadPins();
    expect(pins).toHaveLength(2);
    expect(pins[0].uid).toBe("wh-111");
    expect(pins[0].name).toBe("Updated First Pin");

    await removePin("wh-111");
    pins = await loadPins();
    expect(pins.map((p) => p.uid)).toEqual(["wm-222"]);
  });

  it("blocks and unblocks by UID and detects perceptual dHash similarity <= 8 bits", async () => {
    const baseHash = "0000000000000000";
    // Flip 8 bits across BOTH upper 32 bits and lower 32 bits: 0x0f00_0000_0000_000f -> 8 bits set
    const dist8Hash = "0f0000000000000f";
    // Flip 9 bits: 0x1f00_0000_0000_000f -> 9 bits set
    const dist9Hash = "1f0000000000000f";

    expect(hammingDistance(baseHash, dist8Hash)).toBe(8);
    expect(hammingDistance(baseHash, dist9Hash)).toBe(9);

    const bl = await blockEntry({ uid: "wh-bad", dhash: baseHash });
    expect(bl.uids).toContain("wh-bad");
    expect(bl.dhashes).toContain(baseHash);

    const reloaded = await loadBlocklist();
    expect(isEntryBlocked(reloaded, { uid: "wh-bad" })).toBe(true);
    expect(isEntryBlocked(reloaded, { uid: "wh-other", dhash: dist8Hash })).toBe(true);
    expect(isEntryBlocked(reloaded, { uid: "wh-other", dhash: dist9Hash })).toBe(false);

    // Unblocking a linked UID removes both UID and its linked dHash
    const afterUidUnblock = await unblockEntry({ uid: "wh-bad" });
    expect(isEntryBlocked(afterUidUnblock, { uid: "wh-bad" })).toBe(false);
    expect(isEntryBlocked(afterUidUnblock, { dhash: dist8Hash })).toBe(false);

    // Standalone dHash blocking and unblocking works independently
    await blockEntry({ dhash: baseHash });
    expect(isEntryBlocked(await loadBlocklist(), { dhash: dist8Hash })).toBe(true);
    const afterHashUnblock = await unblockEntry({ dhash: baseHash });
    expect(isEntryBlocked(afterHashUnblock, { dhash: dist8Hash })).toBe(false);
  });
});

describe("API routes: /api/proxy and /api/discover hardening", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
  });

  it("/api/proxy rejects missing URL (400), disallowed hosts (403), and non-image magic bytes (415)", async () => {
    const resMissing = await proxyGet(new NextRequest("http://localhost/api/proxy"));
    expect(resMissing.status).toBe(400);

    const resSsrf = await proxyGet(
      new NextRequest("http://localhost/api/proxy?url=http%3A%2F%2F169.254.169.254%2Flatest"),
    );
    expect(resSsrf.status).toBe(403);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html><body>Not an image</body></html>", {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      }),
    );
    const resBadMagic = await proxyGet(
      new NextRequest(
        "http://localhost/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.jpg",
      ),
    );
    expect(resBadMagic.status).toBe(415);
  });

  it("/api/proxy streams valid PNG bytes without AVIF Accept and enforces same-origin CORS headers", async () => {
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x01, 0x02, 0x03, 0x04,
    ]);
    let sentAcceptHeader = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const h = new Headers(init?.headers);
      sentAcceptHeader = h.get("accept") ?? "";
      return new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png", "content-length": String(pngBytes.byteLength) },
      });
    });

    // No Origin header -> omits Access-Control-Allow-Origin (never '*')
    const res = await proxyGet(
      new NextRequest(
        "http://localhost/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.png",
      ),
    );
    expect(res.status).toBe(200);
    expect(sentAcceptHeader).not.toContain("image/avif");
    expect(sentAcceptHeader).toContain("image/webp");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toContain("Origin");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body).toEqual(pngBytes);

    // Same-origin Origin header -> echoes validated same-origin
    const resSameOrigin = await proxyGet(
      new NextRequest(
        "https://wallroom.app/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.png",
        { headers: { origin: "https://wallroom.app" } },
      ),
    );
    expect(resSameOrigin.status).toBe(200);
    expect(resSameOrigin.headers.get("access-control-allow-origin")).toBe("https://wallroom.app");

    // Cross-origin Origin header -> 403 Forbidden
    const resCrossOrigin = await proxyGet(
      new NextRequest(
        "https://wallroom.app/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.png",
        { headers: { origin: "https://evil.example.com" } },
      ),
    );
    expect(resCrossOrigin.status).toBe(403);

    // Cross-site Referer header -> 403 Forbidden
    const resCrossReferer = await proxyGet(
      new NextRequest(
        "https://wallroom.app/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.png",
        { headers: { referer: "https://evil.example.com/hotlink.html" } },
      ),
    );
    expect(resCrossReferer.status).toBe(403);
  });

  it("discoverWallpapers degrades gracefully with warnings when one provider fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc")) {
        return new Response("Rate Limited", { status: 429, statusText: "Too Many Requests" });
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "1": {
                  title: "File:Nordic_Alpine_Lake_Dawn.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/a/aa/Nordic_Alpine_Lake_Dawn.jpg",
                      thumburl:
                        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/aa/Nordic_Alpine_Lake_Dawn.jpg/640px-Nordic_Alpine_Lake_Dawn.jpg",
                      descriptionurl:
                        "https://commons.wikimedia.org/wiki/File:Nordic_Alpine_Lake_Dawn.jpg",
                      width: 4096,
                      height: 2304,
                      size: 3_200_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: '<a href="#">Ansel Test</a>' },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const out = await discoverWallpapers({
      palette: ["#000000", "#6775e4"],
      polarity: "dark",
      sources: ["wallhaven", "wikimedia"],
      limit: 8,
    });

    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0].provider).toBe("wikimedia");
    expect(out.candidates[0].attribution).toBe("Ansel Test");
    expect(out.candidates[0].license).toBe("CC BY-SA 4.0");
    expect(out.warnings.some((w) => w.includes("wallhaven"))).toBe(true);
  });

  it("/api/discover validates POST payload & serves GET health check", async () => {
    const badReq = new NextRequest("http://localhost/api/discover", {
      method: "POST",
      body: "{not valid json",
      headers: { "content-type": "application/json" },
    });
    const badRes = await discoverPost(badReq);
    expect(badRes.status).toBe(400);

    const healthRes = await discoverGet(new NextRequest("http://localhost/api/discover?health=1"));
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.keyedProvidersAvailable).toBeDefined();
  });
});

describe("filters: expanded anti-AI, space routing, and query-aware isBannedTitle", () => {
  it("detects expanded 2025/2026 AI/upscaler tags and AI generator host domains without false positives", () => {
    const newAiTerms = [
      "SDXL",
      "Ideogram 2.0",
      "Ideogram AI",
      "Recraft v3",
      "Recraft AI",
      "Krea AI",
      "OpenAI Sora",
      "Sora AI",
      "Adobe Firefly",
      "Firefly AI",
      "Flux.1",
      "Flux.2",
      "Flux Dev",
      "Flux Schnell",
      "Flux Kontext",
      "DreamShaper",
      "Artbreeder",
      "CivitAI",
      "SeaArt",
      "NightCafe",
      "Playground AI",
      "Pony Diffusion",
      "Illustrious XL",
      "NoobAI",
      "Animagine",
      "NAI Diffusion",
      "Automatic1111",
      "A1111",
      "InvokeAI",
      "GPT-Image",
      "Imagen 3",
      "Imagen 4",
      "txt2img",
      "img2img",
      "AI upscaled",
      "Topaz Gigapixel",
      "Gigapixel AI",
      "waifu2x",
      "RealESRGAN",
      "Real-ESRGAN",
      "esrgan",
      "Upscayl",
      "Magnific AI",
      "SUPIR",
      "4x-UltraSharp",
    ];
    for (const term of newAiTerms) {
      expect(AI_TAG_PATTERNS.test(term), `expected AI_TAG_PATTERNS match for "${term}"`).toBe(true);
    }

    // Must NOT false-positive on Japanese names, nature terms, physics, kanji, or martial art phrases
    const nonAiTerms = [
      "Sora",
      "Firefly",
      "Ai Hoshino",
      "Ai",
      "magnetic flux",
      "influx",
      "ideogram",
      "recraft",
      "upscaled",
      "Krea",
      "Samurai Art",
      "Bonsai Art",
    ];
    for (const term of nonAiTerms) {
      expect(AI_TAG_PATTERNS.test(term), `unexpected AI false-positive for "${term}"`).toBe(false);
    }

    const aiHosts = [
      "https://civitai.com/images/123456",
      "https://www.midjourney.com/jobs/abc",
      "https://lexica.art/prompt/xyz",
      "https://prompthero.com/prompt/1",
      "https://leonardo.ai/img/2",
      "https://playground.com/post/3",
      "https://nightcafe.studio/creation/4",
      "https://seaart.ai/explore/5",
      "https://tensor.art/images/6",
      "https://openart.ai/discovery/7",
      "https://ideogram.ai/g/8",
      "https://krea.ai/asset/9",
      "https://artbreeder.com/i?k=10",
      "https://prompthunt.com/prompt/11",
      "https://pixai.art/artwork/123",
      "https://yodayo.com/posts/456",
      "https://moescape.ai/posts/789",
      "https://shakker.ai/image/1",
      "https://liblib.art/modelinfo/2",
      "https://tusiart.com/work/3",
      "https://mage.space/c/4",
      "https://sora.com/g/5",
      "https://recraft.ai/projects/6",
      "https://firefly.adobe.com/generate/7",
      "https://blackforestlabs.ai/showcase/8",
    ];
    for (const host of aiHosts) {
      expect(AI_SOURCE_HOST_PATTERNS.test(host), `expected AI host match for "${host}"`).toBe(true);
    }
    expect(AI_SOURCE_HOST_PATTERNS.test("https://unsplash.com/photos/abc")).toBe(false);
    expect(NON_WALLPAPER_CATEGORY_PATTERNS.test("Maps of Europe|Diagrams")).toBe(true);
    expect(NON_WALLPAPER_CATEGORY_PATTERNS.test("Quality images|Mountains of Norway")).toBe(false);
    // Personality rights & Computer-generated no longer over-block street photos & Blender renders
    expect(NON_WALLPAPER_CATEGORY_PATTERNS.test("Personality rights|Street photography")).toBe(false);
    expect(NON_WALLPAPER_CATEGORY_PATTERNS.test("Computer-generated images|Blender")).toBe(false);
    expect(ALWAYS_BANNED_PATTERNS.test("shutterstock_mountain_4k.jpg")).toBe(true);
    expect(ALWAYS_BANNED_PATTERNS.test("Alpine_Glass_Pass.jpg")).toBe(false);
    // Classical museum masterpieces are NEVER blocked by soft-spam filters
    expect(isBannedTitle("Girl with a Pearl Earring", false, "")).toBe(false);
    expect(isBannedTitle("Woman with a Parasol", false, "")).toBe(false);
    expect(isBannedTitle("Lady with an Ermine", false, "")).toBe(false);
  });

  it("isSpaceQuery matches space/astronomy queries and rejects non-space queries", () => {
    const spaceQueries = [
      "webb nebula",
      "milky way",
      "aurora borealis",
      "deep space",
      "saturn rings",
      "earth from iss",
      "night sky alpine",
      "hubble galaxy",
      "lunar eclipse",
    ];
    for (const q of spaceQueries) {
      expect(isSpaceQuery(q), `expected space query true for "${q}"`).toBe(true);
    }

    const nonSpaceQueries = [
      "misty forest",
      "brutalist architecture",
      "brutalist concrete",
      "tokyo rain",
      "alpine sunset",
      "kyoto cedar temple",
      "ocean waves minimal",
      "",
    ];
    for (const q of nonSpaceQueries) {
      expect(isSpaceQuery(q), `expected space query false for "${q}"`).toBe(false);
    }
  });

  it("query-aware isBannedTitle allows explicit user searches while always blocking AI/NSFW/watermarks", () => {
    // Empty query blocks soft spam tokens to keep default feeds clean
    expect(isBannedTitle("porsche-911-gt3-night.jpg", false, "")).toBe(true);
    expect(isBannedTitle("Elden Ring Erdtree 4K", false, "")).toBe(true);

    // Explicit matching userQuery allows the requested subject
    expect(isBannedTitle("porsche-911-gt3-night.jpg", false, "porsche")).toBe(false);
    expect(isBannedTitle("Porsche 911 Sports Car", false, "porsche")).toBe(false);
    expect(isBannedTitle("Elden Ring Erdtree 4K", false, "elden ring")).toBe(false);
    expect(isBannedTitle("StarWars X-Wing Night", false, "star wars")).toBe(false);

    // Non-requested spam inside another query is still blocked
    expect(isBannedTitle("Anime Girl Misty Forest", false, "misty forest")).toBe(true);
    expect(isBannedTitle("Ferrari 488 Track", false, "porsche")).toBe(true);

    // Always-banned categories (AI, NSFW, watermarks, portrait dims) remain blocked even with matching query
    expect(isBannedTitle("Porsche 911 AI Generated", false, "porsche")).toBe(true);
    expect(isBannedTitle("Porsche 911 Shutterstock Watermark", false, "porsche")).toBe(true);
    expect(isBannedTitle("Anime Bikini Beach", false, "anime")).toBe(true);
    expect(isBannedTitle("Porsche 911 1080x1920", false, "porsche")).toBe(true);
    expect(isBannedTitle("Porsche 911 1080x1920", true, "porsche")).toBe(false);
  });
});

describe("providers: anti-AI auditing, smart NASA routing, Wikimedia EXIF, pagination & 2K", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
  });

  it("routes NASA only for space queries or explicit NASA-only source selection", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("images-api.nasa.gov/search")) {
        return new Response(
          JSON.stringify({
            collection: {
              items: [
                {
                  href: "https://images-assets.nasa.gov/image/PIA25000/collection.json",
                  data: [
                    {
                      nasa_id: "PIA25000",
                      title: "NASA: Carina Nebula Cosmic Cliffs",
                      center: "STScI",
                      date_created: "2022-07-12T00:00:00Z",
                    },
                  ],
                  links: [
                    {
                      rel: "preview",
                      href: "https://images-assets.nasa.gov/image/PIA25000/PIA25000~thumb.jpg",
                    },
                  ],
                },
                {
                  href: "https://images-assets.nasa.gov/image/NHQ100/collection.json",
                  data: [
                    {
                      nasa_id: "NHQ100",
                      title: "Administrator Press Briefing Ceremony",
                      center: "HQ",
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("images-assets.nasa.gov/image/PIA25000/collection.json")) {
        return new Response(
          JSON.stringify(["https://images-assets.nasa.gov/image/PIA25000/PIA25000~orig.jpg"]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    // Non-space queries must NOT invoke NASA even when sources includes "nasa"
    await discoverWallpapers({
      query: "misty forest",
      nasaQuery: "misty forest",
      sources: ["wallhaven", "wikimedia", "nasa"],
      limit: 12,
    });
    expect(requestedUrls.some((u) => u.includes("images-api.nasa.gov"))).toBe(false);

    requestedUrls.length = 0;
    await discoverWallpapers({
      query: "brutalist architecture",
      nasaQuery: "brutalist architecture",
      sources: ["wallhaven", "wikimedia", "nasa"],
      limit: 12,
    });
    expect(requestedUrls.some((u) => u.includes("images-api.nasa.gov"))).toBe(false);

    // Space query MUST invoke NASA and filter press/ceremony titles cleanly
    requestedUrls.length = 0;
    const spaceRes = await discoverWallpapers({
      query: "webb nebula",
      sources: ["wallhaven", "wikimedia", "nasa"],
      limit: 12,
    });
    expect(requestedUrls.some((u) => u.includes("images-api.nasa.gov"))).toBe(true);
    expect(spaceRes.enabledProviders).toContain("nasa");
    expect(spaceRes.candidates).toHaveLength(1);
    expect(spaceRes.candidates[0].provider).toBe("nasa");
    expect(spaceRes.candidates[0].title).toBe("Carina Nebula Cosmic Cliffs");
    expect(spaceRes.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(1);
  });

  it("audits Wallhaven candidates against AI tags & AI source hosts, sets pre-AI provenance, and builds clean tag titles", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "clean1",
                path: "https://w.wallhaven.cc/full/cl/wallhaven-clean1.jpg",
                url: "https://wallhaven.cc/w/clean1",
                file_size: 2_800_000,
                favorites: 240,
                colors: ["#263238", "#455a64", "#78909c"],
                resolution: "4096x2304",
                dimension_x: 4096,
                dimension_y: 2304,
                thumbs: { large: "https://th.wallhaven.cc/lg/cl/clean1.jpg" },
              },
              {
                id: "aitag2",
                path: "https://w.wallhaven.cc/full/ai/wallhaven-aitag2.jpg",
                url: "https://wallhaven.cc/w/aitag2",
                file_size: 2_400_000,
                favorites: 180,
                colors: ["#1a237e", "#283593"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                thumbs: { large: "https://th.wallhaven.cc/lg/ai/aitag2.jpg" },
              },
              {
                id: "aisrc3",
                path: "https://w.wallhaven.cc/full/as/wallhaven-aisrc3.jpg",
                url: "https://wallhaven.cc/w/aisrc3",
                file_size: 2_200_000,
                favorites: 150,
                colors: ["#212121", "#424242"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                thumbs: { large: "https://th.wallhaven.cc/lg/as/aisrc3.jpg" },
              },
              {
                id: "lowdn4",
                path: "https://w.wallhaven.cc/full/ld/wallhaven-lowdn4.jpg",
                url: "https://wallhaven.cc/w/lowdn4",
                file_size: 290_000, // ~34 KB/MP at 4K -> dropped by density pre-filter
                favorites: 50,
                colors: ["#8899aa", "#aabbcc"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                thumbs: { large: "https://th.wallhaven.cc/lg/ld/lowdn4.jpg" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/clean1")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "4K" }, { name: "mountains" }, { name: "mist" }, { name: "forest" }],
              source: "https://unsplash.com/photos/mountain-mist",
              uploader: { username: "alpine_curated" },
              created_at: "2019-08-15 11:20:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/aitag2")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "mountains" }, { name: "midjourney" }, { name: "comfyui" }],
              source: "",
              created_at: "2024-03-10 09:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/aisrc3")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "cyberpunk" }, { name: "cityscape" }],
              source: "https://civitai.com/images/998877",
              created_at: "2024-05-01 12:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "misty mountains",
      sources: ["wallhaven"],
      tone: "any",
      strictAiFilter: true,
      limit: 12,
    });

    expect(res.candidates).toHaveLength(1);
    const cand = res.candidates[0];
    expect(cand.uid).toBe("wh-clean1");
    expect(cand.title).toBe("Mountains · Mist · Forest");
    expect(cand.fileSize).toBe(2_800_000);
    expect(cand.provenance?.createdYear).toBe(2019);
    expect(cand.provenance?.isPreAiEra).toBe(true);
    expect(cand.provenance?.tagsVerified).toBe(true);
    expect(res.filteredStats?.aiBlocked).toBe(2);
    expect(res.filteredStats?.lowResOrDensity).toBe(1);

    // Direct fetchWallhavenMeta check: hits LRU cache without extra fetch
    const cachedMeta = await fetchWallhavenMeta("aisrc3");
    expect(cachedMeta.isAi).toBe(true);
    expect(cachedMeta.source).toContain("civitai.com");
  });

  it("Wikimedia CirrusSearch filters NSFW/map/diagram/AI categories, extracts Camera EXIF, and marks Quality images as isHumanJuried", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "101": {
                  title: "File:Dolomites_Autumn_Alpenglow_Sunrise.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/1/11/Dolomites_Autumn_Alpenglow_Sunrise.jpg",
                      thumburl:
                        "https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Dolomites_Autumn_Alpenglow_Sunrise.jpg/640px-Dolomites.jpg",
                      descriptionurl:
                        "https://commons.wikimedia.org/wiki/File:Dolomites_Autumn_Alpenglow_Sunrise.jpg",
                      width: 5120,
                      height: 2880,
                      size: 6_400_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "<span>Elena Rossi</span>" },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        Categories: { value: "Quality images|Mountains of Italy|Sunrise" },
                        ImageDescription: { value: "Alpenglow over the Dolomites peaks" },
                      },
                      metadata: [
                        { name: "Make", value: "NIKON CORPORATION" },
                        { name: "Model", value: "NIKON D850" },
                        { name: "DateTimeOriginal", value: "2020:10:12 06:45:11" },
                      ],
                    },
                  ],
                },
                "102": {
                  title: "File:Geological_Map_of_Alps.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/2/22/Geological_Map_of_Alps.jpg",
                      width: 4000,
                      height: 2250,
                      size: 3_000_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "Maps of Europe|Diagrams" },
                      },
                    },
                  ],
                },
                "103": {
                  title: "File:Midjourney_Alps_Synth.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/3/33/Midjourney_Alps_Synth.jpg",
                      width: 4000,
                      height: 2250,
                      size: 3_000_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "AI-generated images|Alps" },
                      },
                    },
                  ],
                },
                "104": {
                  title: "File:Art_Figure_Study_Alps.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/4/44/Art_Figure_Study_Alps.jpg",
                      width: 4000,
                      height: 2250,
                      size: 3_000_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "Nudity|Personality rights" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "dolomites sunrise",
      sources: ["wikimedia"],
      limit: 10,
    });

    expect(requestedUrls[0]).toContain("incategory%3AQuality_images");
    expect(requestedUrls[0]).toContain("iiprop=url%7Csize%7Cmime%7Cextmetadata%7Cmetadata");
    expect(res.candidates).toHaveLength(1);

    const cand = res.candidates[0];
    expect(cand.title).toBe("Dolomites Autumn Alpenglow Sunrise");
    expect(cand.provenance?.camera).toBe("NIKON D850");
    expect(cand.provenance?.isHumanJuried).toBe(true);
    expect(cand.provenance?.isPreAiEra).toBe(true);
    expect(cand.provenance?.createdYear).toBe(2020);
    expect(res.filteredStats?.aiBlocked).toBeGreaterThanOrEqual(1);
    expect(res.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(2);
  });

  it("supports pagination page and minResolution '2k' across providers and /api/discover", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "qhd001",
                path: "https://w.wallhaven.cc/full/qh/wallhaven-qhd001.jpg",
                url: "https://wallhaven.cc/w/qhd001",
                file_size: 1_200_000,
                favorites: 90,
                colors: ["#102030", "#304050"],
                resolution: "2560x1440",
                dimension_x: 2560,
                dimension_y: 1440,
                thumbs: { large: "https://th.wallhaven.cc/lg/qh/qhd001.jpg" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "201": {
                  title: "File:Nordic_Fjord_2K_View.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/5/55/Nordic_Fjord_2K_View.jpg",
                      width: 2560,
                      height: 1440,
                      size: 1_400_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        LicenseShortName: { value: "CC BY 4.0" },
                        Categories: { value: "Quality images" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const req = new NextRequest("http://localhost/api/discover", {
      method: "POST",
      body: JSON.stringify({
        query: "nordic fjord",
        sources: ["wallhaven", "wikimedia"],
        tone: "any",
        minResolution: "2k",
        page: 3,
        strictAiFilter: false,
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await discoverPost(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.page).toBe(3);
    expect(json.candidates).toHaveLength(2);
    expect(json.candidates.map((c: DiscoveryCandidate) => c.resolutionHint)).toEqual([
      "2560x1440",
      "2560x1440",
    ]);

    const whUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search")) ?? "";
    expect(whUrl).toContain("atleast=2560x1440");
    expect(whUrl).toContain("page=3");
    expect(whUrl).toContain("sorting=relevance");
    expect(whUrl).not.toContain("colors=");

    const wmUrl = requestedUrls.find((u) => u.includes("commons.wikimedia.org")) ?? "";
    expect(wmUrl).toContain("gsroffset=40");
    expect(wmUrl).toContain("filew%3A%3E2520");
  });

  it("handles Wallhaven 429 soft rate-limit on detail audit, preserves OLED black low-density JPEGs, and stops palette hijacking on keyword search", async () => {
    let metaCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "sun001",
                path: "https://w.wallhaven.cc/full/su/wallhaven-sun001.jpg",
                url: "https://wallhaven.cc/w/sun001",
                file_size: 3_400_000,
                favorites: 320,
                // Bright sunlit palette that would have been crushed by a default dark palette
                colors: ["#f5f0e6", "#d8c7a8", "#87b5e8", "#5080b0"],
                resolution: "5120x2880",
                dimension_x: 5120,
                dimension_y: 2880,
                thumbs: { large: "https://th.wallhaven.cc/lg/su/sun001.jpg" },
              },
              {
                id: "oled02",
                path: "https://w.wallhaven.cc/full/ol/wallhaven-oled02.jpg",
                url: "https://wallhaven.cc/w/oled02",
                // Low KB/MP (~35 KB/MP) at 4K, but pure #000000 OLED black -> preserved!
                file_size: 300_000,
                favorites: 15,
                colors: ["#000000", "#020204", "#08080c"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                thumbs: { large: "https://th.wallhaven.cc/lg/ol/oled02.jpg" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/w/")) {
        metaCalls++;
        return new Response("Too Many Requests", { status: 429, statusText: "Too Many Requests" });
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "sunlit alpine meadow",
      // Legacy dark palette present, but tone is undefined -> keyword relevance must NOT be hijacked
      palette: ["#000000", "#080912", "#6775e4"],
      sources: ["wallhaven"],
      strictAiFilter: true,
      limit: 10,
    });

    // Soft 429 on detail lookup does not fail search; both candidates preserved
    expect(res.warnings).toHaveLength(0);
    expect(res.candidates).toHaveLength(2);
    // Bright sunlit top-ranked 5K image leads over low-fav dark image
    expect(res.candidates[0].uid).toBe("wh-sun001");
    expect(res.candidates[0].preScore).toBeGreaterThan(res.candidates[1].preScore);
    expect(res.candidates[1].uid).toBe("wh-oled02");
    expect(res.candidates[0].provenance?.tagsVerified).toBe(false);
    expect(metaCalls).toBeGreaterThanOrEqual(1);
  });

  it("GET /api/discover parses tone, colorHex, minResolution, page, and strictAiFilter cleanly", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "get001",
                path: "https://w.wallhaven.cc/full/ge/wallhaven-get001.jpg",
                url: "https://wallhaven.cc/w/get001",
                file_size: 1_500_000,
                favorites: 80,
                colors: ["#000000", "#112233"],
                resolution: "2560x1440",
                dimension_x: 2560,
                dimension_y: 1440,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverGet(
      new NextRequest(
        "http://localhost/api/discover?q=minimal&sources=wallhaven&tone=oled&colorHex=112233&minResolution=2k&page=2&strictAiFilter=false",
      ),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.page).toBe(2);
    expect(json.candidates).toHaveLength(1);

    const whUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search")) ?? "";
    expect(whUrl).toContain(`colors=${snapToWallhavenColor("112233")}`);
    expect(whUrl).toContain("atleast=2560x1440");
    expect(whUrl).toContain("page=2");
    expect(requestedUrls.some((u) => u.includes("/api/v1/w/"))).toBe(false);
  });

  it("buildRelaxedQueries strips filler words and never relaxes multi-word queries to bare modifiers or years", () => {
    expect(buildRelaxedQueries("misty alpine mountains 4k wallpaper")).toEqual([
      "misty alpine mountains",
      "misty mountains",
      "alpine mountains",
      "mountains",
    ]);
    expect(buildRelaxedQueries("webb deep space nebula")).toEqual([
      "webb deep space nebula",
      "webb nebula",
      "space nebula",
      "nebula",
    ]);
    expect(buildRelaxedQueries("blade runner 2049")).not.toContain("2049");
    expect(buildRelaxedQueries("blade runner 2049")).toContain("blade runner");
    expect(buildRelaxedQueries("tokyo night")).toEqual(["tokyo night"]);
    expect(buildRelaxedQueries("forest dark")).toEqual(["forest dark"]);
    expect(buildRelaxedQueries("abstract minimal")).toEqual(["abstract minimal"]);
    expect(buildRelaxedQueries("tokyo")).toEqual(["tokyo"]);
    expect(buildRelaxedQueries("")).toEqual([]);
  });
});

describe("multi-profile discovery, color snapping, Konachan, Cleveland Museum, and /api/track-download", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
  });

  it("detectMediaProfileFromQuery routes anime, art, digital, and photo accurately", () => {
    expect(detectMediaProfileFromQuery("studio ghibli landscape")).toBe("anime");
    expect(detectMediaProfileFromQuery("Frieren night sky")).toBe("anime");
    expect(detectMediaProfileFromQuery("Violet Evergarden")).toBe("anime");
    expect(detectMediaProfileFromQuery("Makoto Shinkai clouds")).toBe("anime");
    expect(detectMediaProfileFromQuery("Claude Monet oil painting")).toBe("art");
    expect(detectMediaProfileFromQuery("Hokusai ukiyo-e woodblock")).toBe("art");
    expect(detectMediaProfileFromQuery("Rembrandt baroque museum")).toBe("art");
    expect(detectMediaProfileFromQuery("Sumi-e ink wash mountain")).toBe("art");
    expect(detectMediaProfileFromQuery("Blender 3d render glass ribbon")).toBe("digital");
    expect(detectMediaProfileFromQuery("minimalist abstract OLED pure black")).toBe("digital");
    expect(detectMediaProfileFromQuery("Bauhaus geometric vector")).toBe("digital");
    expect(detectMediaProfileFromQuery("dolomites autumn sunrise")).toBe("photo");
    expect(detectMediaProfileFromQuery("")).toBe("photo");
  });

  it("isSpaceQuery avoids false-triggering on pop-culture, color, and anime queries", () => {
    expect(isSpaceQuery("star wars")).toBe(false);
    expect(isSpaceQuery("earth tones")).toBe(false);
    expect(isSpaceQuery("rising sun")).toBe(false);
    expect(isSpaceQuery("red moon anime")).toBe(false);
    expect(isSpaceQuery("earth from space")).toBe(true);
    expect(isSpaceQuery("astrophotography milky way")).toBe(true);
    expect(isSpaceQuery("jwst deep space nebula")).toBe(true);
  });

  it("snapToWallhavenColor snaps arbitrary hexes in OKLab to valid Wallhaven 29-swatch buckets", () => {
    const validSet = new Set<string>(WALLHAVEN_COLOR_SWATCHES);
    expect(WALLHAVEN_COLOR_SWATCHES).toHaveLength(29);
    expect(snapToWallhavenColor("#000000")).toBe("000000");
    expect(snapToWallhavenColor("#ff6600")).toBe("ff6600");
    expect(snapToWallhavenColor("ffffff")).toBe("ffffff");

    const mocha = snapToWallhavenColor("#1e1e2e");
    expect(validSet.has(mocha)).toBe(true);
    expect(["000000", "424153"]).toContain(mocha);

    const deepBlue = snapToWallhavenColor("#112233");
    expect(validSet.has(deepBlue)).toBe(true);
    expect(["000000", "424153", "333399"]).toContain(deepBlue);

    const crimson = snapToWallhavenColor("#b81d24");
    expect(validSet.has(crimson)).toBe(true);
    expect(["990000", "cc0000", "cc3333"]).toContain(crimson);
  });

  it("Wallhaven anime search uses categories=010 with zero negative tokens, skips Wikimedia, and supports likeWallhavenId", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ani001",
                path: "https://w.wallhaven.cc/full/an/wallhaven-ani001.jpg",
                url: "https://wallhaven.cc/w/ani001",
                category: "anime",
                file_size: 290_000, // ~34 KB/MP -> passes lowered 28 KB/MP anime floor!
                favorites: 410,
                colors: ["#4a6fa5", "#7fa8d8", "#d0e4f7"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                thumbs: { large: "https://th.wallhaven.cc/lg/an/ani001.jpg" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("konachan.net/post.json")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Check buildWallhavenQueryString rules directly (profile-aware exclusions)
    const animeSearch = buildWallhavenQueryString("frieren night", "anime", false);
    expect(animeSearch).toContain("frieren night");
    expect(animeSearch).toContain("-photography");
    expect(animeSearch).toContain("-cosplay");
    expect(animeSearch).toContain("-meme");
    expect(animeSearch).not.toContain("-anime");
    expect(animeSearch).not.toContain("-girl");
    const artSearch = buildWallhavenQueryString("monet painting", "art", false);
    expect(artSearch).toContain("-digital_art");
    expect(artSearch).toContain("-fantasy_art");
    expect(artSearch).toContain("-concept_art");
    expect(artSearch).toContain("-3d");
    expect(artSearch).toContain("-cyberpunk");
    expect(artSearch).toContain("-art_gallery");
    expect(artSearch).toContain("-picture_frames");
    expect(artSearch).not.toContain("-anime");
    expect(artSearch).not.toContain("-car");
    const fantasyArtSearch = buildWallhavenQueryString("fantasy concept art", "art", false);
    expect(fantasyArtSearch).toContain("fantasy concept art");
    expect(fantasyArtSearch).not.toContain("-digital_art");
    expect(fantasyArtSearch).not.toContain("-fantasy_art");
    expect(fantasyArtSearch).toContain("-meme");
    const photoSearch = buildWallhavenQueryString("misty mountains", "photo", false);
    expect(photoSearch).toContain("-anime");
    expect(photoSearch).toContain("-digital_art");
    expect(photoSearch).not.toContain("-girl");
    expect(photoSearch).not.toContain("-woman");
    expect(photoSearch).not.toContain("-ai");
    expect(photoSearch).not.toContain("-car");
    const defaultFeed = buildWallhavenQueryString("minimalist dark landscape", "photo", true);
    expect(defaultFeed).toContain("-anime");
    expect(defaultFeed).toContain("-car");

    const animeRes = await discoverWallpapers({
      query: "frieren",
      strictAiFilter: false,
      limit: 12,
    });
    expect(animeRes.resolvedMediaProfile).toBe("anime");
    expect(animeRes.enabledProviders).toContain("wallhaven");
    expect(animeRes.enabledProviders).toContain("konachan");
    expect(animeRes.enabledProviders).not.toContain("wikimedia");
    expect(requestedUrls.some((u) => u.includes("commons.wikimedia.org"))).toBe(false);

    const whSearchUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search")) ?? "";
    const whParams = new URL(whSearchUrl).searchParams;
    expect(whParams.get("categories")).toBe("010");
    expect(whParams.get("q")).toContain("frieren");
    expect(whParams.get("q")).toContain("-photography");
    expect(whParams.get("q")).toContain("-cosplay");
    expect(whParams.get("q")).not.toContain("-girl");
    expect(whParams.get("q")).not.toContain("-woman");
    expect(whParams.get("q")).not.toContain("-ai");
    expect(animeRes.candidates).toHaveLength(1);
    expect(animeRes.candidates[0].provenance?.providerCategory).toBe("anime");

    // likeWallhavenId sends q=like:<id> directly with zero negative tokens
    requestedUrls.length = 0;
    const likeRes = await discoverWallpapers({
      likeWallhavenId: "ab12cd",
      strictAiFilter: false,
      limit: 8,
    });
    expect(likeRes.enabledProviders).toEqual(["wallhaven"]);
    const likeUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search")) ?? "";
    expect(new URL(likeUrl).searchParams.get("q")).toBe("like:ab12cd");
  });

  it("collectKonachanCandidates enforces SFW vs allowSketchy, rejects AI tags/hosts, and validates resolution/aspect", async () => {
    const requestedUrls: string[] = [];
    const mockPosts = [
      {
        id: 5001,
        tags: "frieren scenic sky_clouds landscape",
        created_at: 1610000000, // 2021 -> pre-AI
        author: "sakura_curator",
        source: "https://www.pixiv.net/artworks/12345",
        score: 95,
        file_size: 2_600_000,
        file_url: "https://konachan.net/image/a1/Konachan.com%20-%205001.jpg",
        sample_url: "https://konachan.net/sample/a1/Konachan.com%20-%205001.jpg",
        width: 3840,
        height: 2160,
        rating: "s",
      },
      {
        id: 5002,
        tags: "frieren swimsuit beach sunset",
        created_at: 1700000000,
        author: "summer_fan",
        source: "https://www.pixiv.net/artworks/22222",
        score: 70,
        file_size: 2_100_000,
        file_url: "https://konachan.net/image/a2/Konachan.com%20-%205002.jpg",
        width: 3840,
        height: 2160,
        rating: "q",
      },
      {
        id: 5003,
        tags: "frieren uncensored explicit",
        created_at: 1700000000,
        author: "bad_actor",
        source: "",
        score: 40,
        file_size: 2_000_000,
        file_url: "https://konachan.net/image/a3/Konachan.com%20-%205003.jpg",
        width: 3840,
        height: 2160,
        rating: "e",
      },
      {
        id: 5004,
        tags: "frieren pony_diffusion ai_generated landscape",
        created_at: 1715000000,
        author: "ai_bot",
        source: "https://pixai.art/artwork/999",
        score: 50,
        file_size: 2_000_000,
        file_url: "https://konachan.net/image/a4/Konachan.com%20-%205004.jpg",
        width: 3840,
        height: 2160,
        rating: "s",
      },
      {
        id: 5005,
        tags: "frieren small_res",
        created_at: 1700000000,
        author: "tiny_img",
        source: "",
        score: 30,
        file_size: 900_000,
        file_url: "https://konachan.net/image/a5/Konachan.com%20-%205005.jpg",
        width: 1920,
        height: 1080,
        rating: "s",
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify(mockPosts), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    // Strict SFW mode (allowSketchy: false)
    const sfwStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const sfw = await collectKonachanCandidates(
      { query: "frieren", aspectRatio: "16:9", minResolution: "4k", allowSketchy: false },
      20,
      undefined,
      sfwStats,
    );
    expect(new URL(requestedUrls[0]).searchParams.get("tags")).toContain("rating:s");
    expect(new URL(requestedUrls[0]).searchParams.get("tags")).toContain("width:>=3840");
    expect(sfw.map((c) => c.uid)).toEqual(["kn-5001"]);
    expect(sfw[0].provenance?.uploader).toBe("sakura_curator");
    expect(sfw[0].provenance?.sourceDomain).toBe("pixiv.net");
    expect(sfw[0].provenance?.isPreAiEra).toBe(true);
    expect(sfw[0].provenance?.tagsVerified).toBe(true);
    expect(sfw[0].provenance?.providerCategory).toBe("anime");
    expect(sfwStats.aiBlocked).toBe(1);
    expect(sfwStats.lowResOrDensity).toBe(1);
    expect(sfwStats.nonWallpaper).toBe(2);

    // allowSketchy: true permits rating:q swimsuit while STILL blocking rating:e & AI!
    const sketchy = await collectKonachanCandidates(
      { query: "frieren", aspectRatio: "16:9", minResolution: "4k", allowSketchy: true },
      20,
    );
    expect(sketchy.map((c) => c.uid)).toEqual(["kn-5001", "kn-5002"]);
  });

  it("collectClevelandCandidates parses CC0 archival print masters with pre-1900 isPreAiEra and routes automatically on art profile", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("openaccess-api.clevelandart.org")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 94979,
                title: "Water Lilies (Agapanthus)",
                creation_date: "c. 1915–26",
                creation_date_earliest: 1915,
                type: "Painting",
                url: "https://www.clevelandart.org/art/1960.81",
                creators: [{ description: "Claude Monet (French, 1840–1926)" }],
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_print.jpg",
                    width: "3400",
                    height: "2040",
                    filesize: "4850000",
                  },
                  web: {
                    url: "https://openaccess-cdn.clevelandart.org/1960.81/1960.81_web.jpg",
                    width: "900",
                    height: "540",
                  },
                },
              },
              {
                id: 10002,
                title: "Girl with a Pearl Study",
                creation_date: "1665",
                creation_date_earliest: 1665,
                type: "Painting",
                creators: [{ description: "Johannes Vermeer" }],
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/1665.1/1665.1_print.jpg",
                    width: "3200",
                    height: "2000",
                    filesize: "3200000",
                  },
                },
              },
              {
                id: 10003,
                title: "Too Small Sketch",
                creation_date: "1880",
                creation_date_earliest: 1880,
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/1880.1/1880.1_print.jpg",
                    width: "1200",
                    height: "750",
                    filesize: "400000",
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("wallhaven.cc")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const direct = await collectClevelandCandidates({
      query: "monet painting",
      aspectRatio: "16:9",
      minResolution: "4k",
    });
    expect(direct).toHaveLength(2);
    expect(direct[0].uid).toBe("cma-94979");
    expect(direct[0].resolutionHint).toBe("3400x2040");
    expect(direct[0].license).toBe("CC0 (Cleveland Museum of Art)");
    expect(direct[0].attribution).toBe("Claude Monet (French, 1840–1926)");
    expect(direct[0].provenance?.isHumanJuried).toBe(true);
    expect(direct[0].provenance?.isPreAiEra).toBe(true);
    expect(direct[0].provenance?.createdYear).toBe(1915);
    expect(direct[0].provenance?.providerCategory).toBe("fine-art");
    expect(direct[0].provenance?.detectedProfile).toBe("art");
    expect(direct[1].title).toBe("Girl with a Pearl Study");
    expect(direct[1].provenance?.createdYear).toBe(1665);

    // Full orchestrator auto-routes art profile to cleveland + wikimedia + wallhaven
    requestedUrls.length = 0;
    const artDiscover = await discoverWallpapers({ query: "monet oil painting", limit: 10 });
    expect(artDiscover.resolvedMediaProfile).toBe("art");
    expect(artDiscover.enabledProviders).toContain("cleveland");
    expect(artDiscover.enabledProviders).toContain("wikimedia");
    expect(artDiscover.enabledProviders).toContain("wallhaven");
    // Wikimedia art search does NOT append -scan and stays <= 2 CirrusSearch calls
    const wmUrls = requestedUrls.filter((u) => u.includes("commons.wikimedia.org"));
    expect(wmUrls.length).toBeLessThanOrEqual(2);
    expect(wmUrls.every((u) => !u.includes("-scan"))).toBe(true);
  });

  it("POST /api/track-download validates URL strictly and triggers non-blocking Unsplash Client-ID ping", async () => {
    const prevKey = process.env.UNSPLASH_ACCESS_KEY;
    process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-key";

    const fetched: Array<{ url: string; auth: string | null }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const h = new Headers(init?.headers);
      fetched.push({ url: String(input), auth: h.get("authorization") });
      return new Response(JSON.stringify({ url: "https://images.unsplash.com/ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    try {
      const badJson = await trackDownloadPost(
        new NextRequest("http://localhost/api/track-download", {
          method: "POST",
          body: "{bad",
          headers: { "content-type": "application/json" },
        }),
      );
      expect(badJson.status).toBe(400);

      const missingField = await trackDownloadPost(
        new NextRequest("http://localhost/api/track-download", {
          method: "POST",
          body: JSON.stringify({}),
          headers: { "content-type": "application/json" },
        }),
      );
      expect(missingField.status).toBe(400);

      const badHost = await trackDownloadPost(
        new NextRequest("http://localhost/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: "https://evil.example.com/photos/1/download" }),
          headers: { "content-type": "application/json" },
        }),
      );
      expect(badHost.status).toBe(403);

      const validTrack = "https://api.unsplash.com/photos/abc123/download?ixid=test";
      const okRes = await trackDownloadPost(
        new NextRequest("http://localhost/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: validTrack }),
          headers: { "content-type": "application/json" },
        }),
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ ok: true });
      expect(fetched).toHaveLength(1);
      expect(fetched[0].url).toBe(validTrack);
      expect(fetched[0].auth).toBe("Client-ID test-unsplash-key");
    } finally {
      if (prevKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
      else process.env.UNSPLASH_ACCESS_KEY = prevKey;
    }
  });

  it("interleaveRoundRobin defers weak secondary buckets lagging by > 16 points and Unsplash portrait uses h=minHeight + content_filter=high", async () => {
    const mk = (uid: string, provider: DiscoveryCandidate["provider"], preScore: number): DiscoveryCandidate => ({
      uid,
      title: uid,
      filename: `${uid}.jpg`,
      url: `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
      thumbUrl: `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
      provider,
      resolutionHint: "3840x2160",
      preScore,
    });

    const mixed = interleaveRoundRobin(
      [
        [mk("wh-1", "wallhaven", 94), mk("wh-2", "wallhaven", 90), mk("wh-3", "wallhaven", 78)],
        [mk("wm-1", "wikimedia", 72), mk("wm-2", "wikimedia", 68)],
      ],
      { limit: 5 },
    );
    // wm-1 (72) trails 94 by 22 and 90 by 18 (>16), so it enters right after wh-3 (78, lag 6 <= 16)
    expect(mixed.map((c) => c.uid)).toEqual(["wh-1", "wh-2", "wh-3", "wm-1", "wm-2"]);

    // Verify Unsplash portrait URL uses h=2560, content_filter=high, and native color param
    const unsplashUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      unsplashUrls.push(String(input));
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "port01",
              width: 1800,
              height: 3200,
              alt_description: "Misty pine ridge vertical",
              urls: { raw: "https://images.unsplash.com/photo-port01" },
              links: { html: "https://unsplash.com/photos/port01" },
              user: { name: "Jane Lens" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const unRes = await collectUnsplashCandidates(
      { query: "misty pine", aspectRatio: "9:19.5", minResolution: "4k", colorHex: "#0066cc" },
      "test-key",
    );
    expect(unRes).toHaveLength(1);
    expect(unRes[0].url).toContain("h=2560");
    expect(unRes[0].url).not.toContain("w=1440");
    const reqParams = new URL(unsplashUrls[0]).searchParams;
    expect(reqParams.get("content_filter")).toBe("high");
    expect(reqParams.get("color")).toBe("blue");
  });

  it("Wallhaven preserves pass-1 hits on pass-2 429, auto-falls back to categories=110 on sparse query, and does not cache transient errors", async () => {
    // 1. Pass 2 HTTP 429 preserves Pass 1 candidate
    let callNum = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        callNum++;
        if (callNum === 1) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "pass1a",
                  path: "https://w.wallhaven.cc/full/p1/wallhaven-pass1a.jpg",
                  url: "https://wallhaven.cc/w/pass1a",
                  category: "general",
                  file_size: 2_500_000,
                  favorites: 140,
                  colors: ["#102030", "#304050"],
                  resolution: "3840x2160",
                  dimension_x: 3840,
                  dimension_y: 2160,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Too Many Requests", { status: 429, statusText: "Too Many Requests" });
      }
      return new Response("Not Found", { status: 404 });
    });

    const partialRes = await discoverWallpapers({
      query: "glacier valley",
      sources: ["wallhaven"],
      strictAiFilter: false,
      limit: 10,
    });
    expect(partialRes.candidates).toHaveLength(1);
    expect(partialRes.candidates[0].uid).toBe("wh-pass1a");
    expect(partialRes.warnings).toHaveLength(0);

    // 2. Auto-fallback from categories=100 -> categories=110 without -anime on sparse query
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    const seenSearchUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        seenSearchUrls.push(url);
        const params = new URL(url).searchParams;
        if (params.get("categories") === "110") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "niche1",
                  path: "https://w.wallhaven.cc/full/ni/wallhaven-niche1.jpg",
                  url: "https://wallhaven.cc/w/niche1",
                  category: "anime",
                  file_size: 2_200_000,
                  favorites: 220,
                  colors: ["#223344", "#556677"],
                  resolution: "3840x2160",
                  dimension_x: 3840,
                  dimension_y: 2160,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const fallbackRes = await discoverWallpapers({
      query: "mushishi",
      mediaProfile: "auto",
      sources: ["wallhaven"],
      strictAiFilter: false,
      limit: 10,
    });
    const fallbackCall = seenSearchUrls.find((u) => new URL(u).searchParams.get("categories") === "110");
    expect(fallbackCall).toBeTruthy();
    expect(new URL(fallbackCall!).searchParams.get("q")).toBe("mushishi");
    expect(fallbackRes.candidates.map((c) => c.uid)).toEqual(["wh-niche1"]);

    // 3. Transient provider errors are NOT frozen into discoveryCache
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    let wallhavenDown = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        if (wallhavenDown) {
          return new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "recov1",
                path: "https://w.wallhaven.cc/full/re/wallhaven-recov1.jpg",
                url: "https://wallhaven.cc/w/recov1",
                file_size: 2_600_000,
                favorites: 190,
                colors: ["#112233", "#334455"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "501": {
                  title: "File:Classic_Landscape_1875.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/5/51/Classic_Landscape_1875.jpg",
                      width: 4000,
                      height: 2250,
                      size: 3_500_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "Featured pictures of paintings|Oil paintings of 1875" },
                        // Prose description mentions "diagram" — must NOT block (categories-only check!)
                        ImageDescription: { value: "Painting of a coastal town with no diagram or map" },
                        DateTimeOriginal: { value: "1875" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const firstTry = await discoverWallpapers({
      query: "coastal",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: false,
      limit: 10,
    });
    expect(firstTry.warnings.some((w) => w.includes("wallhaven"))).toBe(true);
    expect(firstTry.candidates).toHaveLength(1);
    // Wikimedia pre-1900 painting got isPreAiEra=true, fine-art category, wikimediaCategories, and survived prose ImageDescription!
    expect(firstTry.candidates[0].provenance?.createdYear).toBe(1875);
    expect(firstTry.candidates[0].provenance?.isPreAiEra).toBe(true);
    expect(firstTry.candidates[0].provenance?.providerCategory).toBe("fine-art");
    expect(firstTry.candidates[0].provenance?.wikimediaCategories).toContain("Featured pictures of paintings");

    // Second identical call must NOT return the cached warning — Wallhaven recovers!
    wallhavenDown = false;
    const secondTry = await discoverWallpapers({
      query: "coastal",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: false,
      limit: 10,
    });
    expect(secondTry.warnings).toHaveLength(0);
    expect(secondTry.candidates.some((c) => c.uid === "wh-recov1")).toBe(true);
  });
});

describe("Critic v1 fixes: fine-art precision, Wallhaven tag profile tagging, anime screenshots, and juried Wikimedia ranking", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
  });

  it("P0: excludes Wallhaven digital/fantasy art on fine-art searches and ranks museum masters (Cleveland + Wikimedia) ahead of Wallhaven", async () => {
    const requestedUrls: string[] = [];

    // 1. Query-string exclusion checks + safe length cap
    const impQuery = buildWallhavenQueryString("impressionist landscape painting", "art", false);
    expect(impQuery).toBe(
      "impressionist landscape painting -digital_art -fantasy_art -concept_art -3d -cyberpunk -art_gallery -picture_frames -museum -photography -photograph -screenshot -meme -collage -split_screen -calendar",
    );
    expect(buildWallhavenQueryString("digital art fantasy castle", "art", false)).toBe(
      "digital art fantasy castle -meme -collage -split_screen -calendar",
    );
    expect(buildWallhavenQueryString("cyberpunk concept art", "art", false)).toBe(
      "cyberpunk concept art -meme -collage -split_screen -calendar",
    );
    const longArtQuery = buildWallhavenQueryString("a".repeat(190), "art", false);
    expect(longArtQuery.length).toBeLessThanOrEqual(220);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "oxlo85",
                path: "https://w.wallhaven.cc/full/ox/wallhaven-oxlo85.jpg",
                url: "https://wallhaven.cc/w/oxlo85",
                category: "general",
                file_size: 4_200_000,
                favorites: 1600,
                colors: ["#445566", "#8899aa"],
                resolution: "5120x2880",
                dimension_x: 5120,
                dimension_y: 2880,
              },
              {
                id: "oil001",
                path: "https://w.wallhaven.cc/full/oi/wallhaven-oil001.jpg",
                url: "https://wallhaven.cc/w/oil001",
                category: "general",
                file_size: 3_600_000,
                favorites: 950,
                colors: ["#445566", "#8899aa"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "hyb002",
                path: "https://w.wallhaven.cc/full/hy/wallhaven-hyb002.jpg",
                url: "https://wallhaven.cc/w/hyb002",
                category: "general",
                file_size: 3_100_000,
                favorites: 400,
                colors: ["#445566", "#8899aa"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/v1/w/oxlo85")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "digital art" },
                { name: "artwork" },
                { name: "fantasy art" },
                { name: "clouds" },
                { name: "silhouette" },
                { name: "ladder" },
              ],
              source: "https://www.deviantart.com/artist/art/ladder-clouds",
              uploader: { username: "wh_fantasy" },
              created_at: "2020-05-01 10:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/v1/w/oil001")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "oil painting" },
                { name: "impressionism" },
                { name: "landscape" },
              ],
              source: "",
              uploader: { username: "classic_curator" },
              created_at: "2019-04-12 08:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/v1/w/hyb002")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "digital art" },
                { name: "oil painting" },
                { name: "impressionism" },
              ],
              source: "",
              uploader: { username: "museum_scan" },
              created_at: "2020-01-10 08:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("openaccess-api.clevelandart.org")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 88001,
                title: "The Goat Herd at Ville-d'Avray",
                creation_date: "1865",
                creation_date_earliest: 1865,
                type: "Painting",
                creators: [{ description: "Jean-Baptiste-Camille Corot" }],
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/1865.1/1865.1_print.jpg",
                    width: "3400",
                    height: "2100",
                    filesize: "4600000",
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "701": {
                  title: "File:Claude_Monet_-_The_Magpie_(La_Pie).jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/7/71/La_Pie_de_Monet.jpg",
                      width: 4200,
                      height: 2700,
                      size: 4_200_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Claude Monet" },
                        LicenseShortName: { value: "Public domain" },
                        Categories: {
                          value: "Featured pictures of paintings|PD-Art|Paintings by Claude Monet",
                        },
                        DateTimeOriginal: { value: "1869" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "impressionist landscape painting",
      mediaProfile: "art",
      limit: 10,
    });

    // Wallhaven query sent negative digital/fantasy art exclusions
    const whUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search")) ?? "";
    const whQ = new URL(whUrl).searchParams.get("q") ?? "";
    expect(whQ).toContain("-digital_art");
    expect(whQ).toContain("-fantasy_art");
    expect(whQ).toContain("-concept_art");

    // Digital/fantasy art wh-oxlo85 was excluded, while explicit traditional fine-art Wallhaven items survived
    const uids = res.candidates.map((c) => c.uid);
    expect(uids).not.toContain("wh-oxlo85");
    expect(uids).toContain("wh-oil001");
    expect(uids).toContain("wh-hyb002");
    expect(res.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(1);

    // Museum masters (Cleveland #1, Wikimedia #2) reliably lead ahead of Wallhaven (#3)
    expect(res.candidates[0].provider).toBe("cleveland");
    expect(res.candidates[1].provider).toBe("wikimedia");
    expect(res.candidates[2].provider).toBe("wallhaven");

    const cmaCand = res.candidates.find((c) => c.provider === "cleveland")!;
    const wmCand = res.candidates.find((c) => c.provider === "wikimedia")!;
    const whCand = res.candidates.find((c) => c.uid === "wh-oil001")!;
    expect(cmaCand.preScore).toBeGreaterThan(whCand.preScore);
    expect(wmCand.preScore).toBeGreaterThan(whCand.preScore);
    expect(whCand.preScore).toBeLessThanOrEqual(85);
  });

  it("P1: inferWallhavenProfileFromTags classifies digital/vector/art/anime/photo accurately, excludes digital art from explicit Photos mode, and keeps Curated Home photo-led", async () => {
    // 1. Direct unit tests for inferWallhavenProfileFromTags
    expect(
      inferWallhavenProfileFromTags(
        ["Kvacm", "digital art", "vector art", "cyberpunk", "cyber", "stars"],
        "general",
        "photo",
      ),
    ).toBe("digital");
    expect(inferWallhavenProfileFromTags(["Frieren", "sky", "clouds"], "anime", "photo")).toBe(
      "anime",
    );
    expect(inferWallhavenProfileFromTags(["moescape", "sunset"], "general", "photo")).toBe("anime");
    expect(
      inferWallhavenProfileFromTags(
        ["oil painting", "impressionism", "landscape"],
        "general",
        "photo",
      ),
    ).toBe("art");
    expect(
      inferWallhavenProfileFromTags(["ukiyo-e", "woodblock", "waves"], "general", "photo"),
    ).toBe("art");
    expect(
      inferWallhavenProfileFromTags(["digital art", "painting", "fantasy art"], "general", "photo"),
    ).toBe("digital");
    expect(
      inferWallhavenProfileFromTags(["3d abstract", "blender", "octane render"], "general", "photo"),
    ).toBe("digital");
    expect(
      inferWallhavenProfileFromTags(
        ["minimalism", "mountains", "nature photography"],
        "general",
        "photo",
      ),
    ).toBe("photo");
    expect(
      inferWallhavenProfileFromTags(["mountains", "mist", "forest"], "general", "photo"),
    ).toBe("photo");

    // 2. Mock Wallhaven (kvacm vector art + real landscape photo) and Wikimedia Featured landscape photo
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "k81776",
                path: "https://w.wallhaven.cc/full/k8/wallhaven-k81776.jpg",
                url: "https://wallhaven.cc/w/k81776",
                category: "general",
                file_size: 3_900_000,
                favorites: 2400,
                colors: ["#0b0e18", "#5b6ee1", "#8c5cd6"],
                resolution: "5120x2880",
                dimension_x: 5120,
                dimension_y: 2880,
              },
              {
                id: "nat001",
                path: "https://w.wallhaven.cc/full/na/wallhaven-nat001.jpg",
                url: "https://wallhaven.cc/w/nat001",
                category: "general",
                file_size: 3_400_000,
                favorites: 320,
                colors: ["#0f1620", "#223344", "#445566"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/k81776")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "Kvacm" },
                { name: "digital art" },
                { name: "vector art" },
                { name: "cyberpunk" },
                { name: "cyber" },
                { name: "stars" },
              ],
              source: "https://www.deviantart.com/kvacm/art/cyber-stars",
              uploader: { username: "kvacm_fan" },
              created_at: "2020-07-01 12:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/nat001")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "mountains" },
                { name: "fjord" },
                { name: "nature photography" },
              ],
              source: "https://unsplash.com/photos/fjord",
              uploader: { username: "nordic_lens" },
              created_at: "2020-09-12 09:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "801": {
                  title: "File:Lofoten_Winter_Night_Alpenglow.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/8/81/Lofoten_Winter_Night_Alpenglow.jpg",
                      width: 5120,
                      height: 2880,
                      size: 6_200_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Henrik Nord" },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        Categories: { value: "Featured pictures of night scenes|Lofoten" },
                      },
                      metadata: [
                        { name: "Make", value: "SONY" },
                        { name: "Model", value: "ILCE-7RM4" },
                        { name: "DateTimeOriginal", value: "2021:02:14 21:10:00" },
                      ],
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    // Explicit Photos mode MUST filter out wh-k81776 (digital/vector art) and increment nonWallpaper
    const explicitPhotoRes = await discoverWallpapers({
      query: "night landscape",
      mediaProfile: "photo",
      sources: ["wallhaven"],
      strictAiFilter: true,
      limit: 10,
    });
    expect(explicitPhotoRes.candidates.map((c) => c.uid)).toEqual(["wh-nat001"]);
    expect(explicitPhotoRes.candidates[0].provenance?.detectedProfile).toBe("photo");
    expect(explicitPhotoRes.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(1);

    // Empty-query Curated Home MUST label wh-k81776 as "digital" and lead with true DSLR/Featured photography
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    const curatedHomeRes = await discoverWallpapers({
      mediaProfile: "auto",
      tone: "dark",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: true,
      limit: 10,
    });
    const kvacmCand = curatedHomeRes.candidates.find((c) => c.uid === "wh-k81776");
    expect(kvacmCand).toBeDefined();
    expect(kvacmCand!.provenance?.detectedProfile).toBe("digital");
    expect(kvacmCand!.preScore).toBeLessThanOrEqual(82);

    // Flagship photography leads Curated Home ahead of kvacm digital vector art
    expect(curatedHomeRes.candidates[0].provenance?.detectedProfile).toBe("photo");
    expect(curatedHomeRes.candidates[1].provenance?.detectedProfile).toBe("photo");
    const kvacmRank = curatedHomeRes.candidates.findIndex((c) => c.uid === "wh-k81776");
    expect(kvacmRank).toBeGreaterThanOrEqual(2);
  });

  it("P1: rejects Wallhaven anime screenshot / TV-cap upscales at 4K and strongly demotes (-18) at 2K", async () => {
    expect(SCREENSHOT_TAG_PATTERNS.test("anime screenshot")).toBe(true);
    expect(SCREENSHOT_TAG_PATTERNS.test("tv screenshot")).toBe(true);
    expect(SCREENSHOT_TAG_PATTERNS.test("anime screencap")).toBe(true);
    expect(SCREENSHOT_TAG_PATTERNS.test("video game screenshot")).toBe(true);
    expect(SCREENSHOT_TAG_PATTERNS.test("widescreen")).toBe(false);
    expect(hasScreenshotTag(["Frieren", "anime", "anime screenshot"])).toBe(true);
    expect(hasScreenshotTag(["Frieren", "anime", "landscape"])).toBe(false);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "m3okl8",
                path: "https://w.wallhaven.cc/full/m3/wallhaven-m3okl8.jpg",
                url: "https://wallhaven.cc/w/m3okl8",
                category: "anime",
                file_size: 2_800_000,
                favorites: 900,
                colors: ["#222233", "#667788"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "fri002",
                path: "https://w.wallhaven.cc/full/fr/wallhaven-fri002.jpg",
                url: "https://wallhaven.cc/w/fri002",
                category: "anime",
                file_size: 2_600_000,
                favorites: 350,
                colors: ["#223344", "#557799"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/m3okl8")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "Frieren" },
                { name: "Sousou no Frieren" },
                { name: "anime" },
                { name: "anime screenshot" },
              ],
              source: "",
              uploader: { username: "tv_upscaler" },
              created_at: "2024-02-01 12:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/fri002")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [
                { name: "Frieren" },
                { name: "anime" },
                { name: "night sky" },
                { name: "scenery" },
              ],
              source: "https://www.pixiv.net/artworks/99999",
              uploader: { username: "illust_curator" },
              created_at: "2024-02-05 12:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    // At 4K (strictAiFilter !== false), anime screenshot wh-m3okl8 is hard-rejected into lowResOrDensity
    const res4k = await discoverWallpapers({
      query: "frieren",
      sources: ["wallhaven"],
      minResolution: "4k",
      strictAiFilter: true,
      limit: 10,
    });
    expect(res4k.candidates.map((c) => c.uid)).toEqual(["wh-fri002"]);
    expect(res4k.filteredStats?.lowResOrDensity).toBeGreaterThanOrEqual(1);

    // At 2K, wh-m3okl8 is kept as fallback but demoted by -18 behind clean illustration wh-fri002
    clearDiscoveryCache();
    const res2k = await discoverWallpapers({
      query: "frieren",
      sources: ["wallhaven"],
      minResolution: "2k",
      strictAiFilter: true,
      limit: 10,
    });
    expect(res2k.candidates.map((c) => c.uid)).toEqual(["wh-fri002", "wh-m3okl8"]);
    expect(res2k.candidates[0].preScore - res2k.candidates[1].preScore).toBeGreaterThanOrEqual(10);

    // Explicit user query containing "screenshot" preserves the screenshot candidate even at 4K
    clearDiscoveryCache();
    const explicitShotRes = await discoverWallpapers({
      query: "frieren anime screenshot",
      sources: ["wallhaven"],
      minResolution: "4k",
      strictAiFilter: true,
      limit: 10,
    });
    expect(explicitShotRes.candidates.some((c) => c.uid === "wh-m3okl8")).toBe(true);
  });

  it("P2: juried Wikimedia photos clearly outrank un-juried casual snapshots and penalize raw camera-dump filenames", async () => {
    // 1. Direct unit checks for RAW_CAMERA_DUMP_TITLE_RE
    for (const dumpTitle of [
      "Tokyo_Balcony_R16_05490.jpg",
      "Kyoto street R16 05490",
      "IMG_4821.jpg",
      "DSC_0412.jpg",
      "DSCF1234 Sunset.jpg",
      "P1040291.jpg",
      "Balcony_P10_0452.jpg",
    ]) {
      expect(
        RAW_CAMERA_DUMP_TITLE_RE.test(dumpTitle),
        `expected camera-dump match for "${dumpTitle}"`,
      ).toBe(true);
    }
    for (const cleanTitle of [
      "Dolomites_Autumn_Alpenglow_Sunrise.jpg",
      "Nikon_P1000_Moon.jpg",
      "Classic_Landscape_1875.jpg",
      "La_Pie_de_Monet.jpg",
    ]) {
      expect(
        RAW_CAMERA_DUMP_TITLE_RE.test(cleanTitle),
        `unexpected camera-dump match for "${cleanTitle}"`,
      ).toBe(false);
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "901": {
                  title: "File:Tokyo_Shibuya_Rain_Night.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/9/91/Tokyo_Shibuya_Rain_Night.jpg",
                      width: 4000,
                      height: 2250,
                      size: 2_600_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Kenji Sato" },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        Categories: { value: "Quality images|Rain in Tokyo" },
                      },
                    },
                  ],
                },
                "902": {
                  title: "File:Tokyo_Street_Rain_Evening.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/9/92/Tokyo_Street_Rain_Evening.jpg",
                      width: 5120,
                      height: 2880,
                      size: 6_000_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Casual Photog" },
                        LicenseShortName: { value: "CC BY 4.0" },
                        Categories: { value: "Rain in Tokyo" },
                      },
                      metadata: [
                        { name: "Make", value: "SONY" },
                        { name: "Model", value: "ILCE-7RM3" },
                        { name: "DateTimeOriginal", value: "2020:10:05 19:30:00" },
                      ],
                    },
                  ],
                },
                "903": {
                  title: "File:Tokyo_Balcony_Wires_R16_05490.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/9/93/Tokyo_Balcony_Wires_R16_05490.jpg",
                      width: 5120,
                      height: 2880,
                      size: 6_000_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Casual Photog" },
                        LicenseShortName: { value: "CC BY 4.0" },
                        Categories: { value: "Rain in Tokyo" },
                      },
                      metadata: [
                        { name: "Make", value: "SONY" },
                        { name: "Model", value: "ILCE-7RM3" },
                        { name: "DateTimeOriginal", value: "2020:10:05 19:30:00" },
                      ],
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "tokyo rain",
      sources: ["wikimedia"],
      limit: 10,
    });

    expect(res.candidates).toHaveLength(3);
    // #1: Juried Quality image beats both 5K EXIF un-juried snapshots even without EXIF
    expect(res.candidates[0].title).toBe("Tokyo Shibuya Rain Night");
    expect(res.candidates[0].provenance?.isHumanJuried).toBe(true);
    // #2: Un-juried clean-titled photo beats un-juried camera-dump snapshot (#3) by 6 points
    expect(res.candidates[1].title).toBe("Tokyo Street Rain Evening");
    expect(res.candidates[2].title).toBe("Tokyo Balcony Wires R16 05490");
    expect(res.candidates[0].preScore).toBeGreaterThan(res.candidates[1].preScore);
    expect(res.candidates[1].preScore - res.candidates[2].preScore).toBeCloseTo(6.0, 1);
  });

  it("translates 'minimal oled' display-intent queries into canonical Wallhaven minimalism + colors=000000 and boosts true-black swatches", async () => {
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.includes("wallhaven.cc/api/v1/search")) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get("q") ?? "";
        const colors = parsed.searchParams.get("colors") ?? "";
        // Simulate real Wallhaven: literal "oled" returns 0 results, while "minimalism dark" + 000000 returns true-black art
        if (/\boled\b/i.test(q)) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (q.toLowerCase().includes("minimalism") && colors === "000000") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "oled01",
                  url: "https://wallhaven.cc/w/oled01",
                  path: "https://w.wallhaven.cc/full/ol/wallhaven-oled01.png",
                  thumbs: { large: "https://th.wallhaven.cc/lg/ol/oled01.jpg" },
                  resolution: "3840x2160",
                  dimension_x: 3840,
                  dimension_y: 2160,
                  file_size: 1_500_000,
                  favorites: 420,
                  category: "general",
                  colors: ["#000000", "#000000", "#424153", "#0066cc", "#999999"],
                },
                {
                  id: "purp02",
                  url: "https://wallhaven.cc/w/purp02",
                  path: "https://w.wallhaven.cc/full/pu/wallhaven-purp02.png",
                  thumbs: { large: "https://th.wallhaven.cc/lg/pu/purp02.jpg" },
                  resolution: "3840x2160",
                  dimension_x: 3840,
                  dimension_y: 2160,
                  file_size: 2_500_000,
                  favorites: 420,
                  category: "general",
                  colors: ["#993399", "#ea4c88", "#663399", "#cccccc", "#ffffff"],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("wallhaven.cc/api/v1/w/")) {
        return new Response(
          JSON.stringify({
            data: {
              created_at: "2023-05-01 10:00:00",
              tags: [{ name: "minimalism" }, { name: "dark" }, { name: "abstract" }],
              uploader: { username: "oledmaker" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "minimal oled",
      mediaProfile: "auto",
      sources: ["wallhaven"],
      tone: "any",
      limit: 10,
    });

    expect(res.candidates.length).toBeGreaterThanOrEqual(2);
    expect(res.candidates[0].uid).toBe("wh-oled01");
    expect(res.candidates[0].preScore).toBeGreaterThan(res.candidates[1].preScore);

    const firstWhUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search"))!;
    const sp = new URL(firstWhUrl).searchParams;
    expect(sp.get("colors")).toBe("000000");
    expect(sp.get("q")?.toLowerCase()).toContain("minimalism");
  });

  it("detects 're zero' directly as anime AND dynamically self-corrects unlisted anime titles in Auto mode (dropping stock photos & pulling Konachan)", async () => {
    expect(detectMediaProfileFromQuery("re zero")).toBe("anime");
    expect(detectMediaProfileFromQuery("Re:Zero")).toBe("anime");
    expect(detectMediaProfileFromQuery("solo leveling")).toBe("anime");
    expect(detectMediaProfileFromQuery("attack on titan")).toBe("anime");

    // Unlisted niche title ("mushishi") falls back to photo initially, triggers Wallhaven 110,
    // sees >=60% anime hits, flips resolvedMediaProfile -> "anime", drops Wikimedia, and calls Konachan!
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        const sp = new URL(url).searchParams;
        if (sp.get("categories") === "100") {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "mush01",
                url: "https://wallhaven.cc/w/mush01",
                path: "https://w.wallhaven.cc/full/mu/wallhaven-mush01.jpg",
                thumbs: { large: "https://th.wallhaven.cc/lg/mu/mush01.jpg" },
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                file_size: 2_200_000,
                favorites: 210,
                category: "anime",
                colors: ["#000000", "#336600"],
              },
              {
                id: "mush02",
                url: "https://wallhaven.cc/w/mush02",
                path: "https://w.wallhaven.cc/full/mu/wallhaven-mush02.jpg",
                thumbs: { large: "https://th.wallhaven.cc/lg/mu/mush02.jpg" },
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
                file_size: 2_100_000,
                favorites: 180,
                category: "anime",
                colors: ["#000000", "#336600"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/w/")) {
        return new Response(
          JSON.stringify({
            data: {
              created_at: "2020-04-01 00:00:00",
              tags: [{ name: "Mushishi" }, { name: "anime" }, { name: "forest" }],
              uploader: { username: "ginko" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "999": {
                  title: "File:Random_Mushroom_Photo.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/a/aa/Random_Mushroom_Photo.jpg",
                      width: 4000,
                      height: 2250,
                      size: 4_000_000,
                      mime: "image/jpeg",
                      extmetadata: { Categories: { value: "Quality images" } },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("konachan.net/post.json")) {
        return new Response(
          JSON.stringify([
            {
              id: 555001,
              tags: "mushishi forest scenic",
              created_at: 1600000000,
              author: "ginko_art",
              source: "https://www.pixiv.net/artworks/12345",
              score: 95,
              file_size: 5_200_000,
              file_url: "https://konachan.net/image/abc123/Konachan.com%20-%20555001.jpg",
              sample_url: "https://konachan.net/sample/abc123/Konachan.com%20-%20555001.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "mushishi",
      mediaProfile: "auto",
      limit: 10,
    });

    expect(res.resolvedMediaProfile).toBe("anime");
    expect(res.candidates.some((c) => c.provider === "wikimedia")).toBe(false);
    expect(res.candidates.some((c) => c.provider === "wallhaven")).toBe(true);
    expect(res.candidates.some((c) => c.provider === "konachan")).toBe(true);
  });

  it("Digital / 3D default listing skips Wikimedia nature landscapes and queries Wallhaven 3D/abstract tags", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "dig3d1",
                url: "https://wallhaven.cc/w/dig3d1",
                path: "https://w.wallhaven.cc/full/di/wallhaven-dig3d1.png",
                thumbs: { large: "https://th.wallhaven.cc/lg/di/dig3d1.jpg" },
                resolution: "5120x2880",
                dimension_x: 5120,
                dimension_y: 2880,
                file_size: 6_200_000,
                favorites: 540,
                category: "general",
                colors: ["#000000", "#333399", "#0099cc"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/w/")) {
        return new Response(
          JSON.stringify({
            data: {
              created_at: "2023-08-01 00:00:00",
              tags: [{ name: "3D Abstract" }, { name: "digital art" }, { name: "render" }],
              uploader: { username: "blender_artist" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("blenderartists.org/c/artwork/finished-projects/18/l/top.json")) {
        return new Response(JSON.stringify({ topic_list: { topics: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      mediaProfile: "digital",
      limit: 10,
    });

    expect(res.resolvedMediaProfile).toBe("digital");
    expect(res.enabledProviders).toEqual(["wallhaven", "blenderartists"]);
    expect(requestedUrls.some((u) => u.includes("commons.wikimedia.org"))).toBe(false);
    const whUrl = requestedUrls.find((u) => u.includes("wallhaven.cc/api/v1/search"))!;
    expect(new URL(whUrl).searchParams.get("q")).toContain("3d abstract");
    expect(res.candidates[0].uid).toBe("wh-dig3d1");
  });
});

describe("Phase 2 backend upgrades: limits 42..60, split Edge Cache-Control, singleflight, Wallhaven & Unsplash governors", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    resetProviderGovernors();
  });

  const makeWallhavenItems = (prefix: string, count: number, offset = 0) =>
    Array.from({ length: count }, (_, idx) => {
      const id = `${prefix}${String(idx + offset).padStart(3, "0")}`;
      return {
        id,
        path: `https://w.wallhaven.cc/full/${prefix.slice(0, 2)}/wallhaven-${id}.jpg`,
        url: `https://wallhaven.cc/w/${id}`,
        category: "general",
        file_size: 2_800_000,
        favorites: 400 - idx * 4,
        colors: ["#000000", "#1b2430", "#3a4c60"],
        resolution: "3840x2160",
        dimension_x: 3840,
        dimension_y: 2160,
        thumbs: { large: `https://th.wallhaven.cc/lg/${prefix.slice(0, 2)}/${id}.jpg` },
      };
    });

  const makeWikimediaPages = (prefix: string, count: number) => {
    const pages: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) {
      pages[String(i + 1)] = {
        title: `File:${prefix}_Landscape_${i + 1}.jpg`,
        imageinfo: [
          {
            url: `https://upload.wikimedia.org/wikipedia/commons/a/a${i % 10}/${prefix}_Landscape_${i + 1}.jpg`,
            thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/a${i % 10}/${prefix}_Landscape_${i + 1}.jpg/640px.jpg`,
            descriptionurl: `https://commons.wikimedia.org/wiki/File:${prefix}_Landscape_${i + 1}.jpg`,
            width: 4096,
            height: 2304,
            size: 4_500_000,
            mime: "image/jpeg",
            extmetadata: {
              Artist: { value: "Nordic Photographer" },
              LicenseShortName: { value: "CC BY-SA 4.0" },
              Categories: { value: "Quality images|Mountains of Norway" },
            },
          },
        ],
      };
    }
    return { query: { pages } };
  };

  it("supports limit=42..60, raised zero-key page sizes (Konachan/Cleveland=40, Wikimedia=36), and 2-pass single-provider Wallhaven", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        const sorting = new URL(url).searchParams.get("sorting");
        const items =
          sorting === "favorites"
            ? makeWallhavenItems("fav", 24, 1)
            : makeWallhavenItems("rel", 24, 1);
        return new Response(JSON.stringify({ data: items }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(JSON.stringify(makeWikimediaPages("Fjord", 36)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("konachan.net/post.json")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("openaccess-api.clevelandart.org")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // 1. Single-provider Wallhaven tab (limit=42) runs 2 passes (relevance + favorites) -> returns 42 upfront
    const singleRes = await discoverWallpapers({
      query: "3d abstract",
      mediaProfile: "digital",
      sources: ["wallhaven"],
      intent: "curated",
      strictAiFilter: false,
      limit: 42,
    });
    const singleWhCalls = requestedUrls.filter((u) => u.includes("wallhaven.cc/api/v1/search"));
    expect(singleWhCalls).toHaveLength(2);
    expect(new URL(singleWhCalls[0]).searchParams.get("sorting")).toBe("relevance");
    expect(new URL(singleWhCalls[1]).searchParams.get("sorting")).toBe("favorites");
    expect(singleRes.candidates).toHaveLength(42);

    // 2. Multi-provider tab (limit=60) keeps Wallhaven at 1 pass & Wikimedia uses gsrlimit=36 -> returns 60!
    clearDiscoveryCache();
    requestedUrls.length = 0;
    const multiRes = await discoverWallpapers({
      query: "misty mountains",
      sources: ["wallhaven", "wikimedia"],
      intent: "curated",
      strictAiFilter: false,
      limit: 60,
    });
    const multiWhCalls = requestedUrls.filter((u) => u.includes("wallhaven.cc/api/v1/search"));
    const multiWmCalls = requestedUrls.filter((u) => u.includes("commons.wikimedia.org"));
    expect(multiWhCalls).toHaveLength(1);
    expect(multiWmCalls).toHaveLength(1);
    expect(new URL(multiWmCalls[0]).searchParams.get("gsrlimit")).toBe("36");
    expect(multiRes.candidates).toHaveLength(60);

    // 3. Curated Wikimedia uses gcmlimit=36, Konachan uses limit=40, Cleveland uses limit=40 & skip=40 on page 2
    clearDiscoveryCache();
    requestedUrls.length = 0;
    await discoverWallpapers({
      sources: ["wikimedia"],
      intent: "curated",
      limit: 36,
    });
    const wmCatCall = requestedUrls.find((u) => u.includes("commons.wikimedia.org"))!;
    expect(new URL(wmCatCall).searchParams.get("gcmlimit")).toBe("36");

    requestedUrls.length = 0;
    await collectKonachanCandidates({ query: "anime night sky" });
    expect(new URL(requestedUrls[0]).searchParams.get("limit")).toBe("40");

    requestedUrls.length = 0;
    await collectClevelandCandidates({ query: "impressionist landscape", page: 2 });
    const cmaParams = new URL(requestedUrls[0]).searchParams;
    expect(cmaParams.get("limit")).toBe("40");
    expect(cmaParams.get("skip")).toBe("40");

    // 4. GET /api/discover accepts limit=42 and clamps limit=99 to 60
    clearDiscoveryCache();
    const apiRes42 = await discoverGet(
      new NextRequest(
        "http://localhost/api/discover?intent=curated&q=3d+abstract&mediaProfile=digital&sources=wallhaven&strictAiFilter=false&limit=42",
      ),
    );
    expect(apiRes42.status).toBe(200);
    expect((await apiRes42.json()).candidates).toHaveLength(42);

    clearDiscoveryCache();
    const apiResClamped = await discoverGet(
      new NextRequest(
        "http://localhost/api/discover?intent=curated&q=misty+mountains&sources=wallhaven,wikimedia&strictAiFilter=false&limit=99",
      ),
    );
    expect(apiResClamped.status).toBe(200);
    expect((await apiResClamped.json()).candidates).toHaveLength(60);
  });

  it("returns split Edge Cache-Control headers for intent=curated vs intent=search on GET and POST /api/discover", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: makeWallhavenItems("cc", 3, 1) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Explicit intent=curated (even with q) -> 1800 / 86400
    const curatedGet = await discoverGet(
      new NextRequest(
        "http://localhost/api/discover?intent=curated&q=misty+mountains&sources=wallhaven&strictAiFilter=false",
      ),
    );
    expect(curatedGet.status).toBe(200);
    expect(curatedGet.headers.get("cache-control")).toBe(
      "public, s-maxage=1800, stale-while-revalidate=86400",
    );

    // Empty query without explicit intent -> defaults to curated (1800 / 86400)
    const emptyQueryGet = await discoverGet(
      new NextRequest("http://localhost/api/discover?sources=wallhaven&strictAiFilter=false"),
    );
    expect(emptyQueryGet.status).toBe(200);
    expect(emptyQueryGet.headers.get("cache-control")).toBe(
      "public, s-maxage=1800, stale-while-revalidate=86400",
    );

    // Query present without explicit intent -> defaults to search (300 / 3600)
    const searchDefaultGet = await discoverGet(
      new NextRequest(
        "http://localhost/api/discover?q=nordic+fjord&sources=wallhaven&strictAiFilter=false",
      ),
    );
    expect(searchDefaultGet.status).toBe(200);
    expect(searchDefaultGet.headers.get("cache-control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=3600",
    );

    // Explicit POST intent=curated vs default search
    const curatedPost = await discoverPost(
      new NextRequest("http://localhost/api/discover", {
        method: "POST",
        body: JSON.stringify({
          intent: "curated",
          query: "misty mountains",
          sources: ["wallhaven"],
          strictAiFilter: false,
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(curatedPost.status).toBe(200);
    expect(curatedPost.headers.get("cache-control")).toBe(
      "public, s-maxage=1800, stale-while-revalidate=86400",
    );

    const searchPost = await discoverPost(
      new NextRequest("http://localhost/api/discover", {
        method: "POST",
        body: JSON.stringify({
          query: "alpine sunset",
          sources: ["wallhaven"],
          strictAiFilter: false,
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(searchPost.status).toBe(200);
    expect(searchPost.headers.get("cache-control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=3600",
    );
  });

  it("coalesces concurrent identical discoverWallpapers calls via singleflight Promise sharing", async () => {
    let fetchCount = 0;
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        fetchCount++;
        await gate;
        return new Response(JSON.stringify({ data: makeWallhavenItems("sf", 24, 1) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("commons.wikimedia.org")) {
        fetchCount++;
        await gate;
        return new Response(JSON.stringify(makeWikimediaPages("Sf", 12)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const payload = {
      query: "quiet fog",
      sources: ["wallhaven", "wikimedia"] as Array<"wallhaven" | "wikimedia">,
      intent: "curated" as const,
      strictAiFilter: false,
      limit: 30,
    };

    const p1 = discoverWallpapers(payload);
    const p2 = discoverWallpapers(payload);
    const p3 = discoverWallpapers({ ...payload, excludeUids: ["wh-sf001"] });

    releaseFetch();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    // Exactly 1 Wallhaven fetch + 1 Wikimedia fetch shared across all 3 concurrent callers
    expect(fetchCount).toBe(2);
    expect(r1.candidates).toHaveLength(30);
    expect(r2.candidates).toHaveLength(30);
    expect(r3.candidates.some((c) => c.uid === "wh-sf001")).toBe(false);
    // Cloned arrays ensure callers cannot mutate each other's responses
    r1.candidates.pop();
    expect(r2.candidates).toHaveLength(30);
  });

  it("enforces Wallhaven 36 req/60s sliding-window governor: adaptive /w/<id> audits (5 -> 2 -> 0) and skips secondary passes at >= 38", async () => {
    expect(computeWallhavenAuditBudget(0)).toBe(5);
    expect(computeWallhavenAuditBudget(14)).toBe(5);
    expect(computeWallhavenAuditBudget(15)).toBe(2);
    expect(computeWallhavenAuditBudget(26)).toBe(2);
    expect(computeWallhavenAuditBudget(27)).toBe(0);
    expect(computeWallhavenAuditBudget(39)).toBe(0);

    let searchCalls = 0;
    let metaCalls = 0;
    let batchSeq = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        searchCalls++;
        batchSeq++;
        const prefix = `b${String(batchSeq).padStart(2, "0")}`;
        return new Response(JSON.stringify({ data: makeWallhavenItems(prefix, 10, 1) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("wallhaven.cc/api/v1/w/")) {
        metaCalls++;
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "mountains" }, { name: "mist" }],
              source: "",
              uploader: { username: "curator" },
              created_at: "2020-05-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Stage A: < 15 recent reqs -> 5 /w/<id> detail audits
    resetProviderGovernors();
    await discoverWallpapers({
      query: "misty mountains a",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: true,
      limit: 12,
    });
    expect(searchCalls).toBe(1);
    expect(metaCalls).toBe(5);
    expect(getWallhavenRecentRequestCount()).toBe(6);

    // Push recent Wallhaven requests into [15..26] window (total 15 before next discover -> 16 after search)
    for (let i = 0; i < 9; i++) {
      await fetchWallhavenMeta(`fill${String(i).padStart(3, "0")}`);
    }
    expect(getWallhavenRecentRequestCount()).toBe(15);

    // Stage B: 15..26 recent reqs -> scaled down to 2 /w/<id> detail audits
    searchCalls = 0;
    metaCalls = 0;
    await discoverWallpapers({
      query: "misty mountains b",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: true,
      limit: 12,
    });
    expect(searchCalls).toBe(1);
    expect(metaCalls).toBe(2);

    // Push recent Wallhaven requests to >= 27
    while (getWallhavenRecentRequestCount() < 27) {
      await fetchWallhavenMeta(`hi${String(getWallhavenRecentRequestCount()).padStart(4, "0")}`);
    }

    // Stage C: >= 27 recent reqs -> 0 /w/<id> detail audits (falls back cleanly to ai_art_filter=1)
    searchCalls = 0;
    metaCalls = 0;
    const degradedRes = await discoverWallpapers({
      query: "misty mountains c",
      sources: ["wallhaven", "wikimedia"],
      strictAiFilter: true,
      limit: 12,
    });
    expect(searchCalls).toBe(1);
    expect(metaCalls).toBe(0);
    expect(degradedRes.candidates).toHaveLength(10);
    expect(degradedRes.candidates.every((c) => c.provenance?.tagsVerified === false)).toBe(true);

    // Push recent Wallhaven requests to >= 38
    while (getWallhavenRecentRequestCount() < 38) {
      await fetchWallhavenMeta(`mx${String(getWallhavenRecentRequestCount()).padStart(4, "0")}`);
    }

    // Stage D: >= 38 recent reqs -> single-provider Wallhaven skips secondary fallback search pass cleanly
    searchCalls = 0;
    metaCalls = 0;
    const highLoadSingle = await discoverWallpapers({
      query: "obsidian geometry",
      mediaProfile: "digital",
      sources: ["wallhaven"],
      strictAiFilter: true,
      limit: 42,
    });
    expect(searchCalls).toBe(1);
    expect(metaCalls).toBe(0);
    expect(highLoadSingle.candidates).toHaveLength(10);
    expect(highLoadSingle.warnings).toHaveLength(0);

    resetProviderGovernors();
    expect(getWallhavenRecentRequestCount()).toBe(0);
  });

  it("enforces Unsplash hard policy: 0 burn on intent=curated & page > 1, 40/hr cap, and X-Ratelimit-Remaining <= 5 fail-open", async () => {
    const prevKey = process.env.UNSPLASH_ACCESS_KEY;
    process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-key";

    let unsplashCalls = 0;
    let remainingHeaderValue = "45";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("api.unsplash.com/search/photos")) {
        unsplashCalls++;
        return new Response(
          JSON.stringify({
            results: [
              {
                id: `un${unsplashCalls}`,
                width: 4000,
                height: 2250,
                alt_description: "Alpine dawn peaks",
                urls: { raw: `https://images.unsplash.com/photo-un${unsplashCalls}` },
                links: { html: `https://unsplash.com/photos/un${unsplashCalls}` },
                user: { name: "Alpine Photog" },
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "X-Ratelimit-Remaining": remainingHeaderValue,
            },
          },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: makeWallhavenItems("wh", 2, 1) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      // 1. intent="curated" -> 0 Unsplash calls (both orchestrator and direct collector)
      const curatedRes = await discoverWallpapers({
        query: "misty mountains",
        intent: "curated",
        page: 1,
        sources: ["wallhaven", "unsplash"],
        strictAiFilter: false,
      });
      expect(unsplashCalls).toBe(0);
      expect(curatedRes.enabledProviders).not.toContain("unsplash");

      const directCurated = await collectUnsplashCandidates(
        { query: "misty mountains", intent: "curated", page: 1 },
        "test-unsplash-key",
      );
      expect(directCurated).toEqual([]);
      expect(unsplashCalls).toBe(0);

      // 2. page > 1 (even on intent="search") -> 0 Unsplash calls
      const page2Res = await discoverWallpapers({
        query: "misty mountains",
        intent: "search",
        page: 2,
        sources: ["wallhaven", "unsplash"],
        strictAiFilter: false,
      });
      expect(unsplashCalls).toBe(0);
      expect(page2Res.enabledProviders).not.toContain("unsplash");

      const directPage2 = await collectUnsplashCandidates(
        { query: "misty mountains", intent: "search", page: 2 },
        "test-unsplash-key",
      );
      expect(directPage2).toEqual([]);
      expect(unsplashCalls).toBe(0);

      // 3. intent="search", page=1 with X-Ratelimit-Remaining <= 5 -> returns results cleanly, then fails open
      remainingHeaderValue = "5";
      const lowRemRes = await discoverWallpapers({
        query: "dolomites sunrise",
        intent: "search",
        page: 1,
        sources: ["wallhaven", "unsplash"],
        strictAiFilter: false,
      });
      expect(unsplashCalls).toBe(1);
      expect(lowRemRes.warnings).toHaveLength(0);
      expect(lowRemRes.candidates.some((c) => c.provider === "unsplash")).toBe(true);
      expect(isUnsplashInCooldown()).toBe(true);

      // Subsequent search during cooldown makes 0 Unsplash calls and throws no error
      const cooldownRes = await discoverWallpapers({
        query: "iceland basalt",
        intent: "search",
        page: 1,
        sources: ["wallhaven", "unsplash"],
        strictAiFilter: false,
      });
      expect(unsplashCalls).toBe(1);
      expect(cooldownRes.warnings).toHaveLength(0);
      expect(cooldownRes.enabledProviders).not.toContain("unsplash");

      // 4. Hourly sliding counter hard cap (40/hr)
      resetProviderGovernors();
      unsplashCalls = 0;
      remainingHeaderValue = "45";
      for (let i = 0; i < 40; i++) {
        const items = await collectUnsplashCandidates(
          { query: `alpine ridge ${i}`, intent: "search", page: 1 },
          "test-unsplash-key",
        );
        expect(items).toHaveLength(1);
      }
      expect(unsplashCalls).toBe(40);
      expect(getUnsplashRecentRequestCount()).toBe(40);

      // 41st call within the hour is blocked cleanly with 0 upstream calls
      const blocked41 = await collectUnsplashCandidates(
        { query: "alpine ridge 41", intent: "search", page: 1 },
        "test-unsplash-key",
      );
      expect(blocked41).toEqual([]);
      expect(unsplashCalls).toBe(40);
    } finally {
      if (prevKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
      else process.env.UNSPLASH_ACCESS_KEY = prevKey;
    }
  });

  it("prevents L3 cache & singleflight under-fill when a higher limit (42) follows a lower-limit fetch (24) on the same recipe", async () => {
    let searchCalls = 0;
    let releaseFirstCall!: () => void;
    let gateFirstCall = false;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        searchCalls++;
        const callIndex = searchCalls;
        if (gateFirstCall && callIndex === 1) {
          await firstGate;
        }
        const sorting = new URL(url).searchParams.get("sorting");
        const items =
          sorting === "favorites"
            ? makeWallhavenItems("obf", 24, 1)
            : makeWallhavenItems("obr", 24, 1);
        return new Response(JSON.stringify({ data: items }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const baseRecipe = {
      query: "minimalism dark",
      mediaProfile: "digital" as const,
      tone: "oled" as const,
      colorHex: "#000000",
      sources: ["wallhaven"] as Array<"wallhaven">,
      intent: "curated" as const,
      strictAiFilter: false,
    };

    // 1. Sequential: For You fetches recipe at limit=24 (1 Wallhaven pass -> 24 cached)
    const smallRes = await discoverWallpapers({ ...baseRecipe, limit: 24 });
    expect(smallRes.candidates).toHaveLength(24);
    expect(searchCalls).toBe(1);

    // 2. Clicking OLED Black -> Pure Minimal requests same recipe at limit=42:
    // MUST bypass the 24-limit L3 entry, run both Wallhaven passes, return 42, and upgrade the cache!
    const largeRes = await discoverWallpapers({ ...baseRecipe, limit: 42 });
    expect(largeRes.candidates).toHaveLength(42);
    expect(searchCalls).toBe(3); // +2 passes for limit=42

    // 3. Subsequent limit=42 and limit=24 calls both hit upgraded L3 cache (0 extra upstream calls)
    const cached42 = await discoverWallpapers({ ...baseRecipe, limit: 42 });
    const cached24 = await discoverWallpapers({ ...baseRecipe, limit: 24 });
    expect(cached42.candidates).toHaveLength(42);
    expect(cached24.candidates).toHaveLength(24);
    expect(searchCalls).toBe(3);

    // 4. Concurrent singleflight: in-flight limit=24 does NOT under-fill concurrent limit=42,
    //    AND in-flight limit=42 DOES coalesce concurrent limit=24 without downgrading cache!
    clearDiscoveryCache();
    searchCalls = 0;
    gateFirstCall = true;

    const pSmall = discoverWallpapers({ ...baseRecipe, limit: 24 });
    const pLarge = discoverWallpapers({ ...baseRecipe, limit: 42 });
    const pCoalescedSmall = discoverWallpapers({ ...baseRecipe, limit: 24 });

    // Wait for limit=42 (and its coalesced limit=24 follower) to finish BEFORE releasing slower limit=24
    const [resLarge, resCoalescedSmall] = await Promise.all([pLarge, pCoalescedSmall]);
    expect(resLarge.candidates).toHaveLength(42);
    expect(resCoalescedSmall.candidates).toHaveLength(24);
    // pSmall ran 1 search call (gated) + pLarge ran 2 search calls (shared with pCoalescedSmall)
    expect(searchCalls).toBe(3);

    // Release slower limit=24 -> must NOT downgrade the cached fetchedLimit=42 entry!
    releaseFirstCall();
    const resSmall = await pSmall;
    expect(resSmall.candidates).toHaveLength(24);

    const afterRace42 = await discoverWallpapers({ ...baseRecipe, limit: 42 });
    expect(afterRace42.candidates).toHaveLength(42);
    expect(searchCalls).toBe(3);
  });
});

describe("API compliance: attribution metadata, UTM, headers, pacing, governors & split proxy caching", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    resetProviderGovernors();
  });

  const VALID_PNG_BYTES = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
    0x52, 0x01, 0x02, 0x03, 0x04,
  ]);

  it("Wikimedia extracts LicenseUrl, UsageTerms, Credit fallback, authorUrl, uses iiurlwidth=960, updated User-Agent, and respects Retry-After on 429", async () => {
    expect(WALLROOM_USER_AGENT).toContain("Wallroom/1.0");
    expect(WALLROOM_USER_AGENT).toContain("https://github.com/nitrawf/wallroom");
    expect(getWallroomUserAgent("ops@example.org")).toContain("mailto:ops@example.org");

    const requestedUrls: string[] = [];
    const requestedUas: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      requestedUas.push(new Headers(init?.headers).get("user-agent") ?? "");
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "File:Patagonia_Fitz_Roy_Dawn.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/a/a1/Patagonia_Fitz_Roy_Dawn.jpg",
                    thumburl:
                      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Patagonia_Fitz_Roy_Dawn.jpg/960px-Patagonia_Fitz_Roy_Dawn.jpg",
                    descriptionurl:
                      "https://commons.wikimedia.org/wiki/File:Patagonia_Fitz_Roy_Dawn.jpg",
                    width: 4096,
                    height: 2304,
                    size: 4_800_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      Artist: {
                        value: '<a href="//commons.wikimedia.org/wiki/User:ClaraLens">Clara Lens</a>',
                      },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                      LicenseUrl: { value: "http://creativecommons.org/licenses/by-sa/4.0/" },
                      UsageTerms: { value: "Creative Commons Attribution-Share Alike 4.0" },
                      Categories: { value: "Featured pictures of mountains" },
                    },
                  },
                ],
              },
              "2": {
                title: "File:Atacama_Milky_Way_Observatory.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/b/b2/Atacama_Milky_Way_Observatory.jpg",
                    descriptionurl:
                      "https://commons.wikimedia.org/wiki/File:Atacama_Milky_Way_Observatory.jpg",
                    width: 4096,
                    height: 2304,
                    size: 4_200_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      Artist: { value: "" },
                      Credit: {
                        value:
                          '<a href="https://www.eso.org/public/images/eso1234a/">ESO / Y. Beletsky</a>',
                      },
                      UsageTerms: { value: "Creative Commons Attribution 4.0" },
                      LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0" },
                      Categories: { value: "Quality images|Astronomy" },
                    },
                  },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // 1. Curated category query -> iiurlwidth=960, LicenseUrl/UsageTerms/Credit/authorUrl parsed
    const curated = await collectWikimediaCandidates({
      wikimediaCategories: ["Featured_pictures_of_mountains"],
    });
    expect(requestedUrls).toHaveLength(1);
    expect(new URL(requestedUrls[0]).searchParams.get("iiurlwidth")).toBe("960");
    expect(requestedUas[0]).toContain("Wallroom/1.0");
    expect(curated).toHaveLength(2);

    const patagonia = curated.find((c) => c.title.includes("Patagonia"))!;
    expect(patagonia.attribution).toBe("Clara Lens");
    expect(patagonia.authorUrl).toBe("https://commons.wikimedia.org/wiki/User:ClaraLens");
    expect(patagonia.license).toBe("CC BY-SA 4.0");
    expect(patagonia.licenseUrl).toBe("https://creativecommons.org/licenses/by-sa/4.0/");

    const atacama = curated.find((c) => c.title.includes("Atacama"))!;
    expect(atacama.attribution).toBe("ESO / Y. Beletsky");
    expect(atacama.authorUrl).toBe("https://www.eso.org/public/images/eso1234a/");
    expect(atacama.license).toBe("Creative Commons Attribution 4.0");
    expect(atacama.licenseUrl).toBe("https://creativecommons.org/licenses/by/4.0");

    // 2. Keyword CirrusSearch -> iiurlwidth=960
    requestedUrls.length = 0;
    await collectWikimediaCandidates({ query: "patagonia dawn" });
    expect(new URL(requestedUrls[0]).searchParams.get("iiurlwidth")).toBe("960");

    // 3. Short Retry-After: 0 on 429 retries once and succeeds cleanly
    vi.restoreAllMocks();
    resetProviderGovernors();
    let wmAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      wmAttempt++;
      if (wmAttempt === 1) {
        return new Response("Slow down", {
          status: 429,
          statusText: "Too Many Requests",
          headers: { "Retry-After": "0" },
        });
      }
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "9": {
                title: "File:Recovered_Alpine_Ridge.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/9/99/Recovered_Alpine_Ridge.jpg",
                    width: 4000,
                    height: 2250,
                    size: 3_500_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      LicenseShortName: { value: "CC0" },
                      Categories: { value: "Quality images" },
                    },
                  },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const recovered = await collectWikimediaCandidates({
      wikimediaCategories: ["Featured_pictures_of_mountains"],
    });
    expect(wmAttempt).toBe(2);
    expect(recovered).toHaveLength(1);
    expect(isWikimediaInCooldown()).toBe(false);

    // 4. Long Retry-After: 90 sets cooldown without blocking and skips remaining requests
    vi.restoreAllMocks();
    resetProviderGovernors();
    let longCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      longCalls++;
      return new Response("Rate Limited", {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "Retry-After": "90" },
      });
    });
    const beforeCooldown = Date.now();
    await expect(
      collectWikimediaCandidates({
        wikimediaCategories: ["Featured_pictures_of_mountains", "Featured_pictures_of_forests"],
      }),
    ).rejects.toThrow(/429/);
    expect(longCalls).toBe(1);
    expect(isWikimediaInCooldown()).toBe(true);
    expect(getWikimediaCooldownUntil()).toBeGreaterThanOrEqual(beforeCooldown + 85_000);
    resetProviderGovernors();
    expect(isWikimediaInCooldown()).toBe(false);
  });

  it("Unsplash appends UTM to authorUrl & sourceUrl, sends Accept-Version: v1, and hardens /api/track-download path + same-origin checks", async () => {
    expect(appendUnsplashUtm("https://unsplash.com/photos/abc123")).toBe(
      "https://unsplash.com/photos/abc123?utm_source=wallroom&utm_medium=referral",
    );
    expect(appendUnsplashUtm("https://unsplash.com/@jane?utm_source=old&ref=1")).toBe(
      "https://unsplash.com/@jane?utm_source=wallroom&ref=1&utm_medium=referral",
    );
    expect(appendUnsplashUtm("javascript:alert(1)")).toBeUndefined();

    // Path restriction on isAllowedUnsplashTrackUrl
    expect(
      isAllowedUnsplashTrackUrl("https://api.unsplash.com/photos/LBI7cgq3pbM/download?ixid=123").ok,
    ).toBe(true);
    expect(
      isAllowedUnsplashTrackUrl("https://api.unsplash.com/search/photos?query=mountain").ok,
    ).toBe(false);
    expect(isAllowedUnsplashTrackUrl("https://api.unsplash.com/photos/LBI7cgq3pbM").ok).toBe(false);
    expect(
      isAllowedUnsplashTrackUrl("https://api.unsplash.com/photos/LBI7cgq3pbM/download/extra").ok,
    ).toBe(false);
    expect(
      isAllowedUnsplashTrackUrl("https://api.unsplash.com/photos/..%2Fme/download").ok,
    ).toBe(false);
    expect(isAllowedUnsplashTrackUrl("https://api.unsplash.com/users/jane").ok).toBe(false);

    // Search sends Accept-Version: v1 and populates UTM authorUrl & sourceUrl
    let sentAcceptVersion: string | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sentAcceptVersion = new Headers(init?.headers).get("accept-version");
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "u100",
              width: 4000,
              height: 2250,
              alt_description: "Misty fjord ridge",
              urls: { raw: "https://images.unsplash.com/photo-u100?ixid=abc" },
              links: {
                html: "https://unsplash.com/photos/u100",
                download_location: "https://api.unsplash.com/photos/u100/download?ixid=abc",
              },
              user: {
                name: "Soren Fjord",
                username: "sorenfjord",
                links: { html: "https://unsplash.com/@sorenfjord" },
              },
            },
            {
              id: "u101",
              width: 4000,
              height: 2250,
              alt_description: "Dark basalt cliffs",
              urls: { raw: "https://images.unsplash.com/photo-u101" },
              links: {
                html: "https://unsplash.com/photos/u101",
                download_location: "https://api.unsplash.com/photos/u101/download",
              },
              user: {
                name: "Mina North",
                username: "minanorth",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const items = await collectUnsplashCandidates(
      { query: "misty fjord", intent: "search", page: 1 },
      "test-unsplash-key",
    );
    expect(sentAcceptVersion).toBe("v1");
    expect(items).toHaveLength(2);
    expect(items[0].authorUrl).toBe(
      "https://unsplash.com/@sorenfjord?utm_source=wallroom&utm_medium=referral",
    );
    expect(items[0].sourceUrl).toBe(
      "https://unsplash.com/photos/u100?utm_source=wallroom&utm_medium=referral",
    );
    expect(items[1].authorUrl).toBe(
      "https://unsplash.com/@minanorth?utm_source=wallroom&utm_medium=referral",
    );

    // /api/track-download same-origin Origin/Referer checks + Accept-Version: v1 + path check
    vi.restoreAllMocks();
    const prevKey = process.env.UNSPLASH_ACCESS_KEY;
    process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-key";
    const trackHeaders: Array<{ url: string; acceptVersion: string | null; auth: string | null }> =
      [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const h = new Headers(init?.headers);
      trackHeaders.push({
        url: String(input),
        acceptVersion: h.get("accept-version"),
        auth: h.get("authorization"),
      });
      return new Response(JSON.stringify({ url: "https://images.unsplash.com/ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    try {
      const validTrack = "https://api.unsplash.com/photos/u100/download?ixid=abc";

      // Cross-origin Origin -> 403
      const crossOriginRes = await trackDownloadPost(
        new NextRequest("https://wallroom.app/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: validTrack }),
          headers: {
            "content-type": "application/json",
            origin: "https://evil.example.com",
          },
        }),
      );
      expect(crossOriginRes.status).toBe(403);

      // Cross-site Referer -> 403
      const crossRefererRes = await trackDownloadPost(
        new NextRequest("https://wallroom.app/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: validTrack }),
          headers: {
            "content-type": "application/json",
            referer: "https://evil.example.com/drain.html",
          },
        }),
      );
      expect(crossRefererRes.status).toBe(403);

      // Null Origin -> 403
      const nullOriginRes = await trackDownloadPost(
        new NextRequest("https://wallroom.app/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: validTrack }),
          headers: {
            "content-type": "application/json",
            origin: "null",
          },
        }),
      );
      expect(nullOriginRes.status).toBe(403);

      // Non-download api.unsplash.com path -> 403
      const badPathRes = await trackDownloadPost(
        new NextRequest("https://wallroom.app/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: "https://api.unsplash.com/search/photos?query=test" }),
          headers: {
            "content-type": "application/json",
            origin: "https://wallroom.app",
          },
        }),
      );
      expect(badPathRes.status).toBe(403);
      expect(trackHeaders).toHaveLength(0);

      // Matching same-origin Origin & Referer -> 200 + Accept-Version: v1
      const okSameOrigin = await trackDownloadPost(
        new NextRequest("https://wallroom.app/api/track-download", {
          method: "POST",
          body: JSON.stringify({ trackUrl: validTrack }),
          headers: {
            "content-type": "application/json",
            origin: "https://wallroom.app",
            referer: "https://wallroom.app/",
          },
        }),
      );
      expect(okSameOrigin.status).toBe(200);
      expect(trackHeaders).toHaveLength(1);
      expect(trackHeaders[0].acceptVersion).toBe("v1");
      expect(trackHeaders[0].auth).toBe("Client-ID test-unsplash-key");

      // /api/proxy ?track= ping also sends Accept-Version: v1
      vi.restoreAllMocks();
      const proxyTrackHeaders: Array<string | null> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const u = String(input);
        if (u.includes("api.unsplash.com")) {
          proxyTrackHeaders.push(new Headers(init?.headers).get("accept-version"));
          return new Response("{}", { status: 200 });
        }
        return new Response(VALID_PNG_BYTES, {
          status: 200,
          headers: {
            "content-type": "image/png",
            "content-length": String(VALID_PNG_BYTES.byteLength),
          },
        });
      });

      const proxyWithTrack = await proxyGet(
        new NextRequest(
          `https://wallroom.app/api/proxy?url=${encodeURIComponent(
            "https://images.unsplash.com/photo-u100?w=3840",
          )}&track=${encodeURIComponent(validTrack)}`,
          { headers: { origin: "https://wallroom.app" } },
        ),
      );
      expect(proxyWithTrack.status).toBe(200);
      expect(proxyTrackHeaders).toEqual(["v1"]);
    } finally {
      if (prevKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
      else process.env.UNSPLASH_ACCESS_KEY = prevKey;
    }
  });

  it("Pexels extracts photographer_url -> authorUrl, defaults sourceUrl, and tracks X-Ratelimit-Remaining / 429 cooldown", async () => {
    let pexelsCalls = 0;
    let remainingVal = "120";
    let statusCode = 200;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      pexelsCalls++;
      if (statusCode === 429) {
        return new Response("Rate limit exceeded", {
          status: 429,
          headers: { "Retry-After": "120" },
        });
      }
      return new Response(
        JSON.stringify({
          photos: [
            {
              id: 777,
              width: 4000,
              height: 2250,
              alt: "Calm obsidian mountain lake",
              photographer: "Aria Sterling",
              photographer_url: "https://www.pexels.com/@aria-sterling",
              url: "https://www.pexels.com/photo/calm-obsidian-mountain-lake-777/",
              src: {
                original: "https://images.pexels.com/photos/777/pexels-photo-777.jpeg",
                large: "https://images.pexels.com/photos/777/pexels-photo-777.jpeg?w=1200",
              },
            },
            {
              id: 778,
              width: 4000,
              height: 2250,
              alt: "Minimal sand dunes",
              photographer: "Kai Sand",
              src: {
                original: "https://images.pexels.com/photos/778/pexels-photo-778.jpeg",
              },
            },
          ],
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "X-Ratelimit-Remaining": remainingVal,
          },
        },
      );
    });

    const first = await collectPexelsCandidates({ query: "mountain lake" }, "pexels-test-key");
    expect(first).toHaveLength(2);
    expect(first[0].attribution).toBe("Aria Sterling");
    expect(first[0].authorUrl).toBe("https://www.pexels.com/@aria-sterling");
    expect(first[0].sourceUrl).toBe(
      "https://www.pexels.com/photo/calm-obsidian-mountain-lake-777/",
    );
    expect(first[1].sourceUrl).toBe("https://www.pexels.com");
    expect(isPexelsInCooldown()).toBe(false);

    // Low X-Ratelimit-Remaining <= 5 -> returns current page AND enters cooldown
    remainingVal = "4";
    const lowRem = await collectPexelsCandidates({ query: "sand dunes" }, "pexels-test-key");
    expect(lowRem).toHaveLength(2);
    expect(isPexelsInCooldown()).toBe(true);

    // Subsequent call during cooldown skips upstream cleanly
    const callsBeforeSkip = pexelsCalls;
    const skipped = await collectPexelsCandidates({ query: "fjord" }, "pexels-test-key");
    expect(skipped).toEqual([]);
    expect(pexelsCalls).toBe(callsBeforeSkip);

    // Reset + HTTP 429 cooldown
    resetProviderGovernors();
    expect(isPexelsInCooldown()).toBe(false);
    statusCode = 429;
    const rateLimited = await collectPexelsCandidates({ query: "fjord" }, "pexels-test-key");
    expect(rateLimited).toEqual([]);
    expect(isPexelsInCooldown()).toBe(true);
  });

  it("Konachan surfaces normalized artistSourceUrl without miscrediting booru uploader, enforces 350ms pacing, and tracks 429 cooldown", async () => {
    const timestamps: number[] = [];
    let callIdx = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      timestamps.push(Date.now());
      callIdx++;
      if (callIdx === 1) {
        // Empty first query forces the 2-token underscore fallback request
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 9001,
            tags: "violet_evergarden scenic sky_clouds",
            created_at: 1600000000,
            author: "booru_uploader_42",
            source: "http://www.pixiv.net/artworks/887766",
            score: 88,
            file_size: 2_800_000,
            file_url: "https://konachan.net/image/k1/Konachan.com%20-%209001.jpg",
            sample_url: "https://konachan.net/sample/k1/Konachan.com%20-%209001.jpg",
            width: 3840,
            height: 2160,
            rating: "s",
          },
          {
            id: 9002,
            tags: "violet_evergarden sunset",
            created_at: 1600000000,
            author: "another_uploader",
            source: "Official Artbook Scan",
            score: 50,
            file_size: 2_400_000,
            file_url: "https://konachan.net/image/k2/Konachan.com%20-%209002.jpg",
            width: 3840,
            height: 2160,
            rating: "s",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const res = await collectKonachanCandidates({ query: "violet evergarden" });
    expect(timestamps).toHaveLength(2);
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(320);

    expect(res).toHaveLength(2);
    const withSource = res.find((c) => c.uid === "kn-9001")!;
    expect(withSource.attribution).toBeUndefined();
    expect(withSource.provenance?.uploader).toBe("booru_uploader_42");
    expect(withSource.artistSourceUrl).toBe("https://www.pixiv.net/artworks/887766");

    const nonUrlSource = res.find((c) => c.uid === "kn-9002")!;
    expect(nonUrlSource.attribution).toBeUndefined();
    expect(nonUrlSource.provenance?.uploader).toBe("another_uploader");
    expect(nonUrlSource.artistSourceUrl).toBeUndefined();

    // HTTP 429 triggers Konachan cooldown and resets via resetProviderGovernors()
    vi.restoreAllMocks();
    resetProviderGovernors();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Too Many Requests", {
        status: 429,
        headers: { "Retry-After": "60" },
      }),
    );
    await expect(collectKonachanCandidates({ query: "frieren" })).rejects.toThrow(/429/);
    expect(isKonachanInCooldown()).toBe(true);
    resetProviderGovernors();
    expect(isKonachanInCooldown()).toBe(false);
  });

  it("populates Wallhaven artistSourceUrl, Cleveland CC0 licenseUrl, and NASA photographer priority + concurrency cap of 3", async () => {
    // 1. Wallhaven artistSourceUrl + Cleveland licenseUrl
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "src101",
                path: "https://w.wallhaven.cc/full/sr/wallhaven-src101.jpg",
                url: "https://wallhaven.cc/w/src101",
                category: "general",
                file_size: 3_200_000,
                favorites: 300,
                colors: ["#112233", "#334455"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/w/src101")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "mountains" }, { name: "lake" }],
              source: "http://www.artstation.com/artwork/xyz123",
              uploader: { username: "wh_curator" },
              created_at: "2020-01-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("openaccess-api.clevelandart.org")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 4242,
                title: "Twilight Harbor",
                creation_date_earliest: 1888,
                type: "Painting",
                url: "https://www.clevelandart.org/art/1950.42",
                creators: [{ description: "Claude Monet" }],
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/1950.42/1950.42_print.jpg",
                    width: 3400,
                    height: 2100,
                    filesize: 4_100_000,
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const whRes = await discoverWallpapers({
      query: "alpine lake",
      sources: ["wallhaven"],
      strictAiFilter: true,
    });
    expect(whRes.candidates).toHaveLength(1);
    expect(whRes.candidates[0].artistSourceUrl).toBe("https://www.artstation.com/artwork/xyz123");
    expect(whRes.candidates[0].provenance?.uploader).toBe("wh_curator");

    const cmaRes = await collectClevelandCandidates({ query: "twilight" });
    expect(cmaRes).toHaveLength(1);
    expect(cmaRes[0].licenseUrl).toBe("https://creativecommons.org/publicdomain/zero/1.0/");

    // 2. NASA photographer priority + manifest concurrency <= 3
    vi.restoreAllMocks();
    let inFlightManifests = 0;
    let peakManifestConcurrency = 0;
    const nasaItems = Array.from({ length: 8 }, (_, idx) => ({
      href: `https://images-assets.nasa.gov/image/PIA3000${idx}/collection.json`,
      data: [
        {
          nasa_id: `PIA3000${idx}`,
          title: `Deep Space Nebula ${idx}`,
          photographer: idx === 0 ? "Bill Ingalls" : undefined,
          secondary_creator: idx === 1 ? "NASA/ESA/CSA" : undefined,
          center: "GSFC",
          date_created: "2021-05-01T00:00:00Z",
        },
      ],
    }));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("images-api.nasa.gov/search")) {
        return new Response(JSON.stringify({ collection: { items: nasaItems } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("collection.json")) {
        inFlightManifests++;
        peakManifestConcurrency = Math.max(peakManifestConcurrency, inFlightManifests);
        await new Promise((r) => setTimeout(r, 15));
        inFlightManifests--;
        const idMatch = /image\/(PIA\d+)\//.exec(url);
        const id = idMatch ? idMatch[1] : "PIA30000";
        return new Response(
          JSON.stringify([`https://images-assets.nasa.gov/image/${id}/${id}~orig.jpg`]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const nasaRes = await collectNasaCandidates({ query: "deep space nebula" }, 8);
    expect(nasaRes).toHaveLength(8);
    expect(peakManifestConcurrency).toBeLessThanOrEqual(3);
    expect(nasaRes[0].attribution).toBe("Bill Ingalls");
    expect(nasaRes[1].attribution).toBe("NASA/ESA/CSA");
    expect(nasaRes[2].attribution).toBe("GSFC");
  });

  it("/api/proxy splits Cache-Control: public Edge caching ONLY for CC0/Wikimedia/NASA open hosts, private no-store for all others", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(VALID_PNG_BYTES, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(VALID_PNG_BYTES.byteLength),
        },
      });
    });

    const publicHosts = [
      "https://upload.wikimedia.org/wikipedia/commons/a/aa/Mountain.png",
      "https://openaccess-cdn.clevelandart.org/1916.1034/1916.1034_print.png",
      "https://images-assets.nasa.gov/image/PIA25000/PIA25000~orig.png",
      "https://cdn.esawebb.org/archives/images/large/weic2623a.png",
      "https://cdn.esahubble.org/archives/images/large/heic2501a.png",
      "https://cdn.eso.org/images/large/eso2616d.png",
    ];
    for (const target of publicHosts) {
      const res = await proxyGet(
        new NextRequest(`https://wallroom.app/api/proxy?url=${encodeURIComponent(target)}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control"), `expected public cache for ${target}`).toBe(
        "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400",
      );
    }

    const privateNoStoreHosts = [
      "https://images.unsplash.com/photo-12345?w=3840&fm=png",
      "https://images.pexels.com/photos/12345/pexels-photo-12345.png",
      "https://konachan.net/image/abc123/Konachan.com%20-%2012345.png",
      "https://konachan.com/image/abc123/Konachan.com%20-%2012345.png",
      "https://w.wallhaven.cc/full/ab/wallhaven-ab1234.png",
      "https://th.wallhaven.cc/lg/ab/ab1234.png",
      "https://blenderartists.org/uploads/default/original/4X/a/b/c/render.png",
      "https://cdn.pixabay.com/photo/2025/01/01/12/00/mountain.png",
      "https://pixabay.com/get/g123456.png",
      "https://live.staticflickr.com/65535/53123456789_abc_o.png",
    ];
    for (const target of privateNoStoreHosts) {
      const res = await proxyGet(
        new NextRequest(`https://wallroom.app/api/proxy?url=${encodeURIComponent(target)}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control"), `expected private, no-store for ${target}`).toBe(
        "private, no-store",
      );
    }
  });

  it("Wallhaven portrait (9:19.5) and ultrawide (21:9) select uncropped thumbs.original and enforce aspect ratio bounds", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        if (url.includes("ratios=portrait")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "port01",
                  path: "https://w.wallhaven.cc/full/po/wallhaven-port01.jpg",
                  url: "https://wallhaven.cc/w/port01",
                  file_size: 2_400_000,
                  favorites: 220,
                  colors: ["#102030", "#304050"],
                  resolution: "2160x3840",
                  dimension_x: 2160,
                  dimension_y: 3840, // r=0.5625 -> PASS portrait
                  thumbs: {
                    large: "https://th.wallhaven.cc/lg/po/port01.jpg",
                    original: "https://th.wallhaven.cc/orig/po/port01.jpg",
                  },
                },
                {
                  id: "port02",
                  path: "https://w.wallhaven.cc/full/po/wallhaven-port02.jpg",
                  url: "https://wallhaven.cc/w/port02",
                  file_size: 2_200_000,
                  favorites: 180,
                  colors: ["#203040", "#405060"],
                  resolution: "2400x3200",
                  dimension_x: 2400,
                  dimension_y: 3200, // r=0.75 (3:4) -> PASS portrait
                  thumbs: {
                    large: "https://th.wallhaven.cc/lg/po/port02.jpg",
                    original: "https://th.wallhaven.cc/orig/po/port02.jpg",
                  },
                },
                {
                  id: "squarish",
                  path: "https://w.wallhaven.cc/full/sq/wallhaven-squarish.jpg",
                  url: "https://wallhaven.cc/w/squarish",
                  file_size: 2_100_000,
                  favorites: 190,
                  colors: ["#203040", "#405060"],
                  resolution: "2560x3000",
                  dimension_x: 2560,
                  dimension_y: 3000, // r=0.85 -> REJECT near-square
                  thumbs: {
                    large: "https://th.wallhaven.cc/lg/sq/squarish.jpg",
                    original: "https://th.wallhaven.cc/orig/sq/squarish.jpg",
                  },
                },
                {
                  id: "land5k",
                  path: "https://w.wallhaven.cc/full/la/wallhaven-land5k.jpg",
                  url: "https://wallhaven.cc/w/land5k",
                  file_size: 3_500_000,
                  favorites: 300,
                  colors: ["#102030", "#304050"],
                  resolution: "5120x2880",
                  dimension_x: 5120,
                  dimension_y: 2880, // r=1.78 landscape -> REJECT even though >= 1440x2560!
                  thumbs: {
                    large: "https://th.wallhaven.cc/lg/la/land5k.jpg",
                    original: "https://th.wallhaven.cc/orig/la/land5k.jpg",
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("ratios=21x9")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "uw0001",
                  path: "https://w.wallhaven.cc/full/uw/wallhaven-uw0001.jpg",
                  url: "https://wallhaven.cc/w/uw0001",
                  file_size: 3_200_000,
                  favorites: 240,
                  colors: ["#102030", "#304050"],
                  resolution: "5120x2160",
                  dimension_x: 5120,
                  dimension_y: 2160,
                  thumbs: {
                    large: "https://th.wallhaven.cc/lg/uw/uw0001.jpg",
                    original: "https://th.wallhaven.cc/orig/uw/uw0001.jpg",
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      return new Response("Not Found", { status: 404 });
    });

    const portraitRes = await discoverWallpapers({
      query: "mountain night sky",
      sources: ["wallhaven"],
      aspectRatio: "9:19.5",
      minResolution: "4k",
      strictAiFilter: false,
    });
    expect(portraitRes.candidates.map((c) => c.uid)).toEqual(["wh-port01", "wh-port02"]);
    expect(portraitRes.candidates[0].thumbUrl).toBe("https://th.wallhaven.cc/orig/po/port01.jpg");
    expect(portraitRes.candidates[1].thumbUrl).toBe("https://th.wallhaven.cc/orig/po/port02.jpg");

    const ultrawideRes = await discoverWallpapers({
      query: "mountain night sky",
      sources: ["wallhaven"],
      aspectRatio: "21:9",
      minResolution: "4k",
      strictAiFilter: false,
    });
    expect(ultrawideRes.candidates).toHaveLength(1);
    expect(ultrawideRes.candidates[0].thumbUrl).toBe("https://th.wallhaven.cc/orig/uw/uw0001.jpg");
  });

  it("Fine Art in portrait mode anchors Wallhaven relaxed queries to painting and broadens Cleveland landscape queries", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("openaccess-api.clevelandart.org")) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get("q") || "";
        if (q.includes("landscape")) {
          // Landscape query returns only horizontal paintings -> filtered out in portrait mode
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 1001,
                  title: "Wide Horizon Painting",
                  creation_date_earliest: 1882,
                  type: "Painting",
                  images: {
                    print: {
                      url: "https://openaccess-cdn.clevelandart.org/1001/1001_print.jpg",
                      width: "3400",
                      height: "2100",
                      filesize: "3200000",
                    },
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        // Portrait fallback without "landscape" returns genuine vertical museum paintings
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 2002,
                title: "Vertical Impressionist Garden",
                creation_date_earliest: 1888,
                type: "Painting",
                creators: [{ description: "Claude Monet" }],
                images: {
                  print: {
                    url: "https://openaccess-cdn.clevelandart.org/2002/2002_print.jpg",
                    width: "2200",
                    height: "3400",
                    filesize: "4100000",
                  },
                  web: {
                    url: "https://openaccess-cdn.clevelandart.org/2002/2002_web.jpg",
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const artRes = await discoverWallpapers({
      query: "impressionist landscape",
      mediaProfile: "art",
      sources: ["cleveland", "wallhaven"],
      aspectRatio: "9:19.5",
      minResolution: "2k",
      strictAiFilter: false,
    });

    // Cleveland portrait fallback must return vertical museum painting
    expect(artRes.candidates.map((c) => c.uid)).toEqual(["cma-2002"]);

    // Wallhaven must NEVER query bare "landscape" without a painting anchor in art profile
    const whQueries = requestedUrls
      .filter((u) => u.includes("wallhaven.cc/api/v1/search"))
      .map((u) => new URL(u).searchParams.get("q") || "");
    expect(whQueries.length).toBeGreaterThan(0);
    for (const wq of whQueries) {
      expect(wq.toLowerCase()).toMatch(/impressionist|painting/);
    }
  });

  it("directCors allows all 11 verified open-CORS hosts (including ESA, Blender Artists, Pixabay & Flickr), excludes w.wallhaven.cc & non-CORS hosts, and never falls back to /api/proxy on upstream HTTP 404/429", async () => {
    expect(DIRECT_CORS_HOSTS.size).toBe(11);
    expect(DIRECT_CORS_HOSTS.has("upload.wikimedia.org")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("images-assets.nasa.gov")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("images.unsplash.com")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("images.pexels.com")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("cdn.esawebb.org")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("cdn.esahubble.org")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("cdn.eso.org")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("blenderartists.org")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("cdn.pixabay.com")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("pixabay.com")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("live.staticflickr.com")).toBe(true);
    expect(DIRECT_CORS_HOSTS.has("w.wallhaven.cc")).toBe(false);
    expect(DIRECT_CORS_HOSTS.has("openaccess-cdn.clevelandart.org")).toBe(false);
    expect(DIRECT_CORS_HOSTS.has("konachan.net")).toBe(false);
    expect(DIRECT_CORS_HOSTS.has("konachan.com")).toBe(false);

    const wikiUrl = "https://upload.wikimedia.org/wikipedia/commons/a/aa/Mountain.png";
    const esaUrl = "https://cdn.esawebb.org/archives/images/large/weic2623a.jpg";
    const hubbleUrl = "https://cdn.esahubble.org/archives/images/large/heic2501a.jpg";
    const esoUrl = "https://cdn.eso.org/images/large/eso2616d.jpg";
    const blenderUrl = "https://blenderartists.org/uploads/default/original/4X/a/b/c/render.jpeg";
    const pixabayUrl = "https://cdn.pixabay.com/photo/2025/01/01/12/00/mountain.jpg";
    const flickrUrl = "https://live.staticflickr.com/65535/53123456789_abc_o.jpg";
    const whUrl = "https://w.wallhaven.cc/full/ab/wallhaven-ab1234.jpg";

    expect(isDirectCorsUrl(wikiUrl)).toBe(true);
    expect(isDirectCorsUrl(esaUrl)).toBe(true);
    expect(isDirectCorsUrl(hubbleUrl)).toBe(true);
    expect(isDirectCorsUrl(esoUrl)).toBe(true);
    expect(isDirectCorsUrl(blenderUrl)).toBe(true);
    expect(isDirectCorsUrl(pixabayUrl)).toBe(true);
    expect(isDirectCorsUrl(flickrUrl)).toBe(true);
    expect(
      isDirectCorsUrl("http://upload.wikimedia.org/wikipedia/commons/a/aa/Mountain.png"),
    ).toBe(false);
    expect(isDirectCorsUrl(whUrl)).toBe(false);
    expect(
      isDirectCorsUrl("https://openaccess-cdn.clevelandart.org/1915.534/1915.534_print.jpg"),
    ).toBe(false);

    // 1. Direct-CORS 200 never touches /api/proxy
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = String(input);
      calledUrls.push(u);
      return new Response(VALID_PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
    });

    const okBlob = await fetchImageBlobDirectOrProxy(wikiUrl);
    expect(okBlob.size).toBe(VALID_PNG_BYTES.byteLength);
    expect(calledUrls).toEqual([wikiUrl]);

    // 2. Direct-CORS HTTP 404 throws directly without retrying /api/proxy
    calledUrls.length = 0;
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      calledUrls.push(String(input));
      return new Response("Not Found", { status: 404 });
    });
    await expect(fetchImageBlobDirectOrProxy(wikiUrl)).rejects.toThrow(/404/);
    expect(calledUrls).toEqual([wikiUrl]);

    // 3. Non-CORS / referer-gated host (w.wallhaven.cc) calls /api/proxy directly without wasting a failing CORS fetch
    calledUrls.length = 0;
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      calledUrls.push(String(input));
      return new Response(VALID_PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
    });
    await fetchImageBlobDirectOrProxy(whUrl);
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toBe(`/api/proxy?url=${encodeURIComponent(whUrl)}`);
  });

  it("/api/proxy blocks Sec-Fetch-Site: cross-site anti-hotlink requests with 403 while allowing same-origin", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(VALID_PNG_BYTES, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(VALID_PNG_BYTES.byteLength),
        },
      });
    });

    const target = "https://openaccess-cdn.clevelandart.org/1916.1034/1916.1034_print.png";
    const blocked = await proxyGet(
      new NextRequest(`https://wallroom.app/api/proxy?url=${encodeURIComponent(target)}`, {
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(blocked.status).toBe(403);

    const allowed = await proxyGet(
      new NextRequest(`https://wallroom.app/api/proxy?url=${encodeURIComponent(target)}`, {
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(allowed.status).toBe(200);
  });

  it("collectKonachanCandidates prefers native-res jpeg_url for oversized PNGs and enforces 8 MB cap", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify([
          {
            id: 777001,
            tags: "scenic night_sky stars",
            width: 3840,
            height: 2160,
            file_size: 14_200_000,
            file_url: "https://konachan.net/image/a1/Konachan.com%20-%20777001.png",
            jpeg_url: "https://konachan.net/jpeg/a1/Konachan.com%20-%20777001.jpg",
            jpeg_width: 3840,
            jpeg_height: 2160,
            jpeg_file_size: 2_400_000,
            sample_url: "https://konachan.net/sample/a1/Konachan.com%20-%20777001.jpg",
            rating: "s",
            score: 80,
          },
          {
            id: 777002,
            tags: "scenic clouds sunset",
            width: 5120,
            height: 2880,
            file_size: 16_500_000,
            file_url: "https://konachan.net/image/a2/Konachan.com%20-%20777002.png",
            jpeg_url: "https://konachan.net/image/a2/Konachan.com%20-%20777002.png",
            jpeg_width: 5120,
            jpeg_height: 2880,
            jpeg_file_size: 0,
            sample_url: "https://konachan.net/sample/a2/Konachan.com%20-%20777002.jpg",
            rating: "s",
            score: 70,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const items = await collectKonachanCandidates({
      aspectRatio: "16:9",
      minResolution: "4k",
    });
    expect(items).toHaveLength(1);
    expect(items[0].uid).toBe("kn-777001");
    expect(items[0].url).toBe("https://konachan.net/jpeg/a1/Konachan.com%20-%20777001.jpg");
    expect(items[0].fileSize).toBe(2_400_000);
  });
});

describe("Provider 8: ESA Webb, ESA Hubble & ESO Observatories (Direct-CORS CC BY 4.0)", () => {
  const MOCK_WEBB_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Webb Images</title>
  <item>
    <title><![CDATA[Webb Captures Carina Nebula &amp; Cosmic Cliffs]]></title>
    <link>https://esawebb.org/images/weic2623a/</link>
    <pubDate>Tue, 18 Mar 2026 14:00:00 +0000</pubDate>
    <description><![CDATA[<p>Infrared view of a massive star-forming nebula captured by JWST NIRCam.</p>]]></description>
  </item>
  <item>
    <title>Transmission Spectrum of Exoplanet WASP-39 b (Chart)</title>
    <link>https://esawebb.org/images/weic2623b/</link>
    <pubDate>Mon, 17 Mar 2026 12:00:00 +0000</pubDate>
    <description>Graph comparing atmospheric spectra.</description>
  </item>
  <item>
    <title>Carina Nebula Compass Image (Annotated)</title>
    <link>https://esawebb.org/images/weic2623c/</link>
    <pubDate>Sun, 16 Mar 2026 12:00:00 +0000</pubDate>
    <description>Annotated compass orientation reference.</description>
  </item>
  <item>
    <title>Deep Spiral Galaxy NGC 628</title>
    <link>https://esawebb.org/images/weic2620a/</link>
    <pubDate>Fri, 14 Mar 2026 10:00:00 +0000</pubDate>
    <description>Dust filaments inside a grand-design spiral galaxy.</description>
  </item>
</channel></rss>`;

  const MOCK_HUBBLE_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Hubble Images</title>
  <item>
    <title>Orion Nebula Pillars in Visible Light</title>
    <link>https://esahubble.org/images/heic2501a/</link>
    <pubDate>Thu, 19 Mar 2026 09:00:00 +0000</pubDate>
    <description>Towering clouds of gas and newborn stars in the Orion Nebula.</description>
  </item>
  <item>
    <title>Infographic: Hubble Mirror Diagram</title>
    <link>https://esahubble.org/images/heic2501b/</link>
    <pubDate>Wed, 18 Mar 2026 09:00:00 +0000</pubDate>
    <description>Diagram explaining the primary mirror optics.</description>
  </item>
</channel></rss>`;

  const MOCK_ESO_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESO Images</title>
  <item>
    <title>Milky Way Arch Over Paranal Observatory</title>
    <link>https://www.eso.org/public/images/eso2616d/</link>
    <pubDate>Fri, 20 Mar 2026 16:00:00 +0000</pubDate>
    <description>The glowing Milky Way rises above the Very Large Telescope in the Atacama desert.</description>
  </item>
  <item>
    <title>Artist&#39;s Impression of a Binary Quasar</title>
    <link>https://www.eso.org/public/images/eso2616e/</link>
    <pubDate>Thu, 19 Mar 2026 16:00:00 +0000</pubDate>
    <description>An artist's impression showing two black holes.</description>
  </item>
  <item>
    <title>Lagoon Nebula Glowing Clouds</title>
    <link>https://www.eso.org/public/images/eso2610a/</link>
    <pubDate>Tue, 10 Mar 2026 12:00:00 +0000</pubDate>
    <description>VLT wide-field view of cosmic dust and starbirth.</description>
  </item>
</channel></rss>`;

  const installMockEsaFeeds = (opts?: { failHubble?: boolean }) => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "https://esawebb.org/images/feed/") {
        return new Response(MOCK_WEBB_RSS, {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
        });
      }
      if (url === "https://esahubble.org/images/feed/") {
        if (opts?.failHubble) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(MOCK_HUBBLE_RSS, {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
        });
      }
      if (url === "https://www.eso.org/public/images/feed/") {
        return new Response(MOCK_ESO_RSS, {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
        });
      }
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("images-api.nasa.gov/search")) {
        return new Response(JSON.stringify({ collection: { items: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });
    return requestedUrls;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
  });

  it("parses ESA/Webb, ESA/Hubble & ESO RSS XML, filters diagrams/charts/spectra/annotated/impressions, and emits verified direct-CORS URLs", async () => {
    const requestedUrls = installMockEsaFeeds();
    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };

    const items = await collectEsaCandidates({ query: "" }, 12, undefined, stats);
    expect(requestedUrls).toHaveLength(3);
    // 9 total items across 3 feeds: 4 filtered (spectrum/chart, compass/annotated, infographic/diagram, artist's impression) -> 5 clean photos
    expect(stats.totalScanned).toBe(9);
    expect(stats.nonWallpaper).toBe(4);
    expect(items).toHaveLength(5);

    const webb = items.find((c) => c.uid === "esa-webb-weic2623a")!;
    expect(webb).toBeDefined();
    expect(webb.title).toBe("Webb Captures Carina Nebula & Cosmic Cliffs");
    expect(webb.provider).toBe("esa");
    expect(webb.url).toBe("https://cdn.esawebb.org/archives/images/large/weic2623a.jpg");
    expect(webb.thumbUrl).toBe("https://cdn.esawebb.org/archives/images/screen/weic2623a.jpg");
    expect(webb.resolutionHint).toBe("4K+ Space");
    expect(webb.license).toBe("CC BY 4.0");
    expect(webb.licenseUrl).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(webb.attribution).toBe("ESA/Webb, NASA & CSA");
    expect(webb.sourceUrl).toBe("https://esawebb.org/images/weic2623a/");
    expect(webb.provenance).toEqual({
      createdYear: 2026,
      isPreAiEra: false,
      isHumanJuried: true,
      providerCategory: "space",
      detectedProfile: "photo",
    });

    const hubble = items.find((c) => c.uid === "esa-hubble-heic2501a")!;
    expect(hubble.url).toBe("https://cdn.esahubble.org/archives/images/large/heic2501a.jpg");
    expect(hubble.thumbUrl).toBe("https://cdn.esahubble.org/archives/images/screen/heic2501a.jpg");
    expect(hubble.attribution).toBe("ESA/Hubble & NASA");

    const eso = items.find((c) => c.uid === "esa-eso-eso2616d")!;
    expect(eso.url).toBe("https://cdn.eso.org/images/large/eso2616d.jpg");
    expect(eso.thumbUrl).toBe("https://cdn.eso.org/images/screen/eso2616d.jpg");
    expect(eso.attribution).toBe("ESO");

    // 30-min in-memory RSS feed cache serves repeat queries with 0 extra network requests
    const cachedSecond = await collectEsaCandidates({ query: "webb nebula" }, 12);
    expect(requestedUrls).toHaveLength(3);
    expect(cachedSecond[0].uid).toBe("esa-webb-weic2623a");
    expect(cachedSecond.map((c) => c.uid)).toContain("esa-hubble-heic2501a");
    expect(cachedSecond.map((c) => c.uid)).toContain("esa-eso-eso2610a");

    // Agency + phrase matching ("eso paranal", "milky way") ranks ESO Paranal Milky Way #1
    const paranal = await collectEsaCandidates({ query: "eso paranal" }, 12);
    expect(paranal[0].uid).toBe("esa-eso-eso2616d");
    expect(paranal.every((c) => c.uid.startsWith("esa-eso-"))).toBe(true);

    const milkyWay = await collectEsaCandidates({ query: "milky way" }, 12);
    expect(milkyWay.map((c) => c.uid)).toEqual(["esa-eso-eso2616d"]);

    // Unrelated specific planet not in recent RSS returns empty cleanly (no off-topic galaxies)
    const saturn = await collectEsaCandidates({ query: "saturn rings" }, 12);
    expect(saturn).toEqual([]);

    // Pagination slices cleanly without overlap
    const p1 = await collectEsaCandidates({ query: "", page: 1 }, 2);
    const p2 = await collectEsaCandidates({ query: "", page: 2 }, 2);
    expect(p1).toHaveLength(2);
    expect(p2).toHaveLength(2);
    expect(p1.map((c) => c.uid).some((id) => p2.some((c) => c.uid === id))).toBe(false);

    // clearDiscoveryCache() clears the ESA feed cache so next call fetches upstream again
    clearDiscoveryCache();
    await collectEsaCandidates({ query: "" }, 12);
    expect(requestedUrls).toHaveLength(6);
  });

  it("degrades gracefully when one ESA/ESO feed fails and routes cleanly through discoverWallpapers & GET /api/discover", async () => {
    const requestedUrls = installMockEsaFeeds({ failHubble: true });

    // 1. Partial feed outage (Hubble 503) still returns Webb + ESO candidates cleanly
    const partial = await collectEsaCandidates({ query: "deep space nebula" }, 12);
    expect(partial.some((c) => c.uid === "esa-webb-weic2623a")).toBe(true);
    expect(partial.some((c) => c.uid === "esa-eso-eso2610a")).toBe(true);
    expect(partial.some((c) => c.uid.startsWith("esa-hubble-"))).toBe(false);

    // 2. Non-space query skips ESA completely in discoverWallpapers
    clearDiscoveryCache();
    requestedUrls.length = 0;
    const forestRes = await discoverWallpapers({
      query: "misty forest",
      limit: 12,
    });
    expect(forestRes.enabledProviders).not.toContain("esa");
    expect(requestedUrls.some((u) => u.includes("esawebb.org") || u.includes("eso.org"))).toBe(
      false,
    );

    // 3. Space query automatically invokes ESA alongside NASA/Wallhaven/Wikimedia
    clearDiscoveryCache();
    requestedUrls.length = 0;
    const spaceRes = await discoverWallpapers({
      query: "webb nebula",
      limit: 12,
    });
    expect(spaceRes.enabledProviders).toContain("esa");
    expect(spaceRes.enabledProviders).toContain("nasa");
    expect(spaceRes.candidates.some((c) => c.provider === "esa")).toBe(true);

    // 4. Explicit GET /api/discover?sources=esa works with an empty query
    clearDiscoveryCache();
    const apiRes = await discoverGet(new NextRequest("http://localhost/api/discover?sources=esa"));
    expect(apiRes.status).toBe(200);
    const apiJson = await apiRes.json();
    expect(apiJson.enabledProviders).toEqual(["esa"]);
    expect(apiJson.candidates.length).toBeGreaterThanOrEqual(4);
    expect(apiJson.candidates.every((c: DiscoveryCandidate) => c.provider === "esa")).toBe(true);
  });
});

describe("Providers 9-11: Blender Artists (Zero-Key 3D), Pixabay, Flickr & Digital Search Routing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
  });

  it("collectBlenderArtistsCandidates parses Discourse top/search + HTML lightboxes, picks largest matching render, filters AI/small renders, and caches topics", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.includes("blenderartists.org/c/artwork/finished-projects/18/l/top.json")) {
        return new Response(
          JSON.stringify({
            topic_list: {
              topics: [
                {
                  id: 150001,
                  title: "Obsidian Glass Monolith",
                  slug: "obsidian-glass-monolith",
                  image_url:
                    "https://blenderartists.org/uploads/default/optimized/4X/1/2/3/mono_thumb.jpeg",
                  like_count: 240,
                  created_at: "2025-11-01T12:00:00.000Z",
                },
                {
                  id: 150002,
                  title: "Midjourney AI Generated Castle",
                  slug: "midjourney-ai-castle",
                  like_count: 50,
                  created_at: "2025-11-02T12:00:00.000Z",
                },
                {
                  id: 150003,
                  title: "Low Res Clay Viewport Study",
                  slug: "low-res-clay",
                  like_count: 80,
                  created_at: "2025-11-03T12:00:00.000Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("blenderartists.org/search.json")) {
        return new Response(
          JSON.stringify({
            topics: [
              {
                id: 150099,
                title: "Brutalist Orbital Monolith",
                slug: "brutalist-orbital-monolith",
                like_count: 190,
                created_at: "2026-01-15T09:00:00.000Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/t/150001.json")) {
        return new Response(
          JSON.stringify({
            id: 150001,
            title: "Obsidian Glass Monolith",
            slug: "obsidian-glass-monolith",
            like_count: 240,
            tags: [
              { id: 11, name: "cycles", slug: "cycles" },
              { id: 12, name: "architecture", slug: "architecture" },
              { id: 13, name: "cycles", slug: "cycles" },
            ],
            post_stream: {
              posts: [
                {
                  username: "maya_3d",
                  name: "Maya Lind",
                  created_at: "2025-11-01T12:00:00.000Z",
                  cooked: `
                    <div class="lightbox-wrapper">
                      <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/1/2/3/small_preview.jpeg">
                        <img src="https://blenderartists.org/uploads/default/optimized/4X/1/2/3/small_preview_2_690x388.jpeg" />
                        <span class="informations">1920×1080 620 KB</span>
                      </a>
                    </div>
                    <div class="lightbox-wrapper">
                      <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/1/2/3/monolith_4k.jpeg">
                        <img src="https://blenderartists.org/uploads/default/optimized/4X/1/2/3/monolith_4k_2_690x388.jpeg" />
                        <span class="informations">3840×2160 3.2 MB</span>
                      </a>
                    </div>
                  `,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/t/150003.json")) {
        return new Response(
          JSON.stringify({
            id: 150003,
            title: "Low Res Clay Viewport Study",
            slug: "low-res-clay",
            like_count: 80,
            post_stream: {
              posts: [
                {
                  username: "clay_artist",
                  created_at: "2025-11-03T12:00:00.000Z",
                  cooked: `<a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/9/9/9/tiny.png"><span class="informations">1280×720 400 KB</span></a>`,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/t/150099.json")) {
        return new Response(
          JSON.stringify({
            id: 150099,
            category_id: 18,
            title: "Brutalist Orbital Monolith",
            slug: "brutalist-orbital-monolith",
            like_count: 190,
            post_stream: {
              posts: [
                {
                  username: "arch_cycles",
                  name: "Soren Cycles",
                  created_at: "2026-01-15T09:00:00.000Z",
                  cooked: `<a class="lightbox" href="/uploads/default/original/4X/7/7/7/orbital_3k.png"><img src="/uploads/default/optimized/4X/7/7/7/orbital_thumb.jpeg" /><span class="informations">2880 x 1620 4.1 MB</span></a>`,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    // 1. Empty query hits top.json?period=yearly&page=0, picks 3840x2160 render, blocks AI & low-res
    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const topRes = await collectBlenderArtistsCandidates(
      { query: "", aspectRatio: "16:9", minResolution: "4k" },
      12,
      undefined,
      stats,
    );
    expect(requestedUrls[0]).toBe(
      "https://blenderartists.org/c/artwork/finished-projects/18/l/top.json?period=yearly&page=0",
    );
    expect(topRes).toHaveLength(1);
    expect(topRes[0].uid).toBe("ba-150001");
    expect(topRes[0].provider).toBe("blenderartists");
    expect(topRes[0].url).toBe(
      "https://blenderartists.org/uploads/default/original/4X/1/2/3/monolith_4k.jpeg",
    );
    expect(topRes[0].thumbUrl).toBe(
      "https://blenderartists.org/uploads/default/optimized/4X/1/2/3/monolith_4k_2_690x388.jpeg",
    );
    expect(topRes[0].width).toBe(3840);
    expect(topRes[0].height).toBe(2160);
    expect(topRes[0].attribution).toBe("Maya Lind");
    expect(topRes[0].authorUrl).toBe("https://blenderartists.org/u/maya_3d");
    expect(topRes[0].sourceUrl).toBe("https://blenderartists.org/t/obsidian-glass-monolith/150001");
    expect(topRes[0].license).toBe("Artist Portfolio (Blender Artists)");
    expect(topRes[0].provenance?.uploader).toBe("maya_3d");
    expect(topRes[0].provenance?.createdYear).toBe(2025);
    expect(topRes[0].provenance?.isHumanJuried).toBe(true);
    expect(topRes[0].provenance?.detectedProfile).toBe("digital");
    expect(topRes[0].provenance?.tags).toEqual(["cycles", "architecture"]);
    expect(stats.aiBlocked).toBe(1);
    expect(stats.lowResOrDensity).toBe(1);

    // 2. Repeat call hits 30-min top cache + topic LRU cache (0 new HTTP requests!)
    const callsBeforeRepeat = requestedUrls.length;
    const cachedTop = await collectBlenderArtistsCandidates({ query: "" }, 12);
    expect(cachedTop).toHaveLength(1);
    expect(requestedUrls.length).toBe(callsBeforeRepeat);

    // 3. Specific search queries search.json with #artwork:finished-projects AND supplements from cached top matching "monolith"
    const searchRes = await collectBlenderArtistsCandidates({ query: "monolith" }, 12);
    expect(
      requestedUrls.some(
        (u) =>
          u.includes("blenderartists.org/search.json") &&
          u.includes("monolith") &&
          u.includes("%23artwork%3Afinished-projects"),
      ),
    ).toBe(true);
    expect(searchRes.map((c) => c.uid).sort()).toEqual(["ba-150001", "ba-150099"]);
    const orbital = searchRes.find((c) => c.uid === "ba-150099")!;
    expect(orbital.url).toBe("https://blenderartists.org/uploads/default/original/4X/7/7/7/orbital_3k.png");
    expect(orbital.width).toBe(2880);
    expect(orbital.height).toBe(1620);
  });

  it("collectPixabayCandidates filters resolution/aspect/AI, falls back from editors_choice when < 4 hits, handles digital/oled params, and respects 429 cooldown", async () => {
    // Missing key -> []
    expect(await collectPixabayCandidates({ query: "mountains" }, "")).toEqual([]);

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const sp = new URL(url).searchParams;
      if (sp.get("editors_choice") === "true") {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 1001,
                pageURL: "https://pixabay.com/illustrations/obsidian-prism-1001/",
                tags: "obsidian, geometric, prism, abstract",
                imageURL: "https://cdn.pixabay.com/photo/2025/05/01/obsidian-prism-1001.jpg",
                webformatURL: "https://pixabay.com/get/obsidian_640.jpg",
                imageWidth: 3840,
                imageHeight: 2160,
                imageSize: 2_800_000,
                likes: 420,
                user: "prism_maker",
              },
              {
                id: 1002,
                pageURL: "https://pixabay.com/illustrations/ai-gen-1002/",
                tags: "ai generated, midjourney, abstract",
                imageURL: "https://cdn.pixabay.com/photo/2025/05/01/ai-1002.jpg",
                imageWidth: 3840,
                imageHeight: 2160,
                likes: 100,
                user: "ai_spam",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      // Fallback pass without editors_choice
      return new Response(
        JSON.stringify({
          hits: [
            {
              id: 1003,
              pageURL: "https://pixabay.com/illustrations/dark-glass-1003/",
              tags: "dark, glass, waves",
              largeImageURL: "https://pixabay.com/get/dark_glass_1003.jpg",
              imageWidth: 4096,
              imageHeight: 2304,
              imageSize: 3_100_000,
              likes: 180,
              user: "glass_craft",
            },
            {
              id: 1004,
              pageURL: "https://pixabay.com/illustrations/tiny-1004/",
              tags: "abstract",
              imageURL: "https://cdn.pixabay.com/photo/2025/05/01/tiny-1004.jpg",
              imageWidth: 1920,
              imageHeight: 1080,
              likes: 50,
              user: "small_res",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectPixabayCandidates(
      {
        query: "obsidian glass",
        mediaProfile: "digital",
        tone: "oled",
        aspectRatio: "16:9",
        minResolution: "4k",
      },
      "test-pixabay-key",
      12,
      undefined,
      stats,
    );

    expect(requestedUrls).toHaveLength(2);
    const p1 = new URL(requestedUrls[0]).searchParams;
    const p2 = new URL(requestedUrls[1]).searchParams;
    expect(p1.get("image_type")).toBe("illustration");
    expect(p1.get("colors")).toBe("black");
    expect(p1.get("editors_choice")).toBe("true");
    expect(p1.get("safesearch")).toBe("true");
    expect(p2.get("editors_choice")).toBeNull();

    expect(items.map((c) => c.uid)).toEqual(["pxb-1001", "pxb-1003"]);
    expect(items[0].provider).toBe("pixabay");
    expect(items[0].url).toBe("https://cdn.pixabay.com/photo/2025/05/01/obsidian-prism-1001.jpg");
    expect(items[0].attribution).toBe("prism_maker");
    expect(items[0].license).toBe("Pixabay Content License");
    expect(items[0].licenseUrl).toBe("https://pixabay.com/service/license-summary/");
    expect(stats.aiBlocked).toBe(1);
    expect(stats.lowResOrDensity).toBe(1);

    // HTTP 429 triggers Pixabay cooldown cleanly
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } }),
    );
    expect(await collectPixabayCandidates({ query: "forest" }, "test-pixabay-key")).toEqual([]);
    expect(isPixabayInCooldown()).toBe(true);
  });

  it("collectFlickrCandidates resolves url_o/url_k, enforces dimensions/aspect/AI checks, maps CC licenses, and detects pre-AI years", async () => {
    expect(await collectFlickrCandidates({ query: "mountains" }, "")).toEqual([]);

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify({
          stat: "ok",
          photos: {
            photo: [
              {
                id: "53001",
                owner: "998877@N01",
                ownername: "Henrik Fjord",
                title: "Lofoten Basalt Dusk",
                license: "4",
                tags: "lofoten norway dusk landscape",
                datetaken: "2020-10-08 18:45:00",
                url_o: "https://live.staticflickr.com/65535/53001_orig_o.jpg",
                width_o: 5120,
                height_o: 2880,
                url_k: "https://live.staticflickr.com/65535/53001_k.jpg",
                width_k: 2048,
                height_k: 1152,
                url_h: "https://live.staticflickr.com/65535/53001_h.jpg",
              },
              {
                id: "53002",
                owner: "112233@N02",
                ownername: "Open Archive",
                title: "Patagonia Granite Peak",
                license: "9",
                tags: "patagonia granite mountains",
                datetaken: "2024-03-10 08:15:00",
                url_o: "https://live.staticflickr.com/65535/53002_o.jpg",
                width_o: 4000,
                height_o: 2250,
                url_h: "https://live.staticflickr.com/65535/53002_h.jpg",
              },
              {
                id: "53003",
                owner: "445566@N03",
                ownername: "Bot Account",
                title: "Alpine Peak",
                license: "5",
                tags: "stable_diffusion midjourney mountains",
                datetaken: "2025-01-01 00:00:00",
                url_o: "https://live.staticflickr.com/65535/53003_o.jpg",
                width_o: 4096,
                height_o: 2304,
              },
              {
                id: "53004",
                owner: "778899@N04",
                ownername: "Small Upload",
                title: "Small Mountain",
                license: "10",
                tags: "mountains",
                url_k: "https://live.staticflickr.com/65535/53004_k.jpg",
                width_k: 2048,
                height_k: 1152,
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectFlickrCandidates(
      { query: "lofoten mountains", aspectRatio: "16:9", minResolution: "4k" },
      "test-flickr-key",
      12,
      undefined,
      stats,
    );

    const sp = new URL(requestedUrls[0]).searchParams;
    expect(sp.get("method")).toBe("flickr.photos.search");
    expect(sp.get("license")).toBe("4,5,6,7,9,10");
    expect(sp.get("content_type")).toBe("1");
    expect(sp.get("safe_search")).toBe("1");

    expect(items.map((c) => c.uid)).toEqual(["flk-53001", "flk-53002"]);
    expect(items[0].provider).toBe("flickr");
    expect(items[0].url).toBe("https://live.staticflickr.com/65535/53001_orig_o.jpg");
    expect(items[0].thumbUrl).toBe("https://live.staticflickr.com/65535/53001_h.jpg");
    expect(items[0].license).toBe("CC BY 2.0");
    expect(items[0].licenseUrl).toBe("https://creativecommons.org/licenses/by/2.0/");
    expect(items[0].attribution).toBe("Henrik Fjord");
    expect(items[0].authorUrl).toBe("https://www.flickr.com/photos/998877%40N01/");
    expect(items[0].sourceUrl).toBe("https://www.flickr.com/photos/998877%40N01/53001");
    expect(items[0].provenance?.createdYear).toBe(2020);
    expect(items[0].provenance?.isPreAiEra).toBe(true);

    expect(items[1].license).toBe("CC0 1.0");
    expect(items[1].licenseUrl).toBe("https://creativecommons.org/publicdomain/zero/1.0/");
    expect(items[1].provenance?.createdYear).toBe(2024);
    expect(items[1].provenance?.isPreAiEra).toBe(false);
    expect(stats.aiBlocked).toBe(1);
    expect(stats.lowResOrDensity).toBe(1);
  });

  it("digital profile routes wallhaven + blenderartists + unsplash + pixabay on search and /api/discover?health=1 reports pixabay & flickr availability", async () => {
    const prevUnsplash = process.env.UNSPLASH_ACCESS_KEY;
    const prevPixabay = process.env.PIXABAY_API_KEY;
    const prevFlickr = process.env.FLICKR_API_KEY;
    process.env.UNSPLASH_ACCESS_KEY = "test-un-key";
    process.env.PIXABAY_API_KEY = "test-pxb-key";
    process.env.FLICKR_API_KEY = "test-flk-key";

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("blenderartists.org/search.json")) {
        return new Response(
          JSON.stringify({
            topics: [
              { id: 160001, title: "Glass Ribbon 3D", slug: "glass-ribbon-3d", like_count: 150 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("blenderartists.org/c/artwork/finished-projects/18/l/top.json")) {
        return new Response(JSON.stringify({ topic_list: { topics: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/t/160001.json")) {
        return new Response(
          JSON.stringify({
            id: 160001,
            category_id: 18,
            title: "Glass Ribbon 3D",
            slug: "glass-ribbon-3d",
            post_stream: {
              posts: [
                {
                  username: "glass_3d",
                  created_at: "2026-01-01T00:00:00.000Z",
                  cooked: `<a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/g/g/g/ribbon.jpeg"><span class="informations">3840×2160 2.2 MB</span></a>`,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.unsplash.com/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "un3d1",
                width: 4000,
                height: 2250,
                alt_description: "Abstract glass ribbon 3d render",
                urls: { raw: "https://images.unsplash.com/photo-un3d1" },
                links: { html: "https://unsplash.com/photos/un3d1" },
                user: { name: "3D Lens", username: "3dlens" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("pixabay.com/api/")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 9090,
                pageURL: "https://pixabay.com/illustrations/glass-ribbon-9090/",
                tags: "glass, ribbon, 3d",
                imageURL: "https://cdn.pixabay.com/photo/2026/01/01/ribbon-9090.jpg",
                imageWidth: 3840,
                imageHeight: 2160,
                likes: 90,
                user: "ribbon_artist",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const healthRes = await discoverGet(new NextRequest("http://localhost/api/discover?health=1"));
      const healthJson = await healthRes.json();
      expect(healthJson.keyedProvidersAvailable.pixabay).toBe(true);
      expect(healthJson.keyedProvidersAvailable.flickr).toBe(true);

      const digitalSearch = await discoverWallpapers({
        query: "glass ribbon 3d render",
        mediaProfile: "digital",
        intent: "search",
        limit: 12,
      });

      expect(digitalSearch.enabledProviders).toContain("wallhaven");
      expect(digitalSearch.enabledProviders).toContain("blenderartists");
      expect(digitalSearch.enabledProviders).toContain("unsplash");
      expect(digitalSearch.enabledProviders).toContain("pixabay");
      expect(digitalSearch.enabledProviders).not.toContain("wikimedia");
      expect(digitalSearch.candidates.some((c) => c.provider === "blenderartists")).toBe(true);
      expect(digitalSearch.candidates.some((c) => c.provider === "unsplash")).toBe(true);
      expect(digitalSearch.candidates.some((c) => c.provider === "pixabay")).toBe(true);
      expect(digitalSearch.keyedProvidersAvailable.pixabay).toBe(true);
      expect(digitalSearch.keyedProvidersAvailable.flickr).toBe(true);
    } finally {
      if (prevUnsplash === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
      else process.env.UNSPLASH_ACCESS_KEY = prevUnsplash;
      if (prevPixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = prevPixabay;
      if (prevFlickr === undefined) delete process.env.FLICKR_API_KEY;
      else process.env.FLICKR_API_KEY = prevFlickr;
    }
  });
});

describe("Multi-provider curated diversity, empty-query optional routing & fair round-robin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
  });

  it("invokes Pexels (and ESA/Pixabay/Flickr when keyed) on empty-query curated All tabs with profile/tone fallback queries while keeping Unsplash at 0 calls", async () => {
    const prevPexels = process.env.PEXELS_API_KEY;
    const prevUnsplash = process.env.UNSPLASH_ACCESS_KEY;
    const prevPixabay = process.env.PIXABAY_API_KEY;
    const prevFlickr = process.env.FLICKR_API_KEY;

    process.env.PEXELS_API_KEY = "test-pexels-curated-key";
    process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-curated-key";
    delete process.env.PIXABAY_API_KEY;
    delete process.env.FLICKR_API_KEY;

    const pexelsQueries: Array<{ q: string; color: string | null }> = [];
    let unsplashCalls = 0;
    let esaCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("api.unsplash.com")) {
        unsplashCalls++;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (url.includes("api.pexels.com/v1/search")) {
        const sp = new URL(url).searchParams;
        pexelsQueries.push({ q: sp.get("query") ?? "", color: sp.get("color") });
        return new Response(
          JSON.stringify({
            photos: [
              {
                id: 9001 + pexelsQueries.length,
                width: 4000,
                height: 2250,
                alt: "Crisp alpine valley vista",
                photographer: "Elena Lens",
                photographer_url: "https://www.pexels.com/@elena-lens",
                url: "https://www.pexels.com/photo/alpine-9001/",
                src: {
                  original: `https://images.pexels.com/photos/${9001 + pexelsQueries.length}/pexels.jpeg`,
                  large: `https://images.pexels.com/photos/${9001 + pexelsQueries.length}/pexels-lg.jpeg`,
                },
              },
              {
                id: 9101 + pexelsQueries.length,
                width: 4000,
                height: 2250,
                alt: "Minimal dusk horizon",
                photographer: "Soren Frame",
                src: {
                  original: `https://images.pexels.com/photos/${9101 + pexelsQueries.length}/pexels2.jpeg`,
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: Array.from({ length: 6 }, (_, i) => ({
              id: `whcur${i}`,
              path: `https://w.wallhaven.cc/full/cu/wallhaven-whcur${i}.jpg`,
              url: `https://wallhaven.cc/w/whcur${i}`,
              category: "general",
              file_size: 3_600_000,
              favorites: 1800 - i * 40,
              colors: ["#000000", "#111111"],
              resolution: "3840x2160",
              dimension_x: 3840,
              dimension_y: 2160,
              thumbs: {
                large: `https://th.wallhaven.cc/lg/cu/whcur${i}.jpg`,
                original: `https://th.wallhaven.cc/orig/cu/whcur${i}.jpg`,
              },
            })),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "7001": {
                  title: "File:Nordic_Fjord_Dawn.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/7/70/Nordic_Fjord_Dawn.jpg",
                      width: 4200,
                      height: 2362,
                      size: 5_200_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Artist: { value: "Freja Nord" },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        Categories: { value: "Featured pictures of landscapes" },
                      },
                      metadata: [
                        { name: "Make", value: "NIKON" },
                        { name: "Model", value: "Z7" },
                      ],
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("esawebb.org") || url.includes("esahubble.org") || url.includes("eso.org")) {
        esaCalls++;
        const agency = url.includes("esawebb.org")
          ? "esawebb"
          : url.includes("esahubble.org")
            ? "esahubble"
            : "eso";
        const id = agency === "esawebb" ? "weic2699a" : agency === "esahubble" ? "heic2699a" : "eso2699a";
        const linkBase =
          agency === "esawebb"
            ? "https://esawebb.org/images"
            : agency === "esahubble"
              ? "https://esahubble.org/images"
              : "https://www.eso.org/public/images";
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
            <rss version="2.0"><channel>
              <item>
                <title>Deep Starfield Nebula ${agency}</title>
                <link>${linkBase}/${id}/</link>
                <description>Deep space telescope mosaic view of glowing interstellar cosmic dust and stars.</description>
                <pubDate>Mon, 01 Jun 2026 12:00:00 GMT</pubDate>
              </item>
            </channel></rss>`,
          { status: 200, headers: { "content-type": "application/xml" } },
        );
      }
      if (url.includes("blenderartists.org/c/artwork/finished-projects/18/l/top.json")) {
        return new Response(
          JSON.stringify({
            topic_list: {
              topics: [
                {
                  id: 190001,
                  title: "Obsidian Glass Torus",
                  slug: "obsidian-glass-torus",
                  like_count: 320,
                  created_at: "2026-01-10T12:00:00.000Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/t/190001.json")) {
        return new Response(
          JSON.stringify({
            id: 190001,
            title: "Obsidian Glass Torus",
            slug: "obsidian-glass-torus",
            like_count: 320,
            post_stream: {
              posts: [
                {
                  username: "torus_3d",
                  name: "Torus Artist",
                  created_at: "2026-01-10T12:00:00.000Z",
                  cooked: `<a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/t/t/t/torus_4k.jpeg"><span class="informations">3840×2160 3.0 MB</span></a>`,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      // 1. photo-all (query: "", intent: "curated"): Pexels + ESA + Wikimedia + Wallhaven run;
      // unconfigured Pixabay & Flickr stay completely silent (0 warnings)!
      const photoAll = await discoverWallpapers({
        query: "",
        mediaProfile: "photo",
        tone: "any",
        intent: "curated",
        sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr", "esa"],
        strictAiFilter: false,
        limit: 12,
      });
      expect(photoAll.enabledProviders).toEqual(
        expect.arrayContaining(["wallhaven", "wikimedia", "pexels", "esa"]),
      );
      expect(photoAll.warnings).toEqual([]);
      expect(esaCalls).toBeGreaterThanOrEqual(3);
      expect(pexelsQueries[0]).toEqual({ q: "landscape photography nature", color: null });
      // Multi-provider round-robin puts non-Wallhaven providers right in the top 4 slots
      const top4PhotoProviders = new Set(photoAll.candidates.slice(0, 4).map((c) => c.provider));
      expect(top4PhotoProviders.size).toBeGreaterThanOrEqual(3);
      expect(top4PhotoProviders.has("pexels")).toBe(true);
      expect(top4PhotoProviders.has("wikimedia")).toBe(true);

      // 2. digital-all (query: "", intent: "curated"): Pexels runs with digital fallback query;
      // Blender Artists & Pexels appear in top 4 alongside Wallhaven; unconfigured Pixabay stays silent
      clearDiscoveryCache();
      const digitalAll = await discoverWallpapers({
        query: "",
        mediaProfile: "digital",
        tone: "any",
        intent: "curated",
        sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
        strictAiFilter: false,
        limit: 12,
      });
      expect(digitalAll.enabledProviders).toEqual(
        expect.arrayContaining(["wallhaven", "blenderartists", "pexels"]),
      );
      expect(digitalAll.warnings).toEqual([]);
      expect(pexelsQueries[1]).toEqual({ q: "abstract 3d geometric", color: null });
      const top4DigitalProviders = new Set(digitalAll.candidates.slice(0, 4).map((c) => c.provider));
      expect(top4DigitalProviders.has("pexels")).toBe(true);
      expect(top4DigitalProviders.has("blenderartists")).toBe(true);

      // 3. oled-all (query: "", intent: "curated", tone: "oled", colorHex: "#000000"):
      // Pexels runs with dark black minimal + #000000; ESA + Blender Artists + Pexels mix in top 4
      clearDiscoveryCache();
      const oledAll = await discoverWallpapers({
        query: "",
        mediaProfile: "digital",
        tone: "oled",
        colorHex: "#000000",
        intent: "curated",
        sources: ["wallhaven", "blenderartists", "pexels", "esa"],
        strictAiFilter: false,
        limit: 12,
      });
      expect(oledAll.enabledProviders).toEqual(
        expect.arrayContaining(["wallhaven", "blenderartists", "pexels", "esa"]),
      );
      expect(oledAll.warnings).toEqual([]);
      expect(pexelsQueries[2]).toEqual({ q: "dark black minimal", color: "#000000" });
      const top4OledProviders = new Set(oledAll.candidates.slice(0, 4).map((c) => c.provider));
      expect(top4OledProviders.size).toBeGreaterThanOrEqual(3);
      expect(top4OledProviders.has("pexels")).toBe(true);
      expect(top4OledProviders.has("blenderartists")).toBe(true);

      // 4. Unsplash MUST still make 0 calls on intent="curated" (even if explicitly listed)
      clearDiscoveryCache();
      const curatedWithUnsplash = await discoverWallpapers({
        query: "",
        mediaProfile: "photo",
        intent: "curated",
        sources: ["wallhaven", "pexels", "unsplash"],
        strictAiFilter: false,
        limit: 8,
      });
      expect(unsplashCalls).toBe(0);
      expect(curatedWithUnsplash.enabledProviders).not.toContain("unsplash");
    } finally {
      if (prevPexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = prevPexels;
      if (prevUnsplash === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
      else process.env.UNSPLASH_ACCESS_KEY = prevUnsplash;
      if (prevPixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = prevPixabay;
      if (prevFlickr === undefined) delete process.env.FLICKR_API_KEY;
      else process.env.FLICKR_API_KEY = prevFlickr;
    }
  });

  it("supports empty-query fallback for Pixabay & Flickr when keyed, suppresses missing-key warnings on multi-source curated feeds, and preserves warnings on explicit single-provider selection", async () => {
    const prevPexels = process.env.PEXELS_API_KEY;
    const prevPixabay = process.env.PIXABAY_API_KEY;
    const prevFlickr = process.env.FLICKR_API_KEY;
    delete process.env.PEXELS_API_KEY;
    delete process.env.PIXABAY_API_KEY;
    delete process.env.FLICKR_API_KEY;

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "whw001",
                path: "https://w.wallhaven.cc/full/wh/wallhaven-whw001.jpg",
                url: "https://wallhaven.cc/w/whw001",
                category: "general",
                file_size: 3_000_000,
                favorites: 200,
                colors: ["#111111"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("pixabay.com/api/")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 5001,
                pageURL: "https://pixabay.com/photos/nordic-5001/",
                tags: "mountains, nature, fog",
                imageURL: "https://cdn.pixabay.com/photo/2026/01/01/nordic-5001.jpg",
                imageWidth: 3840,
                imageHeight: 2160,
                likes: 120,
                user: "nordic_pxb",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.flickr.com") || url.includes("www.flickr.com/services/rest")) {
        return new Response(
          JSON.stringify({
            stat: "ok",
            photos: {
              photo: [
                {
                  id: "61001",
                  owner: "12345@N01",
                  ownername: "Lens Craft",
                  title: "Alpine Horizon",
                  license: "9",
                  tags: "alpine landscape",
                  url_o: "https://live.staticflickr.com/65535/61001_o.jpg",
                  width_o: 4000,
                  height_o: 2250,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      // 1. Multi-source curated with all optional keys unset -> 0 missing-key warnings
      const curatedMulti = await discoverWallpapers({
        query: "misty mountains",
        mediaProfile: "photo",
        intent: "curated",
        sources: ["wallhaven", "pexels", "pixabay", "flickr"],
        strictAiFilter: false,
        limit: 8,
      });
      expect(curatedMulti.warnings).toEqual([]);
      expect(curatedMulti.enabledProviders).toEqual(["wallhaven"]);

      // 2. Explicit single-provider selection with missing key -> emits clear skipped warning
      clearDiscoveryCache();
      const onlyPixabay = await discoverWallpapers({
        query: "misty mountains",
        intent: "curated",
        sources: ["pixabay"],
        limit: 8,
      });
      expect(onlyPixabay.warnings).toContain("Pixabay skipped: PIXABAY_API_KEY is not configured.");

      clearDiscoveryCache();
      const onlyFlickr = await discoverWallpapers({
        query: "misty mountains",
        intent: "search",
        sources: ["flickr"],
        limit: 8,
      });
      expect(onlyFlickr.warnings).toContain("Flickr skipped: FLICKR_API_KEY is not configured.");

      clearDiscoveryCache();
      const onlyPexels = await discoverWallpapers({
        query: "",
        intent: "curated",
        sources: ["pexels"],
        limit: 8,
      });
      expect(onlyPexels.warnings).toContain("Pexels skipped: PEXELS_API_KEY is not configured.");

      // 3. When PIXABAY_API_KEY & FLICKR_API_KEY ARE configured, empty-query curated All runs both with fallback queries
      clearDiscoveryCache();
      process.env.PIXABAY_API_KEY = "test-pxb-empty";
      process.env.FLICKR_API_KEY = "test-flk-empty";
      requestedUrls.length = 0;

      const keyedAll = await discoverWallpapers({
        query: "",
        mediaProfile: "photo",
        intent: "curated",
        sources: ["wallhaven", "pixabay", "flickr"],
        strictAiFilter: false,
        limit: 12,
      });
      expect(keyedAll.warnings).toEqual([]);
      expect(keyedAll.enabledProviders).toEqual(
        expect.arrayContaining(["wallhaven", "pixabay", "flickr"]),
      );
      expect(keyedAll.candidates.some((c) => c.provider === "pixabay")).toBe(true);
      expect(keyedAll.candidates.some((c) => c.provider === "flickr")).toBe(true);

      const pxbUrl = requestedUrls.find((u) => u.includes("pixabay.com/api/"));
      const flkUrl = requestedUrls.find((u) => u.includes("flickr.com/services/rest"));
      expect(new URL(pxbUrl!).searchParams.get("q")).toBe("landscape photography nature");
      expect(new URL(flkUrl!).searchParams.get("text")).toBe("landscape photography nature");
    } finally {
      if (prevPexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = prevPexels;
      if (prevPixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = prevPixabay;
      if (prevFlickr === undefined) delete process.env.FLICKR_API_KEY;
      else process.env.FLICKR_API_KEY = prevFlickr;
    }
  });

  it("interleaveRoundRobin prevents Wallhaven from dumping 8 consecutive items ahead of valid secondary buckets", () => {
    const mk = (
      uid: string,
      provider: DiscoveryCandidate["provider"],
      preScore: number,
    ): DiscoveryCandidate => ({
      uid,
      title: uid,
      filename: `${uid}.jpg`,
      url: `https://w.wallhaven.cc/full/rr/${uid}.jpg`,
      thumbUrl: `https://th.wallhaven.cc/lg/rr/${uid}.jpg`,
      provider,
      resolutionHint: "3840x2160",
      preScore,
    });

    // Wallhaven has 8 high-scoring items (96..89), Wikimedia has solid valid items lagging by > 16 pts (76..74)
    const wh = Array.from({ length: 8 }, (_, i) => mk(`wh-${i + 1}`, "wallhaven", 96 - i));
    const wm = [mk("wm-1", "wikimedia", 76), mk("wm-2", "wikimedia", 75), mk("wm-3", "wikimedia", 74)];

    const mixed = interleaveRoundRobin([wh, wm], { limit: 10 });
    // Anti-starvation grants Wikimedia a turn in the top 4 slots instead of dumping all 8 Wallhaven items first
    expect(mixed.slice(0, 4).some((c) => c.provider === "wikimedia")).toBe(true);
    expect(mixed.slice(0, 4).map((c) => c.uid)).toEqual(["wh-1", "wh-2", "wh-3", "wm-1"]);

    // When buckets are within score lag (e.g. Wallhaven 94, Pexels 87, BlenderArtists 86, ESA 84),
    // true 1-per-provider round-robin puts all 4 providers in slots 1..4
    const fourWay = interleaveRoundRobin(
      [
        [mk("wh-a", "wallhaven", 94), mk("wh-b", "wallhaven", 93)],
        [mk("px-a", "pexels", 87), mk("px-b", "pexels", 86)],
        [mk("ba-a", "blenderartists", 86), mk("ba-b", "blenderartists", 85)],
        [mk("esa-a", "esa", 84), mk("esa-b", "esa", 83)],
      ],
      { limit: 8 },
    );
    expect(fourWay.slice(0, 4).map((c) => c.provider)).toEqual([
      "wallhaven",
      "pexels",
      "blenderartists",
      "esa",
    ]);
  });
});

describe("Critic v2 regressions: ESA callouts, Wallhaven unverified bypass, watermarks/banners, OLED luma, Unsplash dims/titles, and Wikimedia texture nudge", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    resetProviderGovernors();
  });

  it("ESA rejects multi-instrument callouts ('NIRCam + NIRSpec'), inset/white-box figures, and annotated/compass IDs while keeping clean single-instrument plates", async () => {
    const webbXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Webb Images</title>
  <item>
    <title>Hebe and GN-z11 (NIRCam + NIRSpec)</title>
    <link>https://esawebb.org/images/weic2623a/</link>
    <pubDate>Thu, 20 Mar 2026 14:00:00 +0000</pubDate>
    <description>Press-release composite showing GN-z11 with callout labels.</description>
  </item>
  <item>
    <title>Distant Galaxy Field</title>
    <link>https://esawebb.org/images/weic2624a/</link>
    <pubDate>Wed, 19 Mar 2026 14:00:00 +0000</pubDate>
    <description>A white box highlights an inset pullout region of a distant quasar.</description>
  </item>
  <item>
    <title>Spiral Galaxy NGC 1234</title>
    <link>https://esawebb.org/images/weic2625a-annotated/</link>
    <pubDate>Tue, 18 Mar 2026 14:00:00 +0000</pubDate>
    <description>Deep field spiral galaxy observation.</description>
  </item>
  <item>
    <title>Annotated View of Orion Bar</title>
    <link>https://esawebb.org/images/weic2626a/</link>
    <pubDate>Mon, 17 Mar 2026 14:00:00 +0000</pubDate>
    <description>Orientation reference plate.</description>
  </item>
  <item>
    <title>Carina Nebula (NIRCam Image)</title>
    <link>https://esawebb.org/images/weic2205a/</link>
    <pubDate>Sun, 16 Mar 2026 14:00:00 +0000</pubDate>
    <description>Infrared view of the Cosmic Cliffs star-forming region captured by NIRCam.</description>
  </item>
  <item>
    <title>Pillars of Creation</title>
    <link>https://esawebb.org/images/weic2216a/</link>
    <pubDate>Sat, 15 Mar 2026 14:00:00 +0000</pubDate>
    <description>Towering columns of cool interstellar gas and dust in the Eagle Nebula.</description>
  </item>
</channel></rss>`;

    const hubbleXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Hubble Images</title>
  <item>
    <title>Sombrero Galaxy Orientation</title>
    <link>https://esahubble.org/images/heic2502_compass/</link>
    <pubDate>Fri, 14 Mar 2026 10:00:00 +0000</pubDate>
    <description>North and east sky orientation arrows.</description>
  </item>
</channel></rss>`;

    const esoXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESO Images</title>
  <item>
    <title>Atacama Milky Way Over VLT</title>
    <link>https://www.eso.org/public/images/eso2618a/</link>
    <pubDate>Thu, 13 Mar 2026 10:00:00 +0000</pubDate>
    <description>Night sky arch over Paranal Observatory in Chile.</description>
  </item>
</channel></rss>`;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://esawebb.org/images/feed/") {
        return new Response(webbXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (url === "https://esahubble.org/images/feed/") {
        return new Response(hubbleXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (url === "https://www.eso.org/public/images/feed/") {
        return new Response(esoXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectEsaCandidates({ query: "" }, 12, undefined, stats);

    expect(stats.totalScanned).toBe(8);
    expect(stats.nonWallpaper).toBe(5);
    expect(items.map((c) => c.uid)).toEqual(
      expect.arrayContaining(["esa-webb-weic2205a", "esa-webb-weic2216a", "esa-eso-eso2618a"]),
    );
    expect(items).toHaveLength(3);
    expect(items.some((c) => c.uid === "esa-webb-weic2623a")).toBe(false);
    expect(items.some((c) => c.uid === "esa-webb-weic2624a")).toBe(false);
    expect(items.some((c) => c.uid === "esa-webb-weic2625a-annotated")).toBe(false);
    expect(items.some((c) => c.uid === "esa-webb-weic2626a")).toBe(false);
    expect(items.some((c) => c.uid === "esa-hubble-heic2502_compass")).toBe(false);
  });

  it("Wallhaven tagsVerified: false candidates are demoted below verified Wallhaven and Konachan hits on anime queries", async () => {
    // 6 Wallhaven anime items: top 5 audited (4 rejected as AI/screenshots, 1 clean verified),
    // 6th (wh-yq5l3d) exceeds the 5-item audit budget -> tagsVerified: false with no known artist source!
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "shot01",
                path: "https://w.wallhaven.cc/full/sh/wallhaven-shot01.jpg",
                url: "https://wallhaven.cc/w/shot01",
                category: "anime",
                file_size: 3_200_000,
                favorites: 1200,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "shot02",
                path: "https://w.wallhaven.cc/full/sh/wallhaven-shot02.jpg",
                url: "https://wallhaven.cc/w/shot02",
                category: "anime",
                file_size: 3_100_000,
                favorites: 1100,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "shot03",
                path: "https://w.wallhaven.cc/full/sh/wallhaven-shot03.jpg",
                url: "https://wallhaven.cc/w/shot03",
                category: "anime",
                file_size: 3_000_000,
                favorites: 1000,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "shot04",
                path: "https://w.wallhaven.cc/full/sh/wallhaven-shot04.jpg",
                url: "https://wallhaven.cc/w/shot04",
                category: "anime",
                file_size: 2_900_000,
                favorites: 900,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "ver005",
                path: "https://w.wallhaven.cc/full/ve/wallhaven-ver005.jpg",
                url: "https://wallhaven.cc/w/ver005",
                category: "anime",
                file_size: 2_600_000,
                favorites: 180,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "yq5l3d",
                path: "https://w.wallhaven.cc/full/yq/wallhaven-yq5l3d.jpg",
                url: "https://wallhaven.cc/w/yq5l3d",
                category: "anime",
                file_size: 2_500_000,
                favorites: 160,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/shot0")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "Frieren" }, { name: "anime screenshot" }],
              source: "",
              uploader: { username: "tv_cap" },
              created_at: "2024-03-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/ver005")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "Frieren" }, { name: "scenery" }, { name: "night sky" }],
              source: "https://www.pixiv.net/artworks/123456",
              uploader: { username: "clean_art" },
              created_at: "2024-03-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("konachan.net/post.json")) {
        return new Response(
          JSON.stringify([
            {
              id: 88001,
              tags: "frieren scenic sky_clouds",
              created_at: 1700000000,
              author: "booru_u1",
              source: "https://www.pixiv.net/artworks/7771",
              score: 65,
              file_size: 2_400_000,
              file_url: "https://konachan.net/image/k1/Konachan.com%20-%2088001.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 88002,
              tags: "frieren night_sky stars",
              created_at: 1700000000,
              author: "booru_u2",
              source: "https://www.pixiv.net/artworks/7772",
              score: 55,
              file_size: 2_300_000,
              file_url: "https://konachan.net/image/k2/Konachan.com%20-%2088002.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 88003,
              tags: "frieren forest sunrise",
              created_at: 1700000000,
              author: "booru_u3",
              source: "https://www.pixiv.net/artworks/7773",
              score: 45,
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/k3/Konachan.com%20-%2088003.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "frieren",
      sources: ["wallhaven", "konachan"],
      strictAiFilter: true,
      limit: 10,
    });

    expect(res.candidates).toHaveLength(5);
    // Top 4 are 100% verified (wh-ver005 + 3 verified Konachan hits); unverified wh-yq5l3d is strictly last!
    const top4 = res.candidates.slice(0, 4);
    expect(top4.every((c) => c.provenance?.tagsVerified === true)).toBe(true);
    expect(top4.some((c) => c.uid === "wh-yq5l3d")).toBe(false);

    const verifiedWh = res.candidates.find((c) => c.uid === "wh-ver005")!;
    const unverifiedWh = res.candidates.find((c) => c.uid === "wh-yq5l3d")!;
    expect(res.candidates[res.candidates.length - 1].uid).toBe("wh-yq5l3d");
    expect(unverifiedWh.provenance?.tagsVerified).toBe(false);
    expect(verifiedWh.preScore - unverifiedWh.preScore).toBeGreaterThanOrEqual(7.5);
  });

  it("Konachan and Wallhaven hard-reject watermark/web_address/paid_reward tags and demote commission/english_text banners by -14", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("konachan.net/post.json")) {
        return new Response(
          JSON.stringify([
            {
              id: 411941,
              tags: "frieren commission signed twitter_username scenic",
              created_at: 1700000000,
              author: "banner_uploader",
              source: "https://www.pixiv.net/artworks/411941",
              score: 90,
              file_size: 2_500_000,
              file_url: "https://konachan.net/image/b1/Konachan.com%20-%20411941.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 411942,
              tags: "frieren scenic night_sky stars",
              created_at: 1700000000,
              author: "clean_uploader",
              source: "https://www.pixiv.net/artworks/411942",
              score: 90,
              file_size: 2_500_000,
              file_url: "https://konachan.net/image/b2/Konachan.com%20-%20411942.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 411943,
              tags: "frieren watermark scenic",
              created_at: 1700000000,
              author: "wm_uploader",
              source: "",
              score: 120,
              file_size: 2_500_000,
              file_url: "https://konachan.net/image/b3/Konachan.com%20-%20411943.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 411944,
              tags: "frieren web_address paid_reward scenic",
              created_at: 1700000000,
              author: "ad_uploader",
              source: "",
              score: 120,
              file_size: 2_500_000,
              file_url: "https://konachan.net/image/b4/Konachan.com%20-%20411944.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 411945,
              tags: "frieren sample copyright_notice",
              created_at: 1700000000,
              author: "sample_uploader",
              source: "",
              score: 120,
              file_size: 2_500_000,
              file_url: "https://konachan.net/image/b5/Konachan.com%20-%20411945.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "whban1",
                path: "https://w.wallhaven.cc/full/wb/wallhaven-whban1.jpg",
                url: "https://wallhaven.cc/w/whban1",
                category: "anime",
                file_size: 2_600_000,
                favorites: 300,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "whcln2",
                path: "https://w.wallhaven.cc/full/wc/wallhaven-whcln2.jpg",
                url: "https://wallhaven.cc/w/whcln2",
                category: "anime",
                file_size: 2_600_000,
                favorites: 300,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "whwmk3",
                path: "https://w.wallhaven.cc/full/ww/wallhaven-whwmk3.jpg",
                url: "https://wallhaven.cc/w/whwmk3",
                category: "anime",
                file_size: 2_600_000,
                favorites: 300,
                colors: ["#223344", "#556677"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/whban1")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "Frieren" }, { name: "commission" }, { name: "signature" }],
              source: "https://www.pixiv.net/artworks/1",
              uploader: { username: "u1" },
              created_at: "2024-01-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/whcln2")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "Frieren" }, { name: "scenery" }],
              source: "https://www.pixiv.net/artworks/2",
              uploader: { username: "u2" },
              created_at: "2024-01-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/w/whwmk3")) {
        return new Response(
          JSON.stringify({
            data: {
              tags: [{ name: "Frieren" }, { name: "web address" }],
              source: "",
              uploader: { username: "u3" },
              created_at: "2024-01-01 00:00:00",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const knStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const knItems = await collectKonachanCandidates(
      { query: "frieren", aspectRatio: "16:9", minResolution: "4k" },
      20,
      undefined,
      knStats,
    );
    // 3 watermark/web_address/sample posts hard-rejected under stats.nonWallpaper
    expect(knStats.nonWallpaper).toBe(3);
    expect(knItems.map((c) => c.uid)).toEqual(["kn-411942", "kn-411941"]);
    // Clean post outranks commission/english_text banner post by ~13.2 pts (-14 penalty minus 0.8 idx offset)
    expect(knItems[0].preScore - knItems[1].preScore).toBeGreaterThanOrEqual(12);

    // Wallhaven tag inspection mirrors hard-reject + -14 banner demotion
    const whRes = await discoverWallpapers({
      query: "frieren",
      sources: ["wallhaven"],
      strictAiFilter: true,
      limit: 10,
    });
    expect(whRes.candidates.map((c) => c.uid)).toEqual(["wh-whcln2", "wh-whban1"]);
    expect(whRes.candidates[0].preScore - whRes.candidates[1].preScore).toBeGreaterThanOrEqual(12);
    expect(whRes.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(1);
  });

  it("OLED tone='oled' rejects mid-charcoal #383635 Wallhaven items, demotes borderline #282828, and keeps #000000 true-black items", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("wallhaven.cc/api/v1/search")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "2y1xey",
                path: "https://w.wallhaven.cc/full/2y/wallhaven-2y1xey.jpg",
                url: "https://wallhaven.cc/w/2y1xey",
                category: "general",
                file_size: 3_200_000,
                favorites: 950,
                // Mid-charcoal ~luma 54 (>42) -> must be rejected on tone="oled"!
                colors: ["#383635", "#5a5755", "#7a7572", "#9e9894", "#c2bcb7"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "dim002",
                path: "https://w.wallhaven.cc/full/di/wallhaven-dim002.jpg",
                url: "https://wallhaven.cc/w/dim002",
                category: "general",
                file_size: 2_800_000,
                favorites: 800,
                // Borderline dark grey luma 40 (36 < 40 <= 42) -> heavily demoted (-22)
                colors: ["#282828", "#444444", "#666666"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
              {
                id: "blk003",
                path: "https://w.wallhaven.cc/full/bl/wallhaven-blk003.jpg",
                url: "https://wallhaven.cc/w/blk003",
                category: "general",
                file_size: 350_000, // low density pure-black OLED JPEG preserved!
                favorites: 120,
                colors: ["#000000", "#080810", "#1e1e1e"],
                resolution: "3840x2160",
                dimension_x: 3840,
                dimension_y: 2160,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await discoverWallpapers({
      query: "minimal abstract",
      tone: "oled",
      sources: ["wallhaven"],
      strictAiFilter: false,
      limit: 10,
    });

    // Mid-charcoal wh-2y1xey is rejected; true-black wh-blk003 leads far ahead of borderline wh-dim002
    expect(res.candidates.map((c) => c.uid)).toEqual(["wh-blk003", "wh-dim002"]);
    expect(res.candidates[0].preScore - res.candidates[1].preScore).toBeGreaterThanOrEqual(20);
    expect(res.filteredStats?.nonWallpaper).toBeGreaterThanOrEqual(1);
  });

  it("Unsplash computes accurate delivered dimensions (6000x4000 capped to w=3840 -> 3840x2560) and produces clean editorial titles without 'Unsplash: ' prefix", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "plnt01",
              width: 6000,
              height: 4000,
              alt_description: "a planet in space",
              urls: { raw: "https://images.unsplash.com/photo-plnt01?ixid=abc" },
              links: { html: "https://unsplash.com/photos/plnt01" },
              user: { name: "Cosmos Lens", username: "cosmoslens" },
            },
            {
              id: "notit2",
              width: 3840,
              height: 2160,
              alt_description: "",
              urls: { raw: "https://images.unsplash.com/photo-notit2" },
              links: { html: "https://unsplash.com/photos/notit2" },
              user: { name: "Empty Alt", username: "emptyalt" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const items4k = await collectUnsplashCandidates(
      { query: "planet space", intent: "search", page: 1, aspectRatio: "16:9", minResolution: "4k" },
      "test-unsplash-key",
    );
    expect(items4k).toHaveLength(2);
    expect(items4k[0].url).toContain("w=3840");
    expect(items4k[0].width).toBe(3840);
    expect(items4k[0].height).toBe(2560);
    expect(items4k[0].resolutionHint).toBe("3840x2560");
    expect(items4k[0].title).toBe("A Planet in Space");
    expect(items4k[0].title).not.toMatch(/^Unsplash:/i);
    expect(items4k[1].width).toBe(3840);
    expect(items4k[1].height).toBe(2160);
    expect(items4k[1].resolutionHint).toBe("3840x2160");
    expect(items4k[1].title).toBe("Unsplash Photography");

    // 2K cap (w=2560): 6000x4000 -> 2560x1707
    resetProviderGovernors();
    const items2k = await collectUnsplashCandidates(
      { query: "planet space", intent: "search", page: 1, aspectRatio: "16:9", minResolution: "2k" },
      "test-unsplash-key",
    );
    expect(items2k[0].url).toContain("w=2560");
    expect(items2k[0].width).toBe(2560);
    expect(items2k[0].height).toBe(1707);
    expect(items2k[0].resolutionHint).toBe("2560x1707");
  });

  it("Wikimedia blank-query Curated Home nudges busy geological/erosion/macro textures by -6 so calm landscapes take Rank #1", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "File:Erosion_Pinnacles_Rock_Texture_Closeup.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/1/1a/Erosion_Pinnacles_Rock_Texture_Closeup.jpg",
                    width: 5120,
                    height: 2880,
                    size: 6_500_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      Artist: { value: "Geo Photog" },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                      Categories: { value: "Featured pictures of landscapes|Geology|Erosion" },
                    },
                    metadata: [
                      { name: "Make", value: "SONY" },
                      { name: "Model", value: "ILCE-7RM4" },
                      { name: "DateTimeOriginal", value: "2020:06:10 12:00:00" },
                    ],
                  },
                ],
              },
              "2": {
                title: "File:Calm_Alpine_Lake_Horizon_Dawn.jpg",
                imageinfo: [
                  {
                    url: "https://upload.wikimedia.org/wikipedia/commons/2/2b/Calm_Alpine_Lake_Horizon_Dawn.jpg",
                    width: 4096,
                    height: 2304,
                    size: 4_200_000,
                    mime: "image/jpeg",
                    extmetadata: {
                      Artist: { value: "Horizon Photog" },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                      Categories: { value: "Featured pictures of landscapes|Mountains|Lakes" },
                    },
                    metadata: [
                      { name: "Make", value: "NIKON" },
                      { name: "Model", value: "NIKON Z7" },
                      { name: "DateTimeOriginal", value: "2020:06:10 06:00:00" },
                    ],
                  },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // Blank-query Curated Home (mediaProfile: "photo"): calm lake horizon beats 5K geological erosion pinnacles!
    const curated = await collectWikimediaCandidates({
      query: "",
      mediaProfile: "photo",
      wikimediaCategories: ["Featured_pictures_of_landscapes"],
    });
    expect(curated).toHaveLength(2);
    expect(curated[0].title).toBe("Calm Alpine Lake Horizon Dawn");
    expect(curated[1].title).toBe("Erosion Pinnacles Rock Texture Closeup");
    expect(curated[0].preScore).toBeGreaterThan(curated[1].preScore);

    // Explicit user search for geology/erosion must NOT penalize geological results
    const searched = await collectWikimediaCandidates({
      query: "erosion pinnacles",
      mediaProfile: "photo",
    });
    const searchedGeo = searched.find((c) => c.title.includes("Erosion Pinnacles"))!;
    expect(searchedGeo.preScore).toBe(95);
  });
});

describe("Provider curation overhaul: NASA, ESA, Wikimedia, Cleveland, Blender Artists, Wallhaven, Konachan & Flickr", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDiscoveryCache();
    clearWallhavenMetaCache();
    clearResolvedWallpaperCache();
    resetProviderGovernors();
  });

  it("filters: stripHtml decodes entity-encoded tags cleanly and normalizeTypography normalizes curly quotes", () => {
    expect(
      stripHtml(
        "&lt;img src=&quot;https://cdn.esawebb.org/thumb.jpg&quot; /&gt;&lt;p&gt;Webb&rsquo;s view &amp; stars&lt;/p&gt;",
      ),
    ).toBe("Webb’s view & stars");
    expect(stripHtml("<p>1 &lt; 2 and 3 &gt; 2</p>")).toBe("1 < 2 and 3 > 2");
    expect(normalizeTypography("Artist’s ‘impression’ and “caption”")).toBe(
      "Artist's 'impression' and \"caption\"",
    );
  });

  it("NASA overhaul: rejects HQ/press/multi-panel/event-prefix/oversize/sub-2K leaks while preserving genuine 4K+ deep-space & orbital gems with direct shareable UIDs", async () => {
    let collectionJsonCalls = 0;
    const nasaSearchQueries: string[] = [];

    const makeCanonicalLinks = (
      id: string,
      w: number,
      h: number,
      size = 6_500_000,
    ) => [
      {
        rel: "canonical",
        href: `https://images-assets.nasa.gov/image/${id}/${id}~orig.jpg`,
        width: w,
        height: h,
        size,
      },
      {
        rel: "alternate",
        href: `https://images-assets.nasa.gov/image/${id}/${id}~large.jpg`,
        width: 1920,
        height: Math.round((1920 * h) / Math.max(1, w)),
        size: 420_000,
      },
      {
        rel: "preview",
        href: `https://images-assets.nasa.gov/image/${id}/${id}~thumb.jpg`,
        width: 640,
        height: Math.round((640 * h) / Math.max(1, w)),
        size: 52_000,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("images-api.nasa.gov/search")) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get("q") ?? "";
        const nasaIdParam = parsed.searchParams.get("nasa_id");
        if (nasaIdParam === "PIA23646") {
          return new Response(
            JSON.stringify({
              collection: {
                items: [
                  {
                    data: [
                      {
                        nasa_id: "PIA23646",
                        title: "NASA: Spitzer Views the Glowing Nebula",
                        secondary_creator: "NASA/JPL-Caltech",
                        center: "JPL",
                        date_created: "2020-01-30T00:00:00Z",
                      },
                    ],
                    links: makeCanonicalLinks("PIA23646", 4928, 3280, 8_420_000),
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        nasaSearchQueries.push(q);
        // Primary "webb nebula" returns ONLY the real leaks + sub-2K/oversize/multi-panel rejects,
        // forcing NASA query expansion to "spitzer nebula" which returns the 7 real gems!
        if (q.toLowerCase() === "webb nebula") {
          return new Response(
            JSON.stringify({
              collection: {
                items: [
                  // Leak 1: NHQ202207120012 (HQ press event)
                  {
                    href: "https://images-assets.nasa.gov/image/NHQ202207120012/collection.json",
                    data: [
                      {
                        nasa_id: "NHQ202207120012",
                        title: "President Biden Views First Webb Deep Field",
                        description: "President unveils the first Webb image shown on a screen.",
                        center: "HQ",
                        location: "Washington, DC",
                      },
                    ],
                    links: makeCanonicalLinks("NHQ202207120012", 5000, 3333),
                  },
                  // Leak 2: NHQ202207120021 (HQ press event)
                  {
                    href: "https://images-assets.nasa.gov/image/NHQ202207120021/collection.json",
                    data: [
                      {
                        nasa_id: "NHQ202207120021",
                        title: "Webb First Images Broadcast",
                        description: "Guests watch Webb images on a video wall in the auditorium.",
                        center: "HQ",
                      },
                    ],
                    links: makeCanonicalLinks("NHQ202207120021", 5000, 3333),
                  },
                  // Leak 3: PIA25790 (non-HQ tactile / press / visually impaired release)
                  {
                    href: "https://images-assets.nasa.gov/image/PIA25790/collection.json",
                    data: [
                      {
                        nasa_id: "PIA25790",
                        title: "Cosmic Cliffs Tactile Plate",
                        description:
                          "A tactile plate allowing visually impaired visitors to explore the Carina Nebula by touch.",
                        center: "JPL",
                      },
                    ],
                    links: makeCanonicalLinks("PIA25790", 4000, 2250),
                  },
                  // Leak 4: southern_ring_nebula side-by-side comparison
                  {
                    href: "https://images-assets.nasa.gov/image/southern_ring_nebula/collection.json",
                    data: [
                      {
                        nasa_id: "southern_ring_nebula",
                        title: "Southern Ring Nebula NIRCam and MIRI",
                        description:
                          "This side-by-side comparison shows the Southern Ring Nebula in near-infrared at left and mid-infrared at right.",
                        center: "STScI",
                      },
                    ],
                    links: makeCanonicalLinks("southern_ring_nebula", 4500, 2500),
                  },
                  // Leak 5: jsc2025e042500 event/facility ID prefix
                  {
                    href: "https://images-assets.nasa.gov/image/jsc2025e042500/collection.json",
                    data: [
                      {
                        nasa_id: "jsc2025e042500",
                        title: "Lunar Hardware Prep",
                        description: "Routine ground facility preparation.",
                        center: "JSC",
                      },
                    ],
                    links: makeCanonicalLinks("jsc2025e042500", 4096, 2304),
                  },
                  // Leak 6: KSC-* facility/launch complex ID prefix
                  {
                    href: "https://images-assets.nasa.gov/image/KSC-20240101-PH-01/collection.json",
                    data: [
                      {
                        nasa_id: "KSC-20240101-PH-01",
                        title: "Payload Bay Inspection",
                        description: "Facility view at Kennedy Space Center.",
                        center: "KSC",
                      },
                    ],
                    links: makeCanonicalLinks("KSC-20240101-PH-01", 4096, 2304),
                  },
                  // Leak 7: 51 MiB oversize (> 40 MiB MAX_IMAGE_BYTES)
                  {
                    href: "https://images-assets.nasa.gov/image/PIA99999/collection.json",
                    data: [
                      {
                        nasa_id: "PIA99999",
                        title: "Oversize Deep Field Mosaic",
                        description: "Ultra deep field nebula mosaic.",
                        center: "STScI",
                      },
                    ],
                    links: makeCanonicalLinks("PIA99999", 8000, 4500, 51 * 1024 * 1024),
                  },
                  // Leak 8: Sub-2K carina_nebula (1600x900)
                  {
                    href: "https://images-assets.nasa.gov/image/carina_nebula/collection.json",
                    data: [
                      {
                        nasa_id: "carina_nebula",
                        title: "Carina Nebula Preview",
                        description: "Star-forming cliffs in the Carina Nebula.",
                        center: "STScI",
                      },
                    ],
                    links: makeCanonicalLinks("carina_nebula", 1600, 900, 800_000),
                  },
                  // Leak 9: Curly-apostrophe Artist’s Concept in description
                  {
                    href: "https://images-assets.nasa.gov/image/PIA88881/collection.json",
                    data: [
                      {
                        nasa_id: "PIA88881",
                        title: "Exoplanet Horizon",
                        description: "This artist’s concept depicts an orbiting gas giant.",
                        center: "JPL",
                      },
                    ],
                    links: makeCanonicalLinks("PIA88881", 4096, 2304),
                  },
                  // Leak 10: Staff photojournalist non-celestial shot
                  {
                    href: "https://images-assets.nasa.gov/image/GSFC_9999/collection.json",
                    data: [
                      {
                        nasa_id: "GSFC_9999",
                        title: "Goddard Autumn Campus",
                        description: "Buildings and walkway in Maryland.",
                        photographer: "Chris Gunn",
                        center: "GSFC",
                      },
                    ],
                    links: makeCanonicalLinks("GSFC_9999", 4096, 2304),
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        if (q.toLowerCase() === "spitzer nebula") {
          return new Response(
            JSON.stringify({
              collection: {
                items: [
                  // Gem 1: PIA23646 (canonical 4928x3280 -> 0 collection.json RTT)
                  {
                    href: "https://images-assets.nasa.gov/image/PIA23646/collection.json",
                    data: [
                      {
                        nasa_id: "PIA23646",
                        title: "NASA: Spitzer Views the Glowing Nebula",
                        description: "Infrared nebula captured by Spitzer Space Telescope.",
                        secondary_creator: "NASA/JPL-Caltech",
                        center: "JPL",
                        date_created: "2020-01-30T00:00:00Z",
                      },
                    ],
                    links: makeCanonicalLinks("PIA23646", 4928, 3280, 8_420_000),
                  },
                  // Gem 2: PIA23121 ("composed of four images" must NOT false-trigger multi-panel)
                  {
                    href: "https://images-assets.nasa.gov/image/PIA23121/collection.json",
                    data: [
                      {
                        nasa_id: "PIA23121",
                        title: "Tarantula Nebula Mosaic",
                        description:
                          "This seamless infrared mosaic is composed of four images stitched across the star-forming region.",
                        center: "JPL",
                      },
                    ],
                    links: makeCanonicalLinks("PIA23121", 4400, 2600),
                  },
                  // Gem 3: PIA26276 ("eight full Moons lined up side by side" must NOT false-trigger side-by-side)
                  {
                    href: "https://images-assets.nasa.gov/image/PIA26276/collection.json",
                    data: [
                      {
                        nasa_id: "PIA26276",
                        title: "Deep Infrared Galactic Cloud",
                        description:
                          "Spanning the width of eight full Moons lined up side by side across the night sky.",
                        center: "JPL",
                      },
                    ],
                    links: makeCanonicalLinks("PIA26276", 4200, 2400),
                  },
                  // Gem 4: GSFC_20171208_Archive_e002076 (Greenbelt, MD + 0x0 canonical + ~large)
                  {
                    href: "https://images-assets.nasa.gov/image/GSFC_20171208_Archive_e002076/collection.json",
                    data: [
                      {
                        nasa_id: "GSFC_20171208_Archive_e002076",
                        title: "Hubble Views Spiral Galaxy NGC 2841",
                        description: "Deep space spiral galaxy with luminous dust lanes.",
                        location: "Greenbelt, MD",
                        center: "GSFC",
                      },
                    ],
                    links: [
                      {
                        rel: "canonical",
                        href: "https://images-assets.nasa.gov/image/GSFC_20171208_Archive_e002076/GSFC_20171208_Archive_e002076~orig.jpg",
                        width: 0,
                        height: 0,
                      },
                      {
                        rel: "alternate",
                        href: "https://images-assets.nasa.gov/image/GSFC_20171208_Archive_e002076/GSFC_20171208_Archive_e002076~large.jpg",
                        width: 1920,
                        height: 1080,
                      },
                      {
                        rel: "preview",
                        href: "https://images-assets.nasa.gov/image/GSFC_20171208_Archive_e002076/GSFC_20171208_Archive_e002076~thumb.jpg",
                        width: 640,
                        height: 360,
                      },
                    ],
                  },
                  // Gem 5: iss071e006791 (JSC astronaut orbital photo)
                  {
                    href: "https://images-assets.nasa.gov/image/iss071e006791/collection.json",
                    data: [
                      {
                        nasa_id: "iss071e006791",
                        title: "Aurora Australis Over Earth Limb",
                        description: "Green aurora ribbon glowing above the dark orbital horizon.",
                        photographer: "Matthew Dominick",
                        center: "JSC",
                      },
                    ],
                    links: makeCanonicalLinks("iss071e006791", 5568, 3712),
                  },
                  // Gem 6: art002e009280b (Artemis Earthrise "on the right ... left side")
                  {
                    href: "https://images-assets.nasa.gov/image/art002e009280b/collection.json",
                    data: [
                      {
                        nasa_id: "art002e009280b",
                        title: "Artemis Lunar Earthrise",
                        description:
                          "Earth shines on the right above the cratered lunar horizon stretching across the left side.",
                        center: "JSC",
                      },
                    ],
                    links: makeCanonicalLinks("art002e009280b", 4800, 2700),
                  },
                  // Gem 7: GSFC_20171208_Archive_e000333 ("Mars Portrait" must pass human-portrait gate!)
                  {
                    href: "https://images-assets.nasa.gov/image/GSFC_20171208_Archive_e000333/collection.json",
                    data: [
                      {
                        nasa_id: "GSFC_20171208_Archive_e000333",
                        title: "Mars Portrait",
                        description: "Full-disk Hubble view of Mars showing dust clouds and polar ice.",
                        location: "Greenbelt, MD",
                        center: "GSFC",
                      },
                    ],
                    links: makeCanonicalLinks("GSFC_20171208_Archive_e000333", 4096, 2560),
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        return new Response(JSON.stringify({ collection: { items: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("/asset/PIA23646")) {
        return new Response(
          JSON.stringify({
            collection: {
              items: [
                {
                  href: "https://images-assets.nasa.gov/image/PIA23646/PIA23646~orig.jpg",
                },
                {
                  href: "https://images-assets.nasa.gov/image/PIA23646/PIA23646~thumb.jpg",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("collection.json")) {
        collectionJsonCalls++;
        return new Response("[]", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response("Not Found", { status: 404 });
    });

    // Light tone with empty custom query returns [] immediately
    expect(
      await collectNasaCandidates({ query: "", nasaQuery: "nebula", tone: "light" }, 8),
    ).toEqual([]);

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectNasaCandidates(
      { query: "webb nebula", aspectRatio: "16:9", minResolution: "4k" },
      7,
      undefined,
      stats,
    );

    // Query expanded automatically from webb nebula -> spitzer nebula
    expect(nasaSearchQueries).toContain("webb nebula");
    expect(nasaSearchQueries).toContain("spitzer nebula");
    // 0 collection.json RTT calls because entry.links[] resolved every gem directly!
    expect(collectionJsonCalls).toBe(0);

    // All 7 genuine gems preserved with direct shareable UIDs, all 10 leaks rejected!
    expect(items.map((c) => c.uid)).toEqual([
      "nasa-PIA23646",
      "nasa-PIA23121",
      "nasa-PIA26276",
      "nasa-GSFC_20171208_Archive_e002076",
      "nasa-iss071e006791",
      "nasa-art002e009280b",
      "nasa-GSFC_20171208_Archive_e000333",
    ]);
    expect(items[0].width).toBe(4928);
    expect(items[0].height).toBe(3280);
    expect(items[0].fileSize).toBe(8_420_000);
    expect(items[0].resolutionHint).toBe("4928x3280");
    expect(stats.nonWallpaper).toBe(8);
    expect(stats.lowResOrDensity).toBe(2);

    // Shareable ?wp=nasa-PIA23646 resolves with dimensions + fileSize from links[]
    const resolved = await resolveWallpaperByUid("nasa-PIA23646");
    expect(resolved).not.toBeNull();
    expect(resolved!.uid).toBe("nasa-PIA23646");
    expect(resolved!.width).toBe(4928);
    expect(resolved!.height).toBe(3280);
    expect(resolved!.fileSize).toBe(8_420_000);
    expect(resolved!.resolutionHint).toBe("4928x3280");
  });

  it("ESA overhaul: decodes entity-encoded HTML, inspects full 6000-char [Image description], catches curly apostrophes/wrenches/calendars/crops/short descs, and preserves sci26006a & weic2624a", async () => {
    const longFiller = "Deep-field infrared telemetry of distant protoplanetary star-forming dust clouds across the Milky Way disk. ".repeat(
      7,
    ); // > 700 chars so [Image description: ...] appears AFTER old 600-char truncation!

    const webbXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Webb Images</title>
  <item>
    <title>Hebe Deep Field Graphic</title>
    <link>https://esawebb.org/images/weic2623a/</link>
    <pubDate>Fri, 20 Mar 2026 14:00:00 +0000</pubDate>
    <description>&lt;img src=&quot;https://cdn.esawebb.org/thumb.jpg&quot; /&gt;&lt;p&gt;${longFiller}[Image description: Labels read NGC 100 and a dashed circle marks the zoomed-in version.]&lt;/p&gt;</description>
  </item>
  <item>
    <title>IRS 3 Field (NIRCam and MIRI image)</title>
    <link>https://esawebb.org/images/sci26006a/</link>
    <pubDate>Thu, 19 Mar 2026 14:00:00 +0000</pubDate>
    <description>&lt;img src=&quot;https://cdn.esawebb.org/sci26006a.jpg&quot; /&gt;&lt;p&gt;Single-frame composite view of the glowing IRS 3 star-forming nebula field observed in infrared light.&lt;/p&gt;</description>
  </item>
  <item>
    <title>Sombrero Galaxy Dust Ring</title>
    <link>https://esawebb.org/images/weic2624a/</link>
    <pubDate>Wed, 18 Mar 2026 14:00:00 +0000</pubDate>
    <description>&lt;p&gt;Razor-sharp view of the Sombrero Galaxy dust lane against pitch-black deep space.&lt;/p&gt;</description>
  </item>
  <item>
    <title>Sombrero Galaxy Dust Ring (crop)</title>
    <link>https://esawebb.org/images/weic2624b/</link>
    <pubDate>Wed, 18 Mar 2026 13:00:00 +0000</pubDate>
    <description>&lt;p&gt;Cropped detail of the Sombrero Galaxy dust lane against pitch-black deep space.&lt;/p&gt;</description>
  </item>
  <item>
    <title>Empty Banner Stub</title>
    <link>https://esawebb.org/images/sci26005/</link>
    <pubDate>Tue, 17 Mar 2026 14:00:00 +0000</pubDate>
    <description>Short stub.</description>
  </item>
</channel></rss>`;

    const hubbleXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESA/Hubble Images</title>
  <item>
    <title>Binary Star System</title>
    <link>https://esahubble.org/images/heic2613c/</link>
    <pubDate>Thu, 19 Mar 2026 10:00:00 +0000</pubDate>
    <description>&lt;p&gt;This artist&#8217;s impression shows a distant binary star transferring material onto a white dwarf.&lt;/p&gt;</description>
  </item>
  <item>
    <title>Sombrero Galaxy Dust Ring</title>
    <link>https://esahubble.org/images/heic2624a/</link>
    <pubDate>Wed, 18 Mar 2026 12:00:00 +0000</pubDate>
    <description>&lt;p&gt;Duplicate syndicated feed title matching the Webb observation of the Sombrero Galaxy.&lt;/p&gt;</description>
  </item>
</channel></rss>`;

    const esoXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>ESO Images</title>
  <item>
    <title>Maintaining the Mirror Cell</title>
    <link>https://www.eso.org/public/images/potw2652a/</link>
    <pubDate>Mon, 16 Mar 2026 10:00:00 +0000</pubDate>
    <description>Engineers work on a platform lift using a large wrench while wearing red helmets at Paranal.</description>
  </item>
  <item>
    <title>ESO 2026 Wall Calendar</title>
    <link>https://www.eso.org/public/images/ann2602a/</link>
    <pubDate>Sun, 15 Mar 2026 10:00:00 +0000</pubDate>
    <description>Cover page for the official ESO calendar with seasonal astronomy highlights.</description>
  </item>
  <item>
    <title>ELT Dome Under Clear Blue Sky</title>
    <link>https://www.eso.org/public/images/eso2650a/</link>
    <pubDate>Sat, 14 Mar 2026 10:00:00 +0000</pubDate>
    <description>Sunlit telescope dome standing under bright blue sky in daylight at Cerro Armazones.</description>
  </item>
</channel></rss>`;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://esawebb.org/images/feed/") {
        return new Response(webbXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (url === "https://esahubble.org/images/feed/") {
        return new Response(hubbleXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (url === "https://www.eso.org/public/images/feed/") {
        return new Response(esoXml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Light tone with empty custom query returns [] cleanly
    expect(await collectEsaCandidates({ query: "", tone: "light" }, 12)).toEqual([]);

    // OLED tone: rejects weic2623a (past 600 chars), heic2613c (curly apostrophe), potw2652a (wrench/engineer),
    // ann2602a (calendar), sci26005 (<40 chars), weic2624b ((crop)), heic2624a (duplicate webb title), eso2650a (ESO daylight dome)
    const items = await collectEsaCandidates({ query: "", tone: "oled" }, 12);
    expect(items.map((c) => c.uid)).toEqual(["esa-webb-sci26006a", "esa-webb-weic2624a"]);
  });

  it("Wikimedia overhaul: rejects conference/microscope/cement-truck/Japanese-lobby descriptions, falls back to deepcategory on dead parent categories, and caps Pass 2 uploader/series floods", async () => {
    const requestedUrls: string[] = [];

    const makeWmPage = (
      id: string,
      fileName: string,
      artist: string,
      desc: string,
      categories = "Tokyo at night",
    ) => [
      id,
      {
        title: `File:${fileName}`,
        imageinfo: [
          {
            url: `https://upload.wikimedia.org/wikipedia/commons/a/${id}/${fileName}`,
            width: 4096,
            height: 2304,
            size: 3_600_000,
            mime: "image/jpeg",
            extmetadata: {
              Artist: { value: artist },
              LicenseShortName: { value: "CC BY-SA 4.0" },
              Categories: { value: categories },
              ImageDescription: { value: desc },
            },
          },
        ],
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url);
      const gsr = parsed.searchParams.get("gsrsearch") ?? "";
      const gcm = parsed.searchParams.get("gcmtitle") ?? "";

      // Dead parent Featured category returns 0 direct files -> triggers deepcategory fallback!
      if (gcm === "Category:Featured_pictures_of_paintings") {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (gsr.includes('deepcategory:"Featured_pictures_of_paintings"')) {
        return new Response(
          JSON.stringify({
            query: {
              pages: Object.fromEntries([
                makeWmPage(
                  "91",
                  "Monet_Sunset_Seine.jpg",
                  "Claude Monet",
                  "Oil painting of the Seine at twilight.",
                  "Featured pictures of paintings by Claude Monet",
                ),
              ]),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      // Pass 1 (Quality_images) returns empty so Pass 2 runs
      if (gsr.includes("incategory:Quality_images")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      // Pass 2 returns junk (conference, microscope, cement mixer, Japanese lobby) + uploader flood + series flood
      return new Response(
        JSON.stringify({
          query: {
            pages: Object.fromEntries([
              makeWmPage("1", "Wikimania_Hall.jpg", "ConfPhotog", "Keynote at Wikimania conference auditorium."),
              makeWmPage("2", "Pine_Needle_Section.jpg", "BioLab", "Microscopic stained section cross-section of a leaf."),
              makeWmPage("3", "Cement_mixer_road.jpg", "RoadCam", "Heavy vehicle working near street."),
              makeWmPage("4", "Station_Interior.jpg", "RailFan", "東京駅の二階ロビーで撮影"),
              // Same uploader SaatPilot x4 distinct titles -> capped at 2!
              makeWmPage("10", "Herb_Basil_Leaves.jpg", "SaatPilot", "Fresh green basil foliage."),
              makeWmPage("11", "Herb_Mint_Foliage.jpg", "SaatPilot", "Fresh green mint foliage."),
              makeWmPage("12", "Herb_Thyme_Garden.jpg", "SaatPilot", "Fresh green thyme foliage."),
              makeWmPage("13", "Herb_Sage_Sprout.jpg", "SaatPilot", "Fresh green sage foliage."),
              // Same series prefix "Views at night..." x4 different uploaders -> capped at 2!
              makeWmPage("20", "Views_at_night_of_Shinjuku_01.jpg", "WalkerA", "Quiet wet street."),
              makeWmPage("21", "Views_at_night_of_Shinjuku_02.jpg", "WalkerB", "Quiet wet street."),
              makeWmPage("22", "Views_at_night_of_Shinjuku_03.jpg", "WalkerC", "Quiet wet street."),
              makeWmPage("23", "Views_at_night_of_Shinjuku_04.jpg", "WalkerD", "Quiet wet street."),
            ]),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // 1. Dead parent Featured category falls back to deepcategory:"Featured_pictures_of_paintings"
    const curatedPaintings = await collectWikimediaCandidates({
      mediaProfile: "art",
      wikimediaCategories: ["Featured_pictures_of_paintings"],
    });
    expect(curatedPaintings).toHaveLength(1);
    expect(curatedPaintings[0].title).toBe("Monet Sunset Seine");
    expect(
      requestedUrls.some((u) => u.includes("deepcategory%3A%22Featured_pictures_of_paintings%22")),
    ).toBe(true);

    // 2. Pass 2 rejects 4 junk items and caps both SaatPilot (4 -> 2) and "Views at night..." (4 -> 2)
    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const searched = await collectWikimediaCandidates(
      { query: "tokyo night", aspectRatio: "16:9", minResolution: "4k" },
      20,
      undefined,
      stats,
    );
    expect(stats.nonWallpaper).toBe(4);
    expect(searched.filter((c) => c.attribution === "SaatPilot")).toHaveLength(2);
    expect(searched.filter((c) => c.title.startsWith("Views at night"))).toHaveLength(2);
    expect(searched).toHaveLength(4);
  });

  it("Cleveland overhaul: whitelists 2D paintings/prints/drawings, rejects Manuscript/Ceramic/Sculpture/Lacquer/pair-of-screens while keeping 'One of a pair', and sends type=Print on woodblock queries", async () => {
    const requestedUrls: string[] = [];
    const makeArt = (id: number, title: string, type: string, technique = "Ink and color on paper") => ({
      id,
      title,
      type,
      technique,
      creation_date_earliest: 1830,
      images: {
        print: {
          url: `https://openaccess-cdn.clevelandart.org/${id}/${id}_print.jpg`,
          width: 3400,
          height: 2100,
          filesize: 4_000_000,
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify({
          data: [
            makeArt(1, "Great Wave Off Kanagawa", "Print", "Color woodblock print"),
            makeArt(2, "Dragon and Tiger (One of a pair of six-panel screens)", "Painting", "Ink on gold leaf"),
            makeArt(3, "Four Seasons: Pair of six-panel screens", "Painting", "Ink on paper"),
            makeArt(4, "Illuminated Text Page", "Manuscript", "Ink on vellum"),
            makeArt(5, "Celadon Tea Bowl", "Ceramic", "Glazed stoneware"),
            makeArt(6, "Bronze Bodhisattva", "Sculpture", "Gilt bronze"),
            makeArt(7, "Gold Lacquer Box", "Lacquer", "Lacquer on wood"),
            makeArt(8, "Landscape Study (recto); Calligraphy (verso)", "Drawing", "Ink on paper"),
            makeArt(9, "Court Miniature", "Painting", "Watercolor in copper alloy frame"),
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectClevelandCandidates(
      { query: "ukiyo-e woodblock", aspectRatio: "16:9", minResolution: "4k" },
      20,
      undefined,
      stats,
    );

    expect(new URL(requestedUrls[0]).searchParams.get("type")).toBe("Print");
    expect(items.map((c) => c.uid)).toEqual(["cma-1", "cma-2"]);
    expect(stats.nonWallpaper).toBe(7);
  });

  it("Blender Artists overhaul: rejects wireframe/clay/reference breakdowns, picks hero from first 3 non-square images instead of image #5, and requires category_id === 18 on search", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("blenderartists.org/search.json")) {
        return new Response(
          JSON.stringify({
            topics: [
              { id: 200001, title: "Obsidian Cathedral", slug: "obsidian-cathedral", like_count: 180 },
              { id: 200002, title: "WIP Node Setup Help", slug: "wip-node-setup", like_count: 50 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("blenderartists.org/c/artwork/finished-projects/18/l/top.json")) {
        return new Response(JSON.stringify({ topic_list: { topics: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/t/200001.json")) {
        return new Response(
          JSON.stringify({
            id: 200001,
            category_id: 18,
            title: "Obsidian Cathedral",
            slug: "obsidian-cathedral",
            image_url:
              "https://blenderartists.org/uploads/default/optimized/4X/a/b/c/cathedral_hero_2_690x388.jpeg",
            post_stream: {
              posts: [
                {
                  username: "dark_arch",
                  created_at: "2026-02-01T00:00:00Z",
                  cooked: `
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/square_thumb.jpeg"><span class="informations">1080×1080 500 KB</span></a>
                    <a class="lightbox" title="cathedral_wireframe_pass.jpg" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/wireframe_4k.jpeg"><span class="informations">5120×2880 3.0 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/clean_alt.jpeg"><img alt="clay viewport breakdown" src="https://blenderartists.org/uploads/default/optimized/4X/a/b/c/clay.jpeg" /><span class="informations">5120×2880 3.0 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/ref_photo_01.jpeg"><span class="informations">6000×3375 4.0 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/cathedral_hero.jpeg"><img src="https://blenderartists.org/uploads/default/optimized/4X/a/b/c/cathedral_hero_2_690x388.jpeg" /><span class="informations">3840×2160 2.5 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/angle_two.jpeg"><span class="informations">3840×2160 2.1 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/angle_three.jpeg"><span class="informations">3840×2160 2.2 MB</span></a>
                    <a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/a/b/c/huge_late_attachment.jpeg"><span class="informations">7680×4320 6.0 MB</span></a>
                  `,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/t/200002.json")) {
        return new Response(
          JSON.stringify({
            id: 200002,
            category_id: 15, // Works in Progress — NOT Finished Projects (18)!
            title: "WIP Node Setup Help",
            slug: "wip-node-setup",
            post_stream: {
              posts: [
                {
                  username: "wip_user",
                  created_at: "2026-02-01T00:00:00Z",
                  cooked: `<a class="lightbox" href="https://blenderartists.org/uploads/default/original/4X/w/w/w/final.jpeg"><span class="informations">3840×2160 2.0 MB</span></a>`,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const stats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const items = await collectBlenderArtistsCandidates(
      { query: "obsidian cathedral", aspectRatio: "16:9", minResolution: "4k" },
      10,
      undefined,
      stats,
    );

    expect(items).toHaveLength(1);
    expect(items[0].uid).toBe("ba-200001");
    // Picks hero render (3840x2160), skipping square thumb, wireframe, clay, ref_photo, and 7680x4320 late image #4!
    expect(items[0].url).toBe(
      "https://blenderartists.org/uploads/default/original/4X/a/b/c/cathedral_hero.jpeg",
    );
    expect(stats.nonWallpaper).toBe(1);
  });

  it("Wallhaven, Konachan & Flickr overhaul: DSLR-in-anime fix, profile negative tags, Konachan tag blocks/demotions/variant collapse, and Flickr tag filtering", async () => {
    // 1. Wallhaven DSLR/cosplay misfiled in Anime category
    expect(inferWallhavenProfileFromTags(["Nikon D3100", "bokeh", "night"], "anime", "anime")).toBe(
      "photo",
    );
    expect(inferWallhavenProfileFromTags(["cosplay", "Frieren"], "anime", "anime")).toBe("photo");
    expect(inferWallhavenProfileFromTags(["Frieren", "scenery"], "anime", "anime")).toBe("anime");

    // 2. Profile-aware Wallhaven negative tags
    const photoQ = buildWallhavenQueryString("misty mountains", "photo", false);
    for (const neg of [
      "-digital_art",
      "-3d",
      "-render",
      "-blender",
      "-cgi",
      "-artwork",
      "-illustration",
      "-vector",
      "-screenshot",
      "-meme",
      "-collage",
      "-split_screen",
      "-calendar",
    ]) {
      expect(photoQ).toContain(neg);
    }

    const artQ = buildWallhavenQueryString("monet landscape", "art", false);
    for (const neg of [
      "-art_gallery",
      "-picture_frames",
      "-museum",
      "-photography",
      "-photograph",
      "-screenshot",
      "-meme",
      "-collage",
      "-split_screen",
      "-calendar",
    ]) {
      expect(artQ).toContain(neg);
    }

    const animeQ = buildWallhavenQueryString("shinkai sky", "anime", false);
    for (const neg of [
      "-photography",
      "-photograph",
      "-cosplay",
      "-screenshot",
      "-comic",
      "-4koma",
      "-meme",
      "-collage",
      "-split_screen",
      "-calendar",
    ]) {
      expect(animeQ).toContain(neg);
    }

    // 3. Konachan: bottomless/calendar/logo/aliasing/sketch rejected, signed (-14) & scan (-8) demoted,
    // consecutive-ID (|id1 - id2| <= 5) >= 0.85 Jaccard variants collapsed to highest-scored post!
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("konachan.net/post.json")) {
        const sharedTags =
          "frieren night_sky clouds moon stars meadow flowers silhouette cloak lantern";
        return new Response(
          JSON.stringify([
            {
              id: 700001,
              tags: `${sharedTags} blue_theme`,
              created_at: 1700000000,
              author: "u1",
              source: "https://www.pixiv.net/artworks/700001",
              score: 40,
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v1/Konachan.com%20-%20700001.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              // Consecutive ID (+2) with 10/11 = 0.909 Jaccard overlap & HIGHER score -> wins collapse!
              id: 700003,
              tags: sharedTags,
              created_at: 1700000000,
              author: "u1",
              source: "https://www.pixiv.net/artworks/700003",
              score: 140,
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v3/Konachan.com%20-%20700003.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700020,
              tags: "frieren scenic sunset signed",
              created_at: 1700000000,
              author: "u2",
              source: "https://www.pixiv.net/artworks/700020",
              score: 100,
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v20/Konachan.com%20-%20700020.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700040,
              tags: "frieren scenic autumn scan",
              created_at: 1700000000,
              author: "u3",
              source: "https://www.pixiv.net/artworks/700040",
              score: 100,
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v40/Konachan.com%20-%20700040.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700050,
              tags: "frieren bottomless scenic",
              created_at: 1700000000,
              author: "u4",
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v50/Konachan.com%20-%20700050.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700051,
              tags: "frieren calendar scenic",
              created_at: 1700000000,
              author: "u5",
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v51/Konachan.com%20-%20700051.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700052,
              tags: "frieren logo scenic",
              created_at: 1700000000,
              author: "u6",
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v52/Konachan.com%20-%20700052.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700053,
              tags: "frieren aliasing scenic",
              created_at: 1700000000,
              author: "u7",
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v53/Konachan.com%20-%20700053.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
            {
              id: 700054,
              tags: "frieren sketch scenic",
              created_at: 1700000000,
              author: "u8",
              file_size: 2_200_000,
              file_url: "https://konachan.net/image/v54/Konachan.com%20-%20700054.jpg",
              width: 3840,
              height: 2160,
              rating: "s",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("flickr.com/services/rest/")) {
        return new Response(
          JSON.stringify({
            stat: "ok",
            photos: {
              photo: [
                {
                  id: "99001",
                  owner: "11@N01",
                  ownername: "Spammer",
                  title: "Mountain Dusk",
                  license: "4",
                  tags: "mountains watermark shutterstock",
                  url_o: "https://live.staticflickr.com/65535/99001_o.jpg",
                  width_o: 3840,
                  height_o: 2160,
                },
                {
                  id: "99002",
                  owner: "12@N01",
                  ownername: "CleanPhotog",
                  title: "Alpine Horizon",
                  license: "4",
                  tags: "alpine mountains mist",
                  url_o: "https://live.staticflickr.com/65535/99002_o.jpg",
                  width_o: 3840,
                  height_o: 2160,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const knStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const knItems = await collectKonachanCandidates(
      { query: "frieren", aspectRatio: "16:9", minResolution: "4k", allowSketchy: false },
      20,
      undefined,
      knStats,
    );
    expect(knStats.nonWallpaper).toBe(5);
    // 700001 collapsed into higher-scored consecutive 700003; scan (-8) outranks signed (-14)
    expect(knItems.map((c) => c.uid)).toEqual(["kn-700003", "kn-700040", "kn-700020"]);
    expect(knItems[0].preScore - knItems[1].preScore).toBeGreaterThanOrEqual(7);
    expect(knItems[1].preScore - knItems[2].preScore).toBeGreaterThanOrEqual(4);

    // 4. Flickr rejects banned terms in tagsStr (not only title)
    const flkStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const flkItems = await collectFlickrCandidates(
      { query: "alpine mountains", aspectRatio: "16:9", minResolution: "4k" },
      "test-flickr-key",
      10,
      undefined,
      flkStats,
    );
    expect(flkItems.map((c) => c.uid)).toEqual(["flk-99002"]);
    expect(flkStats.nonWallpaper).toBe(1);
  });

  it("blocks Wikimedia multi-panel space illustrations, pullout boxes, side-by-side comparisons, and NASA space calendars while preserving clean Webb nebulae", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "1": {
                  title:
                    "File:Illustration of Star Interactions in the Southern Ring Nebula (2022-059-01GKHFM5NWB5C6ME3H34XKA563).jpeg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/5/54/Illustration_of_Star_Interactions.jpeg",
                      thumburl:
                        "https://upload.wikimedia.org/wikipedia/commons/thumb/5/54/Illustration_of_Star_Interactions.jpeg/960px.jpeg",
                      width: 3840,
                      height: 2160,
                      size: 1_500_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "NGC 3132|PD NASA|Webb files uploaded by OptimusPrimeBot" },
                        ImageDescription: {
                          value:
                            "None of these illustrations are properly scaled. Star 1 and star 2 are the only stars we see in the sixth and final panel above.",
                        },
                      },
                    },
                  ],
                },
                "2": {
                  title:
                    "File:Southern Ring Nebula’s Spokes (NIRCam and MIRI Composite Image) (2022-059-01GJZG8NF8Y7QHT4WJYJSP980W).png",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/e/e8/Southern_Ring_Spokes.png",
                      thumburl:
                        "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e8/Southern_Ring_Spokes.png/960px.png",
                      width: 4990,
                      height: 3358,
                      size: 4_500_000,
                      mime: "image/png",
                      extmetadata: {
                        Categories: { value: "James Webb Space Telescope images of nebulae|PD NASA" },
                        ImageDescription: {
                          value:
                            "Some of the star’s ejections followed thin, straight lines (second box) through the gas and dust. Other ejections (first box) look bent.",
                        },
                      },
                    },
                  ],
                },
                "3": {
                  title: "File:Planetary Nebula NGC 1514 (WISE and Webb Images Side by Side) (2025-118).png",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/c/cc/NGC_1514_Side_by_Side.png",
                      thumburl:
                        "https://upload.wikimedia.org/wikipedia/commons/thumb/c/cc/NGC_1514_Side_by_Side.png/960px.png",
                      width: 4630,
                      height: 2278,
                      size: 3_900_000,
                      mime: "image/png",
                      extmetadata: {
                        Categories: { value: "James Webb Space Telescope images of nebulae|PD NASA" },
                        ImageDescription: {
                          value:
                            "Two infrared views of NGC 1514. At left is an observation from WISE. At right is an image from Webb.",
                        },
                      },
                    },
                  ],
                },
                "4": {
                  title: "File:Crab Nebula (Webb and Hubble Comparison) (2023-137).png",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/1/11/Crab_Comparison.png",
                      width: 4800,
                      height: 2400,
                      size: 3_500_000,
                      mime: "image/png",
                      extmetadata: {
                        Categories: { value: "James Webb Space Telescope images of nebulae" },
                        ImageDescription: {
                          value: "A side-by-side comparison of the Crab Nebula in optical light (left) and infrared light (right).",
                        },
                      },
                    },
                  ],
                },
                "5": {
                  title: "File:NASA’s Webb Reveals Cosmic Cliffs, Glittering Landscape of Star Birth.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/a/a1/Cosmic_Cliffs.jpg",
                      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Cosmic_Cliffs.jpg/960px.jpg",
                      width: 7200,
                      height: 4168,
                      size: 8_200_000,
                      mime: "image/jpeg",
                      extmetadata: {
                        Categories: { value: "Featured pictures of astronomy|James Webb Space Telescope images of nebulae" },
                        ImageDescription: {
                          value:
                            "What looks much like craggy mountains on a moonlit evening is actually the edge of a young star-forming region NGC 3324 in the Carina Nebula.",
                        },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("images-api.nasa.gov/search")) {
        return new Response(
          JSON.stringify({
            collection: {
              items: [
                {
                  href: "https://images-assets.nasa.gov/image/PIA19872/collection.json",
                  data: [
                    {
                      nasa_id: "PIA19872",
                      title: "NASA Spitzer 12th Anniversary Space Calendar",
                      description:
                        "NASA Spitzer Space Telescope celebrated its 12th anniversary with a new digital calendar showcasing popular cosmic eye candy.",
                      keywords: ["Spitzer Space Telescope", "calendar"],
                      center: "JPL",
                      date_created: "2015-08-20T00:00:00Z",
                    },
                  ],
                  links: [
                    {
                      rel: "canonical",
                      href: "https://images-assets.nasa.gov/image/PIA19872/PIA19872~orig.jpg",
                      width: 3840,
                      height: 2160,
                      size: 2_400_000,
                    },
                    {
                      rel: "preview",
                      href: "https://images-assets.nasa.gov/image/PIA19872/PIA19872~thumb.jpg",
                    },
                  ],
                },
                {
                  href: "https://images-assets.nasa.gov/image/PIA13014/collection.json",
                  data: [
                    {
                      nasa_id: "PIA13014",
                      title: "Soul Nebula",
                      description:
                        "This mosaic from NASA WISE Telescope is of the Soul Nebula, an open cluster of stars surrounded by dust and gas in Cassiopeia.",
                      keywords: ["Wide-field Infrared Survey Explorer WISE"],
                      center: "JPL",
                      date_created: "2010-05-24T00:00:00Z",
                    },
                  ],
                  links: [
                    {
                      rel: "canonical",
                      href: "https://images-assets.nasa.gov/image/PIA13014/PIA13014~orig.jpg",
                      width: 4800,
                      height: 2700,
                      size: 3_600_000,
                    },
                    {
                      rel: "preview",
                      href: "https://images-assets.nasa.gov/image/PIA13014/PIA13014~thumb.jpg",
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const wmStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const wmItems = await collectWikimediaCandidates(
      { query: "webb nebula", aspectRatio: "16:9", minResolution: "4k", mediaProfile: "photo" },
      12,
      undefined,
      wmStats,
    );
    expect(wmItems.map((c) => c.title)).toEqual([
      "NASA’s Webb Reveals Cosmic Cliffs, Glittering Landscape of Star Birth",
    ]);
    expect(wmStats.nonWallpaper).toBe(4);

    const nasaStats = { aiBlocked: 0, lowResOrDensity: 0, nonWallpaper: 0, totalScanned: 0 };
    const nasaItems = await collectNasaCandidates(
      { query: "spitzer nebula", aspectRatio: "16:9", minResolution: "4k", mediaProfile: "photo" },
      12,
      undefined,
      nasaStats,
    );
    expect(nasaItems.map((c) => c.uid)).toEqual(["nasa-PIA13014"]);
    expect(nasaStats.nonWallpaper).toBe(1);
  });
});
