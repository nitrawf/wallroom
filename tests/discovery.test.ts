import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DiscoveryCandidate, PinnedRecord } from "@/lib/types";
import {
  AI_TAG_PATTERNS,
  BANNED_NAME_PATTERNS,
  MAX_IMAGE_BYTES,
  MIN_IMAGE_BYTES,
  isAllowedImageContentType,
  isAllowedProxyUrl,
  isAllowedUnsplashTrackUrl,
  isValidImageMagic,
  stripHtml,
} from "@/lib/discovery/filters";
import {
  clearDiscoveryCache,
  discoverWallpapers,
  interleaveRoundRobin,
  oklabPreScoreSwatches,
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

describe("filters: isAllowedProxyUrl", () => {
  it("allows HTTPS URLs on all approved wallpaper CDNs", () => {
    const allowed = [
      "https://w.wallhaven.cc/full/ab/wallhaven-ab1234.jpg",
      "https://th.wallhaven.cc/lg/ab/ab1234.jpg",
      "https://upload.wikimedia.org/wikipedia/commons/1/12/Alpine_Dawn.jpg",
      "https://images-assets.nasa.gov/image/PIA25000/PIA25000~orig.jpg",
      "https://images.pexels.com/photos/12345/pexels-photo-12345.jpeg",
      "https://images.unsplash.com/photo-1234567890?w=3840&q=92&fm=jpg",
      "https://raw.githubusercontent.com/dharmx/walls/main/calm/mist.png",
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
      "Flux",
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

    // Unblock UID while leaving dhash, then unblock dhash
    const afterUidUnblock = await unblockEntry({ uid: "wh-bad" });
    expect(isEntryBlocked(afterUidUnblock, { uid: "wh-bad" })).toBe(false);
    expect(isEntryBlocked(afterUidUnblock, { dhash: dist8Hash })).toBe(true);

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

  it("/api/proxy streams valid PNG bytes with exact security & CORS headers", async () => {
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x01, 0x02, 0x03, 0x04,
    ]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png", "content-length": String(pngBytes.byteLength) },
      }),
    );

    const res = await proxyGet(
      new NextRequest(
        "http://localhost/api/proxy?url=https%3A%2F%2Fw.wallhaven.cc%2Ffull%2Fab%2Fwallhaven-ab1234.png",
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body).toEqual(pngBytes);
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
