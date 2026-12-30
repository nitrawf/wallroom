import { describe, expect, it } from "vitest";
import { deflateSync, inflateSync } from "node:zlib";
import {
  applyLutTrilinearRgb,
  applyOledBlackFloorSrgb,
  buildOklabLut,
  encodePng16Bit,
  hexToRgb01,
  linearToSrgb,
  oklabToSrgb,
  oklchToSrgbGamutMapped,
  rgb01ToHex,
  srgbToLinear,
  srgbToOklab,
  srgbToOklch,
} from "../src/lib/oklab";
import {
  CURATED_THEMES,
  extractThemeFromScreenshot,
  generateOklchTheme,
  getThemeById,
  parseHexPaletteInput,
} from "../src/lib/palettes";
import { GRADE_PRESETS, LAYOUT_PRESETS, getLayoutById } from "../src/lib/layouts";
import {
  classifyResolutionTier,
  formatNativeVerifiedLabel,
  getMinResolutionTierLabels,
} from "../src/lib/resolution";
import {
  ASPECT_RATIO_BOUNDS,
  computeSmartCropRect,
  normalizeDisplayThumbUrl,
} from "../src/lib/smartCrop";
import {
  analyzeCuratorCrops,
  analyzeImageData,
  classifyMediaProfile,
  computeDhash,
  computeSalientCropRectsFromSmall,
  detectArtStudioBorder,
  detectInteriorDividerBar,
  detectSevereLetterbox,
  detectThinFrameBorderFromStrips,
  detectWhiteCutoutPerimeter,
  getDefaultThresholdsForProfile,
  hammingDistance,
  kmeansOklab,
  oklabPreScoreSwatches,
  recomputeWidgetQuietScore,
} from "../src/lib/analyzer";
import { SAMPLE_ARTWORKS } from "../src/lib/sampleArtwork";
import { inspectImageForensics, inspectImageForensicsAsync } from "../src/lib/forensics";
import { auditBlobInWorker, auditCuratorWallpaperInWorker } from "../src/lib/workerClient";

// ---------------------------------------------------------------------------
// Helpers for Synthetic Image Buffers & PNG Verification
// ---------------------------------------------------------------------------

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeRichGradientImage(
  width: number,
  height: number,
  paletteHex: string[],
  opts?: { busyTopLeft?: boolean; fineTextureAmp?: number },
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const colors = paletteHex.map((h) => hexToRgb01(h));
  const n = colors.length;
  const fineAmp = opts?.fineTextureAmp ?? 14;

  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const t = (nx * 0.65 + ny * 0.35) * (n - 1);
      const i0 = Math.min(n - 1, Math.floor(t));
      const i1 = Math.min(n - 1, i0 + 1);
      const f = t - i0;

      // Crisp deterministic multi-frequency spatial detail across all tiles
      const wave =
        Math.sin(x * 0.23 + y * 0.17) * Math.cos(x * 0.11 - y * 0.29) * 0.5 +
        (((x * 37 + y * 91) ^ (x * 13)) & 7) / 14.0 -
        0.25;
      const detail = wave * fineAmp;

      let r = (colors[i0][0] * (1 - f) + colors[i1][0] * f) * 255 + detail;
      let g = (colors[i0][1] * (1 - f) + colors[i1][1] * f) * 255 + detail;
      let b = (colors[i0][2] * (1 - f) + colors[i1][2] * f) * 255 + detail;

      if (opts?.busyTopLeft && nx < 0.32 && ny < 0.32) {
        const checker = ((x >> 1) + (y >> 1)) & 1 ? 235 : 18;
        r = checker;
        g = checker;
        b = checker;
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function boxBlurRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const tmp = new Uint8ClampedArray(src.length);
  const dst = new Uint8ClampedArray(src.length);
  const win = radius * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        const sx = Math.max(0, Math.min(width - 1, x + dx));
        const off = (y * width + sx) * 4;
        r += src[off];
        g += src[off + 1];
        b += src[off + 2];
      }
      const o = (y * width + x) * 4;
      tmp[o] = Math.round(r / win);
      tmp[o + 1] = Math.round(g / win);
      tmp[o + 2] = Math.round(b / win);
      tmp[o + 3] = 255;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const sy = Math.max(0, Math.min(height - 1, y + dy));
        const off = (sy * width + x) * 4;
        r += tmp[off];
        g += tmp[off + 1];
        b += tmp[off + 2];
      }
      const o = (y * width + x) * 4;
      dst[o] = Math.round(r / win);
      dst[o + 1] = Math.round(g / win);
      dst[o + 2] = Math.round(b / win);
      dst[o + 3] = 255;
    }
  }
  return dst;
}

// ---------------------------------------------------------------------------
// 1. OKLab & OKLCH Color Science
// ---------------------------------------------------------------------------

describe("OKLab & OKLCH color science", () => {
  it("roundtrips sRGB -> OKLab -> sRGB within < 1e-4 across gamut", () => {
    const testColors: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 1, 1],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0.5, 0.5, 0.5],
      [0.118, 0.118, 0.18], // Catppuccin base
      [0.796, 0.651, 0.969], // Catppuccin mauve
      [0.918, 0.357, 0.047], // Braun orange
      [0.02, 0.03, 0.04], // Near-black shadow
      [0.95, 0.92, 0.86], // Washi paper
    ];

    for (const [r, g, b] of testColors) {
      const [L, a, bVal] = srgbToOklab(r, g, b);
      const [r2, g2, b2] = oklabToSrgb(L, a, bVal);
      expect(Math.abs(r2 - r)).toBeLessThan(1e-4);
      expect(Math.abs(g2 - g)).toBeLessThan(1e-4);
      expect(Math.abs(b2 - b)).toBeLessThan(1e-4);
    }
  });

  it("handles hex conversions & sRGB transfer curves cleanly", () => {
    expect(rgb01ToHex(...hexToRgb01("#CBA6F7"))).toBe("#cba6f7");
    expect(rgb01ToHex(...hexToRgb01("#f0a"))).toBe("#ff00aa");
    expect(linearToSrgb(srgbToLinear(0.02))).toBeCloseTo(0.02, 6);
    expect(linearToSrgb(srgbToLinear(0.73))).toBeCloseTo(0.73, 6);
  });

  it("maps out-of-gamut OKLCH via exact chroma bisection preserving L and H", () => {
    const targetL = 0.68;
    const targetH = 148.0;
    const [r, g, b] = oklchToSrgbGamutMapped(targetL, 0.45, targetH);

    // Strictly inside sRGB [0, 1]^3
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThanOrEqual(1);
    expect(g).toBeGreaterThanOrEqual(0);
    expect(g).toBeLessThanOrEqual(1);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThanOrEqual(1);

    // Recovered OKLCH preserves L and H accurately
    const [L2, C2, H2] = srgbToOklch(r, g, b);
    expect(Math.abs(L2 - targetL)).toBeLessThan(1e-3);
    expect(Math.abs(H2 - targetH)).toBeLessThan(0.2);
    expect(C2).toBeGreaterThan(0.05);
    expect(C2).toBeLessThan(0.45);
  });
});

// ---------------------------------------------------------------------------
// 2. Displacement RBF 3D-LUT & OLED Floor
// ---------------------------------------------------------------------------

describe("buildOklabLut & applyLutTrilinearRgb", () => {
  it("uses WebGL2 TEXTURE_3D layout (b outermost, g middle, r innermost) & caches LRU", () => {
    const pal = ["#1e1e2e", "#cba6f7", "#89b4fa", "#94e2d5"];
    const opts = {
      gridSize: 17,
      strength: 0.65,
      preserveLuminance: 0.8,
      protectHighlights: 0.65,
      oledBlack: false,
    };
    const lut1 = buildOklabLut(pal, opts);
    const lut2 = buildOklabLut(pal, { ...opts });

    expect(lut1.length).toBe(17 * 17 * 17 * 3);
    expect(lut2).toBe(lut1); // LRU hit returns identical typed array

    // Verify exact layout at a non-symmetric RGB corner (R=255, G=0, B=128)
    const ri = 16;
    const gi = 0;
    const bi = 8; // 8/16 = 0.5 -> ~127.5
    const idx = ((bi * 17 + gi) * 17 + ri) * 3;
    const rgba = new Uint8ClampedArray([255, 0, 128, 255]);
    const applied = applyLutTrilinearRgb(rgba, 1, 1, lut1, 17);

    expect(Math.abs(applied[0] - lut1[idx])).toBeLessThan(0.01);
    expect(Math.abs(applied[1] - lut1[idx + 1])).toBeLessThan(0.01);
    expect(Math.abs(applied[2] - lut1[idx + 2])).toBeLessThan(0.01);
  });

  it("enforces fixed-point lock on palette anchors and highlight protection on #ffffff", () => {
    const pal = ["#11111b", "#1e1e2e", "#cba6f7", "#89b4fa", "#94e2d5"];
    const lut = buildOklabLut(pal, {
      gridSize: 33,
      strength: 0.9,
      preserveLuminance: 0.72,
      protectHighlights: 0.85,
      oledBlack: false,
    });

    // On-palette color #89b4fa should stay very faithful to itself
    const [pr, pg, pb] = hexToRgb01("#89b4fa");
    const onPalPx = new Uint8ClampedArray([
      Math.round(pr * 255),
      Math.round(pg * 255),
      Math.round(pb * 255),
      255,
    ]);
    const gradedOnPal = applyLutTrilinearRgb(onPalPx, 1, 1, lut, 33);
    expect(Math.abs(gradedOnPal[0] - pr)).toBeLessThan(0.03);
    expect(Math.abs(gradedOnPal[1] - pg)).toBeLessThan(0.03);
    expect(Math.abs(gradedOnPal[2] - pb)).toBeLessThan(0.03);

    // Pure white #ffffff must remain bright with highlight protection
    const whitePx = new Uint8ClampedArray([255, 255, 255, 255]);
    const gradedWhite = applyLutTrilinearRgb(whitePx, 1, 1, lut, 33);
    const [wL] = srgbToOklab(gradedWhite[0], gradedWhite[1], gradedWhite[2]);
    expect(wL).toBeGreaterThan(0.95);
    expect(Math.min(gradedWhite[0], gradedWhite[1], gradedWhite[2])).toBeGreaterThan(0.94);
  });

  it("enforces post-blend OLED #000000 floor even at strength = 0.25", () => {
    const oledTheme = getThemeById("oled-continuum");
    const lut = buildOklabLut(oledTheme.palette, {
      gridSize: 33,
      strength: 0.25,
      preserveLuminance: 0.85,
      protectHighlights: 0.65,
      oledBlack: true,
    });

    const nearBlack = new Uint8ClampedArray([
      0, 0, 0, 255, // pure black
      3, 3, 4, 255, // near-black banding zone <= 4.5 LSB
      4, 4, 4, 255,
    ]);
    const out = applyLutTrilinearRgb(nearBlack, 3, 1, lut, 33, { oledBlack: true });
    for (let i = 0; i < 9; i++) {
      expect(out[i]).toBe(0);
    }

    // Smoothstep helper sanity check
    const [rLo, gLo, bLo] = applyOledBlackFloorSrgb(3 / 255, 3 / 255, 3 / 255, 4.5, 12.0);
    expect(rLo + gLo + bLo).toBe(0);
    const [rHi] = applyOledBlackFloorSrgb(40 / 255, 40 / 255, 40 / 255, 4.5, 12.0);
    expect(rHi).toBeCloseTo(40 / 255, 6);
  });
});

// ---------------------------------------------------------------------------
// 3. Lossless 16-bit PNG Encoder
// ---------------------------------------------------------------------------

describe("encodePng16Bit", () => {
  it("produces spec-compliant 16-bit RGB PNG with valid CRC32 & exact Sub-filtered zlib IDAT", async () => {
    const w = 5;
    const h = 3;
    const rgb = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      rgb[i * 3] = i / (w * h - 1);
      rgb[i * 3 + 1] = 1.0 - i / (w * h - 1);
      rgb[i * 3 + 2] = ((i * 7) % 13) / 12.0;
    }

    const png = await encodePng16Bit(rgb, w, h);

    // 1. Verify PNG signature
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    expect(Array.from(png.subarray(0, 8))).toEqual(sig);

    // 2. Parse chunks & validate every CRC32
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    let pos = 8;
    const chunks: Array<{ type: string; data: Uint8Array }> = [];
    while (pos < png.length) {
      const len = view.getUint32(pos, false);
      const typeBytes = png.subarray(pos + 4, pos + 8);
      const type = String.fromCharCode(...typeBytes);
      const data = png.subarray(pos + 8, pos + 8 + len);
      const storedCrc = view.getUint32(pos + 8 + len, false);
      const computedCrc = crc32(png.subarray(pos + 4, pos + 8 + len));
      expect(storedCrc).toBe(computedCrc);
      chunks.push({ type, data });
      pos += 12 + len;
    }

    expect(chunks.map((c) => c.type)).toEqual(["IHDR", "sRGB", "IDAT", "IEND"]);

    // 3. Verify IHDR fields
    const ihdr = chunks[0].data;
    const ihdrView = new DataView(ihdr.buffer, ihdr.byteOffset, ihdr.byteLength);
    expect(ihdrView.getUint32(0, false)).toBe(w);
    expect(ihdrView.getUint32(4, false)).toBe(h);
    expect(ihdr[8]).toBe(16); // bitDepth
    expect(ihdr[9]).toBe(2); // colorType RGB
    expect(ihdr[10]).toBe(0);
    expect(ihdr[11]).toBe(0);
    expect(ihdr[12]).toBe(0);

    // 4. Verify sRGB chunk
    expect(Array.from(chunks[1].data)).toEqual([0]);

    // 5. Decompress IDAT via node:zlib.inflateSync and invert Sub filter (bpp=6)
    const inflated = inflateSync(chunks[2].data);
    const rowBytes = w * 6 + 1;
    expect(inflated.length).toBe(h * rowBytes);

    for (let y = 0; y < h; y++) {
      const rowOff = y * rowBytes;
      expect(inflated[rowOff]).toBe(1); // Sub filter

      const rawRow = new Uint8Array(w * 6);
      for (let i = 0; i < w * 6; i++) {
        const left = i >= 6 ? rawRow[i - 6] : 0;
        rawRow[i] = (inflated[rowOff + 1 + i] + left) & 0xff;
      }

      const rawView = new DataView(rawRow.buffer);
      for (let x = 0; x < w; x++) {
        const pIdx = (y * w + x) * 3;
        expect(rawView.getUint16(x * 6, false)).toBe(Math.round(rgb[pIdx] * 65535));
        expect(rawView.getUint16(x * 6 + 2, false)).toBe(Math.round(rgb[pIdx + 1] * 65535));
        expect(rawView.getUint16(x * 6 + 4, false)).toBe(Math.round(rgb[pIdx + 2] * 65535));
      }
    }

    // 6. Verify IEND empty
    expect(chunks[3].data.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 4. Perceptual dHash & Hamming Distance
// ---------------------------------------------------------------------------

describe("computeDhash & hammingDistance", () => {
  it("computes identical=0, brightness-shifted<=4, and inverted>=50", () => {
    const w = 144;
    const h = 80;
    const base = new Uint8ClampedArray(w * h * 4);
    const shifted = new Uint8ClampedArray(w * h * 4);
    const inverted = new Uint8ClampedArray(w * h * 4);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = Math.round(
          128 +
            62 * Math.sin((x / w) * Math.PI * 3.1 + y * 0.04) *
              Math.cos((y / h) * Math.PI * 2.2 - x * 0.03),
        );
        const idx = (y * w + x) * 4;
        base[idx] = val;
        base[idx + 1] = Math.min(255, val + 12);
        base[idx + 2] = Math.max(0, val - 10);
        base[idx + 3] = 255;

        shifted[idx] = Math.min(255, base[idx] + 8);
        shifted[idx + 1] = Math.min(255, base[idx + 1] + 8);
        shifted[idx + 2] = Math.min(255, base[idx + 2] + 8);
        shifted[idx + 3] = 255;

        inverted[idx] = 255 - base[idx];
        inverted[idx + 1] = 255 - base[idx + 1];
        inverted[idx + 2] = 255 - base[idx + 2];
        inverted[idx + 3] = 255;
      }
    }

    const hBase = computeDhash(base, w, h);
    const hShift = computeDhash(shifted, w, h);
    const hInv = computeDhash(inverted, w, h);

    expect(hBase).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance(hBase, hBase)).toBe(0);
    expect(hammingDistance(hBase, hShift)).toBeLessThanOrEqual(4);
    expect(hammingDistance(hBase, hInv)).toBeGreaterThanOrEqual(50);
    expect(hammingDistance(hBase, "")).toBe(64);
  });
});

// ---------------------------------------------------------------------------
// 5. Perceptual Wallpaper Analyzer & Widget Quietness
// ---------------------------------------------------------------------------

describe("analyzeImageData & recomputeWidgetQuietScore", () => {
  const mocha = getThemeById("catppuccin-mocha");
  const oled = getThemeById("oled-continuum");
  const hyprTop = getLayoutById("hyprland-top");

  it("rejects flat solid-color logo slabs", () => {
    const w = 320;
    const h = 180;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 30;
      rgba[i * 4 + 1] = 30;
      rgba[i * 4 + 2] = 46;
      rgba[i * 4 + 3] = 255;
    }
    // Tiny centered logo dot
    for (let y = 84; y < 96; y++) {
      for (let x = 154; x < 166; x++) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 203;
        rgba[idx + 1] = 166;
        rgba[idx + 2] = 247;
      }
    }

    const rep = analyzeImageData(
      { rgba, width: w, height: h, fileSize: 12_000, mimeType: "image/png" },
      mocha,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );

    expect(rep.rejected).toBe(true);
    expect(rep.rejectReason.toLowerCase()).toContain("flat");
  });

  it("detects OLED near-black banding RGB(4,4,4) vs pure black RGB(0,0,0)", () => {
    const w = 160;
    const h = 90;
    const banding = new Uint8ClampedArray(w * h * 4);
    const pureBlack = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      banding[i * 4] = 4;
      banding[i * 4 + 1] = 4;
      banding[i * 4 + 2] = 4;
      banding[i * 4 + 3] = 255;

      pureBlack[i * 4] = 0;
      pureBlack[i * 4 + 1] = 0;
      pureBlack[i * 4 + 2] = 0;
      pureBlack[i * 4 + 3] = 255;
    }

    const repBanding = analyzeImageData(
      { rgba: banding, width: w, height: h, fileSize: 50_000 },
      oled,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );
    expect(repBanding.oledBandingPct).toBeCloseTo(100, 0);
    expect(repBanding.pureBlackPct).toBe(0);
    expect(repBanding.hygieneNotes.some((n) => n.includes("OLED banding risk"))).toBe(true);

    const repPure = analyzeImageData(
      { rgba: pureBlack, width: w, height: h, fileSize: 50_000 },
      oled,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );
    expect(repPure.pureBlackPct).toBeCloseTo(100, 0);
    expect(repPure.oledBandingPct).toBe(0);
  });

  it("detects bright white glare RGB(252,252,252)", () => {
    const w = 160;
    const h = 90;
    const glare = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      glare[i * 4] = 252;
      glare[i * 4 + 1] = 252;
      glare[i * 4 + 2] = 252;
      glare[i * 4 + 3] = 255;
    }
    const rep = analyzeImageData(
      { rgba: glare, width: w, height: h, fileSize: 50_000 },
      getThemeById("kyoto-washi"),
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );
    expect(rep.lightGlarePct).toBeCloseTo(100, 0);
    expect(rep.hygieneNotes.some((n) => n.includes("Bright glare"))).toBe(true);
  });

  it("distinguishes native sharp detail from blurry fake-4K upscales", () => {
    const w = 320;
    const h = 180;
    const sharp = makeRichGradientImage(w, h, mocha.palette, { fineTextureAmp: 24 });
    const blurry = boxBlurRgba(boxBlurRgba(sharp, w, h, 3), w, h, 3);

    const repSharp = analyzeImageData(
      { rgba: sharp, width: w, height: h, fileSize: 400_000, mimeType: "image/png" },
      mocha,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );
    const repBlurry = analyzeImageData(
      { rgba: blurry, width: w, height: h, fileSize: 400_000, mimeType: "image/png" },
      mocha,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: false },
    );

    expect(repSharp.rejected).toBe(false);
    expect(repSharp.sharpness).toBeGreaterThan(repBlurry.sharpness + 0.35);
  });

  it("scores quiet widget safe-zones high and busy cluttered widget zones low", () => {
    const w = 320;
    const h = 180;
    const calm = makeRichGradientImage(w, h, mocha.palette, {
      busyTopLeft: false,
      fineTextureAmp: 4,
    });
    const busy = makeRichGradientImage(w, h, mocha.palette, {
      busyTopLeft: true,
      fineTextureAmp: 4,
    });

    const quietRes = recomputeWidgetQuietScore(calm, w, h, hyprTop);
    const busyRes = recomputeWidgetQuietScore(busy, w, h, hyprTop);

    expect(quietRes.widgetQuietScore).toBeGreaterThan(80);
    expect(busyRes.widgetQuietScore).toBeLessThan(quietRes.widgetQuietScore - 20);
  });

  it("scores matching palette higher than clashing hue & supports Sub-4K gate", () => {
    const w = 320;
    const h = 180;
    const matching = makeRichGradientImage(w, h, mocha.palette, { fineTextureAmp: 16 });
    const clashing = makeRichGradientImage(
      w,
      h,
      ["#2a1800", "#8a4200", "#ff6600", "#ffee00", "#00ff22"],
      { fineTextureAmp: 16 },
    );

    const repMatch = analyzeImageData(
      { rgba: matching, width: w, height: h, fileSize: 350_000, mimeType: "image/png" },
      mocha,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: true },
    );
    const repClash = analyzeImageData(
      { rgba: clashing, width: w, height: h, fileSize: 350_000, mimeType: "image/png" },
      mocha,
      hyprTop,
      { allowSub4k: true, computeGradedProjection: true },
    );

    expect(repMatch.rejected).toBe(false);
    expect(repMatch.badges).toContain("Sub-4K");
    expect(repMatch.dominantHex.length).toBeGreaterThanOrEqual(3);
    expect(repMatch.conformityScore).toBeGreaterThan(repClash.conformityScore + 15);
    expect(repClash.gradedConformity).toBeGreaterThanOrEqual(repClash.conformityScore);

    // Strict allowSub4k=false rejects 320x180
    const repStrict = analyzeImageData(
      { rgba: matching, width: w, height: h, fileSize: 350_000 },
      mocha,
      hyprTop,
      { allowSub4k: false },
    );
    expect(repStrict.rejected).toBe(true);
    expect(repStrict.rejectReason).toContain("Below 4K");
  });

  it("pre-scores swatches & runs deterministic OKLab k-means", () => {
    const goodScore = oklabPreScoreSwatches(mocha.palette.slice(0, 5), mocha.palette, mocha.lumaRange);
    const badScore = oklabPreScoreSwatches(
      ["#ff0000", "#ffff00", "#00ff00", "#ffffff", "#ff8800"],
      mocha.palette,
      mocha.lumaRange,
    );
    expect(goodScore).toBeGreaterThan(80);
    expect(goodScore).toBeGreaterThan(badScore + 25);

    const samples = new Float32Array([
      0.1, 0.0, 0.0, 0.12, 0.01, -0.01, 0.85, -0.05, 0.1, 0.88, -0.04, 0.09,
    ]);
    const res = kmeansOklab(samples, 2, 8);
    expect(res.centers.length).toBe(6);
    expect(res.weights[0] + res.weights[1]).toBeCloseTo(1.0, 5);
  });
});

// ---------------------------------------------------------------------------
// 6. Palettes, Layouts, Parser, Screenshot Extractor & Sample Metadata
// ---------------------------------------------------------------------------

describe("palettes, layouts, parser & screenshot extractor", () => {
  it("provides all 12 curated themes, 7 layout presets, 4 grade presets, and 3 sample artworks", () => {
    expect(CURATED_THEMES.length).toBe(12);
    const ids = CURATED_THEMES.map((t) => t.id);
    expect(ids).toEqual([
      "catppuccin-mocha",
      "catppuccin-latte",
      "gruvbox-dark",
      "tokyo-night",
      "nord",
      "rose-pine",
      "kanagawa",
      "oled-continuum",
      "leica-noir",
      "braun-atelier",
      "kyoto-washi",
      "acid-pop",
    ]);
    expect(getThemeById("leica-noir").palette).toContain("#c92a2a");
    expect(getThemeById("oled-continuum").oledBlack).toBe(true);

    expect(LAYOUT_PRESETS.map((l) => l.id)).toEqual([
      "hyprland-top",
      "hyprland-left",
      "macos",
      "windows-11",
      "ultrawide",
      "phone-lockscreen",
      "minimal",
    ]);
    expect(Object.keys(GRADE_PRESETS)).toEqual(["off", "whisper", "balanced", "full"]);
    expect(SAMPLE_ARTWORKS.map((s) => s.id)).toEqual(["oled-prism", "alpine-dusk", "washi-pines"]);
  });

  it("parses deduplicated ordered hex colors from CSS, Base16 YAML, Kitty & Alacritty", () => {
    const snippet = `
      /* CSS vars */
      --bg: #1E1E2E;
      --accent: #cba6f7;
      --short: #f0a;
      --dup: #1e1e2e;
      # Base16 YAML (should ignore English word 'coffee' and 'facade')
      scheme: "coffee facade"
      base00: "1d2021"
      base07: "ffffff"
      # Alacritty TOML / YAML
      primary = '0x89b4fa'
      # Kitty
      color2 #94e2d5
    `;
    expect(parseHexPaletteInput(snippet)).toEqual([
      "#1e1e2e",
      "#cba6f7",
      "#ff00aa",
      "#1d2021",
      "#ffffff",
      "#89b4fa",
      "#94e2d5",
    ]);
  });

  it("generates coherent custom OKLCH themes across surfaces & harmony rules", () => {
    const darkOled = generateOklchTheme({
      seedHex: "#00d4ff",
      harmony: "warm-cool",
      surface: "oled-void",
      name: "Midnight Glass",
    });
    expect(darkOled.polarity).toBe("dark");
    expect(darkOled.oledBlack).toBe(true);
    expect(darkOled.palette[0]).toBe("#000000");
    expect(darkOled.palette.length).toBeGreaterThanOrEqual(5);

    const lightMono = generateOklchTheme({
      seedHex: "#c92a2a",
      harmony: "monochrome-dot",
      surface: "warm-paper",
    });
    expect(lightMono.polarity).toBe("light");
    expect(lightMono.oledBlack).toBe(false);
    expect(lightMono.palette.length).toBeGreaterThanOrEqual(5);
  });

  it("extracts OLED dark & bright light themes cleanly from screenshot RGBA buffers", () => {
    const w = 120;
    const h = 80;

    // 1. Dark OLED screenshot: 60% pure #000000 + cyan & violet UI windows
    const oledShot = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x > 72 && y > 16 && y < 44) {
          oledShot[idx] = 0;
          oledShot[idx + 1] = 212;
          oledShot[idx + 2] = 255;
        } else if (x > 72 && y >= 44 && y < 68) {
          oledShot[idx] = 140;
          oledShot[idx + 1] = 92;
          oledShot[idx + 2] = 214;
        } else if (x > 10 && x < 55 && y > 55) {
          oledShot[idx] = 28;
          oledShot[idx + 1] = 30;
          oledShot[idx + 2] = 38;
        } else {
          oledShot[idx] = 0;
          oledShot[idx + 1] = 0;
          oledShot[idx + 2] = 0;
        }
        oledShot[idx + 3] = 255;
      }
    }

    const extractedOled = extractThemeFromScreenshot(oledShot, w, h);
    expect(extractedOled.polarity).toBe("dark");
    expect(extractedOled.oledBlack).toBe(true);
    expect(extractedOled.palette[0]).toBe("#000000");
    expect(extractedOled.palette.length).toBeGreaterThanOrEqual(6);
    expect(extractedOled.palette.length).toBeLessThanOrEqual(7);

    // 2. Daylight light-mode screenshot: warm paper + indigo + vermilion accents
    const lightShot = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x > 75 && y > 15 && y < 40) {
          lightShot[idx] = 59;
          lightShot[idx + 1] = 87;
          lightShot[idx + 2] = 138;
        } else if (x > 75 && y >= 40 && y < 60) {
          lightShot[idx] = 184;
          lightShot[idx + 1] = 58;
          lightShot[idx + 2] = 41;
        } else {
          lightShot[idx] = 242;
          lightShot[idx + 1] = 239;
          lightShot[idx + 2] = 234;
        }
        lightShot[idx + 3] = 255;
      }
    }

    const extractedLight = extractThemeFromScreenshot(lightShot, w, h);
    expect(extractedLight.polarity).toBe("light");
    expect(extractedLight.oledBlack).toBe(false);
    expect(extractedLight.palette.length).toBeGreaterThanOrEqual(6);
    expect(extractedLight.palette.length).toBeLessThanOrEqual(7);
  });
});

// ---------------------------------------------------------------------------
// 7. Image Forensics (PNG / JPEG / WebP EXIF, XMP, C2PA, AI & Upscaler Headers)
// ---------------------------------------------------------------------------

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function utf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(asciiBytes(type), 4);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function buildSyntheticPng(chunks: Array<{ type: string; data: Uint8Array }>): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, 16, false);
  ihdrView.setUint32(4, 16, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return concatBytes([
    sig,
    buildPngChunk("IHDR", ihdr),
    ...chunks.map((c) => buildPngChunk(c.type, c.data)),
    buildPngChunk("IEND", new Uint8Array(0)),
  ]);
}

function buildPngTextPayload(keyword: string, text: string): Uint8Array {
  return concatBytes([asciiBytes(keyword), new Uint8Array([0]), utf8Bytes(text)]);
}

function buildPngItxtPayload(keyword: string, text: string): Uint8Array {
  // keyword\0 compFlag(0) compMethod(0) lang\0 transKey\0 text
  return concatBytes([
    asciiBytes(keyword),
    new Uint8Array([0, 0, 0, 0, 0]),
    utf8Bytes(text),
  ]);
}

function buildPngZtxtPayload(keyword: string): Uint8Array {
  // keyword\0 compMethod(0) dummy-zlib-bytes
  return concatBytes([asciiBytes(keyword), new Uint8Array([0, 0, 0x78, 0x9c, 0x03, 0x00])]);
}

function buildTiffExif(opts: {
  littleEndian?: boolean;
  make?: string;
  model?: string;
  software?: string;
  dateTime?: string;
  imageDescription?: string;
  dateTimeOriginal?: string;
}): Uint8Array {
  const le = opts.littleEndian ?? true;
  const ifd0Tags: Array<{ tag: number; str?: string; exifPtr?: boolean }> = [];
  if (opts.imageDescription !== undefined) {
    ifd0Tags.push({ tag: 0x010e, str: opts.imageDescription });
  }
  if (opts.make !== undefined) {
    ifd0Tags.push({ tag: 0x010f, str: opts.make });
  }
  if (opts.model !== undefined) {
    ifd0Tags.push({ tag: 0x0110, str: opts.model });
  }
  if (opts.software !== undefined) {
    ifd0Tags.push({ tag: 0x0131, str: opts.software });
  }
  if (opts.dateTime !== undefined) {
    ifd0Tags.push({ tag: 0x0132, str: opts.dateTime });
  }
  const hasExifSub = opts.dateTimeOriginal !== undefined;
  if (hasExifSub) {
    ifd0Tags.push({ tag: 0x8769, exifPtr: true });
  }

  const headerSize = 8;
  const ifd0Size = 2 + ifd0Tags.length * 12 + 4;
  let cursor = headerSize + ifd0Size;

  const extraChunks: Uint8Array[] = [];
  const pushData = (raw: Uint8Array): number => {
    const offset = cursor;
    extraChunks.push(raw);
    cursor += raw.length;
    return offset;
  };

  // Pre-build IFD0 bytes
  const ifd0 = new Uint8Array(ifd0Size);
  const ifd0View = new DataView(ifd0.buffer);
  ifd0View.setUint16(0, ifd0Tags.length, le);

  let exifPtrFieldPos = -1;
  ifd0Tags.forEach((entry, idx) => {
    const pos = 2 + idx * 12;
    ifd0View.setUint16(pos, entry.tag, le);
    if (entry.exifPtr) {
      ifd0View.setUint16(pos + 2, 4, le); // LONG
      ifd0View.setUint32(pos + 4, 1, le);
      exifPtrFieldPos = pos + 8;
    } else {
      const strBytes = concatBytes([utf8Bytes(entry.str ?? ""), new Uint8Array([0])]);
      ifd0View.setUint16(pos + 2, 2, le); // ASCII
      ifd0View.setUint32(pos + 4, strBytes.length, le);
      if (strBytes.length <= 4) {
        ifd0.set(strBytes, pos + 8);
      } else {
        const off = pushData(strBytes);
        ifd0View.setUint32(pos + 8, off, le);
      }
    }
  });
  ifd0View.setUint32(2 + ifd0Tags.length * 12, 0, le); // next IFD = 0

  if (hasExifSub && exifPtrFieldPos >= 0) {
    const exifIfdStart = cursor;
    ifd0View.setUint32(exifPtrFieldPos, exifIfdStart, le);

    const subIfdSize = 2 + 1 * 12 + 4;
    const subIfd = new Uint8Array(subIfdSize);
    const subView = new DataView(subIfd.buffer);
    subView.setUint16(0, 1, le);
    const dtBytes = concatBytes([utf8Bytes(opts.dateTimeOriginal ?? ""), new Uint8Array([0])]);
    subView.setUint16(2, 0x9003, le);
    subView.setUint16(4, 2, le); // ASCII
    subView.setUint32(6, dtBytes.length, le);
    const dtOff = exifIfdStart + subIfdSize;
    subView.setUint32(10, dtOff, le);
    subView.setUint32(14, 0, le);

    pushData(subIfd);
    pushData(dtBytes);
  }

  const header = new Uint8Array(8);
  const hView = new DataView(header.buffer);
  header[0] = le ? 0x49 : 0x4d;
  header[1] = le ? 0x49 : 0x4d;
  hView.setUint16(2, 42, le);
  hView.setUint32(4, 8, le);

  return concatBytes([header, ifd0, ...extraChunks]);
}

function buildSyntheticJpeg(
  segments: Array<{ marker: number; payload: Uint8Array }>,
): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  for (const seg of segments) {
    const len = seg.payload.length + 2;
    parts.push(new Uint8Array([0xff, seg.marker, (len >> 8) & 0xff, len & 0xff]));
    parts.push(seg.payload);
  }
  // SOS + 1 byte scan + EOI
  parts.push(new Uint8Array([0xff, 0xda, 0x00, 0x02, 0x00, 0xff, 0xd9]));
  return concatBytes(parts);
}

function buildSyntheticWebp(
  chunks: Array<{ fourCC: string; data: Uint8Array }>,
): Uint8Array {
  const bodyParts: Uint8Array[] = [];
  for (const c of chunks) {
    const hdr = new Uint8Array(8);
    hdr.set(asciiBytes(c.fourCC), 0);
    new DataView(hdr.buffer).setUint32(4, c.data.length, true);
    bodyParts.push(hdr, c.data);
    if ((c.data.length & 1) === 1) {
      bodyParts.push(new Uint8Array([0]));
    }
  }
  const body = concatBytes(bodyParts);
  const riff = new Uint8Array(12);
  riff.set(asciiBytes("RIFF"), 0);
  new DataView(riff.buffer).setUint32(4, 4 + body.length, true);
  riff.set(asciiBytes("WEBP"), 8);
  return concatBytes([riff, body]);
}

describe("inspectImageForensics", () => {
  it("detects ComfyUI workflow, Automatic1111 parameters, and zTXt AI chunks in PNG", () => {
    const comfyPng = buildSyntheticPng([
      {
        type: "tEXt",
        data: buildPngTextPayload(
          "workflow",
          JSON.stringify({ nodes: [{ id: 1, type: "KSampler" }], last_node_id: 1 }),
        ),
      },
    ]);
    const comfyRes = inspectImageForensics(comfyPng);
    expect(comfyRes.aiDetected).toBe(true);
    expect(comfyRes.aiReasons.some((r) => r.toLowerCase().includes("comfyui"))).toBe(true);
    expect(comfyRes.upscalerDetected).toBe(false);

    const a1111Png = buildSyntheticPng([
      {
        type: "tEXt",
        data: buildPngTextPayload(
          "parameters",
          "cinematic alpine ridge\nSteps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 42",
        ),
      },
    ]);
    const a1111Res = inspectImageForensics(a1111Png);
    expect(a1111Res.aiDetected).toBe(true);
    expect(a1111Res.aiReasons.length).toBeGreaterThan(0);

    const ztxtPng = buildSyntheticPng([
      {
        type: "zTXt",
        data: buildPngZtxtPayload("Dream"),
      },
    ]);
    expect(inspectImageForensics(ztxtPng).aiDetected).toBe(true);

    const cleanPng = buildSyntheticPng([
      {
        type: "tEXt",
        data: buildPngTextPayload("Software", "Darktable 4.6"),
      },
      {
        type: "eXIf",
        data: buildTiffExif({
          littleEndian: true,
          make: "FUJIFILM",
          model: "X-T5",
          dateTimeOriginal: "2023:09:10 14:20:00",
        }),
      },
    ]);
    const cleanRes = inspectImageForensics(cleanPng);
    expect(cleanRes.aiDetected).toBe(false);
    expect(cleanRes.upscalerDetected).toBe(false);
    expect(cleanRes.camera).toBe("FUJIFILM X-T5");
    expect(cleanRes.isPreAiExif).toBe(false);
  });

  it("extracts deduplicated Canon EXIF camera & Pre-AI year from JPEG APP1", () => {
    const tiff = buildTiffExif({
      littleEndian: true,
      make: "Canon",
      model: "Canon EOS R5",
      software: "Adobe Photoshop Lightroom Classic",
      dateTimeOriginal: "2019:07:14 18:22:05",
    });
    const jpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([asciiBytes("Exif\0\0"), tiff]),
      },
    ]);

    const res = inspectImageForensics(jpeg);
    expect(res.aiDetected).toBe(false);
    expect(res.upscalerDetected).toBe(false);
    expect(res.camera).toBe("Canon EOS R5");
    expect(res.software).toBe("Adobe Photoshop Lightroom Classic");
    expect(res.dateTaken).toBe("2019:07:14 18:22:05");
    expect(res.isPreAiExif).toBe(true);
  });

  it("detects Topaz Gigapixel AI upscaler in big-endian JPEG EXIF Software tag", () => {
    const tiff = buildTiffExif({
      littleEndian: false,
      make: "Sony",
      model: "ILCE-7RM5",
      software: "Topaz Gigapixel AI 7.1",
      dateTimeOriginal: "2024:03:20 09:15:00",
    });
    const jpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([asciiBytes("Exif\0\0"), tiff]),
      },
    ]);

    const res = inspectImageForensics(jpeg);
    expect(res.upscalerDetected).toBe(true);
    expect(res.upscalerReasons.some((r) => r.toLowerCase().includes("topaz gigapixel"))).toBe(true);
    expect(res.aiDetected).toBe(false);
    expect(res.camera).toBe("Sony ILCE-7RM5");
    expect(res.isPreAiExif).toBe(false);
  });

  it("detects C2PA TrainedAlgorithmicMedia in JPEG XMP (APP1) and APP11 while allowing real camera C2PA", () => {
    const xmpPayload = concatBytes([
      asciiBytes("http://ns.adobe.com/xap/1.0/\0"),
      utf8Bytes(
        '<x:xmpmeta><rdf:Description iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></x:xmpmeta>',
      ),
    ]);
    const jpegXmp = buildSyntheticJpeg([{ marker: 0xe1, payload: xmpPayload }]);
    const xmpRes = inspectImageForensics(jpegXmp);
    expect(xmpRes.aiDetected).toBe(true);
    expect(xmpRes.aiReasons.some((r) => r.includes("TrainedAlgorithmicMedia"))).toBe(true);

    const app11Ai = buildSyntheticJpeg([
      {
        marker: 0xeb,
        payload: utf8Bytes(
          "jumb\0c2pa.assertions\0digitalSourceType\0http://cv.iptc.org/newscodes/digitalsourcetype/TrainedAlgorithmicMedia",
        ),
      },
    ]);
    expect(inspectImageForensics(app11Ai).aiDetected).toBe(true);

    const app11Camera = buildSyntheticJpeg([
      {
        marker: 0xeb,
        payload: utf8Bytes(
          "jumb\0c2pa.assertions\0digitalSourceType\0http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture",
        ),
      },
    ]);
    expect(inspectImageForensics(app11Camera).aiDetected).toBe(false);
  });

  it("parses WebP EXIF/XMP chunks and safely handles truncated or corrupt buffers", () => {
    const webp = buildSyntheticWebp([
      {
        fourCC: "EXIF",
        data: buildTiffExif({
          littleEndian: true,
          make: "NIKON CORPORATION",
          model: "NIKON D7000",
          dateTimeOriginal: "2018:06:01 07:30:00",
        }),
      },
      {
        fourCC: "XMP ",
        data: utf8Bytes("<x:xmpmeta><dc:title>Alpine Ridge</dc:title></x:xmpmeta>"),
      },
    ]);
    const webpRes = inspectImageForensics(webp);
    expect(webpRes.camera).toBe("NIKON D7000");
    expect(webpRes.isPreAiExif).toBe(true);
    expect(webpRes.aiDetected).toBe(false);

    // Truncated / malformed inputs must never throw
    expect(() => inspectImageForensics(new Uint8Array(0))).not.toThrow();
    expect(() => inspectImageForensics(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]))).not.toThrow();
    expect(() => inspectImageForensics(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49]))).not.toThrow();
    const corrupt = inspectImageForensics(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0xff, 0xff, 0xff, 0x7f, 0x57, 0x45, 0x42, 0x50]));
    expect(corrupt.aiDetected).toBe(false);
    expect(corrupt.upscalerDetected).toBe(false);

    // Uncompressed iTXt AI detection
    const itxtPng = buildSyntheticPng([
      {
        type: "iTXt",
        data: buildPngItxtPayload("XML:com.adobe.xmp", "<xmp:CreatorTool>Adobe Firefly</xmp:CreatorTool>"),
      },
    ]);
    expect(inspectImageForensics(itxtPng).aiDetected).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 8. Curator-Mode Auditing, Multi-Zone Sharpness, Blockiness & AI Slop Risk
// ---------------------------------------------------------------------------

function makeSyntheticLandscape(
  width: number,
  height: number,
  opts?: { sunlitBright?: boolean; fineDetailAmp?: number },
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const sunlit = opts?.sunlitBright ?? false;
  const fineAmp = opts?.fineDetailAmp ?? 24;

  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      // Natural alpine horizon curve (calm sky top 38%, crisp mountain terrain below)
      const ridge =
        0.38 +
        0.09 * Math.sin(nx * Math.PI * 2.4 + 0.4) +
        0.04 * Math.cos(nx * Math.PI * 5.7);

      let r: number;
      let g: number;
      let b: number;

      if (ny < ridge) {
        // Calm sky with gentle atmospheric gradient + subtle film grain (great negative space)
        const skyT = ny / Math.max(0.01, ridge);
        const grain = ((((x * 19 + y * 37) ^ (x * 7)) & 7) - 3.5) * 0.8;
        if (sunlit) {
          r = 148 + skyT * 84 + grain;
          g = 186 + skyT * 52 + grain;
          b = 228 + skyT * 14 + grain;
        } else {
          r = 32 + skyT * 56 + grain;
          g = 46 + skyT * 52 + grain;
          b = 78 + skyT * 58 + grain;
        }
      } else {
        // Crisp detailed mountain rock / sunlit snow / alpine forest below the horizon
        const groundT = (ny - ridge) / Math.max(0.01, 1.0 - ridge);
        const micro =
          (Math.sin(x * 0.41 + y * 0.27) * Math.cos(x * 0.23 - y * 0.37) +
            ((((x * 37 + y * 91) ^ (x * 13 + y * 5)) & 15) / 7.5 - 1.0)) *
          fineAmp;
        const slopeLight = 0.5 + 0.5 * Math.sin(nx * 14.0 + ny * 6.0);

        if (sunlit) {
          r = 128 + slopeLight * 74 - groundT * 26 + micro;
          g = 136 + slopeLight * 66 - groundT * 20 + micro;
          b = 122 + slopeLight * 58 - groundT * 24 + micro;
        } else {
          r = 38 + slopeLight * 42 + groundT * 18 + micro;
          g = 48 + slopeLight * 46 + groundT * 24 + micro;
          b = 58 + slopeLight * 44 + groundT * 16 + micro;
        }
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function bilinearUpscaleRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let dy = 0; dy < dstH; dy++) {
    const fy = ((dy + 0.5) * srcH) / dstH - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, fy - y0));
    const omWy = 1 - wy;

    for (let dx = 0; dx < dstW; dx++) {
      const fx = ((dx + 0.5) * srcW) / dstW - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, fx - x0));
      const omWx = 1 - wx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const oIdx = (dy * dstW + dx) * 4;

      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] * omWx + src[i10 + c] * wx;
        const bot = src[i01 + c] * omWx + src[i11 + c] * wx;
        out[oIdx + c] = Math.round(top * omWy + bot * wy);
      }
      out[oIdx + 3] = 255;
    }
  }
  return out;
}

function quantize8x8Blocks(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 0.94,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  for (let by = 0; by < height; by += 8) {
    const yEnd = Math.min(height, by + 8);
    for (let bx = 0; bx < width; bx += 8) {
      const xEnd = Math.min(width, bx + 8);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const idx = (y * width + x) * 4;
          rSum += src[idx];
          gSum += src[idx + 1];
          bSum += src[idx + 2];
          cnt++;
        }
      }
      const rMean = rSum / cnt;
      const gMean = gSum / cnt;
      const bMean = bSum / cnt;
      const keep = 1 - strength;
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const idx = (y * width + x) * 4;
          out[idx] = Math.round(rMean * strength + src[idx] * keep);
          out[idx + 1] = Math.round(gMean * strength + src[idx + 1] * keep);
          out[idx + 2] = Math.round(bMean * strength + src[idx + 2] * keep);
          out[idx + 3] = 255;
        }
      }
    }
  }
  return out;
}

function makeNeonAiSlopImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const idx = (y * width + x) * 4;
      let r: number;
      let g: number;
      let b: number;

      if (ny < 0.24) {
        // Clipped over-processed HDR glare band (>20%)
        r = 255;
        g = 254;
        b = 255;
      } else if (nx < 0.34) {
        // Screaming electric cyan / teal
        r = 0;
        g = Math.round(230 + 25 * Math.sin(ny * 6));
        b = 255;
      } else if (nx < 0.67) {
        // Screaming neon magenta
        r = 255;
        g = 0;
        b = Math.round(215 + 35 * Math.cos(ny * 7));
      } else {
        // Screaming fiery neon orange
        r = 255;
        g = Math.round(78 + 24 * Math.sin(ny * 8));
        b = 0;
      }

      // Keep HDR glare clipped white while adding crisp detail to neon regions
      const jitter = ny < 0.24 ? 0 : (((x * 31 + y * 53) & 3) - 1.5) * 6;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r + jitter)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g + jitter)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b + jitter)));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe("Curator-mode perceptual quality & forensics auditing", () => {
  const mocha = getThemeById("catppuccin-mocha");
  const minimal = getLayoutById("minimal");

  it("verifies a crisp native 4K photo with high humanQualityScore and plain-English reasons", () => {
    const w = 3840;
    const h = 2160;
    const crisp4k = makeSyntheticLandscape(w, h, { sunlitBright: false, fineDetailAmp: 24 });
    const canonExifJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            littleEndian: true,
            make: "Canon",
            model: "Canon EOS R5",
            dateTimeOriginal: "2019:08:21 17:10:00",
          }),
        ]),
      },
    ]);

    const rep = analyzeImageData(
      { rgba: crisp4k, width: w, height: h, fileSize: 4_800_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", rawBytes: canonExifJpeg },
    );

    expect(rep.rejectReason).toBe("");
    expect(rep.rejected).toBe(false);
    expect(rep.verdict).toBe("verified");
    expect(rep.humanQualityScore).toBeGreaterThanOrEqual(80);
    expect(rep.totalScore).toBe(rep.humanQualityScore);
    expect(rep.sharpness).toBeGreaterThanOrEqual(0.72);
    expect(rep.blockinessRatio).toBeGreaterThan(0.85);
    expect(rep.blockinessRatio).toBeLessThan(1.15);
    expect(rep.aiSlopScore).toBeLessThan(35);
    expect(rep.negativeSpaceScore).toBeGreaterThanOrEqual(55);
    expect(rep.badges).toContain("4K");
    expect(rep.badges).toContain("Verified Sharp");
    expect(rep.badges).toContain("Camera Photo");
    expect(rep.badges).toContain("Pre-AI");
    expect(rep.verdictReasons?.length).toBeGreaterThanOrEqual(2);
    expect(rep.verdictReasons?.some((r) => r.includes("Canon EOS R5"))).toBe(true);
    expect(rep.verdictReasons?.some((r) => r.includes("Pre-AI (2019)"))).toBe(true);
  });

  it("rejects blurred / 1080p-upscaled 4K images in curator mode", () => {
    const small = makeSyntheticLandscape(960, 540, { sunlitBright: false, fineDetailAmp: 20 });
    const upscaled4k = bilinearUpscaleRgba(small, 960, 540, 3840, 2160);

    const rep = analyzeImageData(
      { rgba: upscaled4k, width: 3840, height: 2160, fileSize: 3_200_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", strict: true },
    );

    expect(rep.rejected).toBe(true);
    expect(rep.verdict).toBe("rejected");
    expect(rep.sharpness).toBeLessThan(0.56);
    expect(rep.rejectReason).toContain("Upscaled");
  });

  it("detects and rejects synthetic 8x8 JPEG blockiness", () => {
    const w = 512;
    const h = 512;
    const clean = makeSyntheticLandscape(w, h, { sunlitBright: true, fineDetailAmp: 22 });
    const blocky = quantize8x8Blocks(clean, w, h, 0.94);

    const repClean = analyzeImageData(
      { rgba: clean, width: w, height: h, fileSize: 400_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any" },
    );
    const repBlocky = analyzeImageData(
      { rgba: blocky, width: w, height: h, fileSize: 400_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any" },
    );

    expect(repClean.blockinessRatio).toBeLessThan(1.12);
    expect(repBlocky.blockinessRatio).toBeGreaterThan(1.25);
    expect(repBlocky.rejected).toBe(true);
    expect(repBlocky.verdict).toBe("rejected");
    expect(repBlocky.rejectReason.toLowerCase()).toContain("blockiness");
  });

  it("accepts a bright sunlit mountain in curator mode with tone='any' and enforces explicit dark/oled tone filters", () => {
    const w = 640;
    const h = 360;
    const sunlit = makeSyntheticLandscape(w, h, { sunlitBright: true, fineDetailAmp: 24 });

    // Even when passed dark Catppuccin Mocha theme, curator mode with tone='any' does NOT penalize brightness!
    const repAny = analyzeImageData(
      { rgba: sunlit, width: w, height: h, fileSize: 550_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", tone: "any" },
    );
    expect(repAny.rejectReason).toBe("");
    expect(repAny.rejected).toBe(false);
    expect(repAny.verdict).toBe("verified");
    expect(repAny.meanLuma).toBeGreaterThan(0.6);
    expect(repAny.humanQualityScore).toBeGreaterThanOrEqual(75);
    expect(repAny.aiSlopScore).toBeLessThan(35);

    const repDark = analyzeImageData(
      { rgba: sunlit, width: w, height: h, fileSize: 550_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", tone: "dark" },
    );
    expect(repDark.rejected).toBe(true);
    expect(repDark.verdict).toBe("rejected");
    expect(repDark.rejectReason.toLowerCase()).toContain("dark");

    const repOled = analyzeImageData(
      { rgba: sunlit, width: w, height: h, fileSize: 550_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", tone: "oled" },
    );
    expect(repOled.rejected).toBe(true);
    expect(repOled.rejectReason.toLowerCase()).toContain("oled");
  });

  it("hard-rejects AI metadata and AI upscaler headers in rawBytes & protects verified EXIF from aiSlopScore false positives", async () => {
    const w = 512;
    const h = 320;
    const crisp = makeSyntheticLandscape(w, h, { sunlitBright: false, fineDetailAmp: 24 });

    const comfyPng = buildSyntheticPng([
      {
        type: "tEXt",
        data: buildPngTextPayload(
          "prompt",
          JSON.stringify({ "3": { class_type: "KSampler", inputs: {} } }),
        ),
      },
    ]);
    const aiRep = analyzeImageData(
      { rgba: crisp, width: w, height: h, fileSize: 450_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", rawBytes: comfyPng },
    );
    expect(aiRep.rejected).toBe(true);
    expect(aiRep.verdict).toBe("rejected");
    expect(aiRep.rejectReason).toContain("AI metadata detected");
    expect(aiRep.forensics?.aiDetected).toBe(true);

    const topazJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({ software: "Topaz Gigapixel AI" }),
        ]),
      },
    ]);
    const upRep = analyzeImageData(
      { rgba: crisp, width: w, height: h, fileSize: 450_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", rawBytes: topazJpeg },
    );
    expect(upRep.rejected).toBe(true);
    expect(upRep.rejectReason).toContain("AI upscaler detected");
    expect(upRep.forensics?.upscalerDetected).toBe(true);

    // Garish neon slop rejected when unverified, but NEVER false-rejected when verified camera EXIF is present
    const slop = makeNeonAiSlopImage(w, h);
    const slopRejected = analyzeImageData(
      { rgba: slop, width: w, height: h, fileSize: 450_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", strict: true },
    );
    expect(slopRejected.aiSlopScore).toBeGreaterThanOrEqual(74);
    expect(slopRejected.rejected).toBe(true);
    expect(slopRejected.rejectReason).toContain("Over-processed");

    const verifiedExifJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            make: "Nikon",
            model: "Nikon D850",
            dateTimeOriginal: "2019:05:11 19:40:00",
          }),
        ]),
      },
    ]);
    const slopWithExif = analyzeImageData(
      { rgba: slop, width: w, height: h, fileSize: 450_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", strict: true, rawBytes: verifiedExifJpeg },
    );
    expect(slopWithExif.rejected).toBe(false);

    // Verify workerClient auditCuratorWallpaperInWorker end-to-end (main-thread fallback in Node)
    const workerRep = await auditCuratorWallpaperInWorker(
      { rgba: crisp, width: w, height: h, fileSize: 450_000, mimeType: "image/jpeg", rawBytes: verifiedExifJpeg },
      { tone: "any", strict: true },
    );
    expect(workerRep.rejected).toBe(false);
    expect(workerRep.verdict).toBe("verified");
    expect(workerRep.forensics?.camera).toBe("Nikon D850");
    expect(workerRep.forensics?.isPreAiExif).toBe(true);
  });

  it("measures off-center rule-of-thirds sharpness accurately & keeps vivid natural sunsets low on aiSlopScore", () => {
    const w = 2560;
    const h = 1440;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / (w - 1);
        // Vivid natural golden sunset gradient (warm amber horizon into deep twilight sky)
        let r = 42 + 198 * Math.pow(ny, 1.3);
        let g = 58 + 102 * Math.pow(ny, 1.6);
        let b = 112 - 58 * ny;

        // Place crisp focal subject strictly around right-third (0.67, 0.44) while center is calm bokeh
        const dx = nx - 0.67;
        const dy = ny - 0.44;
        if (dx * dx + dy * dy < 0.045) {
          const fine =
            (Math.sin(x * 0.43 + y * 0.29) + (((x * 73 + y * 151) % 29) / 14.5 - 1)) * 26;
          r = 165 + fine;
          g = 98 + fine;
          b = 64 + fine;
        }

        const idx = (y * w + x) * 4;
        rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
        rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        rgba[idx + 3] = 255;
      }
    }

    const rep = analyzeImageData(
      { rgba, width: w, height: h, fileSize: 2_600_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", strict: true },
    );
    expect(rep.rejectReason).toBe("");
    expect(rep.rejected).toBe(false);
    expect(rep.sharpness).toBeGreaterThanOrEqual(0.72);
    expect(rep.aiSlopScore).toBeLessThan(45);
    expect(rep.badges).toContain("2K+");
    expect(rep.badges).toContain("Verified Sharp");
  });
});


// ---------------------------------------------------------------------------
// 9. Upgraded Binary Forensics (ComfyUI WebP EXIF, C2PA, zTXt, Stealth LSB)
// ---------------------------------------------------------------------------

function buildRealPngZtxtPayload(keyword: string, text: string): Uint8Array {
  const compressed = deflateSync(Buffer.from(text, "latin1"));
  return concatBytes([asciiBytes(keyword), new Uint8Array([0, 0]), new Uint8Array(compressed)]);
}

function buildStealthPng(opts: {
  width: number;
  height: number;
  colorType: 2 | 6;
  magic: string;
  channel: "alpha" | "rgb";
  filterType?: 0 | 1 | 2 | 3 | 4;
}): Uint8Array {
  const { width, height, colorType, magic, channel } = opts;
  const filterType = opts.filterType ?? 0;
  const bpp = colorType === 6 ? 4 : 3;
  const rawPixels = new Uint8Array(width * height * bpp);

  // Fill deterministic non-zero pixel values with LSB cleared on column 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * bpp;
      rawPixels[off] = ((x * 17 + y * 9) & 0xfe) | 0x40;
      rawPixels[off + 1] = ((x * 7 + y * 23) & 0xfe) | 0x60;
      rawPixels[off + 2] = ((x * 13 + y * 11) & 0xfe) | 0x80;
      if (bpp === 4) {
        rawPixels[off + 3] = 254; // LSB = 0 initially
      }
    }
  }

  // Encode magic string MSB-first into column x = 0
  const magicBits: number[] = [];
  for (let i = 0; i < magic.length; i++) {
    const byte = magic.charCodeAt(i) & 0xff;
    for (let b = 7; b >= 0; b--) {
      magicBits.push((byte >> b) & 1);
    }
  }

  if (channel === "alpha" && bpp === 4) {
    for (let y = 0; y < magicBits.length && y < height; y++) {
      const off = y * width * bpp + 3;
      rawPixels[off] = (rawPixels[off] & 0xfe) | magicBits[y];
    }
  } else {
    let bi = 0;
    for (let y = 0; y < height && bi < magicBits.length; y++) {
      const off = y * width * bpp;
      for (let c = 0; c < 3 && bi < magicBits.length; c++) {
        rawPixels[off + c] = (rawPixels[off + c] & 0xfe) | magicBits[bi++];
      }
    }
  }

  // Apply PNG scanline filtering
  const stride = width * bpp;
  const rowBytes = 1 + stride;
  const scanlines = new Uint8Array(height * rowBytes);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const dstRow = y * rowBytes;
    const srcRow = y * stride;
    const prevRow = (y - 1) * stride;
    scanlines[dstRow] = filterType;
    for (let i = 0; i < stride; i++) {
      const xVal = rawPixels[srcRow + i];
      const a = i >= bpp ? rawPixels[srcRow + i - bpp] : 0;
      const b = y > 0 ? rawPixels[prevRow + i] : 0;
      const c = y > 0 && i >= bpp ? rawPixels[prevRow + i - bpp] : 0;
      let pred = 0;
      if (filterType === 1) pred = a;
      else if (filterType === 2) pred = b;
      else if (filterType === 3) pred = (a + b) >> 1;
      else if (filterType === 4) pred = paeth(a, b, c);
      scanlines[dstRow + 1 + i] = (xVal - pred) & 0xff;
    }
  }

  const idat = new Uint8Array(deflateSync(Buffer.from(scanlines)));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = colorType;

  return concatBytes([
    sig,
    buildPngChunk("IHDR", ihdr),
    buildPngChunk("IDAT", idat),
    buildPngChunk("IEND", new Uint8Array(0)),
  ]);
}

describe("Upgraded Forensics: ComfyUI WebP EXIF, C2PA containers, zTXt & Stealth LSB", () => {
  it("closes ComfyUI WebP EXIF Make/Model bypass & enforces camera allowlist + historical Pre-AI dates", () => {
    const comfyWebp = buildSyntheticWebp([
      {
        fourCC: "EXIF",
        data: buildTiffExif({
          littleEndian: true,
          make: 'prompt:{"3":{"class_type":"KSampler","inputs":{"seed":42}}}',
          model: 'workflow:{"nodes":[{"id":1,"type":"KSampler"}]}',
        }),
      },
    ]);
    const comfyRes = inspectImageForensics(comfyWebp);
    expect(comfyRes.aiDetected).toBe(true);
    expect(comfyRes.camera).toBeUndefined();

    // Non-camera Make/Model must NEVER populate camera
    const bogusMakerJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            make: "SyntheticRenderFarm",
            model: "Node 9000",
            software: "Blender 4.2.1",
          }),
        ]),
      },
    ]);
    const bogusRes = inspectImageForensics(bogusMakerJpeg);
    expect(bogusRes.aiDetected).toBe(false);
    expect(bogusRes.camera).toBeUndefined();
    expect(bogusRes.creatorTool).toBe("Blender");

    // Museum archival scanner + 1889 historical date passes allowlist & Pre-AI
    const museumJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            make: "Cruse",
            model: "CS 285 ST",
            dateTimeOriginal: "1889:06:01 00:00:00",
          }),
        ]),
      },
    ]);
    const museumRes = inspectImageForensics(museumJpeg);
    expect(museumRes.aiDetected).toBe(false);
    expect(museumRes.camera).toBe("Cruse CS 285 ST");
    expect(museumRes.isPreAiExif).toBe(true);
  });

  it("parses PNG caBX C2PA, WebP C2PA, concatenated multi-segment JPEG APP11, Extended XMP & skips huge APP2 ICC", () => {
    // 1. PNG caBX C2PA
    const cabxPng = buildSyntheticPng([
      {
        type: "caBX",
        data: utf8Bytes(
          "jumb\0c2pa.assertions\0http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
        ),
      },
    ]);
    const cabxRes = inspectImageForensics(cabxPng);
    expect(cabxRes.c2paDetected).toBe(true);
    expect(cabxRes.aiDetected).toBe(true);

    // 2. WebP C2PA RIFF chunk
    const c2paWebp = buildSyntheticWebp([
      {
        fourCC: "C2PA",
        data: utf8Bytes("jumb\0c2pa.created\0OpenAI gpt-image-1\0compositeSynthetic"),
      },
    ]);
    const c2paWebpRes = inspectImageForensics(c2paWebp);
    expect(c2paWebpRes.c2paDetected).toBe(true);
    expect(c2paWebpRes.aiDetected).toBe(true);

    // 3. Multi-segment JPEG APP11 with 10-byte CI header splitting token across segments
    const ciHdr1 = concatBytes([asciiBytes("CI"), new Uint8Array([0, 1, 0, 0, 0, 1, 0, 0])]);
    const ciHdr2 = concatBytes([asciiBytes("CI"), new Uint8Array([0, 1, 0, 0, 0, 2, 0, 0])]);
    const splitApp11Jpeg = buildSyntheticJpeg([
      {
        marker: 0xeb,
        payload: concatBytes([ciHdr1, utf8Bytes("jumb\0c2pa.assertions\0trainedAlg")]),
      },
      {
        marker: 0xeb,
        payload: concatBytes([ciHdr2, utf8Bytes("orithmicMedia\0end")]),
      },
    ]);
    const splitRes = inspectImageForensics(splitApp11Jpeg);
    expect(splitRes.c2paDetected).toBe(true);
    expect(splitRes.aiDetected).toBe(true);

    // 4. Huge 300 KiB APP2 ICC profile (split into 5x 60 KiB APP2 segments) before Extended XMP
    const iccChunk = new Uint8Array(60_000).fill(0x2a);
    const extXmp = concatBytes([
      asciiBytes("http://ns.adobe.com/xmp/extension/\0"),
      asciiBytes("0123456789abcdef0123456789abcdef"), // 32-char hex GUID
      new Uint8Array([0, 0, 0, 100, 0, 0, 0, 0]), // totalLen + offset
      utf8Bytes("<x:xmpmeta><dc:description>Made with Google AI</dc:description></x:xmpmeta>"),
    ]);
    const bigIccJpeg = buildSyntheticJpeg([
      { marker: 0xe2, payload: iccChunk },
      { marker: 0xe2, payload: iccChunk },
      { marker: 0xe2, payload: iccChunk },
      { marker: 0xe2, payload: iccChunk },
      { marker: 0xe2, payload: iccChunk },
      { marker: 0xe1, payload: extXmp },
    ]);
    const bigIccRes = inspectImageForensics(bigIccJpeg);
    expect(bigIccRes.aiDetected).toBe(true);
    expect(bigIccRes.aiReasons.some((r) => r.includes("Google AI"))).toBe(true);

    // 5. NovelAI Comment JSON & 2025-2026 upscalers
    const novelAiPng = buildSyntheticPng([
      {
        type: "tEXt",
        data: buildPngTextPayload(
          "Comment",
          JSON.stringify({ prompt: "sakura skyline", uc: "lowres", steps: 28, scale: 6.5 }),
        ),
      },
    ]);
    expect(inspectImageForensics(novelAiPng).aiDetected).toBe(true);

    const supirJpeg = buildSyntheticJpeg([
      {
        marker: 0xfe,
        payload: utf8Bytes("Enhanced with SUPIR + 4x-UltraSharp"),
      },
    ]);
    const supirRes = inspectImageForensics(supirJpeg);
    expect(supirRes.upscalerDetected).toBe(true);
    expect(supirRes.upscalerReasons).toContain("SUPIR");
    expect(supirRes.upscalerReasons).toContain("4x-UltraSharp");
  });

  it("decompresses PNG zTXt chunks and detects 152-row stealth_pnginfo / stealth_rgbcomp LSB in inspectImageForensicsAsync", async () => {
    // 1. Compressed zTXt A1111 parameters + compressed zTXt Comment with Flux.2 & SwinIR
    const ztxtPng = buildSyntheticPng([
      {
        type: "zTXt",
        data: buildRealPngZtxtPayload(
          "parameters",
          "cinematic valley\nSteps: 30, Sampler: DPM++ 2M, CFG scale: 7, Model: Flux.2 dev",
        ),
      },
      {
        type: "zTXt",
        data: buildRealPngZtxtPayload("Comment", "Post-processed with SwinIR"),
      },
    ]);
    const ztxtRes = await inspectImageForensicsAsync(ztxtPng);
    expect(ztxtRes.aiDetected).toBe(true);
    expect(ztxtRes.aiReasons.some((r) => r.includes("Flux"))).toBe(true);
    expect(ztxtRes.upscalerDetected).toBe(true);
    expect(ztxtRes.upscalerReasons).toContain("SwinIR");

    // 2. Column-major alpha-channel stealth_pnginfo (RGBA, Paeth-filtered!)
    const stealthAlphaPng = buildStealthPng({
      width: 16,
      height: 160,
      colorType: 6,
      magic: "stealth_pnginfo",
      channel: "alpha",
      filterType: 4,
    });
    const stealthAlphaRes = await inspectImageForensicsAsync(stealthAlphaPng);
    expect(stealthAlphaRes.aiDetected).toBe(true);
    expect(stealthAlphaRes.stealthAiDetected).toBe(true);
    expect(stealthAlphaRes.aiReasons.some((r) => r.includes("Stealth AI PNG"))).toBe(true);

    // 3. Column-major RGB-channel stealth_rgbcomp (RGB, Up-filtered!)
    const stealthRgbPng = buildStealthPng({
      width: 16,
      height: 64,
      colorType: 2,
      magic: "stealth_rgbcomp",
      channel: "rgb",
      filterType: 2,
    });
    const stealthRgbRes = await inspectImageForensicsAsync(stealthRgbPng);
    expect(stealthRgbRes.aiDetected).toBe(true);
    expect(stealthRgbRes.stealthAiDetected).toBe(true);
    expect(stealthRgbRes.aiReasons.some((r) => r.includes("Stealth AI RGB"))).toBe(true);

    // 4. Clean RGBA PNG has no false stealth detection
    const cleanAlphaPng = buildStealthPng({
      width: 16,
      height: 160,
      colorType: 6,
      magic: "clean_human_art",
      channel: "alpha",
      filterType: 1,
    });
    const cleanAlphaRes = await inspectImageForensicsAsync(cleanAlphaPng);
    expect(cleanAlphaRes.aiDetected).toBe(false);
    expect(cleanAlphaRes.stealthAiDetected).toBeUndefined();

    // 5. auditBlobInWorker short-circuits stealth AI blobs BEFORE pixel decode
    const stealthBlob = new Blob([stealthAlphaPng.slice()], { type: "image/png" });
    const earlyRep = await auditBlobInWorker(stealthBlob);
    expect(earlyRep.rejected).toBe(true);
    expect(earlyRep.rejectedByGate).toBe("forensics_ai");
    expect(earlyRep.forensics?.stealthAiDetected).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 10. 4-Media-Profile Rubrics, New Signal Detectors & Low-RAM Crop Parity
// ---------------------------------------------------------------------------

function makeCleanCelAnime(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      // Shinkai-inspired cel twilight bands (clean sky + warm orange clouds + crisp dark ink buildings)
      let r: number;
      let g: number;
      let b: number;

      if (ny < 0.34) {
        r = 38;
        g = 118;
        b = 205;
      } else if (ny < 0.54) {
        r = 98;
        g = 182;
        b = 228;
      } else if (ny < 0.68) {
        r = 244;
        g = 158;
        b = 88;
      } else {
        r = 46;
        g = 52;
        b = 82;
      }

      // Stylized cel clouds with crisp 2px dark ink outlines
      const c1 = Math.hypot((nx - 0.30) * 1.4, (ny - 0.42) * 3.0);
      const c2 = Math.hypot((nx - 0.72) * 1.3, (ny - 0.36) * 2.8);
      if (c1 < 0.24 || c2 < 0.22) {
        const edge = (c1 >= 0.215 && c1 < 0.24) || (c2 >= 0.195 && c2 < 0.22);
        if (edge) {
          r = 24;
          g = 28;
          b = 46;
        } else {
          r = 248;
          g = 232;
          b = 214;
        }
      }

      // Crisp architectural cel silhouette + 2px ink linework across foreground
      const bx = Math.floor(nx * 14);
      const bTop = 0.56 + ((bx * 7) % 5) * 0.045;
      if (ny >= bTop) {
        const localX = nx * 14 - bx;
        const isInk = localX < 0.06 || localX > 0.94 || Math.abs(ny - bTop) < 0.008;
        if (isInk) {
          r = 16;
          g = 18;
          b = 30;
        } else {
          const isLitWindow =
            ny > bTop + 0.04 &&
            ((Math.floor(ny * 42) % 2 === 0 && localX > 0.22 && localX < 0.42) ||
              (Math.floor(ny * 42) % 3 === 0 && localX > 0.58 && localX < 0.78));
          if (isLitWindow) {
            r = 250;
            g = 212;
            b = 128;
          } else {
            r = 56 + (bx % 3) * 14;
            g = 62 + (bx % 3) * 12;
            b = 98 + (bx % 2) * 18;
          }
        }
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeBauhausMinimal(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      // Pure OLED #000000 canvas with full-bleed Bauhaus geometric stripe + sweeping luminous curve
      let r = 0;
      let g = 0;
      let b = 0;

      // Diagonal crimson bar touching top & bottom frame edges
      const diag = nx - 0.34 - (ny - 0.5) * 0.45;
      if (Math.abs(diag) < 0.045) {
        r = 201;
        g = 42;
        b = 42;
      }

      // Sweeping warm alabaster arc across 65% of canvas width
      const arcDist = Math.abs(Math.hypot((nx - 0.58) * 1.2, (ny - 0.55) * 0.9) - 0.34);
      if (arcDist < 0.018) {
        r = 236;
        g = 232;
        b = 224;
      }

      // Cobalt geometric circle
      if (Math.hypot((nx - 0.72) * 1.77, ny - 0.32) < 0.14) {
        r = 46;
        g = 94;
        b = 170;
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeCenteredLogoIsland(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inBox =
        Math.abs(x / width - 0.5) < 0.05 && Math.abs(y / height - 0.5) < 0.06;
      rgba[idx] = inBox ? 220 : 18;
      rgba[idx + 1] = inBox ? 220 : 20;
      rgba[idx + 2] = inBox ? 235 : 28;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeBandedMidtoneGradient(
  width: number,
  height: number,
  dithered: boolean,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  // Deterministic PRNG for clean triangular dither
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = x / Math.max(1, width - 1);
      const exact = 40.0 + t * 100.0; // RGB 40..140 midtone range
      let v: number;
      if (dithered) {
        const d = (nextRand() - nextRand()) * 2.2;
        v = Math.max(0, Math.min(255, Math.round(exact + d)));
      } else {
        // Quantized 4-LSB staircase bands (~20px wide each)
        v = Math.round(exact / 4) * 4;
      }
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeNonPeriodicRichPhoto(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  let state = 0x9e3779b9;
  const rand = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) & 0xffff) / 65535.0;
  };
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const base = 70 + 90 * Math.sin(nx * 2.1 + ny * 1.7) * 0.5 + 45 * ny;
      const tex = (rand() - 0.5) * 58;
      const v = Math.max(10, Math.min(245, Math.round(base + tex)));
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = Math.max(10, Math.min(245, v + 6));
      rgba[idx + 2] = Math.max(10, Math.min(245, v - 8));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe("4-Media-Profile Classifier, New Signal Detectors & Crop Parity", () => {
  const mocha = getThemeById("catppuccin-mocha");
  const minimal = getLayoutById("minimal");

  it("exposes profile default thresholds and 4-layer deterministic classifyMediaProfile", () => {
    expect(getDefaultThresholdsForProfile("photo")).toEqual({
      sharpnessMin: 0.54,
      blockinessMax: 1.32,
      aiSlopMax: 72,
      kbPerMpMin: 45,
    });
    expect(getDefaultThresholdsForProfile("anime")).toEqual({
      sharpnessMin: 0.38,
      blockinessMax: 1.28,
      aiSlopMax: 84,
      kbPerMpMin: 26,
    });
    expect(getDefaultThresholdsForProfile("art")).toEqual({
      sharpnessMin: 0.30,
      blockinessMax: 1.28,
      aiSlopMax: 82,
      kbPerMpMin: 35,
    });
    expect(getDefaultThresholdsForProfile("digital")).toEqual({
      sharpnessMin: 0.35,
      blockinessMax: 1.25,
      aiSlopMax: 82,
      kbPerMpMin: 0,
    });

    // Layer 1 override locks confidence = 1.0
    expect(classifyMediaProfile({ mediaProfile: "anime" })).toEqual({
      profile: "anime",
      confidence: 1.0,
    });

    // Layer 2: Cleveland Museum + camera scan stays art (does not flip to photo)
    const artRes = classifyMediaProfile({
      provider: "cleveland",
      forensics: {
        aiDetected: false,
        aiReasons: [],
        upscalerDetected: false,
        upscalerReasons: [],
        camera: "Hasselblad H6D-100c",
      },
    });
    expect(artRes.profile).toBe("art");
    expect(artRes.confidence).toBeGreaterThan(0.8);

    // Layer 2: Blender creatorTool -> digital
    const blenderRes = classifyMediaProfile({
      forensics: {
        aiDetected: false,
        aiReasons: [],
        upscalerDetected: false,
        upscalerReasons: [],
        creatorTool: "Blender",
      },
    });
    expect(blenderRes.profile).toBe("digital");
  });

  it("verifies clean cel-shaded anime under mediaProfile='anime' without false plastic/neon rejects", () => {
    const w = 640;
    const h = 360;
    const anime = makeCleanCelAnime(w, h);

    const rep = analyzeImageData(
      { rgba: anime, width: w, height: h, fileSize: 180_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "anime", strict: true },
    );

    expect(rep.rejectReason).toBe("");
    expect(rep.rejected).toBe(false);
    expect(rep.verdict).toBe("verified");
    expect(rep.mediaProfile).toBe("anime");
    expect(rep.aiSubScores?.plastic).toBe(0);
    expect(rep.edgeRingingScore).toBeLessThan(25);
  });

  it("verifies clean Bauhaus / pure-black OLED composition under mediaProfile='digital' & rejects centered logo island", () => {
    const w = 640;
    const h = 360;
    const bauhaus = makeBauhausMinimal(w, h);
    const bauhausRep = analyzeImageData(
      { rgba: bauhaus, width: w, height: h, fileSize: 38_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "digital", strict: true },
    );

    expect(bauhausRep.rejectReason).toBe("");
    expect(bauhausRep.rejected).toBe(false);
    expect(bauhausRep.verdict).toBe("verified");
    expect(bauhausRep.mediaProfile).toBe("digital");
    expect(bauhausRep.logoSlabScore).toBeLessThan(35);
    expect(bauhausRep.aiSubScores?.plastic).toBe(0);
    expect(bauhausRep.badges).toContain("OLED Black");

    // Tiny centered logo island on solid background -> rejected via logo_slab
    const logo = makeCenteredLogoIsland(w, h);
    const logoRep = analyzeImageData(
      { rgba: logo, width: w, height: h, fileSize: 18_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "digital", strict: true },
    );

    expect(logoRep.logoSlabScore).toBeGreaterThanOrEqual(75);
    expect(logoRep.rejected).toBe(true);
    expect(logoRep.rejectedByGate).toBe("logo_slab");
  });

  it("detects true 8-bit staircase gradient banding in midtones (RGB 40..140) vs smooth dithered gradients", () => {
    const w = 512;
    const h = 512;
    const banded = makeBandedMidtoneGradient(w, h, false);
    const dithered = makeBandedMidtoneGradient(w, h, true);

    const bandedRep = analyzeImageData(
      { rgba: banded, width: w, height: h, fileSize: 80_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "digital", strict: true },
    );
    const ditheredRep = analyzeImageData(
      { rgba: dithered, width: w, height: h, fileSize: 220_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "digital", strict: true },
    );

    expect(bandedRep.bandingIndex).toBeGreaterThanOrEqual(65);
    expect(bandedRep.rejected).toBe(true);
    expect(bandedRep.rejectedByGate).toBe("banding");
    expect(ditheredRep.bandingIndex).toBeLessThan(25);
  });

  it("detects Gallagher 1D FFT 2x bilinear resampling and multi-period P=16 upscaled JPEG block grids", () => {
    // 1. Gallagher 1D FFT resampling: 2x bilinear upscale vs native non-periodic image
    const native512 = makeNonPeriodicRichPhoto(512, 512);
    const small256 = makeNonPeriodicRichPhoto(256, 256);
    const upscaled2x = bilinearUpscaleRgba(small256, 256, 256, 512, 512);

    const repNative = analyzeImageData(
      { rgba: native512, width: 512, height: 512, fileSize: 400_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo" },
    );
    const repUpscaled = analyzeImageData(
      { rgba: upscaled2x, width: 512, height: 512, fileSize: 400_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo" },
    );

    expect(repUpscaled.resamplingSpikeSnr).toBeGreaterThanOrEqual(12);
    expect(repUpscaled.resamplingSpikeSnr!).toBeGreaterThan(repNative.resamplingSpikeSnr! + 8);

    // 2. Multi-period P=16 upscaled JPEG block grid: 8x8 blocky 256x256 upscaled 2x -> 16x16 blocks
    const blocky256 = quantize8x8Blocks(small256, 256, 256, 0.95);
    const upscaledBlocky512 = bilinearUpscaleRgba(blocky256, 256, 256, 512, 512);

    const repNativeBlocky = analyzeImageData(
      {
        rgba: quantize8x8Blocks(native512, 512, 512, 0.95),
        width: 512,
        height: 512,
        fileSize: 400_000,
        mimeType: "image/jpeg",
      },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo" },
    );
    const repUpscaledBlocky = analyzeImageData(
      {
        rgba: upscaledBlocky512,
        width: 512,
        height: 512,
        fileSize: 400_000,
        mimeType: "image/jpeg",
      },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo" },
    );

    expect(repNativeBlocky.upscaledBlockPeriod).toBeUndefined();
    expect(repUpscaledBlocky.upscaledBlockPeriod).toBe(16);
    expect(repUpscaledBlocky.rejected).toBe(true);
  });

  it("matches full-image curator audit cleanly via low-RAM analyzeCuratorCrops", () => {
    const w = 1920;
    const h = 1080;
    const full = makeSyntheticLandscape(w, h, { sunlitBright: false, fineDetailAmp: 24 });
    const canonExifJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            littleEndian: true,
            make: "Canon",
            model: "Canon EOS R5",
            dateTimeOriginal: "2020:04:12 16:30:00",
          }),
        ]),
      },
    ]);

    const fullRep = analyzeImageData(
      { rgba: full, width: w, height: h, fileSize: 2_200_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", rawBytes: canonExifJpeg },
    );

    // Downscale preview (480x270) + extract only the 3 saliency-guided native crops
    const sw = 480;
    const sh = 270;
    const smallRgba = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      const sy = Math.floor(((y + 0.5) * h) / sh);
      for (let x = 0; x < sw; x++) {
        const sx = Math.floor(((x + 0.5) * w) / sw);
        const sOff = (sy * w + sx) * 4;
        const dOff = (y * sw + x) * 4;
        smallRgba[dOff] = full[sOff];
        smallRgba[dOff + 1] = full[sOff + 1];
        smallRgba[dOff + 2] = full[sOff + 2];
        smallRgba[dOff + 3] = 255;
      }
    }

    const cropRects = computeSalientCropRectsFromSmall(smallRgba, sw, sh, w, h, 512);
    const crops = cropRects.map((rect) => {
      const buf = new Uint8ClampedArray(rect.cw * rect.ch * 4);
      for (let y = 0; y < rect.ch; y++) {
        const srcOff = ((rect.y0 + y) * w + rect.x0) * 4;
        buf.set(full.subarray(srcOff, srcOff + rect.cw * 4), y * rect.cw * 4);
      }
      return { rgba: buf, w: rect.cw, h: rect.ch, x0: rect.x0, y0: rect.y0 };
    });

    const cropRep = analyzeCuratorCrops(
      {
        smallRgba,
        smallW: sw,
        smallH: sh,
        crops,
        width: w,
        height: h,
        fileSize: 2_200_000,
        mimeType: "image/jpeg",
        rawBytes: canonExifJpeg,
      },
      { tone: "any" },
    );

    expect(cropRep.rejected).toBe(fullRep.rejected);
    expect(cropRep.verdict).toBe(fullRep.verdict);
    expect(cropRep.mediaProfile).toBe(fullRep.mediaProfile);
    expect(Math.abs(cropRep.sharpness - fullRep.sharpness)).toBeLessThanOrEqual(0.05);
    expect(Math.abs((cropRep.blockinessRatio ?? 1) - (fullRep.blockinessRatio ?? 1))).toBeLessThanOrEqual(0.03);
    expect(Math.abs((cropRep.humanQualityScore ?? 0) - (fullRep.humanQualityScore ?? 0))).toBeLessThanOrEqual(3.0);
    expect(hammingDistance(cropRep.dhash, fullRep.dhash)).toBeLessThanOrEqual(2);
    expect(cropRep.forensics?.camera).toBe("Canon EOS R5");
  });

  it("handles art profile light-paper hdrGlare suppression, Archival Scan badge & 4-edge museum mat rejection", () => {
    const w = 512;
    const h = 360;
    // Warm light paper watercolor scene (meanLuma >= 0.65, >= 22% bright paper highlights)
    const painting = makeSyntheticLandscape(w, h, { sunlitBright: true, fineDetailAmp: 18 });
    for (let y = 0; y < Math.round(h * 0.28); y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        painting[off] = 250;
        painting[off + 1] = 248;
        painting[off + 2] = 247;
      }
    }

    const museumExif = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            make: "Cruse",
            model: "CS 285 ST",
            dateTimeOriginal: "1889:05:10 00:00:00",
          }),
        ]),
      },
    ]);

    const cleanArtRep = analyzeImageData(
      { rgba: painting, width: w, height: h, fileSize: 420_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      {
        mode: "curator",
        mediaProfile: "art",
        rawBytes: museumExif,
        provenance: { isHumanJuried: true, providerCategory: "fine-art" },
      },
    );

    expect(cleanArtRep.rejectReason).toBe("");
    expect(cleanArtRep.rejected).toBe(false);
    expect(cleanArtRep.mediaProfile).toBe("art");
    expect(cleanArtRep.aiSubScores?.hdrGlare).toBe(0);
    expect(cleanArtRep.badges).toContain("Archival Scan");
    expect(cleanArtRep.badges).toContain("Pre-AI");
    expect(cleanArtRep.badges).not.toContain("Camera Photo");

    // Add uniform 6% cream gallery mat frame around all 4 edges -> rejected by museum_border
    const framed = new Uint8ClampedArray(painting);
    const padX = Math.round(w * 0.06);
    const padY = Math.round(h * 0.06);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < padX || x >= w - padX || y < padY || y >= h - padY) {
          const off = (y * w + x) * 4;
          framed[off] = 236;
          framed[off + 1] = 232;
          framed[off + 2] = 224;
        }
      }
    }

    const framedRep = analyzeImageData(
      { rgba: framed, width: w, height: h, fileSize: 420_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "art", strict: true },
    );
    expect(framedRep.rejected).toBe(true);
    expect(framedRep.rejectedByGate).toBe("museum_border");
  });

  it("detects severe edge-ringing halos and mosquito noise around anime linework", () => {
    const w = 512;
    const h = 360;
    // Flat cel panels (prime 73px pitch so not aligned to 8x8 JPEG grid) with bipolar sharpening halos + 2..5px mosquito buzz
    const ringed = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const panelX = Math.floor(x / 73);
        const panelY = Math.floor(y / 73);
        const base = (panelX + panelY) % 2 === 0 ? 72 : 184;
        const distX = Math.min(x % 73, 72 - (x % 73));
        const distY = Math.min(y % 73, 72 - (y % 73));
        const d = Math.min(distX, distY);

        let v = base;
        if (d <= 1) {
          // Strong bipolar overshoot/undershoot sharpening halo at +-1..2px
          v = base > 128 ? 245 : 15;
        } else if (d >= 2 && d <= 5) {
          // 2..5px JPEG mosquito buzz adjacent to strong cel edges
          v = base + (((x + y) & 1) === 0 ? 12 : -12);
        }

        const off = (y * w + x) * 4;
        ringed[off] = v;
        ringed[off + 1] = v;
        ringed[off + 2] = v;
        ringed[off + 3] = 255;
      }
    }

    const rep = analyzeImageData(
      { rgba: ringed, width: w, height: h, fileSize: 220_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "anime", strict: true },
    );

    expect(rep.edgeRingingScore).toBeGreaterThanOrEqual(68);
    expect(rep.rejected).toBe(true);
    expect(rep.rejectedByGate).toBe("edge_ringing");
  });

  it("does not false-reject natural sunlit ridge/foliage highlights on edge_ringing or oversampled 8.8K camera panoramas", () => {
    const cropW = 512;
    const cropH = 512;

    // 1. Dark rock/foliage against bright mist with thin 3px sunlit highlights (overBright > 0.15, overDark = 0)
    //    Reproduces the exact bright-only false positive that previously scored 88/100 on 8.8K Zhangjiajie.
    const mistPillar = new Uint8ClampedArray(cropW * cropH * 4);
    for (let y = 0; y < cropH; y++) {
      for (let x = 0; x < cropW; x++) {
        // Dark karst pillar left of x=240, soft bright mist right of x=240, plus 3px sunlit ridge rim
        let v: number;
        if (x < 236) {
          v = 56 + (((x * 13 + y * 29) ^ (x * 5)) & 7) - 3;
        } else if (x < 240) {
          // Thin bright sunlit foliage/rock highlight (one-sided bright peak, no dark undershoot)
          v = 212;
        } else {
          v = 148 + (((x * 7 + y * 11) ^ (y * 3)) & 3) - 1;
        }
        // Add scattered 3px sunlit pine needles in the dark rock region
        if (x < 210 && x % 47 >= 20 && x % 47 <= 22 && y % 31 >= 10 && y % 31 <= 16) {
          v = 185;
        }
        const off = (y * cropW + x) * 4;
        mistPillar[off] = v;
        mistPillar[off + 1] = Math.min(255, v + 4);
        mistPillar[off + 2] = Math.max(0, v - 3);
        mistPillar[off + 3] = 255;
      }
    }

    const repMist = analyzeImageData(
      { rgba: mistPillar, width: cropW, height: cropH, fileSize: 420_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo", strict: true },
    );
    expect(repMist.edgeRingingScore).toBeLessThan(20);
    expect(repMist.rejectedByGate).not.toBe("edge_ringing");

    // 2. Oversampled 8.8K (8841x4415) Nikon D800 panorama: mild 1px optical AA rolloff at 1:1 (ratio1x ~0.50)
    //    but genuinely crisp at 4K-equivalent half-scale (4420x2207) -> must verify cleanly!
    const baseCrop = makeNonPeriodicRichPhoto(cropW, cropH);
    const aaSoftened = boxBlurRgba(baseCrop, cropW, cropH, 1);
    // Blend 65% native + 35% 1px optical-LPF to mimic real 36MP Nikon D800 sensor MTF (~0.52 at 1:1, >0.80 at 4K)
    const d800Crop = new Uint8ClampedArray(cropW * cropH * 4);
    for (let i = 0; i < cropW * cropH * 4; i += 4) {
      d800Crop[i] = Math.round(baseCrop[i] * 0.42 + aaSoftened[i] * 0.58);
      d800Crop[i + 1] = Math.round(baseCrop[i + 1] * 0.42 + aaSoftened[i + 1] * 0.58);
      d800Crop[i + 2] = Math.round(baseCrop[i + 2] * 0.42 + aaSoftened[i + 2] * 0.58);
      d800Crop[i + 3] = 255;
    }

    const smallRgba = makeSyntheticLandscape(480, 270, { sunlitBright: true, fineDetailAmp: 16 });
    const d800Exif = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            littleEndian: true,
            make: "NIKON CORPORATION",
            model: "NIKON D800",
            software: "Adobe Photoshop CC (Windows)",
            dateTimeOriginal: "2012:10:09 13:25:33",
          }),
        ]),
      },
    ]);

    const panoRep = analyzeCuratorCrops(
      {
        smallRgba,
        smallW: 480,
        smallH: 270,
        crops: [
          { rgba: d800Crop, w: cropW, h: cropH, x0: 4164, y0: 1951 },
          { rgba: d800Crop, w: cropW, h: cropH, x0: 1401, y0: 1068 },
        ],
        width: 8841,
        height: 4415,
        fileSize: 21_819_546,
        mimeType: "image/jpeg",
        rawBytes: d800Exif,
      },
      {
        tone: "any",
        strict: true,
        mediaProfile: "auto",
        provenance: {
          camera: "NIKON D800",
          createdYear: 2012,
          isPreAiEra: true,
          isHumanJuried: true,
          detectedProfile: "photo",
        },
      },
    );

    expect(panoRep.rejectReason).toBe("");
    expect(panoRep.rejected).toBe(false);
    expect(panoRep.verdict).toBe("verified");
    expect(panoRep.sharpness).toBeGreaterThanOrEqual(0.68);
    expect(panoRep.edgeRingingScore).toBeLessThan(25);
    expect(panoRep.badges).toContain("5K+");
    expect(panoRep.badges).toContain("Pre-AI");

    // 3. Contrast: a genuinely blurry 4x upscaled 8K image (ratio1x < 0.46) must STILL be rejected!
    const blurry8kCrop = bilinearUpscaleRgba(
      makeNonPeriodicRichPhoto(128, 128),
      128,
      128,
      cropW,
      cropH,
    );
    const blurry8kRep = analyzeCuratorCrops(
      {
        smallRgba,
        smallW: 480,
        smallH: 270,
        crops: [{ rgba: blurry8kCrop, w: cropW, h: cropH, x0: 4000, y0: 2000 }],
        width: 8841,
        height: 4415,
        fileSize: 21_819_546,
        mimeType: "image/jpeg",
      },
      { tone: "any", strict: true, mediaProfile: "photo" },
    );
    expect(blurry8kRep.rejected).toBe(true);
    expect(blurry8kRep.rejectedByGate).toBe("sharpness");
  });

  it("ignores low-frequency 1/f macro scene waves in FFT resampling detection while preserving true 2x spike detection", () => {
    const w = 512;
    const h = 512;
    const macroScene = makeNonPeriodicRichPhoto(w, h);
    // Superimpose strong low-frequency macro clouds/hills (period ~42px, k=12 in 512-pt FFT)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        const wave = Math.round(28 * Math.sin((2 * Math.PI * 12 * x) / w) + 22 * Math.cos((2 * Math.PI * 9 * y) / h));
        macroScene[off] = Math.max(0, Math.min(255, macroScene[off] + wave));
        macroScene[off + 1] = Math.max(0, Math.min(255, macroScene[off + 1] + wave));
        macroScene[off + 2] = Math.max(0, Math.min(255, macroScene[off + 2] + wave));
      }
    }

    const rep = analyzeImageData(
      { rgba: macroScene, width: w, height: h, fileSize: 520_000, mimeType: "image/jpeg" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo", strict: true },
    );
    expect(rep.resamplingSpikeSnr).toBeLessThan(12);
    expect(rep.rejected).toBe(false);
  });

  it("rejects thin 4-edge screenshot bezels and upscaled 4K TV anime screenshots (both tagged and untagged)", () => {
    // 1. Thin 5px solid dark navy border around all 4 edges of a bright cel anime scene
    const w = 640;
    const h = 360;
    const cleanAnime = makeCleanCelAnime(w, h);
    const framedAnime = new Uint8ClampedArray(cleanAnime);
    const borderPx = 5;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < borderPx || x >= w - borderPx || y < borderPx || y >= h - borderPx) {
          const off = (y * w + x) * 4;
          framedAnime[off] = 0;
          framedAnime[off + 1] = 0;
          framedAnime[off + 2] = 46; // RGB(0,0,46) dark navy bezel matching TV screenshot border
          framedAnime[off + 3] = 255;
        }
      }
    }

    const cleanRep = analyzeImageData(
      { rgba: cleanAnime, width: w, height: h, fileSize: 220_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "anime", strict: true },
    );
    expect(cleanRep.rejected).toBe(false);

    const framedRep = analyzeImageData(
      { rgba: framedAnime, width: w, height: h, fileSize: 220_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "anime", strict: true },
    );
    expect(framedRep.rejected).toBe(true);
    expect(framedRep.rejectedByGate).toBe("museum_border");
    expect(framedRep.rejectReason.toLowerCase()).toContain("frame border");

    // 2. Direct strip helper sanity: dark OLED minimal canvas must NOT false-trigger thin frame border
    const sampleLen = 64;
    const stripDepth = 16;
    const oledStrip = new Uint8ClampedArray(sampleLen * stripDepth * 4);
    for (let i = 0; i < oledStrip.length; i += 4) {
      oledStrip[i] = 10;
      oledStrip[i + 1] = 10;
      oledStrip[i + 2] = 12;
      oledStrip[i + 3] = 255;
    }
    expect(
      detectThinFrameBorderFromStrips({
        top: oledStrip,
        bottom: oledStrip,
        left: oledStrip,
        right: oledStrip,
        sampleLen,
        stripDepth,
      }),
    ).toBe(false);

    // 3. 4K upscaled TV anime screenshot: banded sky + ultra-flat denoised noiseFloor (even WITHOUT border!)
    const smallAnime = makeCleanCelAnime(480, 270);
    const bandedSkyCrop = makeBandedMidtoneGradient(512, 512, false);
    const taggedRep = analyzeCuratorCrops(
      {
        smallRgba: smallAnime,
        smallW: 480,
        smallH: 270,
        crops: [{ rgba: bandedSkyCrop, w: 512, h: 512, x0: 1664, y0: 824 }],
        width: 3840,
        height: 2160,
        fileSize: 4_045_246,
        mimeType: "image/png",
      },
      {
        tone: "any",
        strict: true,
        mediaProfile: "anime",
        provenance: {
          tags: ["Frieren", "anime", "anime screenshot"],
          providerCategory: "anime",
          detectedProfile: "anime",
        },
      },
    );
    expect(taggedRep.rejected).toBe(true);
    expect(taggedRep.rejectedByGate).toBe("upscaled_fft");

    // Same 4K over-denoised + heavily banded anime upscale WITHOUT provenance tags -> still rejected!
    const untaggedRep = analyzeCuratorCrops(
      {
        smallRgba: smallAnime,
        smallW: 480,
        smallH: 270,
        crops: [{ rgba: bandedSkyCrop, w: 512, h: 512, x0: 1664, y0: 824 }],
        width: 3840,
        height: 2160,
        fileSize: 4_045_246,
        mimeType: "image/png",
      },
      { tone: "any", strict: true, mediaProfile: "anime" },
    );
    expect(untaggedRep.rejected).toBe(true);
    expect(untaggedRep.rejectedByGate).toBe("banding");
  });

  it("does not false-flag free-text EXIF/XMP museum captions containing English word 'ideogram', while still catching Ideogram AI software", () => {
    const captionJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            littleEndian: true,
            make: "NIKON CORPORATION",
            model: "NIKON D800",
            software: "Adobe Photoshop CC (Windows)",
            imageDescription: "Ancient stone tablet with carved Chinese ideogram in Zhangjiajie",
            dateTimeOriginal: "2012:10:09 13:25:33",
          }),
        ]),
      },
    ]);
    const captionRes = inspectImageForensics(captionJpeg);
    expect(captionRes.aiDetected).toBe(false);
    expect(captionRes.camera).toBe("NIKON D800");
    expect(captionRes.isPreAiExif).toBe(true);

    const ideogramSoftJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("Exif\0\0"),
          buildTiffExif({
            littleEndian: true,
            software: "Ideogram 2.0",
          }),
        ]),
      },
    ]);
    expect(inspectImageForensics(ideogramSoftJpeg).aiDetected).toBe(true);

    const ideogramXmpJpeg = buildSyntheticJpeg([
      {
        marker: 0xe1,
        payload: concatBytes([
          asciiBytes("http://ns.adobe.com/xap/1.0/\0"),
          utf8Bytes("<x:xmpmeta><xmp:CreatorTool>Ideogram</xmp:CreatorTool></x:xmpmeta>"),
        ]),
      },
    ]);
    expect(inspectImageForensics(ideogramXmpJpeg).aiDetected).toBe(true);
  });

  it("enforces portrait aspect bounds in analyzeCuratorCrops so landscape 5K images never pass 9:19.5 mode", () => {
    const small = makeSyntheticLandscape(480, 270);
    const crop = makeSyntheticLandscape(512, 512);
    const portraitBounds = ASPECT_RATIO_BOUNDS["9:19.5"];

    // 5120x2880 landscape satisfies minWidth=1440 & minHeight=2560, but MUST be rejected by minRatio/maxRatio!
    const rejectedLandscape = analyzeCuratorCrops(
      {
        smallRgba: small,
        smallW: 480,
        smallH: 270,
        crops: [{ rgba: crop, w: 512, h: 512, x0: 0, y0: 0 }],
        width: 5120,
        height: 2880,
        fileSize: 6_000_000,
        mimeType: "image/jpeg",
      },
      {
        minWidth: 1440,
        minHeight: 2560,
        minRatio: portraitBounds.minRatio,
        maxRatio: portraitBounds.maxRatio,
      },
    );
    expect(rejectedLandscape.rejected).toBe(true);
    expect(rejectedLandscape.rejectedByGate).toBe("resolution");
    expect(rejectedLandscape.rejectReason).toContain("Orientation/aspect mismatch");
  });

  it("normalizeDisplayThumbUrl upgrades Wallhaven portrait/ultrawide /lg/ thumbs to /orig/ while preserving 16:9 and other providers", () => {
    expect(
      normalizeDisplayThumbUrl("https://th.wallhaven.cc/lg/3q/3qggv6.jpg", {
        provider: "wallhaven",
        width: 2160,
        height: 3840,
        aspectRatio: "9:19.5",
      }),
    ).toBe("https://th.wallhaven.cc/orig/3q/3qggv6.jpg");

    expect(
      normalizeDisplayThumbUrl("https://th.wallhaven.cc/small/uw/uw0001.jpg", {
        provider: "wallhaven",
        width: 5120,
        height: 2160,
        aspectRatio: "21:9",
      }),
    ).toBe("https://th.wallhaven.cc/orig/uw/uw0001.jpg");

    // Standard 16:9 landscape Wallhaven keeps sharp 432x243 /lg/
    expect(
      normalizeDisplayThumbUrl("https://th.wallhaven.cc/lg/ab/ab1234.jpg", {
        provider: "wallhaven",
        width: 3840,
        height: 2160,
        aspectRatio: "16:9",
      }),
    ).toBe("https://th.wallhaven.cc/lg/ab/ab1234.jpg");

    // Non-Wallhaven providers are never rewritten
    expect(
      normalizeDisplayThumbUrl("https://images.unsplash.com/photo-1?w=400", {
        provider: "unsplash",
        width: 2000,
        height: 3000,
        aspectRatio: "9:19.5",
      }),
    ).toBe("https://images.unsplash.com/photo-1?w=400");
  });

  it("computeSmartCropRect frames off-center focal subjects instead of blindly center-cropping", () => {
    const sw = 160;
    const sh = 90;
    const rgba = new Uint8ClampedArray(sw * sh * 4);
    // Flat dark sky background everywhere, EXCEPT a sharp high-contrast focal subject at x=[120..144] (right side)
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const inSubject = x >= 118 && x <= 146 && y >= 18 && y <= 68;
        const checker = inSubject && ((x + y) & 1) === 0;
        rgba[idx] = checker ? 245 : 18;
        rgba[idx + 1] = checker ? 210 : 20;
        rgba[idx + 2] = checker ? 160 : 26;
        rgba[idx + 3] = 255;
      }
    }

    const rect = computeSmartCropRect(rgba, sw, sh, 3840, 2160, 9 / 19.5);
    expect(rect.ch).toBe(2160);
    expect(rect.cw).toBe(Math.round(2160 * (9 / 19.5)));
    // Center crop would start at sx = (3840 - 997) / 2 = 1421 (cutting off x=2832..3504 completely!)
    // Smart crop must shift far right so the subject at x ~ 3168 stays framed!
    expect(rect.sx).toBeGreaterThan(2200);
    expect(rect.sx + rect.cw).toBeGreaterThan(3300);
  });

  it("classifyResolutionTier and formatNativeVerifiedLabel accurately classify Phone & PC resolutions without inflating 1080p/2K into 4K", () => {
    // Phone portrait resolutions (1080p & QHD must NEVER be labeled 4K!)
    expect(classifyResolutionTier(1080, 1920)).toBe("1080p");
    expect(formatNativeVerifiedLabel(1080, 1920)).toBe("Native 1080p verified");
    expect(classifyResolutionTier(1170, 2532)).toBe("1080p");
    expect(formatNativeVerifiedLabel(1170, 2532)).toBe("Native 1080p verified");
    expect(classifyResolutionTier(1440, 2560)).toBe("2K");
    expect(formatNativeVerifiedLabel(1440, 2560)).toBe("Native 2K verified");
    expect(classifyResolutionTier(1440, 3120)).toBe("2K");
    expect(classifyResolutionTier(2160, 3840)).toBe("4K");
    expect(formatNativeVerifiedLabel(2160, 3840)).toBe("Native 4K verified");
    expect(classifyResolutionTier(2880, 5120)).toBe("5K+");
    expect(formatNativeVerifiedLabel(2880, 5120)).toBe("Native 5K+ verified");

    // PC desktop & ultrawide resolutions (1080p, 3440x1440 UWQHD & 2560x1920 must NEVER be inflated!)
    expect(classifyResolutionTier(1920, 1080)).toBe("1080p");
    expect(formatNativeVerifiedLabel(1920, 1080)).toBe("Native 1080p verified");
    expect(classifyResolutionTier(2560, 1440)).toBe("2K");
    expect(classifyResolutionTier(2560, 1920)).toBe("2K");
    expect(classifyResolutionTier(3440, 1440)).toBe("2K");
    expect(formatNativeVerifiedLabel(3440, 1440)).toBe("Native 2K verified");
    expect(classifyResolutionTier(3840, 2160)).toBe("4K");
    expect(classifyResolutionTier(5120, 2880)).toBe("5K+");
    expect(classifyResolutionTier(5120, 2160)).toBe("5K+");

    // Sub-1080p / unknown falls back gracefully without claiming 2K/4K
    expect(classifyResolutionTier(1280, 720)).toBe("HD");
    expect(formatNativeVerifiedLabel(1280, 720)).toBe("Native detail verified");
    expect(formatNativeVerifiedLabel(undefined, undefined)).toBe("Native detail verified");

    // Aspect-aware minimum resolution picker labels match enforced pixel floors
    expect(getMinResolutionTierLabels("16:9", "4k")).toEqual({
      primary: "4K+",
      summary: "4K",
      sub: "UHD",
    });
    expect(getMinResolutionTierLabels("21:9", "4k")).toEqual({
      primary: "1440p+",
      summary: "1440p+",
      sub: "UWQHD",
    });
    expect(getMinResolutionTierLabels("21:9", "2k")).toEqual({
      primary: "1080p+",
      summary: "1080p+",
      sub: "UWFHD",
    });
    expect(getMinResolutionTierLabels("9:19.5", "4k")).toEqual({
      primary: "1440p+",
      summary: "1440p+",
      sub: "QHD+",
    });
    expect(getMinResolutionTierLabels("9:19.5", "2k")).toEqual({
      primary: "1080p+",
      summary: "1080p+",
      sub: "FHD+",
    });
  });

  it("rejects interior multi-panel divider bars, pure-white product cutouts, 2% art studio-backdrop gradients, and severe non-OLED letterbox/pillarbox bars with zero false positives", () => {
    const w = 480;
    const h = 270;
    const oledTheme = getThemeById("oled-continuum");
    const baseScene = makeSyntheticLandscape(w, h, { sunlitBright: false, fineDetailAmp: 22 });

    // 1. Interior horizontal white divider bar (stacked 2-panel museum screen, like cma-148853)
    const stackedSplit = new Uint8ClampedArray(baseScene);
    // Make top half rich textured artwork too so BOTH sides have contrasting visual detail
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        if (y >= 130 && y < 140) {
          stackedSplit[off] = 248;
          stackedSplit[off + 1] = 248;
          stackedSplit[off + 2] = 248;
        } else if (y < 130) {
          const v = Math.max(20, Math.min(180, Math.round(74 + Math.sin(x * 0.25 + y * 0.19) * 42 + Math.cos(x * 0.13 - y * 0.31) * 34)));
          stackedSplit[off] = v + 12;
          stackedSplit[off + 1] = v;
          stackedSplit[off + 2] = Math.max(0, v - 14);
        }
      }
    }
    expect(detectInteriorDividerBar(stackedSplit, w, h, 4)).toBe(true);
    const stackedRep = analyzeImageData(
      { rgba: stackedSplit, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "art", strict: true },
    );
    expect(stackedRep.rejected).toBe(true);
    expect(stackedRep.rejectedByGate).toBe("museum_border");
    expect(stackedRep.rejectReason.toLowerCase()).toContain("divider");

    // 2. Vertical book-spread spine gutter (like cma-123432)
    const bookSpread = new Uint8ClampedArray(stackedSplit);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        // Restore textured scene across full height, then paint a crisp 8px black vertical center gutter
        const v = Math.max(30, Math.min(200, Math.round(118 + Math.sin(x * 0.23 + y * 0.17) * 44 + Math.cos(x * 0.11 - y * 0.29) * 36)));
        if (x >= 236 && x < 244) {
          bookSpread[off] = 6;
          bookSpread[off + 1] = 6;
          bookSpread[off + 2] = 6;
        } else {
          bookSpread[off] = v + 10;
          bookSpread[off + 1] = v + 4;
          bookSpread[off + 2] = Math.max(0, v - 10);
        }
      }
    }
    expect(detectInteriorDividerBar(bookSpread, w, h, 4)).toBe(true);
    const bookRep = analyzeImageData(
      { rgba: bookSpread, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "art", strict: true },
    );
    expect(bookRep.rejected).toBe(true);
    expect(bookRep.rejectedByGate).toBe("museum_border");

    // Normal scenic landscape must NEVER trigger interior divider, white cutout, or severe letterbox
    expect(detectInteriorDividerBar(baseScene, w, h, 4)).toBe(false);
    expect(detectWhiteCutoutPerimeter(baseScene, w, h, 4)).toBe(false);
    expect(detectSevereLetterbox(baseScene, w, h, 4)).toBe(false);

    // 3. All-profile pure-white product cutout (like Sega Saturn on #fff / microscope slide)
    const whiteCutout = new Uint8ClampedArray(w * h * 4);
    whiteCutout.fill(255);
    for (let y = Math.round(h * 0.22); y < Math.round(h * 0.78); y++) {
      for (let x = Math.round(w * 0.2); x < Math.round(w * 0.8); x++) {
        const off = (y * w + x) * 4;
        const v = Math.max(25, Math.min(185, Math.round(68 + Math.sin(x * 0.31) * 38 + Math.cos(y * 0.27) * 32)));
        whiteCutout[off] = v;
        whiteCutout[off + 1] = v + 4;
        whiteCutout[off + 2] = v + 10;
        whiteCutout[off + 3] = 255;
      }
    }
    expect(detectWhiteCutoutPerimeter(whiteCutout, w, h, 4)).toBe(true);
    const cutoutRep = analyzeImageData(
      { rgba: whiteCutout, width: w, height: h, fileSize: 320_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "photo", strict: true },
    );
    expect(cutoutRep.rejected).toBe(true);
    expect(cutoutRep.rejectedByGate).toBe("museum_border");
    expect(cutoutRep.rejectReason.toLowerCase()).toContain("white cutout");

    // 4. 2% studio gray vertical gradient museum backdrop (cma-152313) -> rejected on art profile
    const studioPottery = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      const bg = Math.round(212 - ny * 34); // smooth vertical studio lighting ramp (|top.L - bot.L| ~ 0.133 < 0.18)
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        const insideCenter = x >= Math.round(w * 0.03) && x < Math.round(w * 0.97) && y >= Math.round(h * 0.03) && y < Math.round(h * 0.97);
        const dx = (x - w * 0.5) / (w * 0.34);
        const dy = (y - h * 0.52) / (h * 0.38);
        if (insideCenter && dx * dx + dy * dy < 1.0) {
          const tex = Math.sin(x * 0.35 + y * 0.25) * 32 + Math.cos(x * 0.19 - y * 0.29) * 24;
          studioPottery[off] = Math.max(0, Math.min(255, Math.round(140 + tex)));
          studioPottery[off + 1] = Math.max(0, Math.min(255, Math.round(86 + tex * 0.7)));
          studioPottery[off + 2] = Math.max(0, Math.min(255, Math.round(54 + tex * 0.5)));
        } else {
          studioPottery[off] = bg;
          studioPottery[off + 1] = bg;
          studioPottery[off + 2] = bg + 1;
        }
        studioPottery[off + 3] = 255;
      }
    }
    expect(detectArtStudioBorder(studioPottery, w, h, 4)).toBe(true);
    const potteryArtRep = analyzeImageData(
      { rgba: studioPottery, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "art", strict: true },
    );
    expect(potteryArtRep.rejected).toBe(true);
    expect(potteryArtRep.rejectedByGate).toBe("museum_border");

    // Genuine warm cream / washi ink-wash painting -> NOT false-rejected on art profile!
    const washiArt = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        const grain = ((((x * 19 + y * 37) ^ (x * 7)) & 7) - 3) * 1.0;
        const dx = (x - w * 0.5) / (w * 0.42);
        const dy = (y - h * 0.56) / (h * 0.36);
        const inBrush = dx * dx + dy * dy < 0.92 && Math.sin(x * 0.08 + y * 0.06) + Math.cos(x * 0.21 - y * 0.14) > -0.35;
        if (inBrush) {
          const ink = Math.max(24, Math.min(180, Math.round(58 + Math.sin(x * 0.41 + y * 0.31) * 34)));
          washiArt[off] = ink + 10;
          washiArt[off + 1] = ink + 6;
          washiArt[off + 2] = ink;
        } else {
          washiArt[off] = Math.round(234 + grain);
          washiArt[off + 1] = Math.round(224 + grain);
          washiArt[off + 2] = Math.round(202 + grain);
        }
        washiArt[off + 3] = 255;
      }
    }
    expect(detectArtStudioBorder(washiArt, w, h, 4)).toBe(false);
    expect(detectWhiteCutoutPerimeter(washiArt, w, h, 4)).toBe(false);
    const washiRep = analyzeImageData(
      { rgba: washiArt, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", mediaProfile: "art", strict: true },
    );
    expect(washiRep.rejectReason).toBe("");
    expect(washiRep.rejected).toBe(false);

    // 5. Severe non-OLED uniform letterbox & pillarbox -> rejected on non-OLED, preserved on OLED!
    const brightScene = makeSyntheticLandscape(w, h, { sunlitBright: true, fineDetailAmp: 24 });
    const letterboxed = new Uint8ClampedArray(brightScene);
    const barH = Math.round(h * 0.1);
    for (let y = 0; y < h; y++) {
      if (y < barH || y >= h - barH) {
        for (let x = 0; x < w; x++) {
          const off = (y * w + x) * 4;
          letterboxed[off] = 0;
          letterboxed[off + 1] = 0;
          letterboxed[off + 2] = 0;
        }
      }
    }
    expect(detectSevereLetterbox(letterboxed, w, h, 4)).toBe(true);

    const lbNonOledRep = analyzeImageData(
      { rgba: letterboxed, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", strict: true },
    );
    expect(lbNonOledRep.rejected).toBe(true);
    expect(lbNonOledRep.rejectedByGate).toBe("museum_border");
    expect(lbNonOledRep.rejectReason.toLowerCase()).toContain("letterbox");

    // Authentic OLED dark aurora with #000000 top/bottom space -> rejected on non-OLED, accepted on OLED!
    const oledMarginArt = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        if (y < barH || y >= h - barH) {
          oledMarginArt[off] = 0;
          oledMarginArt[off + 1] = 0;
          oledMarginArt[off + 2] = 0;
        } else {
          const wave = 0.5 + 0.5 * Math.sin((x / w) * Math.PI * 3.0 + (y / h) * Math.PI * 2.0);
          const fine = (((x * 37 + y * 91) ^ (x * 13)) & 15) - 7;
          if (wave > 0.62) {
            oledMarginArt[off] = Math.max(0, Math.min(255, Math.round(78 + wave * 115 + fine)));
            oledMarginArt[off + 1] = Math.max(0, Math.min(255, Math.round(132 + wave * 96 + fine)));
            oledMarginArt[off + 2] = Math.max(0, Math.min(255, Math.round(168 + wave * 72 + fine)));
          } else {
            oledMarginArt[off] = Math.max(8, Math.min(255, Math.round(20 + wave * 28 + fine)));
            oledMarginArt[off + 1] = Math.max(8, Math.min(255, Math.round(26 + wave * 34 + fine)));
            oledMarginArt[off + 2] = Math.max(12, Math.min(255, Math.round(40 + wave * 48 + fine)));
          }
        }
        oledMarginArt[off + 3] = 255;
      }
    }
    expect(detectSevereLetterbox(oledMarginArt, w, h, 4)).toBe(true);
    const lbOledRep = analyzeImageData(
      { rgba: oledMarginArt, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      oledTheme,
      minimal,
      { mode: "curator", tone: "oled", strict: true },
    );
    expect(lbOledRep.rejectReason).toBe("");
    expect(lbOledRep.rejected).toBe(false);

    // Severe left+right pillarbox (10% each) -> rejected on non-OLED
    const pillarboxed = new Uint8ClampedArray(brightScene);
    const barW = Math.round(w * 0.1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < barW || x >= w - barW) {
          const off = (y * w + x) * 4;
          pillarboxed[off] = 0;
          pillarboxed[off + 1] = 0;
          pillarboxed[off + 2] = 0;
        }
      }
    }
    expect(detectSevereLetterbox(pillarboxed, w, h, 4)).toBe(true);
    const pbRep = analyzeImageData(
      { rgba: pillarboxed, width: w, height: h, fileSize: 380_000, mimeType: "image/png" },
      mocha,
      minimal,
      { mode: "curator", tone: "any", strict: true },
    );
    expect(pbRep.rejected).toBe(true);
    expect(pbRep.rejectedByGate).toBe("museum_border");
    expect(pbRep.rejectReason.toLowerCase()).toContain("pillarbox");
  });
});
