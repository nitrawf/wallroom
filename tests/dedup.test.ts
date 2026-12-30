import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { DiscoverFilteredStats, DiscoveryCandidate } from "@/lib/types";
import {
  arePerceptualHashesDuplicate,
  deduplicateCandidatesPerceptually,
  isInformativeDhash,
} from "@/lib/discovery/dedup";
import {
  analyzeThumbnailRgb,
  clearThumbHashCache,
  computeDualDhashFromBuffer,
  computeThumbEnrichmentFromBuffer,
  enrichAndDeduplicateCandidates,
  shouldRejectThumbnail,
} from "@/lib/discovery/dedupServer";

async function makeSyntheticSceneBuffer(
  width: number,
  height: number,
  seed: number,
): Promise<Buffer> {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const ny = y / height;
      const ridge = 0.52 + 0.16 * Math.sin(nx * 6.5 + seed) + 0.08 * Math.cos(nx * 14 - seed * 0.7);
      const sunDist = Math.hypot(nx - (0.3 + (seed % 3) * 0.2), ny - 0.28);
      let r: number;
      let g: number;
      let b: number;
      if (ny < ridge) {
        // Sky gradient + bright off-center sun/moon
        const glow = Math.max(0, 1 - sunDist * 3.8);
        r = Math.min(255, Math.round(28 + ny * 90 + glow * 210));
        g = Math.min(255, Math.round(45 + ny * 70 + glow * 175));
        b = Math.min(255, Math.round(95 + (1 - ny) * 110 + glow * 80));
      } else {
        // Mountain silhouette with subtle slope shading
        const shade = Math.sin((nx * 12 + ny * 9 + seed) * 1.4) * 28;
        r = Math.max(0, Math.min(255, Math.round(35 + shade + (ny - ridge) * 120)));
        g = Math.max(0, Math.min(255, Math.round(42 + shade + (ny - ridge) * 80)));
        b = Math.max(0, Math.min(255, Math.round(52 + shade + (ny - ridge) * 60)));
      }
      const off = (y * width + x) * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = 255;
    }
  }
  return await sharp(rgba, { raw: { width, height, channels: 4 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

function makeCand(uid: string, fullDhash?: string, centerDhash?: string): DiscoveryCandidate {
  return {
    uid,
    title: uid,
    filename: `${uid}.jpg`,
    url: `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
    thumbUrl: `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
    provider: "wallhaven",
    resolutionHint: "3840x2160",
    preScore: 85,
    thumbDhash: fullDhash,
    thumbCenterDhash: centerDhash,
  };
}

describe("discovery/dedup — crop-invariant perceptual deduplication", () => {
  it("detects exact re-uploads, JPEG recompression, AND slightly cropped/zoomed variants while keeping genuinely distinct scenes", async () => {
    const baseJpg = await makeSyntheticSceneBuffer(320, 180, 1.0);
    // 1. Recompressed / resized re-upload
    const recompressed = await sharp(baseJpg).resize(280, 158).jpeg({ quality: 65 }).toBuffer();
    // 2. Slightly tightened crop (~15% cropped off edges, simulating an adjusted re-upload crop)
    const slightCrop = await sharp(baseJpg)
      .extract({ left: 26, top: 14, width: 268, height: 152 })
      .jpeg({ quality: 88 })
      .toBuffer();
    // 3. Tighter 72% center crop (matches centerDhash <-> fullDhash cross-scale!)
    const tightCrop = await sharp(baseJpg)
      .extract({ left: 45, top: 25, width: 230, height: 130 })
      .jpeg({ quality: 88 })
      .toBuffer();
    // 4. Completely different scene
    const differentScene = await makeSyntheticSceneBuffer(320, 180, 4.7);

    const hBase = await computeDualDhashFromBuffer(baseJpg);
    const hRecomp = await computeDualDhashFromBuffer(recompressed);
    const hSlight = await computeDualDhashFromBuffer(slightCrop);
    const hTight = await computeDualDhashFromBuffer(tightCrop);
    const hDiff = await computeDualDhashFromBuffer(differentScene);

    expect(hBase).not.toBeNull();
    expect(hRecomp).not.toBeNull();
    expect(hSlight).not.toBeNull();
    expect(hTight).not.toBeNull();
    expect(hDiff).not.toBeNull();

    expect(arePerceptualHashesDuplicate(hBase!, hRecomp!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hSlight!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hTight!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hDiff!)).toBe(false);

    const list = [
      makeCand("wh-orig", hBase!.fullDhash, hBase!.centerDhash),
      makeCand("wh-recomp", hRecomp!.fullDhash, hRecomp!.centerDhash),
      makeCand("wh-slight-crop", hSlight!.fullDhash, hSlight!.centerDhash),
      makeCand("kn-tight-crop", hTight!.fullDhash, hTight!.centerDhash),
      makeCand("wh-different", hDiff!.fullDhash, hDiff!.centerDhash),
    ];
    const deduped = deduplicateCandidatesPerceptually(list);
    expect(deduped.map((c) => c.uid)).toEqual(["wh-orig", "wh-different"]);
  });

  it("guards against low-entropy pure-black OLED wallpapers falsely colliding as duplicates", () => {
    expect(isInformativeDhash("0000000000000000")).toBe(false);
    expect(isInformativeDhash("0000000000000003")).toBe(false); // only 2 set bits
    expect(isInformativeDhash("ffffffffffffffff")).toBe(false);
    expect(isInformativeDhash("a5a55a5aa5a55a5a")).toBe(true);

    const oledA = makeCand("wh-oled-1", "0000000000000001", "0000000000000000");
    const oledB = makeCand("wh-oled-2", "0000000000000002", "0000000000000000");
    expect(deduplicateCandidatesPerceptually([oledA, oledB]).map((c) => c.uid)).toEqual([
      "wh-oled-1",
      "wh-oled-2",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Synthetic RGB Thumbnail Generators for Pixel-Gate Testing (160x90)
// ---------------------------------------------------------------------------

function makeRichPanelRgb(width: number, height: number, seed = 1): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const tex =
        Math.sin((nx * 18 + ny * 11 + seed) * 2.1) * 46 +
        Math.cos((nx * 29 - ny * 19 + seed) * 1.7) * 38;
      const r = Math.max(0, Math.min(255, Math.round(92 + 52 * nx + tex)));
      const g = Math.max(0, Math.min(255, Math.round(86 + 44 * ny + tex * 0.8)));
      const b = Math.max(0, Math.min(255, Math.round(74 + 38 * (1 - nx) + tex * 0.7)));
      const off = (y * width + x) * 3;
      rgb[off] = r;
      rgb[off + 1] = g;
      rgb[off + 2] = b;
    }
  }
  return rgb;
}

function makeScenicSunsetRgb(width: number, height: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const ridge = 0.54 + 0.08 * Math.sin(nx * 5.2) + 0.04 * Math.cos(nx * 11.4);
      let r: number;
      let g: number;
      let b: number;
      if (ny < ridge) {
        const t = ny / ridge;
        r = Math.round(48 + t * 182);
        g = Math.round(52 + t * 94);
        b = Math.round(118 - t * 44);
      } else {
        const shade = Math.sin(nx * 16 + ny * 14) * 20;
        r = Math.max(0, Math.min(255, Math.round(32 + shade + (ny - ridge) * 45)));
        g = Math.max(0, Math.min(255, Math.round(36 + shade + (ny - ridge) * 35)));
        b = Math.max(0, Math.min(255, Math.round(48 + shade + (ny - ridge) * 30)));
      }
      const off = (y * width + x) * 3;
      rgb[off] = r;
      rgb[off + 1] = g;
      rgb[off + 2] = b;
    }
  }
  return rgb;
}

function makeOledStarfieldRgb(width: number, height: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3); // starts all #000000
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const h = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const off = (y * width + x) * 3;
      // Subtle cyan/violet nebula ribbon in center band + crisp sparse stars
      const d = Math.hypot((x / width - 0.5) * 1.4, (y / height - 0.52) * 2.8);
      if (d < 0.36) {
        const glow = Math.pow(1 - d / 0.36, 1.8);
        rgb[off] = Math.round(glow * 54);
        rgb[off + 1] = Math.round(glow * 96);
        rgb[off + 2] = Math.round(glow * 148);
      }
      if (h % 97 === 0) {
        const v = 165 + (h % 85);
        rgb[off] = v;
        rgb[off + 1] = v;
        rgb[off + 2] = Math.min(255, v + 12);
      }
    }
  }
  return rgb;
}

describe("discovery/dedupServer — thumbnail pixel curation gates", () => {
  afterEach(() => {
    clearThumbHashCache();
    vi.restoreAllMocks();
  });

  it("rejects stacked 2-panel white-bar splits (cma-148853) and vertical book-spread gutters (cma-123432) without false-rejecting sunsets or OLED starfields", () => {
    const w = 160;
    const h = 90;

    // 1. Stacked 2-panel museum screen with 4px horizontal white divider bar at y=[43..47)
    const stacked = makeRichPanelRgb(w, h, 2);
    for (let y = 43; y < 47; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        stacked[off] = 248;
        stacked[off + 1] = 248;
        stacked[off + 2] = 248;
      }
    }
    const stackedMetrics = analyzeThumbnailRgb(stacked, w, h);
    expect(stackedMetrics.hasInteriorDivider).toBe(true);
    expect(shouldRejectThumbnail(stackedMetrics, { mediaProfile: "art" })).toEqual({
      reject: true,
      reason: "multi-panel split/divider",
    });

    // 2. Vertical book spread with 3px dark spine gutter at x=[79..82) & neutral 2% outer margin
    const bookSpread = makeRichPanelRgb(w, h, 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        if (x >= 79 && x < 82) {
          bookSpread[off] = 6;
          bookSpread[off + 1] = 6;
          bookSpread[off + 2] = 6;
        } else if (x < 3 || x >= w - 3 || y < 2 || y >= h - 2) {
          bookSpread[off] = 196;
          bookSpread[off + 1] = 196;
          bookSpread[off + 2] = 196;
        }
      }
    }
    const bookMetrics = analyzeThumbnailRgb(bookSpread, w, h);
    expect(bookMetrics.hasInteriorDivider).toBe(true);
    expect(shouldRejectThumbnail(bookMetrics, { mediaProfile: "photo" })).toEqual({
      reject: true,
      reason: "multi-panel split/divider",
    });

    // 3. Normal scenic sunset/horizon -> NOT rejected
    const sunsetMetrics = analyzeThumbnailRgb(makeScenicSunsetRgb(w, h), w, h);
    expect(sunsetMetrics.hasInteriorDivider).toBe(false);
    expect(sunsetMetrics.hasWhiteCutoutPerimeter).toBe(false);
    expect(sunsetMetrics.hasSevereLetterbox).toBe(false);
    expect(shouldRejectThumbnail(sunsetMetrics, { tone: "any", mediaProfile: "photo" })).toEqual({
      reject: false,
    });

    // 4. OLED dark starfield -> NOT rejected on any OR oled
    const starfieldMetrics = analyzeThumbnailRgb(makeOledStarfieldRgb(w, h), w, h);
    expect(starfieldMetrics.hasInteriorDivider).toBe(false);
    expect(starfieldMetrics.hasSevereLetterbox).toBe(false);
    expect(shouldRejectThumbnail(starfieldMetrics, { tone: "oled" })).toEqual({ reject: false });
    expect(shouldRejectThumbnail(starfieldMetrics, { tone: "any" })).toEqual({ reject: false });
  });

  it("rejects pure-white product cutouts (ba-1634031 / microscope slide) on ANY profile while preserving bright snowscapes", () => {
    const w = 160;
    const h = 90;

    // Product cutout: #ffffff background with detailed dark console in center
    const cutout = new Uint8Array(w * h * 3).fill(255);
    for (let y = 18; y < 72; y++) {
      for (let x = 32; x < 128; x++) {
        const off = (y * w + x) * 3;
        const v = Math.max(20, Math.min(180, Math.round(62 + Math.sin(x * 0.5) * 34 + Math.cos(y * 0.4) * 28)));
        cutout[off] = v;
        cutout[off + 1] = v + 2;
        cutout[off + 2] = v + 6;
      }
    }
    const cutoutMetrics = analyzeThumbnailRgb(cutout, w, h);
    expect(cutoutMetrics.hasWhiteCutoutPerimeter).toBe(true);
    for (const profile of ["photo", "digital", "anime", "art", "auto"] as const) {
      expect(shouldRejectThumbnail(cutoutMetrics, { mediaProfile: profile })).toEqual({
        reject: true,
        reason: "white cutout backdrop",
      });
    }

    // Bright alpine snowscape: pale blue sky top + textured snow/rocks bottom -> NOT a cutout!
    const snow = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / (w - 1);
        const off = (y * w + x) * 3;
        if (ny < 0.42) {
          snow[off] = Math.round(186 + ny * 50);
          snow[off + 1] = Math.round(212 + ny * 38);
          snow[off + 2] = Math.round(244 + ny * 10);
        } else {
          const rock = Math.sin(nx * 24 + ny * 18) > 0.35 ? -85 : 0;
          const v = Math.max(70, Math.min(250, Math.round(236 + rock - (ny - 0.42) * 30)));
          snow[off] = v;
          snow[off + 1] = Math.min(255, v + 3);
          snow[off + 2] = Math.min(255, v + 8);
        }
      }
    }
    const snowMetrics = analyzeThumbnailRgb(snow, w, h);
    expect(snowMetrics.hasWhiteCutoutPerimeter).toBe(false);
    expect(shouldRejectThumbnail(snowMetrics, { tone: "light", mediaProfile: "photo" })).toEqual({
      reject: false,
    });
  });

  it("rejects studio gray gradient museum backdrops on art profile (cma-152313) while protecting warm cream sumi-e paper paintings", () => {
    const w = 160;
    const h = 90;

    // 1. Cleveland pottery on smooth top-to-bottom neutral studio gray gradient (215 -> 178)
    const pottery = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      const bg = Math.round(215 - ny * 37);
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        const dx = (x - w * 0.5) / 36;
        const dy = (y - h * 0.52) / 30;
        if (dx * dx + dy * dy < 1.0) {
          const glaze = Math.sin(x * 0.45 + y * 0.35) * 28;
          pottery[off] = Math.max(0, Math.min(255, Math.round(138 + glaze)));
          pottery[off + 1] = Math.max(0, Math.min(255, Math.round(84 + glaze * 0.7)));
          pottery[off + 2] = Math.max(0, Math.min(255, Math.round(52 + glaze * 0.5)));
        } else {
          pottery[off] = bg;
          pottery[off + 1] = bg;
          pottery[off + 2] = bg + 1;
        }
      }
    }
    const potteryMetrics = analyzeThumbnailRgb(pottery, w, h);
    expect(potteryMetrics.hasArtStudioBorder).toBe(true);
    expect(shouldRejectThumbnail(potteryMetrics, { mediaProfile: "art" })).toEqual({
      reject: true,
      reason: "studio backdrop border",
    });
    expect(
      shouldRejectThumbnail(potteryMetrics, { mediaProfile: "auto", detectedProfile: "art" }),
    ).toEqual({
      reject: true,
      reason: "studio backdrop border",
    });
    // Non-art profile does NOT trigger studio backdrop border
    expect(shouldRejectThumbnail(potteryMetrics, { mediaProfile: "photo" })).toEqual({
      reject: false,
    });

    // 2. Genuine warm cream/washi sumi-e ink-wash painting (paper RGB 234,225,205, L ~ 0.88)
    const sumiE = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        const grain = ((x * 13 + y * 29) & 3) - 1;
        const dx = (x - w * 0.5) / 42;
        const dy = (y - h * 0.55) / 28;
        if (dx * dx + dy * dy < 0.85 && Math.sin(x * 0.35 + y * 0.25) > -0.2) {
          // Ink mountain & pine brushwork
          const ink = Math.round(48 + Math.sin(x * 0.5) * 26);
          sumiE[off] = ink + 6;
          sumiE[off + 1] = ink + 4;
          sumiE[off + 2] = ink;
        } else {
          sumiE[off] = 234 + grain;
          sumiE[off + 1] = 225 + grain;
          sumiE[off + 2] = 205 + grain;
        }
      }
    }
    const sumiMetrics = analyzeThumbnailRgb(sumiE, w, h);
    expect(sumiMetrics.hasWhiteCutoutPerimeter).toBe(false);
    expect(sumiMetrics.hasArtStudioBorder).toBe(false);
    expect(shouldRejectThumbnail(sumiMetrics, { mediaProfile: "art" })).toEqual({ reject: false });
  });

  it("enforces OLED and Light tone thumbnail pre-gates and rejects severe non-OLED letterbox/pillarbox while preserving OLED black margins", () => {
    const w = 160;
    const h = 90;

    // 1. Bright daylight scene -> rejected for OLED, accepted for Light
    const daylight = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        daylight[off] = Math.min(255, Math.round(188 + Math.sin(x * 0.2) * 24));
        daylight[off + 1] = Math.min(255, Math.round(204 + Math.cos(y * 0.2) * 20));
        daylight[off + 2] = Math.min(255, Math.round(176 + Math.sin((x + y) * 0.15) * 25));
      }
    }
    const daylightMetrics = analyzeThumbnailRgb(daylight, w, h);
    expect(shouldRejectThumbnail(daylightMetrics, { tone: "oled" })).toEqual({
      reject: true,
      reason: "too bright for OLED",
    });
    expect(shouldRejectThumbnail(daylightMetrics, { tone: "light" })).toEqual({ reject: false });

    // 2. Pitch-dark night scene -> rejected for Light, accepted for OLED
    const darkNight = makeOledStarfieldRgb(w, h);
    const darkMetrics = analyzeThumbnailRgb(darkNight, w, h);
    expect(shouldRejectThumbnail(darkMetrics, { tone: "light" })).toEqual({
      reject: true,
      reason: "too dark for Light",
    });
    expect(shouldRejectThumbnail(darkMetrics, { tone: "oled" })).toEqual({ reject: false });

    // 3. Severe top+bottom pure-black letterbox (10% each) flanking bright landscape
    const letterboxed = makeRichPanelRgb(w, h, 4);
    for (let y = 0; y < h; y++) {
      if (y < 9 || y >= h - 9) {
        for (let x = 0; x < w; x++) {
          const off = (y * w + x) * 3;
          letterboxed[off] = 0;
          letterboxed[off + 1] = 0;
          letterboxed[off + 2] = 0;
        }
      }
    }
    const lbMetrics = analyzeThumbnailRgb(letterboxed, w, h);
    expect(lbMetrics.hasSevereLetterbox).toBe(true);
    expect(shouldRejectThumbnail(lbMetrics, { tone: "any" })).toEqual({
      reject: true,
      reason: "uniform letterbox/pillarbox",
    });
    expect(shouldRejectThumbnail(lbMetrics, { tone: "dark" })).toEqual({
      reject: true,
      reason: "uniform letterbox/pillarbox",
    });
    // Authentic OLED mood with #000000 top/bottom space & high-contrast dark-to-luminous aurora ribbon -> preserved on OLED!
    const oledMarginScene = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        if (y < 10 || y >= h - 10) {
          oledMarginScene[off] = 0;
          oledMarginScene[off + 1] = 0;
          oledMarginScene[off + 2] = 0;
        } else {
          const wave = 0.5 + 0.5 * Math.sin((x / w) * Math.PI * 3.0 + (y / h) * Math.PI * 2.0);
          if (wave > 0.65) {
            oledMarginScene[off] = Math.round(70 + wave * 120);
            oledMarginScene[off + 1] = Math.round(130 + wave * 110);
            oledMarginScene[off + 2] = Math.round(170 + wave * 80);
          } else {
            oledMarginScene[off] = Math.round(16 + wave * 34);
            oledMarginScene[off + 1] = Math.round(22 + wave * 42);
            oledMarginScene[off + 2] = Math.round(36 + wave * 54);
          }
        }
      }
    }
    const oledMarginMetrics = analyzeThumbnailRgb(oledMarginScene, w, h);
    expect(oledMarginMetrics.hasSevereLetterbox).toBe(true);
    expect(shouldRejectThumbnail(oledMarginMetrics, { tone: "any" })).toEqual({
      reject: true,
      reason: "uniform letterbox/pillarbox",
    });
    expect(shouldRejectThumbnail(oledMarginMetrics, { tone: "oled" })).toEqual({ reject: false });

    // 4. Severe left+right pure-white pillarbox (10% each)
    const pillarboxed = makeRichPanelRgb(w, h, 6);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < 16 || x >= w - 16) {
          const off = (y * w + x) * 3;
          pillarboxed[off] = 255;
          pillarboxed[off + 1] = 255;
          pillarboxed[off + 2] = 255;
        }
      }
    }
    const pbMetrics = analyzeThumbnailRgb(pillarboxed, w, h);
    expect(pbMetrics.hasSevereLetterbox).toBe(true);
    expect(shouldRejectThumbnail(pbMetrics, { tone: "any" })).toEqual({
      reject: true,
      reason: "uniform letterbox/pillarbox",
    });
  });

  it("enriches, caches, filters rejected thumbnails with stats tracking, and fails-open on fetch errors inside enrichAndDeduplicateCandidates", async () => {
    clearThumbHashCache();

    // Build real JPEG buffers via sharp
    const cleanJpg = await makeSyntheticSceneBuffer(320, 180, 1.2);
    const cutoutRgb = Buffer.alloc(320 * 180 * 3, 255);
    for (let y = 36; y < 144; y++) {
      for (let x = 64; x < 256; x++) {
        const off = (y * 320 + x) * 3;
        const v = Math.max(20, Math.min(180, Math.round(58 + Math.sin(x * 0.25) * 35 + Math.cos(y * 0.2) * 30)));
        cutoutRgb[off] = v;
        cutoutRgb[off + 1] = v;
        cutoutRgb[off + 2] = v + 8;
      }
    }
    const cutoutJpg = await sharp(cutoutRgb, { raw: { width: 320, height: 180, channels: 3 } })
      .jpeg({ quality: 92 })
      .toBuffer();

    // Sanity-check computeThumbEnrichmentFromBuffer directly
    const enrichCutout = await computeThumbEnrichmentFromBuffer(cutoutJpg);
    expect(enrichCutout).not.toBeNull();
    expect(enrichCutout!.metrics.hasWhiteCutoutPerimeter).toBe(true);

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("wh-clean")) {
        return new Response(new Uint8Array(cleanJpg), { status: 200 });
      }
      if (url.includes("wh-cutout")) {
        return new Response(new Uint8Array(cutoutJpg), { status: 200 });
      }
      // Simulate upstream timeout / failure -> must fail-open!
      return new Response(null, { status: 504 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stats: DiscoverFilteredStats = {
      aiBlocked: 0,
      lowResOrDensity: 0,
      nonWallpaper: 0,
      totalScanned: 3,
    };

    const input: DiscoveryCandidate[] = [
      makeCand("wh-clean"),
      makeCand("wh-cutout"),
      makeCand("wh-timeout"),
    ];
    const result = await enrichAndDeduplicateCandidates(input, {
      tone: "any",
      mediaProfile: "photo",
      stats,
    });

    expect(result.map((c) => c.uid)).toEqual(["wh-clean", "wh-timeout"]);
    expect(result[0].thumbDhash).toMatch(/^[0-9a-f]{16}$/);
    expect(result[0].thumbCenterDhash).toMatch(/^[0-9a-f]{16}$/);
    expect(stats.nonWallpaper).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Second call with cached wh-clean + wh-cutout makes 0 extra fetches for cached URLs
    const stats2: DiscoverFilteredStats = {
      aiBlocked: 0,
      lowResOrDensity: 0,
      nonWallpaper: 0,
      totalScanned: 2,
    };
    const result2 = await enrichAndDeduplicateCandidates(
      [makeCand("wh-clean"), makeCand("wh-cutout")],
      { tone: "any", mediaProfile: "photo", stats: stats2 },
    );
    expect(result2.map((c) => c.uid)).toEqual(["wh-clean"]);
    expect(stats2.nonWallpaper).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
