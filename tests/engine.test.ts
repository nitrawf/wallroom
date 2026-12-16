import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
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
  analyzeImageData,
  computeDhash,
  hammingDistance,
  kmeansOklab,
  oklabPreScoreSwatches,
  recomputeWidgetQuietScore,
} from "../src/lib/analyzer";
import { SAMPLE_ARTWORKS } from "../src/lib/sampleArtwork";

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
