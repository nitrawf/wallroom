import type { LayoutPreset, Polarity, QualityReport, ThemePaletteSpec } from "./types";
import {
  applyLutTrilinearRgb,
  buildOklabLut,
  hexToRgb01,
  oklabToSrgb,
  rgb01ToHex,
  srgbToOklab,
} from "./oklab";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Perceptual 64-bit dHash & Hamming Distance
// ---------------------------------------------------------------------------

/**
 * Compute a 64-bit difference hash (16-char lowercase hex string) using a 9x8
 * grayscale area-averaged downscale, invariant to scaling and minor recompression.
 */
export function computeDhash(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): string {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return "0000000000000000";
  }

  const W = 9;
  const H = 8;
  const gray = new Float64Array(W * H);

  for (let oy = 0; oy < H; oy++) {
    const sy0 = (oy * height) / H;
    const sy1 = ((oy + 1) * height) / H;
    const yStart = Math.max(0, Math.floor(sy0));
    const yEnd = Math.max(yStart + 1, Math.min(height, Math.ceil(sy1)));
    const stepY = Math.max(1, Math.floor((yEnd - yStart) / 16));

    for (let ox = 0; ox < W; ox++) {
      const sx0 = (ox * width) / W;
      const sx1 = ((ox + 1) * width) / W;
      const xStart = Math.max(0, Math.floor(sx0));
      const xEnd = Math.max(xStart + 1, Math.min(width, Math.ceil(sx1)));
      const stepX = Math.max(1, Math.floor((xEnd - xStart) / 16));

      let sum = 0.0;
      let count = 0;

      for (let y = yStart; y < yEnd; y += stepY) {
        const rowOff = y * width * 4;
        for (let x = xStart; x < xEnd; x += stepX) {
          const idx = rowOff + x * 4;
          sum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          count++;
        }
      }

      gray[oy * W + ox] = count > 0 ? sum / count : 0.0;
    }
  }

  let bits = 0n;
  for (let oy = 0; oy < H; oy++) {
    const row = oy * W;
    for (let ox = 0; ox < 8; ox++) {
      bits = (bits << 1n) | (gray[row + ox + 1] > gray[row + ox] ? 1n : 0n);
    }
  }

  return bits.toString(16).padStart(16, "0");
}

/**
 * Compute bit-level Hamming distance (0..64) between two 64-bit hex dHashes.
 */
export function hammingDistance(h1: string, h2: string): number {
  if (!h1 || !h2 || h1.length !== h2.length) {
    return 64;
  }
  try {
    let x = BigInt("0x" + h1) ^ BigInt("0x" + h2);
    let dist = 0;
    while (x > 0n) {
      x &= x - 1n;
      dist++;
    }
    return dist;
  } catch {
    return 64;
  }
}

// ---------------------------------------------------------------------------
// Fast Swatch OKLab Pre-Scorer (e.g. Wallhaven 5-swatch metadata)
// ---------------------------------------------------------------------------

/**
 * Fast 0..100 perceptual OKLab proximity score for candidate color swatches
 * against a theme palette and target lightness range.
 */
export function oklabPreScoreSwatches(
  colorsHex: string[],
  paletteHex: string[],
  lumaRange: [number, number] = [0.05, 0.55],
): number {
  if (!colorsHex.length || !paletteHex.length) {
    return 62.0;
  }

  const imgLabs: Array<[number, number, number]> = [];
  for (const hex of colorsHex) {
    try {
      const [r, g, b] = hexToRgb01(hex);
      imgLabs.push(srgbToOklab(r, g, b));
    } catch {
      // skip malformed swatch
    }
  }

  const palLabs: Array<[number, number, number]> = [];
  for (const hex of paletteHex) {
    try {
      const [r, g, b] = hexToRgb01(hex);
      palLabs.push(srgbToOklab(r, g, b));
    } catch {
      // skip malformed palette entry
    }
  }

  if (!imgLabs.length || !palLabs.length) {
    return 62.0;
  }

  let sumMinD = 0.0;
  let sumL = 0.0;

  for (let i = 0; i < imgLabs.length; i++) {
    const [iL, iA, iB] = imgLabs[i];
    sumL += iL;
    let bestD = Infinity;
    for (let j = 0; j < palLabs.length; j++) {
      const dL = iL - palLabs[j][0];
      const dA = (iA - palLabs[j][1]) * 2.5;
      const dB = (iB - palLabs[j][2]) * 2.5;
      const d = Math.sqrt(dL * dL + dA * dA + dB * dB);
      if (d < bestD) bestD = d;
    }
    sumMinD += bestD;
  }

  const meanD = sumMinD / imgLabs.length;
  const meanL = sumL / imgLabs.length;
  const [lMin, lMax] = lumaRange;

  let lPen = 0.0;
  if (meanL < lMin) {
    lPen = (lMin - meanL) * 120.0;
  } else if (meanL > lMax) {
    lPen = (meanL - lMax) * 140.0;
  }

  return clamp(96.0 - meanD * 210.0 - lPen, 0.0, 100.0);
}

// ---------------------------------------------------------------------------
// Deterministic Quantile-Init OKLab K-Means
// ---------------------------------------------------------------------------

/**
 * Fast deterministic k-means in OKLab space with quantile initialization along L.
 * Input `samples` is a flat Float32Array of length N * 3 ([L0, a0, b0, ...]).
 */
export function kmeansOklab(
  samples: Float32Array,
  k = 8,
  iters = 10,
): { centers: Float32Array; weights: Float32Array } {
  const n = Math.floor(samples.length / 3);
  if (n === 0 || k <= 0) {
    return { centers: new Float32Array(0), weights: new Float32Array(0) };
  }
  if (n <= k) {
    const centers = new Float32Array(n * 3);
    centers.set(samples.subarray(0, n * 3));
    const weights = new Float32Array(n).fill(1.0 / n);
    return { centers, weights };
  }

  // Deterministic quantile initialization sorted along L (tie-broken by index)
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => {
    const diff = samples[a * 3] - samples[b * 3];
    return diff !== 0 ? diff : a - b;
  });

  const centers = new Float32Array(k * 3);
  const denom = Math.max(1, k - 1);
  for (let c = 0; c < k; c++) {
    const pick = order[Math.floor((c * (n - 1)) / denom)] * 3;
    centers[c * 3] = samples[pick];
    centers[c * 3 + 1] = samples[pick + 1];
    centers[c * 3 + 2] = samples[pick + 2];
  }

  const labels = new Int32Array(n);
  const sumL = new Float64Array(k);
  const sumA = new Float64Array(k);
  const sumB = new Float64Array(k);
  const counts = new Int32Array(k);

  for (let iter = 0; iter < iters; iter++) {
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    counts.fill(0);

    for (let i = 0; i < n; i++) {
      const sOff = i * 3;
      const sL = samples[sOff];
      const sA = samples[sOff + 1];
      const sB = samples[sOff + 2];

      let bestC = 0;
      let bestD2 = Infinity;
      for (let c = 0; c < k; c++) {
        const cOff = c * 3;
        const dL = sL - centers[cOff];
        const dA = sA - centers[cOff + 1];
        const dB = sB - centers[cOff + 2];
        const d2 = dL * dL + dA * dA + dB * dB;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestC = c;
        }
      }

      labels[i] = bestC;
      sumL[bestC] += sL;
      sumA[bestC] += sA;
      sumB[bestC] += sB;
      counts[bestC]++;
    }

    for (let c = 0; c < k; c++) {
      const cnt = counts[c];
      if (cnt > 0) {
        const inv = 1.0 / cnt;
        centers[c * 3] = sumL[c] * inv;
        centers[c * 3 + 1] = sumA[c] * inv;
        centers[c * 3 + 2] = sumB[c] * inv;
      }
    }
  }

  const weights = new Float32Array(k);
  const invN = 1.0 / Math.max(1, n);
  for (let c = 0; c < k; c++) {
    weights[c] = counts[c] * invN;
  }

  return { centers, weights };
}

// ---------------------------------------------------------------------------
// Internal Image Resampling, Laplacian Sharpness & Perceptual Scorers
// ---------------------------------------------------------------------------

/**
 * Downsample/resize RGBA image to (dstW, dstH) using stratified box averaging
 * when shrinking and bilinear sampling when enlarging.
 */
function resizeRgba(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    return rgba;
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  if (scaleX >= 1.0 && scaleY >= 1.0) {
    // Stratified box average (up to 4x4 taps per output pixel for speed + anti-aliasing)
    const tapsX = Math.min(4, Math.max(1, Math.round(scaleX)));
    const tapsY = Math.min(4, Math.max(1, Math.round(scaleY)));
    const invTotal = 1.0 / (tapsX * tapsY);

    for (let dy = 0; dy < dstH; dy++) {
      const syBase = dy * scaleY;
      for (let dx = 0; dx < dstW; dx++) {
        const sxBase = dx * scaleX;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let ty = 0; ty < tapsY; ty++) {
          const sy = Math.min(srcH - 1, Math.floor(syBase + ((ty + 0.5) * scaleY) / tapsY));
          const rowOff = sy * srcW * 4;
          for (let tx = 0; tx < tapsX; tx++) {
            const sx = Math.min(srcW - 1, Math.floor(sxBase + ((tx + 0.5) * scaleX) / tapsX));
            const idx = rowOff + sx * 4;
            r += rgba[idx];
            g += rgba[idx + 1];
            b += rgba[idx + 2];
          }
        }
        const oIdx = (dy * dstW + dx) * 4;
        out[oIdx] = Math.round(r * invTotal);
        out[oIdx + 1] = Math.round(g * invTotal);
        out[oIdx + 2] = Math.round(b * invTotal);
        out[oIdx + 3] = 255;
      }
    }
    return out;
  }

  // Bilinear fallback when upscaling tiny images
  for (let dy = 0; dy < dstH; dy++) {
    const fy = ((dy + 0.5) * srcH) / dstH - 0.5;
    const y0 = clamp(Math.floor(fy), 0, srcH - 1);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = clamp(fy - y0, 0, 1);
    const omWy = 1.0 - wy;

    for (let dx = 0; dx < dstW; dx++) {
      const fx = ((dx + 0.5) * srcW) / dstW - 0.5;
      const x0 = clamp(Math.floor(fx), 0, srcW - 1);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = clamp(fx - x0, 0, 1);
      const omWx = 1.0 - wx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const oIdx = (dy * dstW + dx) * 4;
      for (let c = 0; c < 3; c++) {
        const top = rgba[i00 + c] * omWx + rgba[i10 + c] * wx;
        const bot = rgba[i01 + c] * omWx + rgba[i11 + c] * wx;
        out[oIdx + c] = Math.round(top * omWy + bot * wy);
      }
      out[oIdx + 3] = 255;
    }
  }
  return out;
}

function rgbaToOklabBuffer(rgba: Uint8ClampedArray, pixelCount: number): Float32Array {
  const lab = new Float32Array(pixelCount * 3);
  const inv255 = 1.0 / 255.0;
  for (let i = 0; i < pixelCount; i++) {
    const s = i * 4;
    const [L, a, b] = srgbToOklab(rgba[s] * inv255, rgba[s + 1] * inv255, rgba[s + 2] * inv255);
    const d = i * 3;
    lab[d] = L;
    lab[d + 1] = a;
    lab[d + 2] = b;
  }
  return lab;
}

function rgbFloatToOklabBuffer(rgbFloat: Float32Array, pixelCount: number): Float32Array {
  const lab = new Float32Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    const off = i * 3;
    const [L, a, b] = srgbToOklab(rgbFloat[off], rgbFloat[off + 1], rgbFloat[off + 2]);
    lab[off] = L;
    lab[off + 1] = a;
    lab[off + 2] = b;
  }
  return lab;
}

function laplacianVariance(gray: Float32Array, w: number, h: number): number {
  if (w < 3 || h < 3) return 0.0;
  const count = (w - 2) * (h - 2);
  let sum = 0.0;
  let sumSq = 0.0;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const lap =
        -4.0 * gray[idx] +
        gray[idx - w] +
        gray[idx + w] +
        gray[idx - 1] +
        gray[idx + 1];
      sum += lap;
      sumSq += lap * lap;
    }
  }

  const mean = sum / count;
  return Math.max(0.0, sumSq / count - mean * mean);
}

function extractGrayCrop(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  cw: number,
  ch: number,
): Float32Array {
  const gray = new Float32Array(cw * ch);
  const inv255 = 1.0 / 255.0;
  for (let y = 0; y < ch; y++) {
    const srcRow = (y0 + y) * width * 4;
    const dstRow = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = srcRow + (x0 + x) * 4;
      gray[dstRow + x] =
        (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]) * inv255;
    }
  }
  return gray;
}

function downsampleGrayHalf(
  gray: Float32Array,
  w: number,
  h: number,
): { data: Float32Array; w: number; h: number } {
  const nw = Math.max(4, Math.floor(w / 2));
  const nh = Math.max(4, Math.floor(h / 2));
  const out = new Float32Array(nw * nh);
  const scaleX = w / nw;
  const scaleY = h / nh;

  for (let y = 0; y < nh; y++) {
    const sy0 = Math.min(h - 1, Math.floor(y * scaleY));
    const sy1 = Math.min(h - 1, Math.floor((y + 0.5) * scaleY));
    for (let x = 0; x < nw; x++) {
      const sx0 = Math.min(w - 1, Math.floor(x * scaleX));
      const sx1 = Math.min(w - 1, Math.floor((x + 0.5) * scaleX));
      out[y * nw + x] =
        0.25 *
        (gray[sy0 * w + sx0] +
          gray[sy0 * w + sx1] +
          gray[sy1 * w + sx0] +
          gray[sy1 * w + sx1]);
    }
  }
  return { data: out, w: nw, h: nh };
}

interface ConformityResult {
  conformity: number;
  meanLuma: number;
  darkRatio: number;
  meanChroma: number;
  dominantHex: string[];
}

function scorePaletteConformity(
  labBuf: Float32Array,
  pixelCount: number,
  theme: ThemePaletteSpec,
): ConformityResult {
  let sumL = 0.0;
  let darkCount = 0;
  let sumChroma = 0.0;

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 3;
    const L = labBuf[off];
    const a = labBuf[off + 1];
    const b = labBuf[off + 2];
    sumL += L;
    if (L < 0.14) darkCount++;
    sumChroma += Math.hypot(a, b);
  }

  const invP = 1.0 / Math.max(1, pixelCount);
  const meanLuma = sumL * invP;
  const darkRatio = darkCount * invP;
  const meanChroma = sumChroma * invP;

  // Strided sample (~2400 pixels) for deterministic 8-cluster OKLab k-means
  const step = Math.max(1, Math.floor(pixelCount / 2400));
  const sampleCount = Math.ceil(pixelCount / step);
  const sample = new Float32Array(sampleCount * 3);
  for (let si = 0, pi = 0; pi < pixelCount; pi += step, si++) {
    const sOff = pi * 3;
    const dOff = si * 3;
    sample[dOff] = labBuf[sOff];
    sample[dOff + 1] = labBuf[sOff + 1];
    sample[dOff + 2] = labBuf[sOff + 2];
  }

  const { centers, weights } = kmeansOklab(sample, 8, 9);
  const k = weights.length;

  // Build dominantHex (top 5 clusters by weight)
  const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => weights[b] - weights[a]);
  const dominantHex: string[] = [];
  for (const ci of order) {
    if (weights[ci] <= 0 && dominantHex.length > 0) break;
    const [r, g, b] = oklabToSrgb(centers[ci * 3], centers[ci * 3 + 1], centers[ci * 3 + 2]);
    dominantHex.push(rgb01ToHex(r, g, b));
    if (dominantHex.length >= 5) break;
  }

  const palLabs: Array<[number, number, number]> = [];
  for (const h of theme.palette) {
    try {
      const [r, g, b] = hexToRgb01(h);
      palLabs.push(srgbToOklab(r, g, b));
    } catch {
      // ignore invalid hex
    }
  }
  if (!palLabs.length) {
    palLabs.push([0.1, 0, 0], [0.9, 0, 0]);
  }

  let weightedDeltaE = 0.0;
  let clashWeight = 0.0;
  const activePalHits = new Set<number>();

  for (let c = 0; c < k; c++) {
    const cL = centers[c * 3];
    const cA = centers[c * 3 + 1];
    const cB = centers[c * 3 + 2];
    const w = weights[c];

    let nearestDist = Infinity;
    let nearestIdx = 0;
    let minAb = Infinity;

    for (let p = 0; p < palLabs.length; p++) {
      const dL = cL - palLabs[p][0];
      const dA = cA - palLabs[p][1];
      const dB = cB - palLabs[p][2];
      const d = Math.sqrt(dL * dL + (dA * 2.8) * (dA * 2.8) + (dB * 2.8) * (dB * 2.8));
      if (d < nearestDist) {
        nearestDist = d;
        nearestIdx = p;
      }
      const abD = Math.hypot(dA, dB);
      if (abD < minAb) minAb = abD;
    }

    weightedDeltaE += w * nearestDist;

    const clusterChroma = Math.hypot(cA, cB);
    if (clusterChroma > 0.055 && minAb > 0.065) {
      clashWeight += w * (minAb - 0.05);
    }

    if (w > 0.04) {
      activePalHits.add(nearestIdx);
    }
  }

  const clashPenalty = Math.min(42.0, clashWeight * 520.0);
  const palFit = clamp(104.0 - weightedDeltaE * 265.0 - clashPenalty, 0.0, 100.0);

  // Reward multi-tone palette coverage (at least 2 distinct theme tones represented)
  const coverageBonus = Math.min(8.0, Math.max(0, activePalHits.size - 1) * 2.5);

  // Polarity & Luminance Range Fit
  const [lMin, lMax] = theme.lumaRange;
  let lumaPenalty = 0.0;
  if (meanLuma < lMin) {
    lumaPenalty = (lMin - meanLuma) * 180.0;
  } else if (meanLuma > lMax) {
    lumaPenalty = (meanLuma - lMax) * 190.0;
  }

  if (theme.polarity === "light" && meanLuma < 0.45) {
    lumaPenalty += 35.0;
  } else if (theme.polarity === "dark" && meanLuma > 0.65) {
    lumaPenalty += 35.0;
  }

  // Chroma Range Fit
  const [cMin, cMax] = theme.chromaRange;
  let chromaPenalty = 0.0;
  if (meanChroma > cMax) {
    chromaPenalty = (meanChroma - cMax) * 260.0;
  } else if (meanChroma < cMin) {
    chromaPenalty = (cMin - meanChroma) * 160.0;
  }

  // OLED pure-black bonus/penalty
  let oledAdj = 0.0;
  if (theme.oledBlack) {
    const minDr = theme.minDarkRatio;
    if (darkRatio >= minDr) {
      oledAdj = Math.min(12.0, (darkRatio - minDr) * 30.0);
    } else {
      oledAdj = -(minDr - darkRatio) * 90.0;
    }
  }

  const conformity = clamp(
    palFit + coverageBonus - lumaPenalty - chromaPenalty + oledAdj,
    0.0,
    100.0,
  );

  return {
    conformity,
    meanLuma,
    darkRatio,
    meanChroma,
    dominantHex,
  };
}

function scoreBarEdgeLegibilityFromL(
  lumaGrid: Float32Array,
  w: number,
  h: number,
  layout: LayoutPreset,
  polarity: Polarity,
): number {
  if (!layout.bar) {
    return 100.0;
  }

  const pos = layout.bar.position;
  let x0 = 0;
  let y0 = 0;
  let x1 = w;
  let y1 = h;

  if (pos === "bottom") {
    y0 = Math.min(h - 1, Math.floor(h * 0.88));
  } else if (pos === "left") {
    x1 = Math.max(1, Math.floor(w * 0.10));
  } else if (pos === "right") {
    x0 = Math.min(w - 1, Math.floor(w * 0.90));
  } else {
    // top
    y1 = Math.max(1, Math.floor(h * 0.10));
  }

  const pw = Math.max(1, x1 - x0);
  const ph = Math.max(1, y1 - y0);

  let sumL = 0.0;
  let sumGx = 0.0;
  let sumGy = 0.0;

  for (let y = y0; y < y1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      const val = lumaGrid[row + x];
      sumL += val;
      if (x + 1 < x1) {
        sumGx += Math.abs(lumaGrid[row + x + 1] - val);
      }
      if (y + 1 < y1) {
        sumGy += Math.abs(lumaGrid[row + w + x] - val);
      }
    }
  }

  const stripLuma = sumL / (pw * ph);
  const gx = pw > 1 ? sumGx / ((pw - 1) * ph) : 0.0;
  const gy = ph > 1 ? sumGy / (pw * (ph - 1)) : 0.0;
  const clutter = gx + gy;

  const calmScore = clamp(100.0 - clutter * 420.0, 35.0, 100.0);
  const lumaScore =
    polarity === "light"
      ? clamp(100.0 - Math.max(0.0, 0.58 - stripLuma) * 140.0, 20.0, 100.0)
      : clamp(100.0 - Math.max(0.0, stripLuma - 0.52) * 165.0, 20.0, 100.0);

  return round1(0.55 * calmScore + 0.45 * lumaScore);
}

function scoreWidgetQuietnessFromL(
  lumaGrid: Float32Array,
  w: number,
  h: number,
  layout: LayoutPreset,
): { widgetQuietScore: number; clockScores: number[] } {
  const widgets = layout.widgets;
  if (!widgets || widgets.length === 0) {
    return { widgetQuietScore: 100.0, clockScores: [] };
  }

  let weightedSum = 0.0;
  let totalWeight = 0.0;
  const clockScores: number[] = [];

  for (const widget of widgets) {
    const [rx, ry, rw, rh] = widget.rect;
    if (rw <= 0 || rh <= 0) continue;

    const x0 = clamp(Math.round(rx * w), 0, w - 1);
    const y0 = clamp(Math.round(ry * h), 0, h - 1);
    const x1 = clamp(Math.round((rx + rw) * w), x0 + 1, w);
    const y1 = clamp(Math.round((ry + rh) * h), y0 + 1, h);

    const pw = x1 - x0;
    const ph = y1 - y0;
    const n = pw * ph;

    let sumL = 0.0;
    let sumL2 = 0.0;
    let sumGx = 0.0;
    let sumGy = 0.0;

    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let x = x0; x < x1; x++) {
        const val = lumaGrid[row + x];
        sumL += val;
        sumL2 += val * val;
        if (x + 1 < x1) {
          sumGx += Math.abs(lumaGrid[row + x + 1] - val);
        }
        if (y + 1 < y1) {
          sumGy += Math.abs(lumaGrid[row + w + x] - val);
        }
      }
    }

    const mean = sumL / n;
    const stdL = Math.sqrt(Math.max(0.0, sumL2 / n - mean * mean));
    const gx = pw > 1 ? sumGx / ((pw - 1) * ph) : 0.0;
    const gy = ph > 1 ? sumGy / (pw * (ph - 1)) : 0.0;
    const clutter = gx + gy;

    const edgeScore = clamp(100.0 - clutter * 480.0, 0.0, 100.0);
    const varScore = clamp(100.0 - Math.max(0.0, stdL - 0.03) * 260.0, 0.0, 100.0);
    const wScore = 0.65 * edgeScore + 0.35 * varScore;

    const isClock = widget.kind === "clock" || widget.label === "Clock";
    const isCalendar = widget.kind === "calendar" || widget.label === "Calendar";
    const weight = isClock || isCalendar ? 1.5 : 1.0;

    weightedSum += wScore * weight;
    totalWeight += weight;
    if (isClock) {
      clockScores.push(wScore);
    }
  }

  const widgetQuietScore = round1(
    totalWeight > 0 ? clamp(weightedSum / totalWeight, 0.0, 100.0) : 100.0,
  );
  return { widgetQuietScore, clockScores };
}

function sampleNearBlackAndGlareExact(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { oledBandingPct: number; pureBlackPct: number; lightGlarePct: number } {
  // Pixel-exact NEAREST sampling so #000000 never rings into 1..10/255
  const isPortrait = height > width;
  const maxW = isPortrait ? 360 : 640;
  const maxH = isPortrait ? 640 : 480;
  const useSample = width > maxW || height > maxH;
  const sw = useSample ? (isPortrait ? 360 : 640) : width;
  const sh = useSample ? (isPortrait ? 640 : 360) : height;

  let bandingCount = 0;
  let pureBlackCount = 0;
  let glareCount = 0;
  const total = sw * sh;

  if (!useSample) {
    for (let i = 0; i < total; i++) {
      const off = i * 4;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (mx === 0) pureBlackCount++;
      else if (mx <= 10) bandingCount++;
      if (mn >= 246) glareCount++;
    }
  } else {
    for (let y = 0; y < sh; y++) {
      const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / sh));
      const rowOff = sy * width * 4;
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / sw));
        const off = rowOff + sx * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
        const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
        if (mx === 0) pureBlackCount++;
        else if (mx <= 10) bandingCount++;
        if (mn >= 246) glareCount++;
      }
    }
  }

  const inv = 100.0 / Math.max(1, total);
  return {
    oledBandingPct: round1(bandingCount * inv),
    pureBlackPct: round1(pureBlackCount * inv),
    lightGlarePct: round1(glareCount * inv),
  };
}

function buildHygieneNotes(params: {
  theme: ThemePaletteSpec;
  layout: LayoutPreset;
  oledBandingPct: number;
  pureBlackPct: number;
  lightGlarePct: number;
  meanLuma: number;
  darkRatio: number;
  widgetQuietScore: number;
  clockScores: number[];
}): string[] {
  const {
    theme,
    layout,
    oledBandingPct,
    pureBlackPct,
    lightGlarePct,
    meanLuma,
    darkRatio,
    widgetQuietScore,
    clockScores,
  } = params;
  const notes: string[] = [];

  if (oledBandingPct >= 8.0) {
    notes.push(`OLED banding risk (${Math.round(oledBandingPct)}%)`);
  } else if (
    (theme.oledBlack && (pureBlackPct >= 15.0 || darkRatio >= 0.30) && oledBandingPct < 3.0) ||
    (theme.polarity === "dark" && darkRatio >= 0.20 && oledBandingPct < 2.0)
  ) {
    notes.push("Clean darkroom blacks");
  }

  if (lightGlarePct >= 15.0) {
    notes.push(`Bright glare (${Math.round(lightGlarePct)}%)`);
  } else if (theme.polarity === "light" && lightGlarePct < 5.0 && meanLuma >= 0.55) {
    notes.push("Soft paper highlights");
  }

  if (layout.widgets.length > 0) {
    if (clockScores.length > 0) {
      const clk = clockScores.reduce((a, b) => a + b, 0) / clockScores.length;
      if (clk >= 80.0) notes.push("Quiet clock zone");
      else if (clk < 58.0) notes.push("Busy clock zone");
    } else {
      if (widgetQuietScore >= 80.0) notes.push("Quiet widget zones");
      else if (widgetQuietScore < 58.0) notes.push("Busy widget zones");
    }
  }

  return notes;
}

// ---------------------------------------------------------------------------
// Public Wallpaper Analyzer & Fast Widget Quietness Recomputer
// ---------------------------------------------------------------------------

export interface AnalyzeImageInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
}

export interface AnalyzeOptions {
  allowSub4k?: boolean;
  computeGradedProjection?: boolean;
}

/**
 * Comprehensive perceptual OKLab wallpaper quality, sharpness, composition,
 * QD-OLED luminance hygiene, bar-legibility, widget quietness, and theme
 * conformity analyzer.
 */
export function analyzeImageData(
  input: AnalyzeImageInput,
  theme: ThemePaletteSpec,
  layout: LayoutPreset,
  opts?: AnalyzeOptions,
): QualityReport {
  const { rgba, width: w, height: h, fileSize } = input;
  const allowSub4k = opts?.allowSub4k ?? true;
  const computeGradedProjection = opts?.computeGradedProjection ?? true;

  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) {
    return {
      width: w,
      height: h,
      fileSize,
      dhash: "",
      totalScore: 0,
      qualityScore: 0,
      conformityScore: 0,
      gradedConformity: 0,
      barLegibility: 0,
      widgetQuietScore: 0,
      sharpness: 0,
      activeTileRatio: 0,
      uniqueColorBins: 0,
      meanLuma: 0,
      darkRatio: 0,
      pureBlackPct: 0,
      meanChroma: 0,
      oledBandingPct: 0,
      lightGlarePct: 0,
      rejected: true,
      rejectReason: `Invalid image buffer (${w}x${h})`,
      badges: [],
      hygieneNotes: [],
      dominantHex: [],
    };
  }

  const dhash = computeDhash(rgba, w, h);
  const ratio = w / Math.max(1, h);
  const isPortraitLayout = layout.aspectRatio === "9:19.5";
  const is4k = isPortraitLayout
    ? w >= 1440 && h >= 2880
    : w >= 3840 && h >= 2160;
  const is5k = isPortraitLayout ? h >= 4096 : w >= 5120;

  // 1. Resolution & Aspect Gate (strict rejection when allowSub4k is false)
  if (!allowSub4k) {
    if (!is4k) {
      return {
        width: w,
        height: h,
        fileSize,
        dhash,
        totalScore: 0,
        qualityScore: 0,
        conformityScore: 0,
        gradedConformity: 0,
        barLegibility: 0,
        widgetQuietScore: 0,
        sharpness: 0,
        activeTileRatio: 0,
        uniqueColorBins: 0,
        meanLuma: 0,
        darkRatio: 0,
        pureBlackPct: 0,
        meanChroma: 0,
        oledBandingPct: 0,
        lightGlarePct: 0,
        rejected: true,
        rejectReason: `Below 4K (${w}x${h})`,
        badges: [],
        hygieneNotes: [],
        dominantHex: [],
      };
    }

    const badAspect =
      layout.aspectRatio === "9:19.5"
        ? ratio < 0.35 || ratio > 0.78
        : layout.aspectRatio === "21:9"
          ? ratio < 1.85 || ratio > 2.85
          : ratio < 1.48 || ratio > 2.15;

    if (badAspect) {
      return {
        width: w,
        height: h,
        fileSize,
        dhash,
        totalScore: 0,
        qualityScore: 0,
        conformityScore: 0,
        gradedConformity: 0,
        barLegibility: 0,
        widgetQuietScore: 0,
        sharpness: 0,
        activeTileRatio: 0,
        uniqueColorBins: 0,
        meanLuma: 0,
        darkRatio: 0,
        pureBlackPct: 0,
        meanChroma: 0,
        oledBandingPct: 0,
        lightGlarePct: 0,
        rejected: true,
        rejectReason: `Bad aspect ratio (${ratio.toFixed(2)})`,
        badges: [],
        hygieneNotes: [],
        dominantHex: [],
      };
    }
  }

  const badges: string[] = [];
  if (is5k) {
    badges.push("5K+");
  } else if (is4k) {
    badges.push("4K");
  } else {
    badges.push("Sub-4K");
  }

  // 2. NEAREST exact-pixel OLED near-black banding / pure-black / glare sampling
  const { oledBandingPct, pureBlackPct, lightGlarePct } = sampleNearBlackAndGlareExact(
    rgba,
    w,
    h,
  );

  // 3. Downscale to 480x270 (or 270x480 portrait) for perceptual OKLab + composition analysis
  const isPortraitImg = h > w;
  const targetW = isPortraitImg ? 270 : 480;
  const targetH = isPortraitImg ? 480 : 270;
  const sw = w > 560 || h > 320 ? targetW : Math.max(16, w);
  const sh = w > 560 || h > 320 ? targetH : Math.max(10, h);

  const rgbaSmall = resizeRgba(rgba, w, h, sw, sh);
  const smallPixels = sw * sh;
  const labSmall = rgbaToOklabBuffer(rgbaSmall, smallPixels);

  // Extract L plane once for fast gradient / bar / widget scoring
  const lumaGrid = new Float32Array(smallPixels);
  for (let i = 0; i < smallPixels; i++) {
    lumaGrid[i] = labSmall[i * 3];
  }

  // 4. 8x5 Tile Spatial Activity (kills flat solid-color slabs & centered minimal logos)
  const tilesY = 5;
  const tilesX = 8;
  const th = Math.max(1, Math.floor(sh / tilesY));
  const tw = Math.max(1, Math.floor(sw / tilesX));
  let activeTiles = 0;
  const totalTiles = tilesY * tilesX;

  for (let ty = 0; ty < tilesY; ty++) {
    const y0 = ty * th;
    const y1 = y0 + th;
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * tw;
      const x1 = x0 + tw;
      const n = tw * th;

      let sL = 0;
      let sL2 = 0;
      let sA = 0;
      let sA2 = 0;
      let sB = 0;
      let sB2 = 0;

      for (let y = y0; y < y1; y++) {
        const rowOff = y * sw;
        for (let x = x0; x < x1; x++) {
          const pOff = (rowOff + x) * 3;
          const L = labSmall[pOff];
          const a = labSmall[pOff + 1];
          const b = labSmall[pOff + 2];
          sL += L;
          sL2 += L * L;
          sA += a;
          sA2 += a * a;
          sB += b;
          sB2 += b * b;
        }
      }

      const invN = 1.0 / n;
      const stdL = Math.sqrt(Math.max(0.0, sL2 * invN - (sL * invN) ** 2));
      const stdA = Math.sqrt(Math.max(0.0, sA2 * invN - (sA * invN) ** 2));
      const stdB = Math.sqrt(Math.max(0.0, sB2 * invN - (sB * invN) ** 2));
      if (stdL + 1.5 * stdA + 1.5 * stdB > 0.014) {
        activeTiles++;
      }
    }
  }
  const activeTileRatio = activeTiles / totalTiles;

  // 5. Quantized 12x12x12 OKLab unique color richness bins
  const binSeen = new Uint8Array(12 * 12 * 12);
  let uniqueColorBins = 0;
  for (let i = 0; i < smallPixels; i++) {
    const off = i * 3;
    const qL = clamp(Math.floor(labSmall[off] * 12), 0, 11);
    const qa = clamp(Math.floor((labSmall[off + 1] + 0.35) * 18), 0, 11);
    const qb = clamp(Math.floor((labSmall[off + 2] + 0.35) * 18), 0, 11);
    const binIdx = qL * 144 + qa * 12 + qb;
    if (binSeen[binIdx] === 0) {
      binSeen[binIdx] = 1;
      uniqueColorBins++;
    }
  }

  // 6. Native Sharpness Check (512x512 center + off-center Laplacian variance vs 2x downscale)
  const cw = Math.min(512, w);
  const ch = Math.min(512, h);
  const cx0 = clamp(Math.floor(w / 2 - cw / 2), 0, Math.max(0, w - cw));
  const cy0 = clamp(Math.floor(h / 2 - ch / 2), 0, Math.max(0, h - ch));
  const cGray = extractGrayCrop(rgba, w, h, cx0, cy0, cw, ch);
  const lapHi = laplacianVariance(cGray, cw, ch);
  const cLo = downsampleGrayHalf(cGray, cw, ch);
  const lapLo = laplacianVariance(cLo.data, cLo.w, cLo.h);

  const qx0 = clamp(Math.floor(w * 0.33 - cw / 2), 0, Math.max(0, w - cw));
  const qy0 = clamp(Math.floor(h * 0.58 - ch / 2), 0, Math.max(0, h - ch));
  const qGray = extractGrayCrop(rgba, w, h, qx0, qy0, cw, ch);
  const qLapHi = laplacianVariance(qGray, cw, ch);
  const qLo = downsampleGrayHalf(qGray, cw, ch);
  const qLapLo = laplacianVariance(qLo.data, qLo.w, qLo.h);

  const bestHi = Math.max(lapHi, qLapHi);
  const bestLo = Math.max(lapLo, qLapLo, 1e-6);
  const sharpness = Math.min(2.0, Math.sqrt(bestHi) / (Math.sqrt(bestLo) + 1e-5));

  // 7. Letterbox / uniform solid border check (top & bottom ~4.5% rows)
  const bandRows = Math.max(1, Math.round(sh * 0.045));
  const midStart = Math.min(sh - 1, Math.round(sh * 0.15));
  const midEnd = Math.max(midStart + 1, sh - midStart);

  const rgbBandStats = (yStart: number, yEnd: number) => {
    const count = Math.max(1, (yEnd - yStart) * sw * 3);
    let sum = 0.0;
    let sumSq = 0.0;
    const inv255 = 1.0 / 255.0;
    for (let y = yStart; y < yEnd; y++) {
      const row = y * sw * 4;
      for (let x = 0; x < sw; x++) {
        const off = row + x * 4;
        const r = rgbaSmall[off] * inv255;
        const g = rgbaSmall[off + 1] * inv255;
        const b = rgbaSmall[off + 2] * inv255;
        sum += r + g + b;
        sumSq += r * r + g * g + b * b;
      }
    }
    const mean = sum / count;
    const std = Math.sqrt(Math.max(0.0, sumSq / count - mean * mean));
    return { mean, std };
  };

  const topStats = rgbBandStats(0, bandRows);
  const botStats = rgbBandStats(sh - bandRows, sh);
  const midStats = rgbBandStats(midStart, midEnd);

  let letterboxPen = 0.0;
  if (
    !theme.oledBlack &&
    topStats.std < 0.002 &&
    botStats.std < 0.002 &&
    midStats.std > 0.10 &&
    (topStats.mean < 0.01 || topStats.mean > 0.99)
  ) {
    letterboxPen = 18.0;
  }

  // 8. Palette conformity, Bar-edge legibility & Widget safe-zone quietness
  const { conformity: conformityScore, meanLuma, darkRatio, meanChroma, dominantHex } =
    scorePaletteConformity(labSmall, smallPixels, theme);

  const barLegibility = scoreBarEdgeLegibilityFromL(lumaGrid, sw, sh, layout, theme.polarity);
  const { widgetQuietScore, clockScores } = scoreWidgetQuietnessFromL(lumaGrid, sw, sh, layout);

  const hygieneNotes = buildHygieneNotes({
    theme,
    layout,
    oledBandingPct,
    pureBlackPct,
    lightGlarePct,
    meanLuma,
    darkRatio,
    widgetQuietScore,
    clockScores,
  });

  // 9. Compression density & flat-slab rejection
  const megapixels = (w * h) / 1_000_000.0;
  const kbPerMp = fileSize > 0 ? fileSize / 1024.0 / Math.max(1.0, megapixels) : 0.0;
  const mime = (input.mimeType ?? "").toLowerCase();
  const isJpeg = mime.includes("jpeg") || mime.includes("jpg");
  const isLossy = isJpeg || mime.includes("webp");

  const minTiles = theme.oledBlack ? 0.24 : 0.42;
  const isFlatSlab =
    (activeTileRatio < minTiles && uniqueColorBins < 22) ||
    (!theme.oledBlack && activeTileRatio < 0.40 && fileSize > 0 && kbPerMp < 28.0);

  if (isFlatSlab) {
    return {
      width: w,
      height: h,
      fileSize,
      dhash,
      totalScore: 12.0,
      qualityScore: 10.0,
      conformityScore: round1(conformityScore),
      gradedConformity: round1(conformityScore),
      barLegibility,
      widgetQuietScore,
      sharpness: round2(sharpness),
      activeTileRatio: round2(activeTileRatio),
      uniqueColorBins,
      meanLuma: round3(meanLuma),
      darkRatio: round3(darkRatio),
      pureBlackPct,
      meanChroma: round3(meanChroma),
      oledBandingPct,
      lightGlarePct,
      rejected: true,
      rejectReason: `Flat/minimal logo slab (tiles=${activeTileRatio.toFixed(2)}, bins=${uniqueColorBins})`,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

  if (isJpeg && fileSize > 0 && kbPerMp < 42.0 && !theme.oledBlack) {
    return {
      width: w,
      height: h,
      fileSize,
      dhash,
      totalScore: 15.0,
      qualityScore: 15.0,
      conformityScore: round1(conformityScore),
      gradedConformity: round1(conformityScore),
      barLegibility,
      widgetQuietScore,
      sharpness: round2(sharpness),
      activeTileRatio: round2(activeTileRatio),
      uniqueColorBins,
      meanLuma: round3(meanLuma),
      darkRatio: round3(darkRatio),
      pureBlackPct,
      meanChroma: round3(meanChroma),
      oledBandingPct,
      lightGlarePct,
      rejected: true,
      rejectReason: `Heavily compressed JPEG (${Math.round(kbPerMp)} KB/MP)`,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

  // 10. Technical / Aesthetic Quality Score
  let densityScore: number;
  if (isLossy && fileSize > 0) {
    if (theme.oledBlack && kbPerMp >= 45.0) {
      densityScore = 88.0;
    } else {
      densityScore = clamp(50.0 + ((kbPerMp - 35.0) / 85.0) * 38.0, 35.0, 90.0);
    }
  } else {
    densityScore = 88.0;
  }

  const tileScore = clamp(
    (activeTileRatio / (theme.oledBlack ? 0.45 : 0.78)) * 95.0,
    20.0,
    100.0,
  );
  const richnessScore = clamp(25.0 + Math.log1p(uniqueColorBins) * 19.5, 25.0, 100.0);
  const sharpScore = clamp(48.0 + sharpness * 52.0, 40.0, 100.0);
  const resBonus = is5k ? 6.0 : is4k ? 3.0 : 0.0;

  const qualityScore = clamp(
    0.14 * densityScore +
      0.34 * tileScore +
      0.28 * richnessScore +
      0.24 * sharpScore +
      resBonus -
      letterboxPen,
    0.0,
    100.0,
  );

  // 11. Projected Post-Grade Conformity via OKLab 3D-LUT
  let gradedConformity = conformityScore;
  if (computeGradedProjection) {
    const lut = buildOklabLut(theme.palette, {
      gridSize: 33,
      strength: theme.gradeStrength,
      preserveLuminance: theme.preserveLuminance,
      protectHighlights: theme.protectHighlights,
      oledBlack: theme.oledBlack,
    });
    const gradedRgb = applyLutTrilinearRgb(rgbaSmall, sw, sh, lut, 33, {
      oledBlack: theme.oledBlack,
    });
    const gradedLab = rgbFloatToOklabBuffer(gradedRgb, smallPixels);
    gradedConformity = scorePaletteConformity(gradedLab, smallPixels, theme).conformity;
  }

  // 12. Combined Score & Badges
  const totalScore = clamp(
    0.42 * qualityScore + 0.44 * conformityScore + 0.14 * barLegibility,
    0.0,
    100.0,
  );

  if (theme.oledBlack && darkRatio >= 0.40) {
    badges.push("OLED Black");
  }
  if (conformityScore >= 82.0) {
    badges.push("Exact Match");
  } else if (gradedConformity >= 82.0 && gradedConformity - conformityScore >= 10.0) {
    badges.push("Gradeable");
  }

  return {
    width: w,
    height: h,
    fileSize,
    dhash,
    totalScore: round1(totalScore),
    qualityScore: round1(qualityScore),
    conformityScore: round1(conformityScore),
    gradedConformity: round1(gradedConformity),
    barLegibility,
    widgetQuietScore,
    sharpness: round2(sharpness),
    activeTileRatio: round2(activeTileRatio),
    uniqueColorBins,
    meanLuma: round3(meanLuma),
    darkRatio: round3(darkRatio),
    pureBlackPct,
    meanChroma: round3(meanChroma),
    oledBandingPct,
    lightGlarePct,
    rejected: false,
    rejectReason: "",
    badges,
    hygieneNotes,
    dominantHex,
  };
}

/**
 * Fast recalculation of widget safe-zone quietness and bar-edge legibility
 * when the user switches desktop layouts or drags widget boxes interactively.
 */
export function recomputeWidgetQuietScore(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  layout: LayoutPreset,
): { widgetQuietScore: number; barLegibility: number } {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { widgetQuietScore: 100.0, barLegibility: 100.0 };
  }

  const isPortrait = height > width;
  const sw = width > 560 || height > 320 ? (isPortrait ? 270 : 480) : Math.max(16, width);
  const sh = width > 560 || height > 320 ? (isPortrait ? 480 : 270) : Math.max(10, height);
  const small = resizeRgba(rgba, width, height, sw, sh);
  const count = sw * sh;
  const lumaGrid = new Float32Array(count);
  const inv255 = 1.0 / 255.0;

  let sumL = 0.0;
  for (let i = 0; i < count; i++) {
    const off = i * 4;
    const [L] = srgbToOklab(small[off] * inv255, small[off + 1] * inv255, small[off + 2] * inv255);
    lumaGrid[i] = L;
    sumL += L;
  }

  const inferredPolarity: Polarity = sumL / Math.max(1, count) >= 0.54 ? "light" : "dark";
  const { widgetQuietScore } = scoreWidgetQuietnessFromL(lumaGrid, sw, sh, layout);
  const barLegibility = scoreBarEdgeLegibilityFromL(lumaGrid, sw, sh, layout, inferredPolarity);

  return { widgetQuietScore, barLegibility };
}
