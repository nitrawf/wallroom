import type {
  AiSubScores,
  ForensicsReport,
  LayoutPreset,
  LearnedThresholds,
  MediaProfile,
  MediaProfileFilter,
  Polarity,
  ProvenanceInfo,
  ProviderId,
  QualityReport,
  RejectGateId,
  ThemePaletteSpec,
  ToneFilter,
} from "./types";
import { inspectImageForensics } from "./forensics";
import { classifyResolutionTier } from "./resolution";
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

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

// ---------------------------------------------------------------------------
// Per-Profile Default Curator Thresholds
// ---------------------------------------------------------------------------

const PROFILE_DEFAULT_THRESHOLDS: Record<MediaProfile, LearnedThresholds> = {
  photo: { sharpnessMin: 0.54, blockinessMax: 1.32, aiSlopMax: 72, kbPerMpMin: 45 },
  anime: { sharpnessMin: 0.38, blockinessMax: 1.28, aiSlopMax: 84, kbPerMpMin: 26 },
  art: { sharpnessMin: 0.30, blockinessMax: 1.28, aiSlopMax: 82, kbPerMpMin: 35 },
  digital: { sharpnessMin: 0.35, blockinessMax: 1.25, aiSlopMax: 82, kbPerMpMin: 0 },
};

/**
 * Return the default calibratable gate thresholds for a given media profile.
 */
export function getDefaultThresholdsForProfile(profile: MediaProfile): LearnedThresholds {
  return { ...PROFILE_DEFAULT_THRESHOLDS[profile] };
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
// Internal Image Resampling & Native Crop Extraction
// ---------------------------------------------------------------------------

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

export interface NativeCropBuffer {
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
  x0: number;
  y0: number;
}

export interface CropRect {
  x0: number;
  y0: number;
  cw: number;
  ch: number;
}

function extractRgbaSubcrop(
  rgba: Uint8ClampedArray,
  fullW: number,
  x0: number,
  y0: number,
  cw: number,
  ch: number,
): Uint8ClampedArray {
  if (x0 === 0 && y0 === 0 && cw === fullW && rgba.length >= cw * ch * 4) {
    return rgba.subarray(0, cw * ch * 4);
  }
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcOff = ((y0 + y) * fullW + x0) * 4;
    out.set(rgba.subarray(srcOff, srcOff + cw * 4), y * cw * 4);
  }
  return out;
}

function rgbaBufferToGray01(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const n = w * h;
  const gray = new Float32Array(n);
  const inv255 = 1.0 / 255.0;
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    gray[i] = (0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]) * inv255;
  }
  return gray;
}

// ---------------------------------------------------------------------------
// 8x5 Tile Spatial Activity & Saliency-Guided 3-Crop Selection
// ---------------------------------------------------------------------------

function computeTileActivityGrid(
  labSmall: Float32Array,
  sw: number,
  sh: number,
  tilesX = 8,
  tilesY = 5,
): { tileActivities: Float32Array; activeTileRatio: number } {
  const th = Math.max(1, Math.floor(sh / tilesY));
  const tw = Math.max(1, Math.floor(sw / tilesX));
  const totalTiles = tilesY * tilesX;
  const tileActivities = new Float32Array(totalTiles);
  let activeTiles = 0;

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
      const activity = stdL + 1.5 * stdA + 1.5 * stdB;
      tileActivities[ty * tilesX + tx] = activity;
      if (activity > 0.014) {
        activeTiles++;
      }
    }
  }

  return { tileActivities, activeTileRatio: activeTiles / totalTiles };
}

/**
 * Pick center crop + top-2 highest-activity tiles from the 8x5 saliency grid
 * (with spatial separation and rule-of-thirds fallback) so off-center focal
 * subjects are always sampled at native 1:1 resolution.
 */
export function selectSalientCropRects(
  tileActivities: Float32Array,
  tilesX: number,
  tilesY: number,
  fullW: number,
  fullH: number,
  cropSize = 512,
): CropRect[] {
  const cw = Math.min(cropSize, fullW);
  const ch = Math.min(cropSize, fullH);
  const rects: CropRect[] = [];
  const anchors: Array<[number, number]> = [];
  const seen = new Set<string>();

  const tryAddAnchor = (fx: number, fy: number, minSep: number): boolean => {
    for (const [ax, ay] of anchors) {
      if (Math.hypot(fx - ax, fy - ay) < minSep) {
        return false;
      }
    }
    const x0 = clamp(Math.floor(fullW * fx - cw / 2), 0, Math.max(0, fullW - cw));
    const y0 = clamp(Math.floor(fullH * fy - ch / 2), 0, Math.max(0, fullH - ch));
    const key = `${x0},${y0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    anchors.push([fx, fy]);
    rects.push({ x0, y0, cw, ch });
    return true;
  };

  // Always include center crop first
  tryAddAnchor(0.5, 0.5, 0.0);

  // Rank tiles by descending spatial activity
  const tileOrder: number[] = [];
  for (let i = 0; i < tileActivities.length; i++) {
    tileOrder.push(i);
  }
  tileOrder.sort((a, b) => tileActivities[b] - tileActivities[a]);

  for (const idx of tileOrder) {
    if (rects.length >= 3) break;
    if (tileActivities[idx] < 0.004) break;
    const ty = Math.floor(idx / tilesX);
    const tx = idx % tilesX;
    const fx = (tx + 0.5) / tilesX;
    const fy = (ty + 0.5) / tilesY;
    tryAddAnchor(fx, fy, 0.14);
  }

  // Fallback rule-of-thirds anchors if fewer than 3 distinct crops were selected
  if (rects.length < 3) {
    tryAddAnchor(0.33, 0.56, 0.08);
  }
  if (rects.length < 3) {
    tryAddAnchor(0.67, 0.44, 0.08);
  }

  return rects;
}

/**
 * Convenience helper for worker/OffscreenCanvas pipelines: computes the 8x5
 * saliency grid from the downscaled RGBA preview and returns the 3 native crop
 * rectangles to draw from the ImageBitmap.
 */
export function computeSalientCropRectsFromSmall(
  smallRgba: Uint8ClampedArray,
  smallW: number,
  smallH: number,
  fullW: number,
  fullH: number,
  cropSize = 512,
): CropRect[] {
  const labSmall = rgbaToOklabBuffer(smallRgba, smallW * smallH);
  const { tileActivities } = computeTileActivityGrid(labSmall, smallW, smallH, 8, 5);
  return selectSalientCropRects(tileActivities, 8, 5, fullW, fullH, cropSize);
}

// ---------------------------------------------------------------------------
// Immerkær Noise Floor, Multi-Zone Sharpness, Blockiness & FFT Resampling
// ---------------------------------------------------------------------------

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

/**
 * Immerkær (1996) 3x3 flat-patch noise floor estimator on a native crop.
 * Evaluates kernel [1,-2,1; -2,4,-2; 1,-2,1] across 16x16 patches, keeping the
 * calmest 40% of patches by edge energy and taking their median noise std.
 */
function computeNoiseFloorLap(gray: Float32Array, w: number, h: number): number {
  if (w < 18 || h < 18) return 0.0;
  const patchSize = 16;
  const patchesX = Math.floor((w - 2) / patchSize);
  const patchesY = Math.floor((h - 2) / patchSize);
  if (patchesX <= 0 || patchesY <= 0) return 0.0;

  const patches: Array<{ edgeEnergy: number; sigma: number; clipped: boolean }> = [];
  const immScale = Math.sqrt(Math.PI * 0.5) / 6.0;

  for (let py = 0; py < patchesY; py++) {
    const yStart = 1 + py * patchSize;
    const yEnd = Math.min(h - 1, yStart + patchSize);
    for (let px = 0; px < patchesX; px++) {
      const xStart = 1 + px * patchSize;
      const xEnd = Math.min(w - 1, xStart + patchSize);
      let immSum = 0.0;
      let gradSum = 0.0;
      let valSum = 0.0;
      let valSqSum = 0.0;
      let count = 0;

      for (let y = yStart; y < yEnd; y++) {
        const row = y * w;
        const prev = row - w;
        const next = row + w;
        for (let x = xStart; x < xEnd; x++) {
          const v = gray[row + x];
          valSum += v;
          valSqSum += v * v;
          const n =
            gray[prev + x - 1] -
            2.0 * gray[prev + x] +
            gray[prev + x + 1] -
            2.0 * gray[row + x - 1] +
            4.0 * v -
            2.0 * gray[row + x + 1] +
            gray[next + x - 1] -
            2.0 * gray[next + x] +
            gray[next + x + 1];
          immSum += Math.abs(n);
          gradSum += Math.abs(gray[row + x + 1] - v) + Math.abs(gray[next + x] - v);
          count++;
        }
      }

      if (count > 0) {
        const mean = valSum / count;
        const std = Math.sqrt(Math.max(0.0, valSqSum / count - mean * mean));
        const clipped = (mean >= 0.97 || mean <= 0.03) && std < 0.002;
        patches.push({
          edgeEnergy: gradSum / count,
          sigma: (immSum / count) * immScale,
          clipped,
        });
      }
    }
  }

  if (patches.length === 0) return 0.0;

  const nonClipped = patches.filter((p) => !p.clipped);
  const pool = nonClipped.length >= 4 ? nonClipped : patches;
  pool.sort((a, b) => a.edgeEnergy - b.edgeEnergy);
  const calmCount = Math.max(1, Math.min(pool.length, Math.max(4, Math.floor(pool.length * 0.4))));
  const sigmas = new Float64Array(calmCount);
  for (let i = 0; i < calmCount; i++) {
    sigmas[i] = pool[i].sigma;
  }
  sigmas.sort();
  return sigmas[calmCount >> 1];
}

interface SharpnessCropZone {
  rgba: Uint8ClampedArray;
  gray: Float32Array;
  x0: number;
  y0: number;
  cw: number;
  ch: number;
  lapHi: number;
  lapLo: number;
  noiseFloor: number;
  ratio: number;
}

function evaluateCropZones(
  crops: NativeCropBuffer[],
  fullW: number,
  fullH: number,
): {
  sharpness: number;
  noiseFloorLap: number;
  centralCrop: SharpnessCropZone;
  bestCrop: SharpnessCropZone;
  zones: SharpnessCropZone[];
} {
  const zones: SharpnessCropZone[] = [];
  // True ~2x linear / ~4x area oversampled (>6.8K) originals naturally show softer 1:1 sensor/lens MTF
  // while remaining razor-sharp when downsampled to 4K (~w/2 x h/2 >= 3400x1900).
  const isOversampled8kClass = fullW >= 6800 && fullH >= 3800;

  for (const crop of crops) {
    const gray = rgbaBufferToGray01(crop.rgba, crop.w, crop.h);
    const lapHi = laplacianVariance(gray, crop.w, crop.h);
    const lo = downsampleGrayHalf(gray, crop.w, crop.h);
    const lapLo = laplacianVariance(lo.data, lo.w, lo.h);
    const noiseFloor = computeNoiseFloorLap(gray, crop.w, crop.h);

    // Subtract flat-patch white noise variance when noise floor exceeds ~1.5 LSB
    let adjLapHi = lapHi;
    let adjLapLo = lapLo;
    if (noiseFloor > 0.006) {
      const noiseVar = noiseFloor * noiseFloor;
      adjLapHi = Math.max(0.0, lapHi - Math.min(lapHi * 0.55, 14.0 * noiseVar));
      adjLapLo = Math.max(0.0, lapLo - Math.min(lapLo * 0.35, 3.5 * noiseVar));
    }

    const ratio1x = Math.min(2.0, Math.sqrt(adjLapHi) / (Math.sqrt(adjLapLo) + 1e-5));
    let ratio = ratio1x;

    // Only promote oversampled 8K-class photos whose 1:1 ratio already rules out blurry 2x/4x upscaling (>= 0.46)
    if (isOversampled8kClass && crop.w >= 128 && crop.h >= 128 && ratio1x >= 0.46) {
      const qtr = downsampleGrayHalf(lo.data, lo.w, lo.h);
      const lapQtr = laplacianVariance(qtr.data, qtr.w, qtr.h);
      let adjLapQtr = lapQtr;
      if (noiseFloor > 0.006) {
        const noiseVar = noiseFloor * noiseFloor;
        adjLapQtr = Math.max(0.0, lapQtr - Math.min(lapQtr * 0.2, 0.85 * noiseVar));
      }
      const ratioHalf = Math.min(2.0, Math.sqrt(adjLapLo) / (Math.sqrt(adjLapQtr) + 1e-5));
      if (ratioHalf >= 0.65) {
        ratio = Math.max(ratio1x, Math.min(ratioHalf * 0.92, ratio1x + 0.25));
      }
    }

    zones.push({
      rgba: crop.rgba,
      gray,
      x0: crop.x0,
      y0: crop.y0,
      cw: crop.w,
      ch: crop.h,
      lapHi,
      lapLo,
      noiseFloor,
      ratio,
    });
  }

  const centralCrop = zones[0];
  let maxLo = 0.0;
  for (const z of zones) {
    if (z.lapLo > maxLo) maxLo = z.lapLo;
  }

  let bestCrop = centralCrop;
  if (maxLo >= 1e-6) {
    const minActiveLo = Math.max(1e-6, maxLo * 0.12);
    let bestRatio = -1.0;
    for (const z of zones) {
      if (z.lapLo >= minActiveLo && z.ratio > bestRatio) {
        bestRatio = z.ratio;
        bestCrop = z;
      }
    }
  } else {
    for (const z of zones) {
      if (z.ratio > bestCrop.ratio) {
        bestCrop = z;
      }
    }
  }

  // Median noise floor across crops for stable profile classification
  const nfVals = zones.map((z) => z.noiseFloor).sort((a, b) => a - b);
  const noiseFloorLap = nfVals[nfVals.length >> 1] ?? 0.0;

  return {
    sharpness: clamp(bestCrop.ratio, 0.0, 2.0),
    noiseFloorLap: round4(noiseFloorLap),
    centralCrop,
    bestCrop,
    zones,
  };
}

// ---------------------------------------------------------------------------
// Multi-Period Luma JPEG Block-Grid Scanner (P in [8, 12, 16, 24])
// ---------------------------------------------------------------------------

function measureCropBlockiness(crop: SharpnessCropZone): {
  ratio: number;
  activity: number;
} {
  const { gray, x0, y0, cw, ch } = crop;
  if (cw < 64 || ch < 64) {
    return { ratio: 1.0, activity: 0.0 };
  }

  let boundarySum = 0.0;
  let boundaryCount = 0;
  let interiorSum = 0.0;
  let interiorCount = 0;

  for (let y = 0; y < ch; y++) {
    const row = y * cw;
    for (let x = 1; x < cw; x++) {
      const diff = Math.abs(gray[row + x] - gray[row + x - 1]);
      if ((x0 + x) % 8 === 0) {
        boundarySum += diff;
        boundaryCount++;
      } else {
        interiorSum += diff;
        interiorCount++;
      }
    }
  }

  for (let y = 1; y < ch; y++) {
    const row = y * cw;
    const prevRow = (y - 1) * cw;
    const isBoundaryY = (y0 + y) % 8 === 0;
    for (let x = 0; x < cw; x++) {
      const diff = Math.abs(gray[row + x] - gray[prevRow + x]);
      if (isBoundaryY) {
        boundarySum += diff;
        boundaryCount++;
      } else {
        interiorSum += diff;
        interiorCount++;
      }
    }
  }

  const boundaryMean = boundaryCount > 0 ? boundarySum / boundaryCount : 0.0;
  const interiorMean = interiorCount > 0 ? interiorSum / interiorCount : 0.0;
  const activity = boundaryMean + interiorMean;

  if (activity < 0.0025) {
    return { ratio: 1.0, activity };
  }

  const ratio = clamp((boundaryMean + 0.0025) / (interiorMean + 0.0025), 0.5, 5.0);
  return { ratio, activity };
}

function scanMultiPeriodBlockGrid(crop: SharpnessCropZone): {
  bestP8: number;
  upscaledBlockPeriod?: number;
} {
  const { gray, x0, y0, cw, ch } = crop;
  if (cw < 96 || ch < 96) {
    return { bestP8: 1.0 };
  }

  const colDiff = new Float64Array(cw);
  const invH = 1.0 / ch;
  let colMean = 0.0;
  for (let x = 1; x < cw; x++) {
    let s = 0.0;
    for (let y = 0; y < ch; y++) {
      const idx = y * cw + x;
      s += Math.abs(gray[idx] - gray[idx - 1]);
    }
    const m = s * invH;
    colDiff[x] = m;
    colMean += m;
  }
  colMean /= Math.max(1, cw - 1);

  const rowDiff = new Float64Array(ch);
  const invW = 1.0 / cw;
  let rowMean = 0.0;
  for (let y = 1; y < ch; y++) {
    const row = y * cw;
    const prev = row - cw;
    let s = 0.0;
    for (let x = 0; x < cw; x++) {
      s += Math.abs(gray[row + x] - gray[prev + x]);
    }
    const m = s * invW;
    rowDiff[y] = m;
    rowMean += m;
  }
  rowMean /= Math.max(1, ch - 1);

  if (colMean + rowMean < 0.0025) {
    return { bestP8: 1.0 };
  }

  const iqm = (arr: number[]): number => {
    if (arr.length === 0) return 0.0;
    arr.sort((a, b) => a - b);
    const lo = Math.floor(arr.length * 0.25);
    const hi = Math.max(lo + 1, Math.ceil(arr.length * 0.75));
    let s = 0.0;
    for (let i = lo; i < hi; i++) s += arr[i];
    return s / (hi - lo);
  };

  const measurePeriod = (
    period: number,
  ): { score: number; bestRx: number; bestRy: number; bestRidgeX: number; bestRidgeY: number } => {
    let bestRx = 0.0;
    let bestRy = 0.0;
    let bestRidgeX = 0.0;
    let bestRidgeY = 0.0;

    for (let phi = 0; phi < period; phi++) {
      const bValsX: number[] = [];
      const iValsX: number[] = [];
      let ridgeHitsX = 0;
      let ridgeTotalX = 0;
      for (let x = 1; x < cw; x++) {
        if ((x0 + x) % period === phi) {
          bValsX.push(colDiff[x]);
          if (x >= 3 && x < cw - 2) {
            ridgeTotalX++;
            const neigh = 0.5 * (colDiff[x - 2] + colDiff[x + 2]);
            if (colDiff[x] > neigh * 1.15 + 0.001) {
              ridgeHitsX++;
            }
          }
        } else {
          iValsX.push(colDiff[x]);
        }
      }
      if (bValsX.length >= 6 && iValsX.length >= 16) {
        const rx = (iqm(bValsX) + 0.0015) / (iqm(iValsX) + 0.0015);
        if (rx > bestRx) {
          bestRx = rx;
          bestRidgeX = ridgeTotalX > 0 ? ridgeHitsX / ridgeTotalX : 0.0;
        }
      }

      const bValsY: number[] = [];
      const iValsY: number[] = [];
      let ridgeHitsY = 0;
      let ridgeTotalY = 0;
      for (let y = 1; y < ch; y++) {
        if ((y0 + y) % period === phi) {
          bValsY.push(rowDiff[y]);
          if (y >= 3 && y < ch - 2) {
            ridgeTotalY++;
            const neigh = 0.5 * (rowDiff[y - 2] + rowDiff[y + 2]);
            if (rowDiff[y] > neigh * 1.15 + 0.001) {
              ridgeHitsY++;
            }
          }
        } else {
          iValsY.push(rowDiff[y]);
        }
      }
      if (bValsY.length >= 6 && iValsY.length >= 16) {
        const ry = (iqm(bValsY) + 0.0015) / (iqm(iValsY) + 0.0015);
        if (ry > bestRy) {
          bestRy = ry;
          bestRidgeY = ridgeTotalY > 0 ? ridgeHitsY / ridgeTotalY : 0.0;
        }
      }
    }

    return {
      score: clamp(0.5 * (bestRx + bestRy), 0.5, 5.0),
      bestRx,
      bestRy,
      bestRidgeX,
      bestRidgeY,
    };
  };

  const p8 = measurePeriod(8);
  const candidates: Array<{
    p: number;
    res: { score: number; bestRx: number; bestRy: number; bestRidgeX: number; bestRidgeY: number };
  }> = [
    { p: 12, res: measurePeriod(12) },
    { p: 16, res: measurePeriod(16) },
    { p: 24, res: measurePeriod(24) },
  ];

  let bestPeriod: number | undefined;
  let bestScore = 0.0;
  for (const c of candidates) {
    if (
      c.res.score > 1.22 &&
      c.res.bestRx > 1.12 &&
      c.res.bestRy > 1.12 &&
      c.res.bestRidgeX >= 0.52 &&
      c.res.bestRidgeY >= 0.52 &&
      c.res.score > p8.score + 0.10 &&
      c.res.score > bestScore
    ) {
      bestScore = c.res.score;
      bestPeriod = c.p;
    }
  }

  return { bestP8: p8.score, upscaledBlockPeriod: bestPeriod };
}

function computeBlockinessAndPeriod(
  centralCrop: SharpnessCropZone,
  bestCrop: SharpnessCropZone,
  w: number,
  h: number,
): { blockinessRatio: number; upscaledBlockPeriod?: number } {
  if (Math.max(w, h) < 256) {
    return { blockinessRatio: 1.0 };
  }

  const centerStats = measureCropBlockiness(centralCrop);
  const targetCrop =
    centerStats.activity < 0.003 && bestCrop !== centralCrop ? bestCrop : centralCrop;
  const blockinessRatio = round3(
    targetCrop === centralCrop ? centerStats.ratio : measureCropBlockiness(targetCrop).ratio,
  );
  const multi = scanMultiPeriodBlockGrid(targetCrop);

  return {
    blockinessRatio,
    upscaledBlockPeriod: multi.upscaledBlockPeriod,
  };
}

// ---------------------------------------------------------------------------
// Gallagher / Kirchner 1D 512-pt Radix-2 FFT Resampling Detector
// ---------------------------------------------------------------------------

function fft1dRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2.0 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wr = 1.0;
      let wi = 0.0;
      for (let j = 0; j < half; j++) {
        const u = i + j;
        const v = u + half;
        const vr = re[v] * wr - im[v] * wi;
        const vi = re[v] * wi + im[v] * wr;
        re[v] = re[u] - vr;
        im[v] = im[u] - vi;
        re[u] += vr;
        im[u] += vi;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

function computeProfileFftSnr(profile: Float64Array, n: number): number {
  let mean = 0.0;
  for (let i = 0; i < n; i++) mean += profile[i];
  mean /= n;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const denom = Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    const hann = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / denom));
    re[i] = (profile[i] - mean) * hann;
  }

  fft1dRadix2(re, im);

  const half = n >> 1;
  const mag = new Float64Array(half + 1);
  for (let k = 1; k <= half; k++) {
    mag[k] = Math.hypot(re[k], im[k]);
  }
  // Nyquist bin has single-sided real energy (2x interior bins) -> normalize by 0.5
  mag[half] *= 0.5;

  const step8 = n >> 3; // N/8 native 8x8 JPEG grid fundamental
  const isNearMult8 = (k: number): boolean => {
    for (let m = 1; m <= 4; m++) {
      if (Math.abs(k - m * step8) <= 1) return true;
    }
    return false;
  };

  // Exclude DC & low-frequency 1/f macro scene envelope (wavelengths > 16px, k < N/16)
  // while keeping all Gallagher/Kirchner resampling periodicities (1.07x..16x) in [kMin..N/2]
  const kMin = Math.max(8, n >> 4);
  const bgVals: number[] = [];
  for (let k = kMin; k < half; k++) {
    if (!isNearMult8(k)) {
      bgVals.push(mag[k]);
    }
  }
  if (bgVals.length < 16) return 0.0;
  bgVals.sort((a, b) => a - b);
  const median = bgVals[bgVals.length >> 1];
  if (median < 1e-7) return 0.0;

  // Estimate native 8x8 JPEG grid fundamental peak around N/8
  const jpegFundPeak = Math.max(
    mag[Math.max(1, step8 - 1)],
    mag[step8],
    mag[Math.min(half, step8 + 1)],
  );
  const hasJpegGrid = jpegFundPeak > 3.0 * median;

  let maxPeak = 0.0;
  for (let k = kMin; k <= half; k++) {
    // Always mask odd multiples of N/8 (N/8, 3*N/8) — native 8x8 JPEG block grid
    if (Math.abs(k - step8) <= 1 || Math.abs(k - 3 * step8) <= 1) {
      continue;
    }
    // For N/4 (4x upscale) and N/2 (2x upscale), mask ONLY when explained by an 8x8 JPEG grid
    if (Math.abs(k - 2 * step8) <= 1 || Math.abs(k - half) <= 1) {
      if (hasJpegGrid && mag[k] <= 2.4 * jpegFundPeak) {
        continue;
      }
    }
    if (mag[k] > maxPeak) {
      maxPeak = mag[k];
    }
  }

  return maxPeak / median;
}

function computeResamplingSpikeSnr(crop: SharpnessCropZone): number {
  const { gray, cw, ch } = crop;
  const pickPow2 = (len: number): number =>
    len >= 512 ? 512 : len >= 256 ? 256 : len >= 128 ? 128 : 0;

  const nx = pickPow2(cw);
  const ny = pickPow2(ch);
  let bestSnr = 0.0;

  if (nx >= 128 && ch >= 32) {
    const p2x = new Float64Array(nx);
    const p1x = new Float64Array(nx);
    const invH = 1.0 / ch;
    for (let x = 1; x < nx - 1; x++) {
      let s2 = 0.0;
      let s1 = 0.0;
      for (let y = 0; y < ch; y++) {
        const idx = y * cw + x;
        const c = gray[idx];
        const l = gray[idx - 1];
        const r = gray[idx + 1];
        s2 += Math.abs(l - 2.0 * c + r);
        s1 += Math.abs(c - l);
      }
      p2x[x] = s2 * invH;
      p1x[x] = s1 * invH;
    }
    p2x[0] = p2x[1];
    p2x[nx - 1] = p2x[nx - 2];
    p1x[0] = p1x[1];
    p1x[nx - 1] = p1x[nx - 2];

    bestSnr = Math.max(
      bestSnr,
      computeProfileFftSnr(p2x, nx),
      computeProfileFftSnr(p1x, nx),
    );
  }

  if (ny >= 128 && cw >= 32) {
    const p2y = new Float64Array(ny);
    const p1y = new Float64Array(ny);
    const invW = 1.0 / cw;
    for (let y = 1; y < ny - 1; y++) {
      const row = y * cw;
      const prev = row - cw;
      const next = row + cw;
      let s2 = 0.0;
      let s1 = 0.0;
      for (let x = 0; x < cw; x++) {
        const c = gray[row + x];
        const u = gray[prev + x];
        const d = gray[next + x];
        s2 += Math.abs(u - 2.0 * c + d);
        s1 += Math.abs(c - u);
      }
      p2y[y] = s2 * invW;
      p1y[y] = s1 * invW;
    }
    p2y[0] = p2y[1];
    p2y[ny - 1] = p2y[ny - 2];
    p1y[0] = p1y[1];
    p1y[ny - 1] = p1y[ny - 2];

    bestSnr = Math.max(
      bestSnr,
      computeProfileFftSnr(p2y, ny),
      computeProfileFftSnr(p1y, ny),
    );
  }

  return round1(clamp(bestSnr, 0.0, 200.0));
}

// ---------------------------------------------------------------------------
// Edge Overshoot / Ringing Halo & Anime Mosquito-Noise Score (0..100)
// ---------------------------------------------------------------------------

function computeEdgeRingingScore(crop: SharpnessCropZone): number {
  const { gray, cw, ch } = crop;
  if (cw < 64 || ch < 64) return 0.0;

  // Component A: Non-monotonic overshoot/undershoot at +-1..2px on strong step edges
  // Component B: Same-side 2..5px edge-ring mosquito buzz vs 6..10px calm plateau
  let stepEdgeCount = 0;
  let overshootEdgeCount = 0;
  let overshootSum = 0.0;

  let calmSideCount = 0;
  let mosquitoSideCount = 0;
  let mosquitoExcessSum = 0.0;
  let mosquitoRatioSum = 0.0;

  const evalScanlineAtEdge = (
    sample: (offset: number) => number,
  ) => {
    // Edge sits between offset 0 and +1 (|sample(1) - sample(0)| >= 0.14)
    // Negative side: near = -5..-2, far = -11..-6, shoulder = -2..0
    // Positive side: shoulder = 1..3, near = 3..6, far = 7..12

    // --- Component B: Same-side mosquito check (negative side) ---
    let negFarMin = 1.0;
    let negFarMax = 0.0;
    let negFarSum = 0.0;
    let negFarHf = 0.0;
    for (let k = -11; k <= -6; k++) {
      const v = sample(k);
      if (v < negFarMin) negFarMin = v;
      if (v > negFarMax) negFarMax = v;
      negFarSum += v;
      negFarHf += Math.abs(v - 0.5 * (sample(k - 1) + sample(k + 1)));
    }
    const negFarMean = negFarSum / 6.0;
    negFarHf /= 6.0;
    const negFarCalm = negFarMax - negFarMin < 0.028 && negFarHf < 0.003;

    if (negFarCalm) {
      let negNearHf = 0.0;
      let negNearSum = 0.0;
      let negNearMin = 1.0;
      let negNearMax = 0.0;
      let negNearMaxStep = 0.0;
      let negOscCount = 0;
      let negOuterOsc = false;
      let negReversals = 0;
      let negPrevSign = 0;
      for (let k = -5; k <= -2; k++) {
        const v = sample(k);
        const l = sample(k - 1);
        const r = sample(k + 1);
        negNearSum += v;
        if (v < negNearMin) negNearMin = v;
        if (v > negNearMax) negNearMax = v;
        const localHf = Math.abs(v - 0.5 * (l + r));
        negNearHf += localHf;
        if (localHf >= 0.005) {
          negOscCount++;
          if (k <= -4) negOuterOsc = true;
        }
        const dl = v - l;
        if (Math.abs(dl) >= 0.004) {
          const s = dl > 0 ? 1 : -1;
          if (negPrevSign !== 0 && s !== negPrevSign) negReversals++;
          negPrevSign = s;
        }
        const st = Math.max(Math.abs(dl), Math.abs(v - r));
        if (st > negNearMaxStep) negNearMaxStep = st;
      }
      negNearHf *= 0.25;
      const negNearMean = negNearSum * 0.25;
      // Exclude crossing into a textured object/brushstroke/sliver inside 2..5px
      if (
        negNearMaxStep < 0.11 &&
        negNearMax - negNearMin < 0.14 &&
        Math.abs(negNearMean - negFarMean) < 0.032
      ) {
        calmSideCount++;
        const ratio = (negNearHf + 0.0008) / (negFarHf + 0.0008);
        const excess = Math.max(0.0, negNearHf - negFarHf);
        const trueBipolarRing =
          negNearMax > negFarMean + 0.0055 &&
          negNearMin < negFarMean - 0.0055 &&
          negOscCount >= 2 &&
          negReversals >= 2 &&
          negOuterOsc;
        if (trueBipolarRing && negNearHf >= 0.006 && ratio >= 2.8) {
          mosquitoSideCount++;
          mosquitoExcessSum += excess;
          mosquitoRatioSum += ratio;
        }
      }
    }

    // --- Component B: Same-side mosquito check (positive side) ---
    let posFarMin = 1.0;
    let posFarMax = 0.0;
    let posFarSum = 0.0;
    let posFarHf = 0.0;
    for (let k = 7; k <= 12; k++) {
      const v = sample(k);
      if (v < posFarMin) posFarMin = v;
      if (v > posFarMax) posFarMax = v;
      posFarSum += v;
      posFarHf += Math.abs(v - 0.5 * (sample(k - 1) + sample(k + 1)));
    }
    const posFarMean = posFarSum / 6.0;
    posFarHf /= 6.0;
    const posFarCalm = posFarMax - posFarMin < 0.028 && posFarHf < 0.003;

    if (posFarCalm) {
      let posNearHf = 0.0;
      let posNearSum = 0.0;
      let posNearMin = 1.0;
      let posNearMax = 0.0;
      let posNearMaxStep = 0.0;
      let posOscCount = 0;
      let posOuterOsc = false;
      let posReversals = 0;
      let posPrevSign = 0;
      for (let k = 3; k <= 6; k++) {
        const v = sample(k);
        const l = sample(k - 1);
        const r = sample(k + 1);
        posNearSum += v;
        if (v < posNearMin) posNearMin = v;
        if (v > posNearMax) posNearMax = v;
        const localHf = Math.abs(v - 0.5 * (l + r));
        posNearHf += localHf;
        if (localHf >= 0.005) {
          posOscCount++;
          if (k >= 5) posOuterOsc = true;
        }
        const dl = v - l;
        if (Math.abs(dl) >= 0.004) {
          const s = dl > 0 ? 1 : -1;
          if (posPrevSign !== 0 && s !== posPrevSign) posReversals++;
          posPrevSign = s;
        }
        const st = Math.max(Math.abs(dl), Math.abs(v - r));
        if (st > posNearMaxStep) posNearMaxStep = st;
      }
      posNearHf *= 0.25;
      const posNearMean = posNearSum * 0.25;
      if (
        posNearMaxStep < 0.11 &&
        posNearMax - posNearMin < 0.14 &&
        Math.abs(posNearMean - posFarMean) < 0.032
      ) {
        calmSideCount++;
        const ratio = (posNearHf + 0.0008) / (posFarHf + 0.0008);
        const excess = Math.max(0.0, posNearHf - posFarHf);
        const trueBipolarRing =
          posNearMax > posFarMean + 0.0055 &&
          posNearMin < posFarMean - 0.0055 &&
          posOscCount >= 2 &&
          posReversals >= 2 &&
          posOuterOsc;
        if (trueBipolarRing && posNearHf >= 0.006 && ratio >= 2.8) {
          mosquitoSideCount++;
          mosquitoExcessSum += excess;
          mosquitoRatioSum += ratio;
        }
      }
    }

    // --- Component A: Monotonic step-edge overshoot/undershoot halo (5px settled plateaus) ---
    // Check either immediate settled plateau (-7..-3 / +4..+8) or far plateau (-11..-7 / +7..+11)
    const measurePlateau = (a: number, b: number) => {
      let mn = 1.0;
      let mx = 0.0;
      let sm = 0.0;
      let cnt = 0;
      for (let k = a; k <= b; k++) {
        const v = sample(k);
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        sm += v;
        cnt++;
      }
      return { min: mn, max: mx, mean: sm / cnt, calm: mx - mn <= 0.045 };
    };

    const loNear = measurePlateau(-7, -3);
    const loPlat = loNear.calm ? loNear : measurePlateau(-11, -7);
    const hiNear = measurePlateau(4, 8);
    const hiPlat = hiNear.calm ? hiNear : measurePlateau(7, 11);
    if (!loPlat.calm || !hiPlat.calm) {
      return;
    }

    const diff = hiPlat.mean - loPlat.mean;
    const stepH = Math.abs(diff);
    // Reject thin 1-3px ink lines where both flanking plateaus have similar brightness
    if (stepH < 0.12) {
      return;
    }

    const pM2 = sample(-2);
    const pM1 = sample(-1);
    const p0 = sample(0);
    const p1 = sample(1);
    const p2 = sample(2);
    const p3 = sample(3);

    stepEdgeCount++;
    let overBright = 0.0;
    let overDark = 0.0;
    if (diff > 0) {
      overBright = Math.max(0.0, Math.max(p1, p2, p3) - hiPlat.max);
      overDark = Math.max(0.0, loPlat.min - Math.min(pM2, pM1, p0));
    } else {
      overBright = Math.max(0.0, Math.max(pM2, pM1, p0) - loPlat.max);
      overDark = Math.max(0.0, hiPlat.min - Math.min(p1, p2, p3));
    }

    // Require genuine BIPOLAR ringing (both bright overshoot AND dark undershoot, bounded
    // relative to step height) so thin sunlit leaves/pine needles/stars/specular edges
    // and dark anime ink outlines never false-trigger as sharpening halos.
    const isHalo =
      overBright > 0.025 &&
      overDark > 0.025 &&
      Math.max(overBright, overDark) <= stepH * 1.15;
    const over = isHalo ? overBright + overDark : 0.0;
    const rel = over / (stepH + 0.04);
    if (rel > 0.1) {
      overshootEdgeCount++;
      overshootSum += rel;
    }
  };

  // Horizontal strong edges (snap up to +2px onto a significantly stronger core edge so halo rims don't shadow it)
  for (let y = 4; y < ch - 4; y += 2) {
    const row = y * cw;
    for (let x = 12; x < cw - 15; x++) {
      const initAbs = Math.abs(gray[row + x + 1] - gray[row + x]);
      if (initAbs < 0.14) continue;
      let bestAbs = initAbs;
      let peakX = x;
      const maxSearch = Math.min(cw - 15, x + 2);
      for (let sx = x + 1; sx <= maxSearch; sx++) {
        const g = Math.abs(gray[row + sx + 1] - gray[row + sx]);
        if (g > bestAbs && g > initAbs * 1.25) {
          bestAbs = g;
          peakX = sx;
        }
      }
      const dy = gray[row + cw + peakX] - gray[row + peakX];
      if (bestAbs > 1.3 * Math.abs(dy)) {
        evalScanlineAtEdge((off) => gray[row + peakX + off]);
      }
      x = peakX + 4;
    }
  }

  // Vertical strong edges (scan every row with +2px halo-rim peak snap so 1px horizontal edges are never skipped)
  for (let x = 4; x < cw - 4; x += 2) {
    for (let y = 12; y < ch - 15; y++) {
      const initAbs = Math.abs(gray[(y + 1) * cw + x] - gray[y * cw + x]);
      if (initAbs < 0.14) continue;
      let bestAbs = initAbs;
      let peakY = y;
      const maxSearch = Math.min(ch - 15, y + 2);
      for (let sy = y + 1; sy <= maxSearch; sy++) {
        const g = Math.abs(gray[(sy + 1) * cw + x] - gray[sy * cw + x]);
        if (g > bestAbs && g > initAbs * 1.25) {
          bestAbs = g;
          peakY = sy;
        }
      }
      const dx = gray[peakY * cw + x + 1] - gray[peakY * cw + x];
      if (bestAbs > 1.3 * Math.abs(dx)) {
        evalScanlineAtEdge((off) => gray[(peakY + off) * cw + x]);
      }
      y = peakY + 4;
    }
  }

  let haloScore = 0.0;
  if (stepEdgeCount >= 24) {
    const frac = overshootEdgeCount / stepEdgeCount;
    const meanRel = overshootEdgeCount > 0 ? overshootSum / overshootEdgeCount : 0.0;
    const edgeConf = clamp((stepEdgeCount - 20) / 80.0, 0.0, 1.0);
    const effFrac = clamp((frac - 0.08) / 0.82, 0.0, 1.0);
    haloScore = clamp(
      (effFrac * 70.0 + clamp((meanRel - 0.12) * 90.0, 0.0, 35.0) * effFrac) * edgeConf,
      0.0,
      100.0,
    );
  }

  let mosquitoScore = 0.0;
  if (calmSideCount >= 32 && mosquitoSideCount > 0) {
    const mFrac = mosquitoSideCount / calmSideCount;
    const meanExcess = mosquitoExcessSum / mosquitoSideCount;
    const meanRatio = mosquitoRatioSum / mosquitoSideCount;
    const calmConf = clamp((calmSideCount - 24) / 76.0, 0.0, 1.0);
    const ampPart = clamp((meanExcess - 0.004) * 2400.0, 0.0, 56.0);
    const ratioPart = clamp((meanRatio - 2.4) * 14.0, 0.0, 44.0);
    const coverageScale = clamp((mFrac - 0.08) / 0.36, 0.0, 1.0);
    mosquitoScore = clamp((ampPart + ratioPart) * coverageScale * calmConf, 0.0, 100.0);
  }

  return round1(
    clamp(Math.max(haloScore, mosquitoScore) + 0.25 * Math.min(haloScore, mosquitoScore), 0.0, 100.0),
  );
}

// ---------------------------------------------------------------------------
// True 8-Bit Gradient Banding Index (RGB 15..240 Full Midtone Range)
// ---------------------------------------------------------------------------

function computeCropBandingIndex(crop: SharpnessCropZone): number {
  const { rgba, cw, ch } = crop;
  if (cw < 64 || ch < 64) return 0.0;

  const y8 = new Uint8Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) {
    const off = i * 4;
    y8[i] = Math.round(0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]);
  }

  const tileSize = 32;
  const txCount = Math.floor(cw / tileSize);
  const tyCount = Math.floor(ch / tileSize);
  if (txCount <= 0 || tyCount <= 0) return 0.0;

  const tileScores: number[] = [];

  for (let ty = 0; ty < tyCount; ty++) {
    const yBase = ty * tileSize;
    for (let tx = 0; tx < txCount; tx++) {
      const xBase = tx * tileSize;

      let sum = 0;
      let sumSq = 0;
      let minV = 255;
      let maxV = 0;

      for (let dy = 0; dy < tileSize; dy++) {
        const row = (yBase + dy) * cw + xBase;
        for (let dx = 0; dx < tileSize; dx++) {
          const v = y8[row + dx];
          sum += v;
          sumSq += v * v;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }

      const n = tileSize * tileSize;
      const mean = sum / n;
      const range = maxV - minV;
      if (mean < 15.0 || mean > 240.0 || range < 4) {
        continue;
      }

      const std = Math.sqrt(Math.max(0.0, sumSq / n - mean * mean));
      if (std < 1.5 || std > 20.0) {
        continue;
      }

      // Measure horizontal and vertical scanline transitions
      let hZero = 0;
      let hSmallJump = 0;
      let hLargeJump = 0;
      let hNonZero = 0;
      let hAbsSum = 0;
      let hReversals = 0;
      const hPairs = tileSize * (tileSize - 1);

      for (let dy = 0; dy < tileSize; dy++) {
        const row = (yBase + dy) * cw + xBase;
        let prevSign = 0;
        for (let dx = 1; dx < tileSize; dx++) {
          const d = y8[row + dx] - y8[row + dx - 1];
          const ad = Math.abs(d);
          if (ad === 0) {
            hZero++;
          } else {
            hNonZero++;
            hAbsSum += ad;
            if (ad <= 6) hSmallJump++;
            else if (ad >= 12) hLargeJump++;
            const s = d > 0 ? 1 : -1;
            if (prevSign !== 0 && s !== prevSign) {
              hReversals++;
            }
            prevSign = s;
          }
        }
      }

      let vZero = 0;
      let vSmallJump = 0;
      let vLargeJump = 0;
      let vNonZero = 0;
      let vAbsSum = 0;
      let vReversals = 0;
      const vPairs = tileSize * (tileSize - 1);

      for (let dx = 0; dx < tileSize; dx++) {
        let prevSign = 0;
        for (let dy = 1; dy < tileSize; dy++) {
          const d = y8[(yBase + dy) * cw + xBase + dx] - y8[(yBase + dy - 1) * cw + xBase + dx];
          const ad = Math.abs(d);
          if (ad === 0) {
            vZero++;
          } else {
            vNonZero++;
            vAbsSum += ad;
            if (ad <= 6) vSmallJump++;
            else if (ad >= 12) vLargeJump++;
            const s = d > 0 ? 1 : -1;
            if (prevSign !== 0 && s !== prevSign) {
              vReversals++;
            }
            prevSign = s;
          }
        }
      }

      // Skip tiles with sharp object edges rather than smooth gradients
      const largeJumpFrac = (hLargeJump + vLargeJump) / (hPairs + vPairs);
      if (largeJumpFrac > 0.025) {
        continue;
      }

      // Evaluate along the dominant gradient axis (axis with larger total variation)
      const useHorizontal = hAbsSum >= vAbsSum;
      const zeroCount = useHorizontal ? hZero : vZero;
      const smallJump = useHorizontal ? hSmallJump : vSmallJump;
      const nonZero = useHorizontal ? hNonZero : vNonZero;
      const absSum = useHorizontal ? hAbsSum : vAbsSum;
      const reversals = useHorizontal ? hReversals : vReversals;
      const pairs = useHorizontal ? hPairs : vPairs;

      if (nonZero < 4 || smallJump < 4) {
        continue;
      }

      const zeroRatio = zeroCount / pairs;
      const reversalRate = reversals / Math.max(1, nonZero - 1);
      const avgStepSize = absSum / nonZero;

      // Staircase plateaus (|dY|===0) punctuated by sparse 1-6 LSB jumps without dithering oscillation
      const plateauFactor = clamp((zeroRatio - 0.52) / 0.36, 0.0, 1.0);
      const unditheredFactor = clamp(1.0 - reversalRate / 0.25, 0.0, 1.0);
      const stepBoost = clamp(0.75 + (avgStepSize - 1.0) * 0.24, 0.75, 1.35);
      const tileBand = clamp(plateauFactor * unditheredFactor * stepBoost * 100.0, 0.0, 100.0);
      tileScores.push(tileBand);
    }
  }

  if (tileScores.length === 0) return 0.0;

  tileScores.sort((a, b) => b - a);
  const topCount = Math.max(2, Math.ceil(tileScores.length * 0.35));
  let sum = 0.0;
  for (let i = 0; i < Math.min(topCount, tileScores.length); i++) {
    sum += tileScores[i];
  }
  const topMean = sum / Math.min(topCount, tileScores.length);
  const coverageDamper = clamp(tileScores.length / 4.0, 0.45, 1.0);
  return round1(clamp(topMean * coverageDamper, 0.0, 100.0));
}

function computeBandingIndex(zones: SharpnessCropZone[]): number {
  let maxBand = 0.0;
  for (const z of zones) {
    const b = computeCropBandingIndex(z);
    if (b > maxBand) maxBand = b;
  }
  return maxBand;
}

// ---------------------------------------------------------------------------
// Shared Pure Structural Pixel Detectors (< 1 ms on 160x90 & 480x270)
// 1. Interior Multi-Panel / Split-Screen Divider Bar
// 2. All-Profile Pure-White Product Cutout + 2% Art Studio-Backdrop Perimeter
// 3. Severe Non-OLED Uniform Letterbox / Pillarbox Bars
// ---------------------------------------------------------------------------

interface PixelRectStats {
  meanR: number;
  meanG: number;
  meanB: number;
  meanL: number;
  lumaStd: number;
  meanChroma: number;
  rgbStd: number;
  nearBlackRatio: number;
}

function computePixelRectStats(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): PixelRectStats {
  const cx0 = clamp(x0, 0, width);
  const cy0 = clamp(y0, 0, height);
  const cx1 = clamp(x1, cx0, width);
  const cy1 = clamp(y1, cy0, height);

  const inv255 = 1.0 / 255.0;
  let rSum = 0.0;
  let gSum = 0.0;
  let bSum = 0.0;
  let lSum = 0.0;
  let lSqSum = 0.0;
  let cSum = 0.0;
  let rgbSqSum = 0.0;
  let nearBlackCount = 0;
  let cnt = 0;

  for (let y = cy0; y < cy1; y++) {
    const rowOff = y * width * stride;
    for (let x = cx0; x < cx1; x++) {
      const off = rowOff + x * stride;
      const r = pixels[off] * inv255;
      const g = pixels[off + 1] * inv255;
      const b = pixels[off + 2] * inv255;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;

      rSum += r;
      gSum += g;
      bSum += b;
      lSum += l;
      lSqSum += l * l;
      cSum += mx - mn;
      rgbSqSum += r * r + g * g + b * b;
      if (l < 0.025) nearBlackCount++;
      cnt++;
    }
  }

  const n = Math.max(1, cnt);
  const invN = 1.0 / n;
  const meanR = rSum * invN;
  const meanG = gSum * invN;
  const meanB = bSum * invN;
  const meanL = lSum * invN;
  const lumaStd = Math.sqrt(Math.max(0.0, lSqSum * invN - meanL * meanL));
  const meanChroma = cSum * invN;
  const rgbMean = (meanR + meanG + meanB) / 3.0;
  const rgbStd = Math.sqrt(Math.max(0.0, rgbSqSum / (3.0 * n) - rgbMean * rgbMean));

  return {
    meanR,
    meanG,
    meanB,
    meanL,
    lumaStd,
    meanChroma,
    rgbStd,
    nearBlackRatio: nearBlackCount * invN,
  };
}

function computeVerticallyDetrendedLumaStd(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4,
  x0: number,
  x1: number,
  topL: number,
  botL: number,
): number {
  const cx0 = clamp(x0, 0, width);
  const cx1 = clamp(x1, cx0, width);
  if (cx1 <= cx0 || height <= 0) return 0.0;

  const inv255 = 1.0 / 255.0;
  const denomY = Math.max(1, height - 1);
  let errSum = 0.0;
  let errSqSum = 0.0;
  let cnt = 0;

  for (let y = 0; y < height; y++) {
    const expectedL = topL + ((botL - topL) * y) / denomY;
    const rowOff = y * width * stride;
    for (let x = cx0; x < cx1; x++) {
      const off = rowOff + x * stride;
      const l =
        (0.299 * pixels[off] + 0.587 * pixels[off + 1] + 0.114 * pixels[off + 2]) * inv255;
      const err = l - expectedL;
      errSum += err;
      errSqSum += err * err;
      cnt++;
    }
  }

  if (cnt === 0) return 0.0;
  const meanErr = errSum / cnt;
  return Math.sqrt(Math.max(0.0, errSqSum / cnt - meanErr * meanErr));
}

function isWarmPaperHue(r: number, g: number, b: number, meanL: number): boolean {
  if (meanL < 0.78 || meanL > 0.92) return false;
  const rb = r - b;
  const gb = g - b;
  // Genuine warm cream / washi / parchment paper has clearly warm yellow-cream bias
  // (r > g > b, r-b >= 0.055, g-b >= 0.025), distinct from neutral/cool studio gray
  // and distinct from near-neutral gallery off-white mats like RGB(236,232,224).
  return r > g && g > b && rb >= 0.055 && gb >= 0.025 && r - g <= rb * 0.65;
}

/**
 * Interior Multi-Panel / Split-Screen Divider Bar Detector.
 * Scans interior rows y in [18%, 82%] and columns x in [18%, 82%] for a contiguous
 * uniform white, pure-black, or border-matching neutral gray stripe spanning >= 90%
 * of the orthogonal axis, strictly guarded so BOTH adjacent flanking bands must hold
 * real contrasting visual content (|sideL - barL| > 0.16 && sideStd > 0.055).
 */
export function detectInteriorDividerBar(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4 = 4,
): boolean {
  if (width < 32 || height < 32 || pixels.length < width * height * stride) {
    return false;
  }

  // Reference outer 2% perimeter luma (only valid when at least one opposite edge pair is uniform neutral)
  const pBandY = Math.max(2, Math.round(height * 0.02));
  const pBandX = Math.max(2, Math.round(width * 0.02));
  const pTop = computePixelRectStats(pixels, width, height, stride, 0, 0, width, pBandY);
  const pBot = computePixelRectStats(pixels, width, height, stride, 0, height - pBandY, width, height);
  const pLeft = computePixelRectStats(pixels, width, height, stride, 0, 0, pBandX, height);
  const pRight = computePixelRectStats(pixels, width, height, stride, width - pBandX, 0, width, height);

  let perimLSum = 0.0;
  let perimLCount = 0;
  if (
    pTop.lumaStd < 0.035 &&
    pTop.meanChroma < 0.06 &&
    pBot.lumaStd < 0.035 &&
    pBot.meanChroma < 0.06 &&
    Math.abs(pTop.meanL - pBot.meanL) < 0.18
  ) {
    perimLSum += (pTop.meanL + pBot.meanL) * 0.5;
    perimLCount++;
  }
  if (
    pLeft.lumaStd < 0.035 &&
    pLeft.meanChroma < 0.06 &&
    pRight.lumaStd < 0.035 &&
    pRight.meanChroma < 0.06 &&
    Math.abs(pLeft.meanL - pRight.meanL) < 0.12
  ) {
    perimLSum += (pLeft.meanL + pRight.meanL) * 0.5;
    perimLCount++;
  }
  const hasNeutralPerimeter = perimLCount > 0;
  const perimeterL = hasNeutralPerimeter ? perimLSum / perimLCount : -1.0;

  const inv255 = 1.0 / 255.0;

  const isEligibleBarColor = (meanL: number): boolean =>
    meanL > 0.88 ||
    meanL < 0.05 ||
    (hasNeutralPerimeter && Math.abs(meanL - perimeterL) < 0.06);

  const scanAxis = (isHorizontal: boolean): boolean => {
    const axisDim = isHorizontal ? height : width;
    const orthDim = isHorizontal ? width : height;
    const orthMargin = Math.max(1, Math.round(orthDim * 0.05));
    const orthStart = orthMargin;
    const orthEnd = Math.max(orthStart + 1, orthDim - orthMargin);
    const innerSpan = orthEnd - orthStart;
    if (innerSpan < 16) return false;

    const minThick = Math.max(2, Math.round(axisDim * 0.006));
    const maxThick = Math.max(12, Math.round(axisDim * 0.065));
    const minPos = Math.round(axisDim * 0.18);
    const maxPos = Math.round(axisDim * 0.82);
    const gap = Math.max(2, Math.round(axisDim * 0.015));
    const bandDepth = Math.max(8, Math.round(axisDim * 0.045));

    const lineMeanL = new Float32Array(axisDim);
    const lineCandidate = new Uint8Array(axisDim);

    for (let pos = 0; pos < axisDim; pos++) {
      let lSum = 0.0;
      let lSqSum = 0.0;
      let cSum = 0.0;

      if (isHorizontal) {
        const rowOff = pos * width * stride;
        for (let x = orthStart; x < orthEnd; x++) {
          const off = rowOff + x * stride;
          const r = pixels[off] * inv255;
          const g = pixels[off + 1] * inv255;
          const b = pixels[off + 2] * inv255;
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
          const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
          lSum += l;
          lSqSum += l * l;
          cSum += mx - mn;
        }
      } else {
        for (let y = orthStart; y < orthEnd; y++) {
          const off = (y * width + pos) * stride;
          const r = pixels[off] * inv255;
          const g = pixels[off + 1] * inv255;
          const b = pixels[off + 2] * inv255;
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
          const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
          lSum += l;
          lSqSum += l * l;
          cSum += mx - mn;
        }
      }

      const invSpan = 1.0 / innerSpan;
      const meanL = lSum * invSpan;
      const lumaStd = Math.sqrt(Math.max(0.0, lSqSum * invSpan - meanL * meanL));
      const meanChroma = cSum * invSpan;

      lineMeanL[pos] = meanL;
      if (lumaStd < 0.020 && meanChroma < 0.055 && isEligibleBarColor(meanL)) {
        // Verify stripe spans >= 90% of the full orthogonal axis
        let fullMatch = 0;
        if (isHorizontal) {
          const rowOff = pos * width * stride;
          for (let x = 0; x < orthDim; x++) {
            const off = rowOff + x * stride;
            const r = pixels[off] * inv255;
            const g = pixels[off + 1] * inv255;
            const b = pixels[off + 2] * inv255;
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
            const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
            if (Math.abs(l - meanL) < 0.05 && mx - mn < 0.07) {
              fullMatch++;
            }
          }
        } else {
          for (let y = 0; y < orthDim; y++) {
            const off = (y * width + pos) * stride;
            const r = pixels[off] * inv255;
            const g = pixels[off + 1] * inv255;
            const b = pixels[off + 2] * inv255;
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
            const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
            if (Math.abs(l - meanL) < 0.05 && mx - mn < 0.07) {
              fullMatch++;
            }
          }
        }
        if (fullMatch / orthDim >= 0.9) {
          lineCandidate[pos] = 1;
        }
      }
    }

    // Find maximal contiguous runs across the FULL axis so wide top/bottom skies are never sliced
    let pos = 0;
    while (pos < axisDim) {
      if (lineCandidate[pos] === 0) {
        pos++;
        continue;
      }
      const runStart = pos;
      const refL = lineMeanL[pos];
      let runLSum = refL;
      pos++;
      while (
        pos < axisDim &&
        lineCandidate[pos] === 1 &&
        Math.abs(lineMeanL[pos] - refL) < 0.045
      ) {
        runLSum += lineMeanL[pos];
        pos++;
      }
      const runEnd = pos;
      const runLen = runEnd - runStart;

      if (
        runStart < minPos ||
        runEnd > maxPos ||
        runLen < minThick ||
        runLen > maxThick
      ) {
        continue;
      }

      const barL = runLSum / runLen;
      if (!isEligibleBarColor(barL)) continue;

      const sideAStart = Math.max(0, runStart - gap - bandDepth);
      const sideAEnd = Math.max(0, runStart - gap);
      const sideBStart = Math.min(axisDim, runEnd + gap);
      const sideBEnd = Math.min(axisDim, runEnd + gap + bandDepth);
      if (sideAEnd - sideAStart < 4 || sideBEnd - sideBStart < 4) continue;

      const sideA = isHorizontal
        ? computePixelRectStats(pixels, width, height, stride, orthStart, sideAStart, orthEnd, sideAEnd)
        : computePixelRectStats(pixels, width, height, stride, sideAStart, orthStart, sideAEnd, orthEnd);
      const sideB = isHorizontal
        ? computePixelRectStats(pixels, width, height, stride, orthStart, sideBStart, orthEnd, sideBEnd)
        : computePixelRectStats(pixels, width, height, stride, sideBStart, orthStart, sideBEnd, orthEnd);

      const sideAContrasts = Math.abs(sideA.meanL - barL) > 0.16 && sideA.lumaStd > 0.055;
      const sideBContrasts = Math.abs(sideB.meanL - barL) > 0.16 && sideB.lumaStd > 0.055;
      if (sideAContrasts && sideBContrasts) {
        return true;
      }
    }

    return false;
  };

  return scanAxis(true) || scanAxis(false);
}

/**
 * All-Profile Pure-White Product Cutout / Microscope Slide Perimeter Detector.
 * Rejects on ANY profile when all 4 outer 2% edges are flat pure white
 * (meanL > 0.94, lumaStd < 0.020, meanChroma < 0.035) and the center 60%
 * interior is meaningfully darker with real structure (midMeanL < 0.80, midStd > 0.06).
 */
export function detectWhiteCutoutPerimeter(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4 = 4,
): boolean {
  if (width < 32 || height < 32 || pixels.length < width * height * stride) {
    return false;
  }

  const bandY = Math.max(2, Math.round(height * 0.02));
  const bandX = Math.max(2, Math.round(width * 0.02));

  const top = computePixelRectStats(pixels, width, height, stride, 0, 0, width, bandY);
  const bot = computePixelRectStats(pixels, width, height, stride, 0, height - bandY, width, height);
  const left = computePixelRectStats(pixels, width, height, stride, 0, 0, bandX, height);
  const right = computePixelRectStats(pixels, width, height, stride, width - bandX, 0, width, height);

  const isFlatWhiteEdge = (s: PixelRectStats) =>
    s.meanL > 0.94 && s.lumaStd < 0.020 && s.meanChroma < 0.035;

  if (
    !isFlatWhiteEdge(top) ||
    !isFlatWhiteEdge(bot) ||
    !isFlatWhiteEdge(left) ||
    !isFlatWhiteEdge(right)
  ) {
    return false;
  }

  const mid = computePixelRectStats(
    pixels,
    width,
    height,
    stride,
    Math.round(width * 0.2),
    Math.round(height * 0.2),
    Math.round(width * 0.8),
    Math.round(height * 0.8),
  );

  return mid.meanL < 0.80 && mid.lumaStd > 0.06;
}

/**
 * Art Profile 2%-Edge Studio-Backdrop & 4%-Edge Museum Mat / Picture Frame Detector.
 * Catches museum photography on studio gray backdrops (allowing mild vertical studio
 * lighting gradients |top.L - bot.L| < 0.18, |left.L - right.L| < 0.12) and uniform
 * museum mats while protecting genuine warm cream / parchment ink-wash paintings.
 */
export function detectArtStudioBorder(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4 = 4,
): boolean {
  if (width < 32 || height < 32 || pixels.length < width * height * stride) {
    return false;
  }

  // Check A: Outer 2% strip studio-backdrop check (with vertical lighting gradient tolerance)
  const band2Y = Math.max(2, Math.round(height * 0.02));
  const band2X = Math.max(2, Math.round(width * 0.02));

  const top2 = computePixelRectStats(pixels, width, height, stride, 0, 0, width, band2Y);
  const bot2 = computePixelRectStats(pixels, width, height, stride, 0, height - band2Y, width, height);
  const left2 = computePixelRectStats(pixels, width, height, stride, 0, 0, band2X, height);
  const right2 = computePixelRectStats(pixels, width, height, stride, width - band2X, 0, width, height);

  const edge2MeanR = (top2.meanR + bot2.meanR + left2.meanR + right2.meanR) * 0.25;
  const edge2MeanG = (top2.meanG + bot2.meanG + left2.meanG + right2.meanG) * 0.25;
  const edge2MeanB = (top2.meanB + bot2.meanB + left2.meanB + right2.meanB) * 0.25;
  const edge2MeanL = (top2.meanL + bot2.meanL + left2.meanL + right2.meanL) * 0.25;

  if (!isWarmPaperHue(edge2MeanR, edge2MeanG, edge2MeanB, edge2MeanL)) {
    const maxChroma2 = Math.max(
      top2.meanChroma,
      bot2.meanChroma,
      left2.meanChroma,
      right2.meanChroma,
    );
    const topBotGrad = Math.abs(top2.meanL - bot2.meanL);
    const leftRightGrad = Math.abs(left2.meanL - right2.meanL);

    if (
      top2.lumaStd < 0.025 &&
      bot2.lumaStd < 0.025 &&
      maxChroma2 < 0.08 &&
      topBotGrad < 0.18 &&
      leftRightGrad < 0.12
    ) {
      const leftFlat =
        left2.lumaStd < 0.025 ||
        computeVerticallyDetrendedLumaStd(
          pixels,
          width,
          height,
          stride,
          0,
          band2X,
          top2.meanL,
          bot2.meanL,
        ) < 0.025;
      const rightFlat =
        right2.lumaStd < 0.025 ||
        computeVerticallyDetrendedLumaStd(
          pixels,
          width,
          height,
          stride,
          width - band2X,
          width,
          top2.meanL,
          bot2.meanL,
        ) < 0.025;
      const tbMidL = 0.5 * (top2.meanL + bot2.meanL);
      const sidesConsistent =
        Math.abs(left2.meanL - tbMidL) < 0.08 && Math.abs(right2.meanL - tbMidL) < 0.08;

      if (leftFlat && rightFlat && sidesConsistent) {
        const mid60 = computePixelRectStats(
          pixels,
          width,
          height,
          stride,
          Math.round(width * 0.2),
          Math.round(height * 0.2),
          Math.round(width * 0.8),
          Math.round(height * 0.8),
        );
        if (
          Math.abs(mid60.meanL - edge2MeanL) > 0.10 ||
          mid60.meanChroma > 0.06 ||
          mid60.lumaStd > 0.10
        ) {
          return true;
        }
      }
    }
  }

  // Check B: Existing 4%-edge uniform museum mat / picture frame check
  const band4Y = Math.max(2, Math.round(height * 0.04));
  const band4X = Math.max(2, Math.round(width * 0.04));

  const top4 = computePixelRectStats(pixels, width, height, stride, 0, 0, width, band4Y);
  const bot4 = computePixelRectStats(pixels, width, height, stride, 0, height - band4Y, width, height);
  const left4 = computePixelRectStats(pixels, width, height, stride, 0, 0, band4X, height);
  const right4 = computePixelRectStats(pixels, width, height, stride, width - band4X, 0, width, height);
  const mid70 = computePixelRectStats(
    pixels,
    width,
    height,
    stride,
    Math.round(width * 0.15),
    Math.round(height * 0.15),
    Math.round(width * 0.85),
    Math.round(height * 0.85),
  );

  const edge4MeanR = (top4.meanR + bot4.meanR + left4.meanR + right4.meanR) * 0.25;
  const edge4MeanG = (top4.meanG + bot4.meanG + left4.meanG + right4.meanG) * 0.25;
  const edge4MeanB = (top4.meanB + bot4.meanB + left4.meanB + right4.meanB) * 0.25;
  const edge4MeanL = (top4.meanL + bot4.meanL + left4.meanL + right4.meanL) * 0.25;
  if (isWarmPaperHue(edge4MeanR, edge4MeanG, edge4MeanB, edge4MeanL)) {
    return false;
  }

  const edges = [top4, bot4, left4, right4];
  const maxEdgeStd = Math.max(top4.rgbStd, bot4.rgbStd, left4.rgbStd, right4.rgbStd);
  const chromaSpan = (s: PixelRectStats) =>
    Math.max(s.meanR, s.meanG, s.meanB) - Math.min(s.meanR, s.meanG, s.meanB);
  const maxEdgeChroma = Math.max(
    chromaSpan(top4),
    chromaSpan(bot4),
    chromaSpan(left4),
    chromaSpan(right4),
  );

  // Check pairwise color consistency among all 4 matte border edges
  let maxColorDiff = 0.0;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const d =
        Math.abs(edges[i].meanR - edges[j].meanR) +
        Math.abs(edges[i].meanG - edges[j].meanG) +
        Math.abs(edges[i].meanB - edges[j].meanB);
      if (d > maxColorDiff) maxColorDiff = d;
    }
  }

  const borderMean = (edge4MeanR + edge4MeanG + edge4MeanB) / 3.0;
  const midMean = (mid70.meanR + mid70.meanG + mid70.meanB) / 3.0;
  const isNeutralMat = maxEdgeChroma < 0.14;
  return (
    maxEdgeStd < 0.032 &&
    isNeutralMat &&
    maxColorDiff < 0.12 &&
    mid70.rgbStd > 0.08 &&
    (Math.abs(midMean - borderMean) > 0.06 || mid70.rgbStd > maxEdgeStd * 4.0)
  );
}

/**
 * Severe Uniform Letterbox / Pillarbox Detector (>= 6% top+bottom OR >= 6% left+right).
 * Detects uniform pure-black (meanL < 0.03, std < 0.008) or pure-white (meanL > 0.96, std < 0.008)
 * bars flanking an active interior (midStd > 0.09), while avoiding false positives on
 * genuine OLED negative-space minimal canvases whose interior is itself predominantly black.
 */
export function detectSevereLetterbox(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride: 3 | 4 = 4,
): boolean {
  if (width < 32 || height < 32 || pixels.length < width * height * stride) {
    return false;
  }

  // Horizontal letterbox (top + bottom >= 6% each)
  const bandY = Math.max(2, Math.floor(height * 0.06));
  const top = computePixelRectStats(pixels, width, height, stride, 0, 0, width, bandY);
  const bot = computePixelRectStats(pixels, width, height, stride, 0, height - bandY, width, height);

  const blackTB =
    top.meanL < 0.03 && top.lumaStd < 0.008 && bot.meanL < 0.03 && bot.lumaStd < 0.008;
  const whiteTB =
    top.meanL > 0.96 && top.lumaStd < 0.008 && bot.meanL > 0.96 && bot.lumaStd < 0.008;

  if (blackTB || whiteTB) {
    const midV = computePixelRectStats(
      pixels,
      width,
      height,
      stride,
      0,
      Math.round(height * 0.15),
      width,
      Math.round(height * 0.85),
    );
    if (midV.lumaStd > 0.09 && (!blackTB || midV.nearBlackRatio < 0.35)) {
      return true;
    }
  }

  // Vertical pillarbox (left + right >= 6% each)
  const bandX = Math.max(2, Math.floor(width * 0.06));
  const left = computePixelRectStats(pixels, width, height, stride, 0, 0, bandX, height);
  const right = computePixelRectStats(pixels, width, height, stride, width - bandX, 0, width, height);

  const blackLR =
    left.meanL < 0.03 && left.lumaStd < 0.008 && right.meanL < 0.03 && right.lumaStd < 0.008;
  const whiteLR =
    left.meanL > 0.96 && left.lumaStd < 0.008 && right.meanL > 0.96 && right.lumaStd < 0.008;

  if (blackLR || whiteLR) {
    const midH = computePixelRectStats(
      pixels,
      width,
      height,
      stride,
      Math.round(width * 0.15),
      0,
      Math.round(width * 0.85),
      height,
    );
    if (midH.lumaStd > 0.09 && (!blackLR || midH.nearBlackRatio < 0.35)) {
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// 4-Edge Museum Frame / Mat Border Detector (Art Profile)
// ---------------------------------------------------------------------------

function detectMuseumBorder(rgbaSmall: Uint8ClampedArray, sw: number, sh: number): boolean {
  return detectArtStudioBorder(rgbaSmall, sw, sh, 4);
}

// ---------------------------------------------------------------------------
// Native-Resolution Thin 4-Edge Frame Border Detector (2..20px Screenshot Bezel)
// ---------------------------------------------------------------------------

export interface NativeEdgeStrips {
  /** Top strip: width = sampleLen, height = stripDepth (row 0 = top outer edge) */
  top: Uint8ClampedArray;
  /** Bottom strip: width = sampleLen, height = stripDepth (row stripDepth-1 = bottom outer edge) */
  bottom: Uint8ClampedArray;
  /** Left strip: width = stripDepth, height = sampleLen (col 0 = left outer edge) */
  left: Uint8ClampedArray;
  /** Right strip: width = stripDepth, height = sampleLen (col stripDepth-1 = right outer edge) */
  right: Uint8ClampedArray;
  sampleLen: number;
  stripDepth: number;
}

function extractNativeEdgeStripsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): NativeEdgeStrips | undefined {
  const minDim = Math.min(width, height);
  const stripDepth = Math.min(24, Math.floor(minDim / 8));
  const sampleLen = Math.min(256, minDim);
  if (stripDepth < 8 || sampleLen < 32) {
    return undefined;
  }

  const top = new Uint8ClampedArray(sampleLen * stripDepth * 4);
  const bottom = new Uint8ClampedArray(sampleLen * stripDepth * 4);
  const left = new Uint8ClampedArray(stripDepth * sampleLen * 4);
  const right = new Uint8ClampedArray(stripDepth * sampleLen * 4);

  for (let d = 0; d < stripDepth; d++) {
    const topRowOff = d * width * 4;
    const botRowOff = (height - stripDepth + d) * width * 4;
    const dstRowOff = d * sampleLen * 4;
    for (let i = 0; i < sampleLen; i++) {
      const sx = Math.min(width - 1, Math.floor(((i + 0.5) * width) / sampleLen));
      const tSrc = topRowOff + sx * 4;
      const bSrc = botRowOff + sx * 4;
      const dst = dstRowOff + i * 4;
      top[dst] = rgba[tSrc];
      top[dst + 1] = rgba[tSrc + 1];
      top[dst + 2] = rgba[tSrc + 2];
      top[dst + 3] = 255;
      bottom[dst] = rgba[bSrc];
      bottom[dst + 1] = rgba[bSrc + 1];
      bottom[dst + 2] = rgba[bSrc + 2];
      bottom[dst + 3] = 255;
    }
  }

  for (let i = 0; i < sampleLen; i++) {
    const sy = Math.min(height - 1, Math.floor(((i + 0.5) * height) / sampleLen));
    const srcRowOff = sy * width * 4;
    const dstRowOff = i * stripDepth * 4;
    for (let d = 0; d < stripDepth; d++) {
      const lSrc = srcRowOff + d * 4;
      const rSrc = srcRowOff + (width - stripDepth + d) * 4;
      const dst = dstRowOff + d * 4;
      left[dst] = rgba[lSrc];
      left[dst + 1] = rgba[lSrc + 1];
      left[dst + 2] = rgba[lSrc + 2];
      left[dst + 3] = 255;
      right[dst] = rgba[rSrc];
      right[dst + 1] = rgba[rSrc + 1];
      right[dst + 2] = rgba[rSrc + 2];
      right[dst + 3] = 255;
    }
  }

  return { top, bottom, left, right, sampleLen, stripDepth };
}

/**
 * Detect a thin (2..20px) uniform matte dark/light frame border surrounding all 4
 * outer edges at native pixel resolution (e.g. TV anime screenshot bezels that get
 * averaged away on a 480x270 preview). Requires a sharp inward step discontinuity into
 * actual image content so dark OLED wallpapers and night skies never false-trigger.
 */
export function detectThinFrameBorderFromStrips(strips: NativeEdgeStrips | undefined): boolean {
  if (!strips) return false;
  const { top, bottom, left, right, sampleLen, stripDepth } = strips;
  if (stripDepth < 8 || sampleLen < 32) return false;

  const inv255 = 1.0 / 255.0;

  interface EdgeLineStat {
    r: number;
    g: number;
    b: number;
    luma: number;
    std: number;
  }

  const measureSide = (
    readPixel: (depthFromOuter: number, sampleIdx: number) => [number, number, number],
  ) => {
    const lines: EdgeLineStat[] = [];
    for (let d = 0; d < stripDepth; d++) {
      let rSum = 0.0;
      let gSum = 0.0;
      let bSum = 0.0;
      let lSum = 0.0;
      let lSqSum = 0.0;
      for (let i = 0; i < sampleLen; i++) {
        const [r8, g8, b8] = readPixel(d, i);
        const r = r8 * inv255;
        const g = g8 * inv255;
        const b = b8 * inv255;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        rSum += r;
        gSum += g;
        bSum += b;
        lSum += l;
        lSqSum += l * l;
      }
      const invN = 1.0 / sampleLen;
      const luma = lSum * invN;
      const std = Math.sqrt(Math.max(0.0, lSqSum * invN - luma * luma));
      lines.push({ r: rSum * invN, g: gSum * invN, b: bSum * invN, luma, std });
    }

    const outer = lines[0];
    if (outer.std >= 0.015) {
      return null;
    }

    let thickness = 1;
    for (let d = 1; d < stripDepth; d++) {
      const ln = lines[d];
      const colorDiff =
        Math.abs(ln.r - outer.r) + Math.abs(ln.g - outer.g) + Math.abs(ln.b - outer.b);
      if (ln.std < 0.015 && colorDiff < 0.045) {
        thickness++;
      } else {
        break;
      }
    }

    // Must be a thin frame (2..stripDepth-3 px) with real interior content immediately after it
    if (thickness < 2 || thickness > stripDepth - 3) {
      return null;
    }

    let maxJumpLuma = 0.0;
    let maxInnerStd = 0.0;
    const innerEnd = Math.min(stripDepth, thickness + 3);
    for (let d = thickness; d < innerEnd; d++) {
      const dl = Math.abs(lines[d].luma - outer.luma);
      if (dl > maxJumpLuma) maxJumpLuma = dl;
      if (lines[d].std > maxInnerStd) maxInnerStd = lines[d].std;
    }

    return {
      r: outer.r,
      g: outer.g,
      b: outer.b,
      luma: outer.luma,
      std0: outer.std,
      chromaSpan: Math.max(outer.r, outer.g, outer.b) - Math.min(outer.r, outer.g, outer.b),
      thickness,
      maxJumpLuma,
      maxInnerStd,
    };
  };

  const sTop = measureSide((d, i) => {
    const o = (d * sampleLen + i) * 4;
    return [top[o], top[o + 1], top[o + 2]];
  });
  const sBot = measureSide((d, i) => {
    const o = ((stripDepth - 1 - d) * sampleLen + i) * 4;
    return [bottom[o], bottom[o + 1], bottom[o + 2]];
  });
  const sLeft = measureSide((d, i) => {
    const o = (i * stripDepth + d) * 4;
    return [left[o], left[o + 1], left[o + 2]];
  });
  const sRight = measureSide((d, i) => {
    const o = (i * stripDepth + (stripDepth - 1 - d)) * 4;
    return [right[o], right[o + 1], right[o + 2]];
  });

  if (!sTop || !sBot || !sLeft || !sRight) {
    return false;
  }

  const sides = [sTop, sBot, sLeft, sRight];
  const minThick = Math.min(sTop.thickness, sBot.thickness, sLeft.thickness, sRight.thickness);
  const maxThick = Math.max(sTop.thickness, sBot.thickness, sLeft.thickness, sRight.thickness);
  if (maxThick > minThick * 3 + 2) {
    return false;
  }

  let maxPairColorDiff = 0.0;
  let maxChromaSpan = 0.0;
  let avgLuma = 0.0;
  let avgJump = 0.0;
  let sharpSides = 0;

  for (let i = 0; i < 4; i++) {
    const si = sides[i];
    if (si.chromaSpan > maxChromaSpan) maxChromaSpan = si.chromaSpan;
    avgLuma += si.luma * 0.25;
    avgJump += si.maxJumpLuma * 0.25;
    if (si.maxJumpLuma >= 0.1 || si.maxInnerStd >= 0.05) {
      sharpSides++;
    }
    for (let j = i + 1; j < 4; j++) {
      const sj = sides[j];
      const diff = Math.abs(si.r - sj.r) + Math.abs(si.g - sj.g) + Math.abs(si.b - sj.b);
      if (diff > maxPairColorDiff) maxPairColorDiff = diff;
    }
  }

  const isDarkOrLightBezel = maxChromaSpan < 0.25 && (avgLuma < 0.18 || avgLuma > 0.86);
  const isCrispSolidFrame =
    Math.max(sTop.std0, sBot.std0, sLeft.std0, sRight.std0) < 0.008 &&
    maxPairColorDiff < 0.04 &&
    sharpSides === 4 &&
    avgJump >= 0.2;
  return (
    (isDarkOrLightBezel || isCrispSolidFrame) &&
    maxPairColorDiff < 0.06 &&
    sharpSides >= 3 &&
    avgJump >= 0.15
  );
}

// ---------------------------------------------------------------------------
// Intentional Minimalism vs Lazy Logo Slab Detector (0..100)
// ---------------------------------------------------------------------------

function computeLogoSlabScore(labSmall: Float32Array, sw: number, sh: number): number {
  if (sw < 16 || sh < 16) return 0.0;

  // Check global tonal/color span so smooth full-frame gradients are never mistaken for blank slabs
  let minL = 1.0;
  let maxL = 0.0;
  let minA = 1.0;
  let maxA = -1.0;
  let minB = 1.0;
  let maxB = -1.0;
  const totalPx = sw * sh;
  for (let i = 0; i < totalPx; i++) {
    const off = i * 3;
    const L = labSmall[off];
    const a = labSmall[off + 1];
    const b = labSmall[off + 2];
    if (L < minL) minL = L;
    if (L > maxL) maxL = L;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  }

  const grad = new Float32Array(totalPx);
  let maxGrad = 0.0;

  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      const c = (row + x) * 3;
      const r = (row + x + 1) * 3;
      const d = (row + sw + x) * 3;
      const gL = Math.hypot(labSmall[r] - labSmall[c], labSmall[d] - labSmall[c]);
      const gA = Math.hypot(labSmall[r + 1] - labSmall[c + 1], labSmall[d + 1] - labSmall[c + 1]);
      const gB = Math.hypot(labSmall[r + 2] - labSmall[c + 2], labSmall[d + 2] - labSmall[c + 2]);
      const g = gL + 1.6 * (gA + gB);
      grad[row + x] = g;
      if (g > maxGrad) maxGrad = g;
    }
  }

  if (maxGrad < 0.016) {
    // Truly blank single-color rectangle vs smooth full-frame gradient
    const globalSpan = (maxL - minL) + (maxA - minA) + (maxB - minB);
    return globalSpan < 0.05 ? 100.0 : 0.0;
  }

  const edgeThresh = Math.max(0.032, maxGrad * 0.18);
  const borderX = Math.max(2, Math.round(sw * 0.04));
  const borderY = Math.max(2, Math.round(sh * 0.04));

  let totalE = 0.0;
  let outerEdgeCount = 0;
  let outerE = 0.0;
  let sumX = 0.0;
  let sumY = 0.0;
  let minX = sw;
  let maxX = 0;
  let minY = sh;
  let maxY = 0;

  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    const nearY = y < borderY || y >= sh - borderY;
    for (let x = 1; x < sw - 1; x++) {
      const g = grad[row + x];
      if (g < edgeThresh) continue;
      totalE += g;
      sumX += g * (x / sw);
      sumY += g * (y / sh);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (nearY || x < borderX || x >= sw - borderX) {
        outerEdgeCount++;
        outerE += g;
      }
    }
  }

  if (totalE <= 1e-5) {
    const globalSpan = (maxL - minL) + (maxA - minA) + (maxB - minB);
    return globalSpan < 0.05 ? 100.0 : 0.0;
  }

  const cx = sumX / totalE;
  const cy = sumY / totalE;
  const distCenter = Math.max(Math.abs(cx - 0.5), Math.abs(cy - 0.5));
  const bboxArea = ((maxX - minX + 1) / sw) * ((maxY - minY + 1) / sh);

  // Compute fraction of edge energy inside a compact 14%-area box (0.374 x 0.374) around centroid
  const halfBox = 0.187;
  let compactE = 0.0;
  for (let y = 1; y < sh - 1; y++) {
    const ny = y / sh;
    if (Math.abs(ny - cy) > halfBox) continue;
    const row = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      const nx = x / sw;
      if (Math.abs(nx - cx) > halfBox) continue;
      const g = grad[row + x];
      if (g >= edgeThresh) {
        compactE += g;
      }
    }
  }
  const compactEnergyRatio = compactE / totalE;

  // If structural edges touch the outer frame boundary (Bauhaus planes, OLED horizon curves),
  // it is an intentional full-frame composition, NOT a floating centered logo slab.
  const minOuterEdgePixels = Math.max(4, Math.round(Math.min(sw, sh) * 0.015));
  const touchesFrameBoundary = outerEdgeCount >= minOuterEdgePixels || outerE / totalE >= 0.015;
  if (touchesFrameBoundary) {
    return round1(clamp(compactEnergyRatio * 18.0, 0.0, 22.0));
  }

  // Trigger high (>= 75) ONLY when > 85% edge energy sits in a compact centered box
  // (area < 14%, centroid within +-8% of center) and zero structural edges touch outer frame.
  if (compactEnergyRatio > 0.85 && bboxArea < 0.14 && distCenter <= 0.08) {
    const energyPart = ((compactEnergyRatio - 0.85) / 0.15) * 15.0;
    const tightPart = ((0.14 - bboxArea) / 0.14) * 10.0 * clamp(1.0 - distCenter / 0.10, 0.0, 1.0);
    return round1(clamp(75.0 + energyPart + tightPart, 75.0, 100.0));
  }

  // Non-logo floating compositions (larger area, off-center, or spread across canvas) score low
  const areaScale = bboxArea >= 0.22 ? 0.25 : clamp(0.14 / Math.max(0.10, bboxArea), 0.25, 0.85);
  const centerScale = clamp(1.0 - distCenter / 0.22, 0.15, 1.0);
  const raw = compactEnergyRatio * 36.0 * areaScale * centerScale;
  return round1(clamp(raw, 0.0, bboxArea >= 0.20 ? 32.0 : 62.0));
}

// ---------------------------------------------------------------------------
// 7 O(N) Pixel Features + 4-Layer Media Profile Classifier (< 5ms)
// ---------------------------------------------------------------------------

export interface MediaProfilePixelFeatures {
  flatPixelRatio: number;
  kmeansResidual: number;
  uniqueColorBins: number;
  inkLineRatio: number;
  chromaToLumaEdgeRatio: number;
  edgeIsotropy: number;
  noiseFloorLap: number;
  blackPointL01: number;
  pureBlackPct: number;
}

export interface ClassifyMediaProfileSignals {
  mediaProfile?: MediaProfileFilter;
  provenance?: ProvenanceInfo;
  forensics?: ForensicsReport;
  query?: string;
  provider?: ProviderId | "local" | "sample";
  pixels?: Partial<MediaProfilePixelFeatures>;
}

function computeProfilePixelFeatures(
  rgbaSmall: Uint8ClampedArray,
  labSmall: Float32Array,
  sw: number,
  sh: number,
  bestCrop: SharpnessCropZone,
  uniqueColorBins: number,
  kmeansResidual: number,
  noiseFloorLap: number,
  pureBlackPct: number,
): MediaProfilePixelFeatures {
  const n = sw * sh;

  // 1. Flat pixel ratio (max 4-neighbor RGB diff <= 2)
  let flatCount = 0;
  let interiorCount = 0;
  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      const c = (row + x) * 4;
      const r = (row + x + 1) * 4;
      const l = (row + x - 1) * 4;
      const d = (row + sw + x) * 4;
      const u = (row - sw + x) * 4;
      const cr = rgbaSmall[c];
      const cg = rgbaSmall[c + 1];
      const cb = rgbaSmall[c + 2];
      const maxD = Math.max(
        Math.abs(cr - rgbaSmall[r]),
        Math.abs(cg - rgbaSmall[r + 1]),
        Math.abs(cb - rgbaSmall[r + 2]),
        Math.abs(cr - rgbaSmall[l]),
        Math.abs(cg - rgbaSmall[l + 1]),
        Math.abs(cb - rgbaSmall[l + 2]),
        Math.abs(cr - rgbaSmall[d]),
        Math.abs(cg - rgbaSmall[d + 1]),
        Math.abs(cb - rgbaSmall[d + 2]),
        Math.abs(cr - rgbaSmall[u]),
        Math.abs(cg - rgbaSmall[u + 1]),
        Math.abs(cb - rgbaSmall[u + 2]),
      );
      if (maxD <= 2) flatCount++;
      interiorCount++;
    }
  }
  const flatPixelRatio = interiorCount > 0 ? flatCount / interiorCount : 0.0;

  // 2. Chroma-to-luma edge ratio + 4-bin Sobel orientation entropy (edgeIsotropy) + L01 black point
  let lumaEdgeSum = 0.0;
  let chromaEdgeSum = 0.0;
  const orientBins = new Float64Array(4); // 0deg, 45deg, 90deg, 135deg
  const lHist = new Int32Array(256);

  for (let i = 0; i < n; i++) {
    const L = labSmall[i * 3];
    const bin = clamp(Math.floor(L * 255.0), 0, 255);
    lHist[bin]++;
  }
  let cum = 0;
  const target01 = Math.max(1, Math.floor(n * 0.01));
  let blackPointL01 = 0.0;
  for (let b = 0; b < 256; b++) {
    cum += lHist[b];
    if (cum >= target01) {
      blackPointL01 = b / 255.0;
      break;
    }
  }

  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    const prev = row - sw;
    const next = row + sw;
    for (let x = 1; x < sw - 1; x++) {
      const c = (row + x) * 3;
      const r = (row + x + 1) * 3;
      const d = (next + x) * 3;

      const dL = Math.abs(labSmall[r] - labSmall[c]) + Math.abs(labSmall[d] - labSmall[c]);
      const dC =
        Math.hypot(labSmall[r + 1] - labSmall[c + 1], labSmall[r + 2] - labSmall[c + 2]) +
        Math.hypot(labSmall[d + 1] - labSmall[c + 1], labSmall[d + 2] - labSmall[c + 2]);
      lumaEdgeSum += dL;
      chromaEdgeSum += dC;

      // 3x3 Sobel on L
      const gx =
        -labSmall[(prev + x - 1) * 3] +
        labSmall[(prev + x + 1) * 3] -
        2.0 * labSmall[(row + x - 1) * 3] +
        2.0 * labSmall[(row + x + 1) * 3] -
        labSmall[(next + x - 1) * 3] +
        labSmall[(next + x + 1) * 3];
      const gy =
        -labSmall[(prev + x - 1) * 3] -
        2.0 * labSmall[(prev + x) * 3] -
        labSmall[(prev + x + 1) * 3] +
        labSmall[(next + x - 1) * 3] +
        2.0 * labSmall[(next + x) * 3] +
        labSmall[(next + x + 1) * 3];
      const mag = Math.hypot(gx, gy);
      if (mag > 0.04) {
        let ang = Math.atan2(gy, gx);
        if (ang < 0) ang += Math.PI;
        const bin = Math.floor(((ang + Math.PI / 8.0) % Math.PI) / (Math.PI / 4.0)) & 3;
        orientBins[bin] += mag;
      }
    }
  }

  const chromaToLumaEdgeRatio = chromaEdgeSum / (lumaEdgeSum + 1e-4);
  const orientTotal = orientBins[0] + orientBins[1] + orientBins[2] + orientBins[3];
  let edgeIsotropy = 1.0;
  if (orientTotal > 1e-4) {
    let entropy = 0.0;
    for (let b = 0; b < 4; b++) {
      const p = orientBins[b] / orientTotal;
      if (p > 1e-9) entropy -= p * Math.log(p);
    }
    edgeIsotropy = clamp(entropy / Math.log(4.0), 0.0, 1.0);
  }

  // 3. Ink line ratio (1-3px dark valleys flanked by brighter calm cel pixels) on native crop
  let inkHits = 0;
  let inkSamples = 0;
  const { gray, cw, ch } = bestCrop;
  if (cw >= 16 && ch >= 16) {
    const step = cw >= 256 ? 2 : 1;
    for (let y = 3; y < ch - 3; y += step) {
      const row = y * cw;
      for (let x = 3; x < cw - 3; x += step) {
        inkSamples++;
        const v = gray[row + x];
        if (v >= 0.42) continue;

        const l2 = gray[row + x - 2];
        const l3 = gray[row + x - 3];
        const r2 = gray[row + x + 2];
        const r3 = gray[row + x + 3];
        const hInk =
          Math.max(l2, l3) - v >= 0.18 &&
          Math.max(r2, r3) - v >= 0.18 &&
          Math.abs(l3 - l2) < 0.075 &&
          Math.abs(r3 - r2) < 0.075;

        if (hInk) {
          inkHits++;
          continue;
        }

        const u2 = gray[(y - 2) * cw + x];
        const u3 = gray[(y - 3) * cw + x];
        const d2 = gray[(y + 2) * cw + x];
        const d3 = gray[(y + 3) * cw + x];
        const vInk =
          Math.max(u2, u3) - v >= 0.18 &&
          Math.max(d2, d3) - v >= 0.18 &&
          Math.abs(u3 - u2) < 0.075 &&
          Math.abs(d3 - d2) < 0.075;
        if (vInk) {
          inkHits++;
        }
      }
    }
  }
  const inkLineRatio = inkSamples > 0 ? inkHits / inkSamples : 0.0;

  return {
    flatPixelRatio,
    kmeansResidual,
    uniqueColorBins,
    inkLineRatio,
    chromaToLumaEdgeRatio,
    edgeIsotropy,
    noiseFloorLap,
    blackPointL01,
    pureBlackPct,
  };
}

/**
 * Deterministic 4-layer log-odds media profile classifier (< 5ms).
 * Layer 1: Explicit user override
 * Layer 2: Metadata / provenance / creator tool / camera EXIF
 * Layer 3: 7 O(N) pixel features
 * Layer 4: Query intent tie-breaker
 */
export function classifyMediaProfile(
  signals: ClassifyMediaProfileSignals,
): { profile: MediaProfile; confidence: number } {
  // Layer 1: Explicit user lock
  if (signals.mediaProfile && signals.mediaProfile !== "auto") {
    return { profile: signals.mediaProfile, confidence: 1.0 };
  }

  const scores: Record<MediaProfile, number> = {
    photo: 0.25,
    anime: 0.0,
    art: 0.0,
    digital: 0.0,
  };

  const prov = signals.provenance;
  const forensics = signals.forensics;
  const domain = (prov?.sourceDomain ?? "").toLowerCase();
  const provider = signals.provider;
  const tagsJoined = (prov?.tags ?? []).join(" ").toLowerCase();
  const wikiCats = (prov?.wikimediaCategories ?? []).join(" ").toLowerCase();

  let hasArtMuseumProvenance = false;

  // Layer 2: Metadata & Provenance
  if (prov?.detectedProfile) {
    scores[prov.detectedProfile] += 1.6;
  }

  if (
    provider === "nasa" ||
    prov?.providerCategory === "space" ||
    domain.includes("nasa.gov")
  ) {
    scores.photo += 4.0;
  }

  if (
    provider === "konachan" ||
    prov?.providerCategory === "anime" ||
    domain.includes("konachan") ||
    domain.includes("danbooru") ||
    domain.includes("yande.re") ||
    domain.includes("pixiv")
  ) {
    scores.anime += 4.0;
  }

  if (
    provider === "cleveland" ||
    prov?.providerCategory === "fine-art" ||
    domain.includes("clevelandart") ||
    domain.includes("metmuseum") ||
    domain.includes("rijksmuseum") ||
    domain.includes("artic.edu")
  ) {
    scores.art += 4.2;
    hasArtMuseumProvenance = true;
  }

  if (
    wikiCats &&
    /\b(?:painting|paintings|oil on canvas|watercolor|woodblock|ukiyo-e|fresco|etching|engraving|fine art|museum|canvas|renaissance|impressionis|baroque|drawings)\b/i.test(
      wikiCats,
    )
  ) {
    scores.art += 3.5;
    hasArtMuseumProvenance = true;
  } else if (
    wikiCats &&
    /\b(?:photograph|photographs|landscape|national park|astrophotography|wildlife)\b/i.test(
      wikiCats,
    )
  ) {
    scores.photo += 2.0;
  }

  if (tagsJoined) {
    if (
      /\b(?:anime|manga|cel[\s-]*shaded|shinkai|ghibli|sakuga|vocaloid|vtuber|genshin|arknights|touhou)\b/i.test(
        tagsJoined,
      )
    ) {
      scores.anime += 2.2;
    }
    if (
      /\b(?:oil painting|watercolor|ukiyo-e|impressionism|fine art|museum|woodblock|monet|van gogh|hokusai|painting)\b/i.test(
        tagsJoined,
      )
    ) {
      scores.art += 2.4;
      hasArtMuseumProvenance = true;
    }
    if (
      /\b(?:minimal|minimalism|bauhaus|vector|blender|oled|amoled|geometric|abstract|3d render|cgi|gradient|synthwave|vaporwave)\b/i.test(
        tagsJoined,
      )
    ) {
      scores.digital += 2.0;
    }
    if (
      /\b(?:photography|landscape|nature|wildlife|mountain|street photography|35mm|film photo)\b/i.test(
        tagsJoined,
      )
    ) {
      scores.photo += 1.6;
    }
  }

  const creatorTool = forensics?.creatorTool;
  if (creatorTool) {
    if (
      creatorTool === "Blender" ||
      creatorTool === "Octane" ||
      creatorTool === "Cinema 4D" ||
      creatorTool === "Houdini" ||
      creatorTool === "Adobe Illustrator" ||
      creatorTool === "Figma"
    ) {
      scores.digital += 3.2;
    } else if (
      creatorTool === "Clip Studio Paint" ||
      creatorTool === "Procreate" ||
      creatorTool === "Krita" ||
      creatorTool === "PaintTool SAI"
    ) {
      scores.anime += 2.8;
      scores.art += 0.6;
    } else if (
      creatorTool === "Lightroom" ||
      creatorTool === "Capture One" ||
      creatorTool === "Darktable"
    ) {
      scores.photo += 2.2;
    }
  }

  const camera = forensics?.camera ?? prov?.camera;
  if (camera) {
    const isArchivalScanner = /\b(?:cruse|better\s+light|epson)\b/i.test(camera);
    if (hasArtMuseumProvenance || isArchivalScanner) {
      scores.art += 1.5;
    } else {
      scores.photo += 3.2;
    }
  }

  // Layer 3: 7 O(N) pixel features
  const px = signals.pixels;
  if (px) {
    if (px.flatPixelRatio !== undefined) {
      if (px.flatPixelRatio > 0.55) {
        scores.digital += 1.4;
        scores.anime += 1.3;
        scores.photo -= 1.2;
      } else if (px.flatPixelRatio > 0.35) {
        scores.anime += 0.7;
        scores.digital += 0.6;
      } else if (px.flatPixelRatio < 0.14) {
        scores.photo += 0.9;
        scores.art += 0.6;
        scores.digital -= 0.7;
      }
    }

    if (px.kmeansResidual !== undefined && px.uniqueColorBins !== undefined) {
      if (px.kmeansResidual < 0.035 && px.uniqueColorBins < 90) {
        scores.digital += 1.0;
        scores.anime += 0.7;
        scores.photo -= 0.7;
        scores.art -= 0.7;
      } else if (px.uniqueColorBins > 140 && px.kmeansResidual > 0.05) {
        scores.photo += 0.7;
        scores.art += 0.6;
      }
    }
    if (px.uniqueColorBins !== undefined && px.uniqueColorBins < 42 && (px.noiseFloorLap ?? 0) < 0.006) {
      scores.digital += 0.9;
      scores.photo -= 0.7;
      scores.art -= 0.7;
    }

    if (px.inkLineRatio !== undefined) {
      const flat = px.flatPixelRatio ?? 0.0;
      if (px.inkLineRatio >= 0.022 && flat >= 0.25) {
        scores.anime += 2.3;
      } else if (px.inkLineRatio >= 0.01 && flat >= 0.2) {
        scores.anime += 1.1;
      }
    }

    if (px.chromaToLumaEdgeRatio !== undefined) {
      if (px.chromaToLumaEdgeRatio > 0.55) {
        scores.anime += 0.9;
        scores.digital += 0.5;
        scores.photo -= 0.4;
        scores.art -= 0.5;
      } else if (px.chromaToLumaEdgeRatio < 0.22) {
        scores.photo += 0.5;
        scores.art += 0.4;
      }
    }

    if (px.edgeIsotropy !== undefined) {
      if (px.edgeIsotropy < 0.78 && (px.noiseFloorLap ?? 0) < 0.008) {
        scores.digital += 1.2;
      } else if (px.edgeIsotropy > 0.92) {
        scores.photo += 0.4;
        scores.art += 0.5;
      }
    }

    if (px.noiseFloorLap !== undefined) {
      if (px.noiseFloorLap < 0.0012) {
        scores.digital += 0.9;
        scores.anime += 0.8;
        scores.photo -= 0.45;
      } else if (px.noiseFloorLap >= 0.01) {
        scores.photo += 1.5;
        scores.art += 0.7;
        scores.digital -= 1.8;
        scores.anime -= 1.3;
      } else if (px.noiseFloorLap >= 0.003) {
        scores.photo += 1.1;
        scores.art += 0.7;
        scores.digital -= 0.8;
        scores.anime -= 0.5;
      }
    }

    if (px.pureBlackPct !== undefined && px.pureBlackPct >= 18.0 && (px.flatPixelRatio ?? 0) >= 0.25) {
      scores.digital += 1.4;
    }
    if (
      px.blackPointL01 !== undefined &&
      px.blackPointL01 >= 0.1 &&
      (px.noiseFloorLap ?? 0) >= 0.002 &&
      (px.flatPixelRatio ?? 0) < 0.25 &&
      (px.uniqueColorBins ?? 999) >= 60 &&
      (px.chromaToLumaEdgeRatio ?? 0) < 0.45
    ) {
      scores.art += 0.8;
    }
  }

  // Layer 4: Query intent soft tie-breaker
  const q = (signals.query ?? "").trim();
  if (q.length > 0) {
    if (/\b(?:anime|manga|ghibli|shinkai|cel[\s-]*shaded|sakuga|waifu|makoto)\b/i.test(q)) {
      scores.anime += 1.4;
    }
    if (
      /\b(?:painting|oil\s+on|watercolor|ukiyo|impressionis|renaissance|museum|monet|van\s+gogh|hokusai|fine\s+art|woodblock|fresco|canvas)\b/i.test(
        q,
      )
    ) {
      scores.art += 1.4;
    }
    if (
      /\b(?:minimal|minimalist|bauhaus|oled|amoled|abstract|geometric|vector|3d\s+render|blender|gradient|synthwave|vaporwave|fractal)\b/i.test(
        q,
      )
    ) {
      scores.digital += 1.4;
    }
    if (
      /\b(?:photo|photograph|landscape|mountain|alpine|forest|ocean|astro|milky\s+way|nebula|wildlife|architecture|street|film|35mm|leica|national\s+park)\b/i.test(
        q,
      )
    ) {
      scores.photo += 1.1;
    }
  }

  const profiles: MediaProfile[] = ["photo", "anime", "art", "digital"];
  let bestProfile: MediaProfile = "photo";
  let maxScore = -Infinity;
  for (const p of profiles) {
    if (scores[p] > maxScore) {
      maxScore = scores[p];
      bestProfile = p;
    }
  }

  let expSum = 0.0;
  for (const p of profiles) {
    expSum += Math.exp(scores[p] - maxScore);
  }
  const confidence = round2(1.0 / Math.max(1e-6, expSum));
  return { profile: bestProfile, confidence };
}

// ---------------------------------------------------------------------------
// AI Slop Aesthetic Sub-Scores, Negative Space & OKLab Conformity
// ---------------------------------------------------------------------------

function computeAiSlopComponents(
  labSmall: Float32Array,
  smallPixels: number,
  lightGlarePct: number,
  meanLuma: number,
  nativeCrop: SharpnessCropZone,
  profile: MediaProfile,
): { aiSlopScore: number; aiSubScores: AiSubScores } {
  let extremeChromaCount = 0;
  let screamingChromaCount = 0;
  let cyanTealCount = 0;
  let fieryOrangeCount = 0;
  let electricMagentaCount = 0;

  for (let i = 0; i < smallPixels; i++) {
    const off = i * 3;
    const a = labSmall[off + 1];
    const b = labSmall[off + 2];
    const C = Math.hypot(a, b);

    if (C > 0.22) {
      extremeChromaCount++;
      if (C > 0.26) {
        screamingChromaCount++;
      }
    }

    if (a < -0.05 && b < 0.04 && C > 0.11) {
      cyanTealCount++;
    }
    if (a > 0.08 && b > 0.06 && C > 0.15) {
      fieryOrangeCount++;
    }
    if (a > 0.12 && b < -0.05 && C > 0.18) {
      electricMagentaCount++;
    }
  }

  const invPct = 100.0 / Math.max(1, smallPixels);
  const extremeChromaPct = extremeChromaCount * invPct;
  const screamingChromaPct = screamingChromaCount * invPct;
  const cyanTealPct = cyanTealCount * invPct;
  const fieryOrangePct = fieryOrangeCount * invPct;
  const electricMagentaPct = electricMagentaCount * invPct;

  // 1. Hyper-saturation overload
  let hyperSatScore = Math.min(
    46.0,
    clamp((extremeChromaPct - 4.0) * 1.15, 0.0, 24.0) +
      clamp((screamingChromaPct - 1.0) * 1.7, 0.0, 22.0),
  );
  if (profile === "anime") {
    hyperSatScore *= 0.72;
  }

  // 2. Opposing neon quadrant push (teal-orange or electric magenta-cyan)
  const tealOrangePair = Math.min(cyanTealPct, fieryOrangePct);
  const magentaCyanPair = Math.min(cyanTealPct, electricMagentaPct);
  const neonPairPct = Math.max(tealOrangePair, magentaCyanPair);
  let neonPushScore = clamp((neonPairPct - 2.0) * 2.6, 0.0, 34.0);
  if (profile === "anime") {
    // Relaxed Shinkai twilight cyan-amber / neon aesthetic tolerance
    neonPushScore *= 0.45;
  }

  // 3. Plastic over-smoothing anomaly on native 16x16 blocks (DISABLED for anime & digital)
  let plasticScore = 0.0;
  if (profile !== "anime" && profile !== "digital") {
    const { gray, cw, ch } = nativeCrop;
    if (cw >= 128 && ch >= 128) {
      const blocksX = Math.floor(cw / 16);
      const blocksY = Math.floor(ch / 16);
      let midToneBlocks = 0;
      let sharpEdgeBlocks = 0;
      let waxySmoothBlocks = 0;

      for (let by = 0; by < blocksY; by++) {
        const yBase = by * 16;
        for (let bx = 0; bx < blocksX; bx++) {
          const xBase = bx * 16;
          let sum = 0.0;
          let sumSq = 0.0;
          for (let dy = 0; dy < 16; dy++) {
            const row = (yBase + dy) * cw + xBase;
            for (let dx = 0; dx < 16; dx++) {
              const v = gray[row + dx];
              sum += v;
              sumSq += v * v;
            }
          }
          const meanL = sum / 256.0;
          if (meanL < 0.16 || meanL > 0.82) {
            continue;
          }

          midToneBlocks++;
          const stdL = Math.sqrt(Math.max(0.0, sumSq / 256.0 - meanL * meanL));

          if (stdL >= 0.065) {
            sharpEdgeBlocks++;
          } else if (stdL >= 0.008) {
            let lapSum = 0.0;
            for (let dy = 1; dy < 15; dy++) {
              const row = (yBase + dy) * cw + xBase;
              for (let dx = 1; dx < 15; dx++) {
                const idx = row + dx;
                const lap =
                  -4.0 * gray[idx] +
                  gray[idx - cw] +
                  gray[idx + cw] +
                  gray[idx - 1] +
                  gray[idx + 1];
                lapSum += Math.abs(lap);
              }
            }
            const microLap = lapSum / 196.0;
            if (microLap < 0.004) {
              waxySmoothBlocks++;
            }
          }
        }
      }

      if (midToneBlocks >= 16) {
        const sharpEdgeRatio = sharpEdgeBlocks / midToneBlocks;
        const waxyRatio = waxySmoothBlocks / midToneBlocks;
        if (sharpEdgeRatio >= 0.08 && waxyRatio >= 0.30) {
          plasticScore = clamp(
            (waxyRatio - 0.30) * 58.0 * clamp(sharpEdgeRatio / 0.16, 0.45, 1.0),
            0.0,
            26.0,
          );
          if (profile === "art") {
            plasticScore *= 0.35;
          }
        }
      }
    }
  }

  // 4. Over-processed flat/clipped HDR glare (DISABLED on warm light paper for art profile)
  const hdrGlareScore =
    profile === "art" && meanLuma >= 0.65
      ? 0.0
      : lightGlarePct > 18.0
        ? clamp((lightGlarePct - 18.0) * 0.55, 0.0, 16.0)
        : 0.0;

  const aiSubScores: AiSubScores = {
    hyperSat: round1(hyperSatScore),
    neonPush: round1(neonPushScore),
    plastic: round1(plasticScore),
    hdrGlare: round1(hdrGlareScore),
  };

  const aiSlopScore = round1(
    clamp(hyperSatScore + neonPushScore + plasticScore + hdrGlareScore, 0.0, 100.0),
  );
  return { aiSlopScore, aiSubScores };
}

function computeNegativeSpaceScore(
  tileActivities: Float32Array,
  tilesX: number,
  tilesY: number,
  activeTileRatio: number,
): number {
  const totalTiles = tilesX * tilesY;
  if (totalTiles === 0) return 0.0;

  const calmThreshold = 0.055;
  let calmTiles = 0;
  let marginSum = 0.0;
  let marginCount = 0;
  let centerSum = 0.0;
  let centerCount = 0;

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const act = tileActivities[ty * tilesX + tx];
      if (act <= calmThreshold) {
        calmTiles++;
      }

      if (ty === 0 || tx === 0 || tx === tilesX - 1) {
        marginSum += act;
        marginCount++;
      } else if (ty >= 1 && ty <= tilesY - 2 && tx >= 1 && tx <= tilesX - 2) {
        centerSum += act;
        centerCount++;
      }
    }
  }

  const calmRatio = calmTiles / totalTiles;

  let balanceScore: number;
  if (calmRatio >= 0.20 && calmRatio <= 0.65) {
    const distFromIdeal = Math.abs(calmRatio - 0.42);
    balanceScore = clamp(100.0 - Math.max(0.0, distFromIdeal - 0.10) * 60.0, 90.0, 100.0);
  } else if (calmRatio < 0.20) {
    balanceScore = clamp(28.0 + (calmRatio / 0.20) * 62.0, 28.0, 90.0);
  } else {
    balanceScore = clamp(90.0 - ((calmRatio - 0.65) / 0.35) * 55.0, 35.0, 90.0);
  }

  const marginMean = marginCount > 0 ? marginSum / marginCount : 0.0;
  const centerMean = centerCount > 0 ? centerSum / centerCount : 0.0;

  const marginCalm = clamp(100.0 - Math.max(0.0, marginMean - 0.025) * 650.0, 20.0, 100.0);
  const hierarchyBonus =
    centerMean > marginMean + 0.008 ? clamp((centerMean - marginMean) * 180.0, 0.0, 10.0) : 0.0;
  const marginScore = clamp(marginCalm + hierarchyBonus, 20.0, 100.0);

  const flatDamper = activeTileRatio < 0.40 ? clamp(activeTileRatio / 0.40, 0.18, 1.0) : 1.0;

  return round1(clamp((0.55 * balanceScore + 0.45 * marginScore) * flatDamper, 0.0, 100.0));
}

function parseYearFromDate(dateStr?: string): number | undefined {
  if (!dateStr) return undefined;
  const match = dateStr.match(/(?:^|\b)((?:1\d|20)\d{2})(?:[:\-/\s]|$)/);
  if (!match) return undefined;
  const yr = Number.parseInt(match[1], 10);
  return Number.isFinite(yr) && yr >= 1000 && yr <= 2100 ? yr : undefined;
}

interface ConformityResult {
  conformity: number;
  meanLuma: number;
  darkRatio: number;
  meanChroma: number;
  warmCoolBias: number;
  kmeansResidual: number;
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
  let sumWarm = 0.0;

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 3;
    const L = labBuf[off];
    const a = labBuf[off + 1];
    const b = labBuf[off + 2];
    sumL += L;
    if (L < 0.14) darkCount++;
    sumChroma += Math.hypot(a, b);
    sumWarm += 0.55 * a + 0.835 * b;
  }

  const invP = 1.0 / Math.max(1, pixelCount);
  const meanLuma = sumL * invP;
  const darkRatio = darkCount * invP;
  const meanChroma = sumChroma * invP;
  const warmCoolBias = round3(clamp((sumWarm * invP) / 0.14, -1.0, 1.0));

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

  // Compute mean nearest-cluster residual for profile classification
  let residualSum = 0.0;
  if (k > 0) {
    for (let si = 0; si < sampleCount; si++) {
      const sOff = si * 3;
      const sL = sample[sOff];
      const sA = sample[sOff + 1];
      const sB = sample[sOff + 2];
      let bestD2 = Infinity;
      for (let c = 0; c < k; c++) {
        const cOff = c * 3;
        const dL = sL - centers[cOff];
        const dA = sA - centers[cOff + 1];
        const dB = sB - centers[cOff + 2];
        const d2 = dL * dL + dA * dA + dB * dB;
        if (d2 < bestD2) bestD2 = d2;
      }
      residualSum += Math.sqrt(bestD2);
    }
  }
  const kmeansResidual = sampleCount > 0 ? residualSum / sampleCount : 0.0;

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
  const coverageBonus = Math.min(8.0, Math.max(0, activePalHits.size - 1) * 2.5);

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

  const [cMin, cMax] = theme.chromaRange;
  let chromaPenalty = 0.0;
  if (meanChroma > cMax) {
    chromaPenalty = (meanChroma - cMax) * 260.0;
  } else if (meanChroma < cMin) {
    chromaPenalty = (cMin - meanChroma) * 160.0;
  }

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
    warmCoolBias,
    kmeansResidual,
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
// Early Forensics / Resolution Reject Builders
// ---------------------------------------------------------------------------

const CURATOR_NEUTRAL_THEME_INTERNAL: ThemePaletteSpec = {
  id: "curator-neutral",
  name: "Curator Neutral",
  group: "editorial",
  tagline: "Neutral perceptual reference",
  mood: "Balanced natural tone",
  polarity: "dark",
  oledBlack: false,
  minDarkRatio: 0.0,
  lumaRange: [0.05, 0.95],
  chromaRange: [0.0, 0.22],
  palette: ["#111111", "#444444", "#888888", "#cccccc", "#f2f2f2"],
  gradeStrength: 0.0,
  protectHighlights: 1.0,
  preserveLuminance: 1.0,
  wallhavenQueries: [],
  wikimediaCategories: [],
  optionalQuery: "",
};

const CURATOR_MINIMAL_LAYOUT_INTERNAL: LayoutPreset = {
  id: "minimal",
  name: "Minimal (No Chrome)",
  shortName: "Minimal",
  os: "minimal",
  aspectRatio: "16:9",
  bar: null,
  dock: null,
  widgets: [],
};

function buildZeroRejectReport(params: {
  width: number;
  height: number;
  fileSize: number;
  dhash: string;
  reason: string;
  rejectedByGate?: RejectGateId;
  forensics?: ForensicsReport;
  mediaProfile?: MediaProfile;
  profileConfidence?: number;
}): QualityReport {
  return {
    width: params.width,
    height: params.height,
    fileSize: params.fileSize,
    dhash: params.dhash,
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
    ...(params.mediaProfile ? { mediaProfile: params.mediaProfile } : {}),
    ...(params.profileConfidence !== undefined
      ? { profileConfidence: params.profileConfidence }
      : {}),
    kbPerMp:
      params.fileSize > 0 && params.width > 0 && params.height > 0
        ? round1(params.fileSize / 1024.0 / Math.max(1.0, (params.width * params.height) / 1_000_000.0))
        : 0,
    hasUniformLetterbox: false,
    aiSubScores: { hyperSat: 0, neonPush: 0, plastic: 0, hdrGlare: 0 },
    blockinessRatio: 1,
    resamplingSpikeSnr: 0,
    noiseFloorLap: 0,
    edgeRingingScore: 0,
    bandingIndex: 0,
    logoSlabScore: 0,
    aiSlopScore: 0,
    negativeSpaceScore: 0,
    warmCoolBias: 0,
    humanQualityScore: 0,
    ...(params.forensics ? { forensics: params.forensics } : {}),
    verdict: "rejected",
    verdictReasons: [params.reason],
    ...(params.rejectedByGate ? { rejectedByGate: params.rejectedByGate } : {}),
    rejected: true,
    rejectReason: params.reason,
    badges: [],
    hygieneNotes: [],
    dominantHex: [],
  };
}

/**
 * Build a lightweight rejected QualityReport when binary forensics catches AI or
 * upscaler metadata BEFORE decoding pixels in the Web Worker.
 */
export function buildForensicsEarlyRejectReport(
  forensics: ForensicsReport,
  fileSize: number,
  opts?: { mediaProfile?: MediaProfileFilter; width?: number; height?: number },
): QualityReport {
  const isAi = forensics.aiDetected;
  const gate: RejectGateId = isAi ? "forensics_ai" : "forensics_upscaler";
  const reason = isAi
    ? `AI metadata detected (${forensics.aiReasons[0] ?? "AI signature"})`
    : `AI upscaler detected (${forensics.upscalerReasons[0] ?? "AI upscaler"})`;
  const resolvedProfile: MediaProfile =
    opts?.mediaProfile && opts.mediaProfile !== "auto" ? opts.mediaProfile : "photo";
  return buildZeroRejectReport({
    width: opts?.width ?? 0,
    height: opts?.height ?? 0,
    fileSize,
    dhash: "",
    reason,
    rejectedByGate: gate,
    forensics,
    mediaProfile: resolvedProfile,
    profileConfidence: opts?.mediaProfile && opts.mediaProfile !== "auto" ? 1.0 : 0.5,
  });
}

// ---------------------------------------------------------------------------
// Shared Perceptual Pipeline (Used by analyzeImageData & analyzeCuratorCrops)
// ---------------------------------------------------------------------------

interface PreparedPipelineInput {
  smallRgba: Uint8ClampedArray;
  smallW: number;
  smallH: number;
  crops: NativeCropBuffer[];
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
  dhash: string;
  oledBandingPct: number;
  pureBlackPct: number;
  lightGlarePct: number;
  forensics?: ForensicsReport;
  theme: ThemePaletteSpec;
  layout: LayoutPreset;
  mode: "curator" | "theme";
  tone: ToneFilter;
  strict: boolean;
  allowSub4k: boolean;
  computeGradedProjection: boolean;
  mediaProfileFilter: MediaProfileFilter;
  query?: string;
  provenance?: ProvenanceInfo;
  minWidth?: number;
  minHeight?: number;
  minRatio?: number;
  maxRatio?: number;
  learnedThresholds?: LearnedThresholds;
  precomputedLabSmall?: Float32Array;
  precomputedTileGrid?: { tileActivities: Float32Array; activeTileRatio: number };
  hasThinFrameBorder?: boolean;
}

function runPreparedAnalysis(p: PreparedPipelineInput): QualityReport {
  const {
    smallRgba,
    smallW: sw,
    smallH: sh,
    crops,
    width: w,
    height: h,
    fileSize,
    dhash,
    oledBandingPct,
    pureBlackPct,
    lightGlarePct,
    forensics,
    theme,
    layout,
    mode,
    tone,
    strict,
    allowSub4k,
    computeGradedProjection,
    mediaProfileFilter,
    query,
    provenance,
    minWidth,
    minHeight,
    minRatio,
    maxRatio,
    learnedThresholds,
  } = p;

  const ratio = w / Math.max(1, h);
  const resTier = classifyResolutionTier(w, h);
  const is5k = resTier === "5K+";
  const is4k = is5k || resTier === "4K";
  const is2k = is4k || resTier === "2K";
  const is1080p = resTier === "1080p";

  // 1. Resolution & Aspect Gate
  if (
    minWidth !== undefined ||
    minHeight !== undefined ||
    minRatio !== undefined ||
    maxRatio !== undefined
  ) {
    const reqW = minWidth ?? 0;
    const reqH = minHeight ?? 0;
    if (w < reqW || h < reqH) {
      return buildZeroRejectReport({
        width: w,
        height: h,
        fileSize,
        dhash,
        reason: `Below minimum resolution (${w}x${h}, need ${reqW}x${reqH})`,
        rejectedByGate: "resolution",
        forensics,
      });
    }
    if (
      (minRatio !== undefined && ratio < minRatio) ||
      (maxRatio !== undefined && ratio > maxRatio)
    ) {
      return buildZeroRejectReport({
        width: w,
        height: h,
        fileSize,
        dhash,
        reason: `Orientation/aspect mismatch (${w}x${h}, ratio ${ratio.toFixed(2)})`,
        rejectedByGate: "resolution",
        forensics,
      });
    }
  } else if (!allowSub4k) {
    if (!is4k) {
      return buildZeroRejectReport({
        width: w,
        height: h,
        fileSize,
        dhash,
        reason: `Below 4K (${w}x${h})`,
        rejectedByGate: "resolution",
        forensics,
      });
    }

    if (mode !== "curator") {
      const badAspect =
        layout.aspectRatio === "9:19.5"
          ? ratio < 0.35 || ratio > 0.78
          : layout.aspectRatio === "21:9"
            ? ratio < 1.85 || ratio > 2.85
            : ratio < 1.48 || ratio > 2.15;

      if (badAspect) {
        return buildZeroRejectReport({
          width: w,
          height: h,
          fileSize,
          dhash,
          reason: `Bad aspect ratio (${ratio.toFixed(2)})`,
          rejectedByGate: "resolution",
          forensics,
        });
      }
    }
  }

  const badges: string[] = [];
  if (mode === "curator") {
    if (is5k) badges.push("5K+");
    else if (is4k) badges.push("4K");
    else if (is2k) badges.push("2K+");
    else if (is1080p) badges.push("1080p");
  } else {
    if (is5k) badges.push("5K+");
    else if (is4k) badges.push("4K");
    else badges.push("Sub-4K");
  }

  const smallPixels = sw * sh;
  const labSmall = p.precomputedLabSmall ?? rgbaToOklabBuffer(smallRgba, smallPixels);

  const lumaGrid = new Float32Array(smallPixels);
  for (let i = 0; i < smallPixels; i++) {
    lumaGrid[i] = labSmall[i * 3];
  }

  // 2. 8x5 Tile Spatial Activity & Desktop Negative Space
  const tilesX = 8;
  const tilesY = 5;
  const { tileActivities, activeTileRatio } =
    p.precomputedTileGrid ?? computeTileActivityGrid(labSmall, sw, sh, tilesX, tilesY);
  const negativeSpaceScore = computeNegativeSpaceScore(
    tileActivities,
    tilesX,
    tilesY,
    activeTileRatio,
  );

  // 3. Quantized 12x12x12 OKLab unique color richness bins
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

  // 4. Palette conformity, Luma, Chroma, Warm/Cool bias, K-Means residual
  const {
    conformity: conformityScore,
    meanLuma,
    darkRatio,
    meanChroma,
    warmCoolBias,
    kmeansResidual,
    dominantHex,
  } = scorePaletteConformity(labSmall, smallPixels, theme);

  // 5. Native 1:1 Crop Metrics: Multi-Zone Sharpness, Immerkær Noise Floor,
  //    Multi-Period Blockiness, 1D FFT Resampling, Edge Ringing & Banding
  const { sharpness, noiseFloorLap, centralCrop, bestCrop, zones } = evaluateCropZones(crops, w, h);
  const { blockinessRatio, upscaledBlockPeriod } = computeBlockinessAndPeriod(
    centralCrop,
    bestCrop,
    w,
    h,
  );
  const resamplingSpikeSnr = Math.max(
    computeResamplingSpikeSnr(bestCrop),
    centralCrop !== bestCrop ? computeResamplingSpikeSnr(centralCrop) : 0.0,
  );
  const edgeRingingScore = Math.max(
    computeEdgeRingingScore(bestCrop),
    centralCrop !== bestCrop ? computeEdgeRingingScore(centralCrop) : 0.0,
  );
  const bandingIndex = computeBandingIndex(zones);
  const logoSlabScore = computeLogoSlabScore(labSmall, sw, sh);

  // 6. Media Profile Classification (4-Layer Log-Odds Classifier)
  const pixelFeatures = computeProfilePixelFeatures(
    smallRgba,
    labSmall,
    sw,
    sh,
    bestCrop,
    uniqueColorBins,
    kmeansResidual,
    noiseFloorLap,
    pureBlackPct,
  );
  const { profile: resolvedProfile, confidence: profileConfidence } = classifyMediaProfile({
    mediaProfile: mediaProfileFilter,
    provenance,
    forensics,
    query,
    pixels: pixelFeatures,
  });

  // 7. Profile-Aware AI Slop Score & Sub-Scores
  const { aiSlopScore, aiSubScores } = computeAiSlopComponents(
    labSmall,
    smallPixels,
    lightGlarePct,
    meanLuma,
    bestCrop,
    mode === "curator" ? resolvedProfile : "photo",
  );

  // 8. Letterbox / Uniform Border & Art Museum Frame Border Checks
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
        const r = smallRgba[off] * inv255;
        const g = smallRgba[off + 1] * inv255;
        const b = smallRgba[off + 2] * inv255;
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

  const hasSevereLetterbox = detectSevereLetterbox(smallRgba, sw, sh, 4);
  const hasUniformLetterbox =
    hasSevereLetterbox ||
    (topStats.std < 0.002 &&
      botStats.std < 0.002 &&
      midStats.std > 0.10 &&
      (topStats.mean < 0.01 || topStats.mean > 0.99));

  const hasInteriorDivider = detectInteriorDividerBar(smallRgba, sw, sh, 4);
  const hasWhiteCutout = detectWhiteCutoutPerimeter(smallRgba, sw, sh, 4);
  const hasMuseumBorder =
    resolvedProfile === "art" ? detectMuseumBorder(smallRgba, sw, sh) : false;
  const hasThinFrameBorder = Boolean(p.hasThinFrameBorder);

  const letterboxPen = !theme.oledBlack && tone !== "oled" && hasUniformLetterbox ? 18.0 : 0.0;

  // 9. Bar-edge legibility, Widget safe-zone quietness & Hygiene notes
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

  // 10. Compression density & Provenance merge
  const megapixels = (w * h) / 1_000_000.0;
  const kbPerMp = fileSize > 0 ? fileSize / 1024.0 / Math.max(1.0, megapixels) : 0.0;
  const kbPerMpRounded = round1(kbPerMp);
  const mime = (p.mimeType ?? "").toLowerCase();
  const isJpeg = mime.includes("jpeg") || mime.includes("jpg");
  const isLossy = isJpeg || mime.includes("webp");

  const cameraName = forensics?.camera ?? provenance?.camera;
  const hasCameraExif = Boolean(cameraName);
  const effectiveYear = parseYearFromDate(forensics?.dateTaken) ?? provenance?.createdYear;
  const isPreAi = Boolean(
    forensics?.isPreAiExif ||
      provenance?.isPreAiEra ||
      (effectiveYear !== undefined && effectiveYear >= 1000 && effectiveYear <= 2021),
  );
  const isHumanJuried = Boolean(provenance?.isHumanJuried);
  const isOledLike = tone === "oled" || pureBlackPct >= 25.0;

  // 11. Profile-Tailored Human Quality Score (0..100)
  const thresholds = learnedThresholds ?? getDefaultThresholdsForProfile(resolvedProfile);
  const curatorResBonus = is5k ? 4.0 : is4k ? 2.5 : is2k ? 0.5 : is1080p ? 0.0 : -2.0;
  const provenanceBoost = Math.min(
    8.0,
    (hasCameraExif ? 4.0 : 0.0) + (isPreAi ? 3.5 : 0.0) + (isHumanJuried ? 2.5 : 0.0),
  );
  const curatorLetterboxPen =
    !isOledLike && !theme.oledBlack && hasUniformLetterbox ? 14.0 : 0.0;

  const densityClean =
    isLossy && fileSize > 0
      ? isOledLike && kbPerMp >= 55.0
        ? 92.0
        : resolvedProfile === "digital"
          ? 94.0
          : clamp(40.0 + ((kbPerMp - Math.max(20.0, thresholds.kbPerMpMin - 5.0)) / 140.0) * 56.0, 20.0, 96.0)
      : 96.0;
  const blockClean = clamp(100.0 - Math.max(0.0, blockinessRatio - 1.08) * 310.0, 15.0, 100.0);
  const oledBandPen =
    oledBandingPct >= 15.0 ? Math.min(12.0, (oledBandingPct - 15.0) * 0.4) : 0.0;

  const tileRichness = clamp(
    (activeTileRatio / (isOledLike ? 0.45 : 0.72)) * 95.0,
    20.0,
    100.0,
  );
  const colorRichness = clamp(28.0 + Math.log1p(uniqueColorBins) * 19.0, 25.0, 100.0);
  const spatialScore = 0.52 * tileRichness + 0.48 * colorRichness;

  const naturalnessComponent = clamp(
    100.0 - aiSlopScore * 0.85 - Math.max(0.0, aiSlopScore - 40.0) * 0.45,
    0.0,
    100.0,
  );

  let baseHumanQualityScore: number;

  if (mode === "curator" && resolvedProfile === "anime") {
    const sharpComp =
      sharpness >= 0.48
        ? clamp(78.0 + ((sharpness - 0.48) / 0.45) * 22.0, 78.0, 100.0)
        : clamp(22.0 + (sharpness / 0.48) * 56.0, 15.0, 78.0);
    const lineCleanComp = clamp(
      100.0 -
        edgeRingingScore * 0.85 -
        Math.max(0.0, blockinessRatio - 1.06) * 280.0 -
        bandingIndex * 0.22 -
        oledBandPen,
      0.0,
      100.0,
    );
    const animeSpatial = clamp(Math.max(spatialScore, 72.0 - logoSlabScore * 0.35), 25.0, 100.0);
    const compComp = 0.55 * animeSpatial + 0.45 * Math.max(58.0, negativeSpaceScore);
    baseHumanQualityScore = round1(
      clamp(
        0.24 * sharpComp +
          0.34 * lineCleanComp +
          0.22 * compComp +
          0.20 * naturalnessComponent +
          curatorResBonus +
          provenanceBoost -
          curatorLetterboxPen,
        0.0,
        100.0,
      ),
    );
  } else if (mode === "curator" && resolvedProfile === "art") {
    const sharpComp =
      sharpness >= 0.40
        ? clamp(78.0 + ((sharpness - 0.40) / 0.45) * 22.0, 78.0, 100.0)
        : clamp(28.0 + (sharpness / 0.40) * 50.0, 20.0, 78.0);
    const cleanComp = clamp(
      0.45 * densityClean + 0.55 * blockClean - oledBandPen - edgeRingingScore * 0.18,
      0.0,
      100.0,
    );
    const artNegSpace = Math.max(65.0, negativeSpaceScore);
    const compComp = 0.55 * spatialScore + 0.45 * artNegSpace;
    const museumPen = hasMuseumBorder ? 18.0 : 0.0;
    baseHumanQualityScore = round1(
      clamp(
        0.20 * sharpComp +
          0.24 * cleanComp +
          0.28 * compComp +
          0.28 * naturalnessComponent +
          curatorResBonus +
          provenanceBoost -
          museumPen -
          curatorLetterboxPen,
        0.0,
        100.0,
      ),
    );
  } else if (mode === "curator" && resolvedProfile === "digital") {
    const sharpComp =
      sharpness >= 0.44
        ? clamp(78.0 + ((sharpness - 0.44) / 0.48) * 22.0, 78.0, 100.0)
        : clamp(25.0 + (sharpness / 0.44) * 53.0, 18.0, 78.0);
    const oledHygienePen = oledBandingPct >= 8.0 ? Math.min(24.0, (oledBandingPct - 8.0) * 0.8) : 0.0;
    const gradientCleanComp = clamp(
      100.0 -
        bandingIndex * 0.82 -
        edgeRingingScore * 0.62 -
        oledHygienePen -
        Math.max(0.0, blockinessRatio - 1.05) * 260.0,
      0.0,
      100.0,
    );
    // Reward intentional minimalism instead of penalizing low activeTileRatio / uniqueColorBins
    const minimalComp = clamp(
      84.0 + (negativeSpaceScore - 50.0) * 0.32 - logoSlabScore * 0.45 + (pureBlackPct >= 15.0 ? 5.0 : 0.0),
      25.0,
      100.0,
    );
    const compComp = Math.max(0.55 * spatialScore + 0.45 * negativeSpaceScore, minimalComp);
    baseHumanQualityScore = round1(
      clamp(
        0.20 * sharpComp +
          0.38 * gradientCleanComp +
          0.22 * compComp +
          0.20 * naturalnessComponent +
          curatorResBonus +
          provenanceBoost,
        0.0,
        100.0,
      ),
    );
  } else {
    // Photo (and Theme-mode reference score)
    const sharpComponent =
      sharpness >= 0.70
        ? clamp(78.0 + ((sharpness - 0.70) / 0.45) * 22.0, 78.0, 100.0)
        : clamp(20.0 + (sharpness / 0.70) * 58.0, 15.0, 78.0);
    const cleanlinessComponent = clamp(
      0.45 * densityClean +
        0.55 * blockClean -
        oledBandPen -
        Math.max(0.0, edgeRingingScore - 35.0) * 0.25 -
        Math.max(0.0, bandingIndex - 50.0) * 0.2,
      0.0,
      100.0,
    );
    const compositionComponent = 0.58 * spatialScore + 0.42 * negativeSpaceScore;
    baseHumanQualityScore = round1(
      clamp(
        0.30 * sharpComponent +
          0.22 * cleanlinessComponent +
          0.24 * compositionComponent +
          0.24 * naturalnessComponent +
          curatorResBonus +
          provenanceBoost -
          curatorLetterboxPen,
        0.0,
        100.0,
      ),
    );
  }

  const sharedMetrics = {
    mediaProfile: resolvedProfile,
    profileConfidence,
    kbPerMp: kbPerMpRounded,
    hasUniformLetterbox,
    aiSubScores,
    blockinessRatio,
    ...(upscaledBlockPeriod !== undefined ? { upscaledBlockPeriod } : {}),
    resamplingSpikeSnr,
    noiseFloorLap,
    edgeRingingScore,
    bandingIndex,
    logoSlabScore,
    aiSlopScore,
    negativeSpaceScore,
    warmCoolBias,
  };

  // -------------------------------------------------------------------------
  // Curator Mode Branch (4-Profile Perceptual & Forensics Auditing)
  // -------------------------------------------------------------------------
  if (mode === "curator") {
    const minTilesCurator =
      resolvedProfile === "anime"
        ? isOledLike
          ? 0.20
          : 0.28
        : isOledLike
          ? 0.24
          : 0.42;

    const isFlatSlabCurator =
      resolvedProfile === "digital"
        ? false
        : resolvedProfile === "anime"
          ? activeTileRatio < minTilesCurator && uniqueColorBins < 14
          : (activeTileRatio < minTilesCurator && uniqueColorBins < 22) ||
            (!isOledLike && activeTileRatio < 0.40 && fileSize > 0 && kbPerMp < 28.0);

    let rejectReason = "";
    let rejectedByGate: RejectGateId | undefined;

    const isTaggedAnimeScreenshot = Boolean(
      provenance?.tags?.some((t) =>
        /\b(?:anime\s+screenshot|tv\s+screenshot|screencap|screen\s*cap)\b/i.test(t),
      ),
    );

    if (forensics?.aiDetected) {
      rejectReason = `AI metadata detected (${forensics.aiReasons[0] ?? "AI signature"})`;
      rejectedByGate = "forensics_ai";
    } else if (forensics?.upscalerDetected) {
      rejectReason = `AI upscaler detected (${forensics.upscalerReasons[0] ?? "AI upscaler"})`;
      rejectedByGate = "forensics_upscaler";
    } else if (resolvedProfile === "digital" && logoSlabScore >= 75.0) {
      rejectReason = "Centered minimal logo slab";
      rejectedByGate = "logo_slab";
    } else if (hasInteriorDivider) {
      rejectReason = "Multi-panel split or interior divider bar detected";
      rejectedByGate = "museum_border";
    } else if (hasWhiteCutout) {
      rejectReason = "Pure-white cutout backdrop detected";
      rejectedByGate = "museum_border";
    } else if (tone !== "oled" && !theme.oledBlack && hasSevereLetterbox) {
      rejectReason = "Uniform letterbox or pillarbox bars detected";
      rejectedByGate = "museum_border";
    } else if (isFlatSlabCurator) {
      rejectReason = "Flat / minimal logo slab";
      rejectedByGate = "flat_slab";
    } else if (
      isJpeg &&
      fileSize > 0 &&
      thresholds.kbPerMpMin > 0 &&
      kbPerMp < thresholds.kbPerMpMin &&
      !isOledLike
    ) {
      rejectReason = `Heavily compressed JPEG (${Math.round(kbPerMp)} KB/MP)`;
      rejectedByGate = "jpeg_density";
    } else if (
      blockinessRatio >= thresholds.blockinessMax ||
      (isJpeg && fileSize > 0 && blockinessRatio >= thresholds.blockinessMax - 0.08 && kbPerMp < 85.0)
    ) {
      rejectReason = "Visible JPEG compression blockiness";
      rejectedByGate = "blockiness";
    } else if (strict && upscaledBlockPeriod !== undefined) {
      rejectReason = `Upscaled JPEG compression grid (${upscaledBlockPeriod}px blocks)`;
      rejectedByGate = "upscaled_fft";
    } else if (resolvedProfile === "anime" && edgeRingingScore >= 68.0) {
      rejectReason = `Severe mosquito noise or halo ringing (${Math.round(edgeRingingScore)}/100)`;
      rejectedByGate = "edge_ringing";
    } else if (strict && resolvedProfile !== "anime" && edgeRingingScore >= 78.0) {
      rejectReason = `Heavy sharpening halos or edge ringing (${Math.round(edgeRingingScore)}/100)`;
      rejectedByGate = "edge_ringing";
    } else if (resolvedProfile === "digital" && bandingIndex >= 65.0) {
      rejectReason = `Visible 8-bit gradient banding (${Math.round(bandingIndex)}/100)`;
      rejectedByGate = "banding";
    } else if (
      strict &&
      resolvedProfile === "anime" &&
      (w >= 3200 || h >= 1800) &&
      isTaggedAnimeScreenshot &&
      (hasThinFrameBorder || bandingIndex >= 35.0 || noiseFloorLap <= 0.0012 || sharpness < 0.48)
    ) {
      rejectReason = "Upscaled TV anime screenshot (synthetic/denoised 4K upscale)";
      rejectedByGate = "upscaled_fft";
    } else if (
      strict &&
      resolvedProfile === "anime" &&
      (w >= 3200 || h >= 1800) &&
      bandingIndex >= 55.0 &&
      noiseFloorLap <= 0.0008
    ) {
      rejectReason = `Heavy gradient banding / over-denoised anime upscale (${Math.round(bandingIndex)}/100)`;
      rejectedByGate = "banding";
    } else if (strict && (w >= 2560 || h >= 2560) && sharpness < thresholds.sharpnessMin) {
      rejectReason = `Upscaled or soft at native 1:1 (sharpness ${sharpness.toFixed(2)}×)`;
      rejectedByGate = "sharpness";
    } else if (
      strict &&
      (w >= 2560 || h >= 2560) &&
      resamplingSpikeSnr >= 14.0 &&
      sharpness < thresholds.sharpnessMin + 0.16
    ) {
      rejectReason = `Upscaled resampling artifact detected (FFT SNR ${resamplingSpikeSnr.toFixed(1)}×)`;
      rejectedByGate = "upscaled_fft";
    } else if (strict && (hasThinFrameBorder || (resolvedProfile === "art" && hasMuseumBorder))) {
      rejectReason =
        resolvedProfile === "art"
          ? "Museum mat or studio backdrop border detected"
          : "Thin frame border detected around image edges";
      rejectedByGate = "museum_border";
    } else if (tone === "dark" && meanLuma > 0.58) {
      rejectReason = `Too bright for Dark tone filter (luma ${Math.round(meanLuma * 100)}%)`;
      rejectedByGate = "tone";
    } else if (tone === "oled" && pureBlackPct < 12.0 && darkRatio < 0.35) {
      rejectReason = `Insufficient true black for OLED filter (${Math.round(pureBlackPct)}% pure black)`;
      rejectedByGate = "tone";
    } else if (tone === "light" && meanLuma < 0.42) {
      rejectReason = `Too dark for Light tone filter (luma ${Math.round(meanLuma * 100)}%)`;
      rejectedByGate = "tone";
    } else if (strict && aiSlopScore >= thresholds.aiSlopMax && !hasCameraExif && !isPreAi) {
      rejectReason = "Over-processed synthetic / AI-like look";
      rejectedByGate = "ai_slop";
    }

    const rejected = rejectReason.length > 0;
    const finalHumanScore = rejected
      ? forensics?.aiDetected || forensics?.upscalerDetected
        ? 0.0
        : round1(Math.min(25.0, baseHumanQualityScore))
      : baseHumanQualityScore;

    let gradedConformity = conformityScore;
    if (!rejected && computeGradedProjection) {
      const lut = buildOklabLut(theme.palette, {
        gridSize: 33,
        strength: theme.gradeStrength,
        preserveLuminance: theme.preserveLuminance,
        protectHighlights: theme.protectHighlights,
        oledBlack: theme.oledBlack,
      });
      const gradedRgb = applyLutTrilinearRgb(smallRgba, sw, sh, lut, 33, {
        oledBlack: theme.oledBlack,
      });
      const gradedLab = rgbFloatToOklabBuffer(gradedRgb, smallPixels);
      gradedConformity = scorePaletteConformity(gradedLab, smallPixels, theme).conformity;
    }

    let verdict: "verified" | "caution" | "rejected";
    const verdictReasons: string[] = [];

    if (rejected) {
      verdict = "rejected";
      verdictReasons.push(rejectReason);
      if (cameraName && !forensics?.aiDetected) {
        verdictReasons.push(
          resolvedProfile === "art" ? `Archival scan (${cameraName})` : `Shot on ${cameraName}`,
        );
      }
      if (blockinessRatio >= 1.24 && !rejectReason.toLowerCase().includes("blockiness")) {
        verdictReasons.push(`Blockiness ${blockinessRatio.toFixed(2)}×`);
      }
    } else {
      const sharpCautionFloor =
        resolvedProfile === "photo"
          ? 0.68
          : resolvedProfile === "anime"
            ? thresholds.sharpnessMin + 0.08
            : resolvedProfile === "art"
              ? thresholds.sharpnessMin + 0.08
              : thresholds.sharpnessMin + 0.08;

      const slopCautionFloor =
        resolvedProfile === "photo" ? 52.0 : Math.max(58.0, thresholds.aiSlopMax - 18.0);

      const isCaution =
        (aiSlopScore >= slopCautionFloor && !hasCameraExif && !isPreAi) ||
        blockinessRatio >= 1.18 ||
        edgeRingingScore >= (resolvedProfile === "anime" ? 46.0 : 58.0) ||
        (resolvedProfile === "digital" && bandingIndex >= 42.0) ||
        (resolvedProfile === "art" && hasMuseumBorder) ||
        ((w >= 2560 || h >= 2560) && sharpness < sharpCautionFloor) ||
        baseHumanQualityScore < 70.0;

      verdict = isCaution ? "caution" : "verified";

      // Profile-aware badges
      if (resolvedProfile === "anime") {
        badges.push("Anime");
        if (sharpness >= 0.48 && edgeRingingScore < 32.0) {
          badges.push("Crisp Linework");
        }
        if (sharpness >= 0.72) {
          badges.push("Verified Sharp");
        }
      } else if (resolvedProfile === "art") {
        badges.push("Fine Art");
        if (hasCameraExif) {
          badges.push("Archival Scan");
        } else if (isHumanJuried || (effectiveYear !== undefined && effectiveYear < 1995)) {
          badges.push("Museum Archive");
        }
      } else if (resolvedProfile === "digital") {
        badges.push("Digital");
        if (bandingIndex < 25.0 && oledBandingPct < 3.0) {
          badges.push("Clean Gradients");
        }
        if (sharpness >= 0.72) {
          badges.push("Verified Sharp");
        }
      } else {
        if (sharpness >= 0.72) {
          badges.push("Verified Sharp");
        }
        if (hasCameraExif) {
          badges.push("Camera Photo");
        }
      }

      if (isPreAi) {
        badges.push("Pre-AI");
      }
      if (pureBlackPct >= 15.0 || (tone === "oled" && darkRatio >= 0.40)) {
        badges.push("OLED Black");
      }

      // 2-4 concise plain-English verdict reasons
      if (resolvedProfile === "anime") {
        if (edgeRingingScore < 25.0) {
          verdictReasons.push("Clean cel linework");
        } else if (edgeRingingScore >= 46.0) {
          verdictReasons.push("Mild mosquito ringing around ink");
        }
        if (sharpness >= 0.48) {
          verdictReasons.push(is4k ? "Crisp native 4K anime" : "Crisp native line detail");
        } else {
          verdictReasons.push(`Slightly soft linework (${sharpness.toFixed(2)}×)`);
        }
      } else if (resolvedProfile === "art") {
        if (hasCameraExif) {
          verdictReasons.push(`Archival scan (${cameraName})`);
        } else if (isHumanJuried) {
          verdictReasons.push("Museum archive source");
        }
        if (sharpness >= 0.42) {
          verdictReasons.push("Rich brushwork & canvas texture");
        }
      } else if (resolvedProfile === "digital") {
        if (bandingIndex < 25.0) {
          verdictReasons.push("Smooth banding-free gradients");
        } else if (bandingIndex >= 42.0) {
          verdictReasons.push(`Mild gradient banding (${Math.round(bandingIndex)}/100)`);
        }
        if (pureBlackPct >= 15.0 && oledBandingPct < 3.0) {
          verdictReasons.push("True OLED #000000 blacks");
        } else if (logoSlabScore < 35.0) {
          verdictReasons.push("Intentional minimal composition");
        }
      } else {
        if (sharpness >= 0.72) {
          verdictReasons.push(
            is5k
              ? "Native 5K+ crisp"
              : is4k
                ? "Native 4K crisp"
                : is2k
                  ? "Native 2K+ crisp"
                  : "Crisp native detail",
          );
        } else if (sharpness < 0.68) {
          verdictReasons.push(`Slightly soft at 1:1 (${sharpness.toFixed(2)}×)`);
        }

        if (cameraName) {
          verdictReasons.push(`Shot on ${cameraName}`);
        }
      }

      if (isPreAi) {
        verdictReasons.push(effectiveYear ? `Pre-AI (${effectiveYear})` : "Pre-AI archive");
      } else if (isHumanJuried && resolvedProfile !== "art") {
        verdictReasons.push("Human-juried source");
      }

      if (blockinessRatio >= 1.18) {
        verdictReasons.push("Mild JPEG compression artifacts");
      } else if (
        !isLossy ||
        (blockinessRatio <= 1.10 && (fileSize === 0 || kbPerMp >= 90.0 || isOledLike))
      ) {
        verdictReasons.push("Clean compression");
      }

      if (aiSlopScore >= slopCautionFloor && !hasCameraExif && !isPreAi) {
        verdictReasons.push("Heavy saturation / HDR processing");
      } else if (negativeSpaceScore >= 72.0) {
        verdictReasons.push("Great icon space");
      } else if (aiSlopScore <= 22.0 && resolvedProfile === "photo") {
        verdictReasons.push("Natural photographic color");
      }

      if (verdictReasons.length < 2) {
        verdictReasons.push("Balanced composition");
      }
    }

    return {
      width: w,
      height: h,
      fileSize,
      dhash,
      totalScore: finalHumanScore,
      qualityScore: finalHumanScore,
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
      ...sharedMetrics,
      humanQualityScore: finalHumanScore,
      ...(forensics ? { forensics } : {}),
      verdict,
      verdictReasons: verdictReasons.slice(0, 4),
      ...(rejectedByGate ? { rejectedByGate } : {}),
      rejected,
      rejectReason,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

  // -------------------------------------------------------------------------
  // Default Theme Mode Branch (100% Backwards-Compatible)
  // -------------------------------------------------------------------------
  const themeStructuralRejectReason = hasInteriorDivider
    ? "Multi-panel split or interior divider bar detected"
    : hasWhiteCutout
      ? "Pure-white cutout backdrop detected"
      : tone !== "oled" && !theme.oledBlack && hasSevereLetterbox
        ? "Uniform letterbox or pillarbox bars detected"
        : "";

  if (themeStructuralRejectReason) {
    return {
      width: w,
      height: h,
      fileSize,
      dhash,
      totalScore: 10.0,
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
      ...sharedMetrics,
      humanQualityScore: round1(Math.min(20.0, baseHumanQualityScore)),
      ...(forensics ? { forensics } : {}),
      verdict: "rejected",
      verdictReasons: [themeStructuralRejectReason],
      rejectedByGate: "museum_border",
      rejected: true,
      rejectReason: themeStructuralRejectReason,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

  const minTiles = theme.oledBlack ? 0.24 : 0.42;
  const isFlatSlab =
    (activeTileRatio < minTiles && uniqueColorBins < 22) ||
    (!theme.oledBlack && activeTileRatio < 0.40 && fileSize > 0 && kbPerMp < 28.0);

  if (isFlatSlab) {
    const reason = `Flat/minimal logo slab (tiles=${activeTileRatio.toFixed(2)}, bins=${uniqueColorBins})`;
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
      ...sharedMetrics,
      humanQualityScore: round1(Math.min(20.0, baseHumanQualityScore)),
      ...(forensics ? { forensics } : {}),
      verdict: "rejected",
      verdictReasons: [reason],
      rejectedByGate: "flat_slab",
      rejected: true,
      rejectReason: reason,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

  if (isJpeg && fileSize > 0 && kbPerMp < 42.0 && !theme.oledBlack) {
    const reason = `Heavily compressed JPEG (${Math.round(kbPerMp)} KB/MP)`;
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
      ...sharedMetrics,
      humanQualityScore: round1(Math.min(20.0, baseHumanQualityScore)),
      ...(forensics ? { forensics } : {}),
      verdict: "rejected",
      verdictReasons: [reason],
      rejectedByGate: "jpeg_density",
      rejected: true,
      rejectReason: reason,
      badges,
      hygieneNotes,
      dominantHex,
    };
  }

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

  let gradedConformity = conformityScore;
  if (computeGradedProjection) {
    const lut = buildOklabLut(theme.palette, {
      gridSize: 33,
      strength: theme.gradeStrength,
      preserveLuminance: theme.preserveLuminance,
      protectHighlights: theme.protectHighlights,
      oledBlack: theme.oledBlack,
    });
    const gradedRgb = applyLutTrilinearRgb(smallRgba, sw, sh, lut, 33, {
      oledBlack: theme.oledBlack,
    });
    const gradedLab = rgbFloatToOklabBuffer(gradedRgb, smallPixels);
    gradedConformity = scorePaletteConformity(gradedLab, smallPixels, theme).conformity;
  }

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

  const themeVerdict: "verified" | "caution" | "rejected" =
    forensics?.aiDetected || forensics?.upscalerDetected
      ? "caution"
      : baseHumanQualityScore >= 70.0 && blockinessRatio < 1.18
        ? "verified"
        : "caution";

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
    ...sharedMetrics,
    humanQualityScore: baseHumanQualityScore,
    ...(forensics ? { forensics } : {}),
    verdict: themeVerdict,
    rejected: false,
    rejectReason: "",
    badges,
    hygieneNotes,
    dominantHex,
  };
}

// ---------------------------------------------------------------------------
// Public Wallpaper Analyzers & Fast Widget Quietness Recomputer
// ---------------------------------------------------------------------------

export interface AnalyzeImageInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
  rawBytes?: Uint8Array | ArrayBuffer;
}

export interface AnalyzeOptions {
  allowSub4k?: boolean;
  computeGradedProjection?: boolean;
  mode?: "curator" | "theme";
  tone?: ToneFilter;
  strict?: boolean;
  mediaProfile?: MediaProfileFilter;
  query?: string;
  learnedThresholds?: LearnedThresholds;
  precomputedForensics?: ForensicsReport;
  rawBytes?: Uint8Array | ArrayBuffer;
  provenance?: ProvenanceInfo;
  minWidth?: number;
  minHeight?: number;
  minRatio?: number;
  maxRatio?: number;
}

/**
 * Comprehensive perceptual OKLab wallpaper quality, sharpness, composition,
 * QD-OLED luminance hygiene, bar-legibility, widget quietness, image forensics,
 * 4-media-profile auditing, and theme/curator analysis.
 */
export function analyzeImageData(
  input: AnalyzeImageInput,
  theme: ThemePaletteSpec,
  layout: LayoutPreset,
  opts?: AnalyzeOptions,
): QualityReport {
  const { rgba, width: w, height: h, fileSize } = input;
  const mode = opts?.mode ?? "theme";
  const tone: ToneFilter = opts?.tone ?? "any";
  const strict = opts?.strict ?? true;
  const allowSub4k = opts?.allowSub4k ?? true;
  const computeGradedProjection =
    opts?.computeGradedProjection ?? (mode === "curator" ? false : true);
  const rawBytes = opts?.rawBytes ?? input.rawBytes;
  const forensics: ForensicsReport | undefined =
    opts?.precomputedForensics ?? (rawBytes ? inspectImageForensics(rawBytes) : undefined);

  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) {
    return buildZeroRejectReport({
      width: w,
      height: h,
      fileSize,
      dhash: "",
      reason: `Invalid image buffer (${w}x${h})`,
      forensics,
    });
  }

  const dhash = computeDhash(rgba, w, h);
  const { oledBandingPct, pureBlackPct, lightGlarePct } = sampleNearBlackAndGlareExact(rgba, w, h);

  const isPortraitImg = h > w;
  const targetW = isPortraitImg ? 270 : 480;
  const targetH = isPortraitImg ? 480 : 270;
  const sw = w > 560 || h > 320 ? targetW : Math.max(16, w);
  const sh = w > 560 || h > 320 ? targetH : Math.max(10, h);

  const smallRgba = resizeRgba(rgba, w, h, sw, sh);
  const labSmall = rgbaToOklabBuffer(smallRgba, sw * sh);
  const tileGrid = computeTileActivityGrid(labSmall, sw, sh, 8, 5);

  const cropRects = selectSalientCropRects(tileGrid.tileActivities, 8, 5, w, h, 512);
  const crops: NativeCropBuffer[] = cropRects.map((rect) => ({
    rgba: extractRgbaSubcrop(rgba, w, rect.x0, rect.y0, rect.cw, rect.ch),
    w: rect.cw,
    h: rect.ch,
    x0: rect.x0,
    y0: rect.y0,
  }));

  const hasThinFrameBorder = detectThinFrameBorderFromStrips(
    extractNativeEdgeStripsFromRgba(rgba, w, h),
  );

  return runPreparedAnalysis({
    smallRgba,
    smallW: sw,
    smallH: sh,
    crops,
    width: w,
    height: h,
    fileSize,
    mimeType: input.mimeType,
    dhash,
    oledBandingPct,
    pureBlackPct,
    lightGlarePct,
    forensics,
    theme,
    layout,
    mode,
    tone,
    strict,
    allowSub4k,
    computeGradedProjection,
    mediaProfileFilter: opts?.mediaProfile ?? "auto",
    query: opts?.query,
    provenance: opts?.provenance,
    minWidth: opts?.minWidth,
    minHeight: opts?.minHeight,
    minRatio: opts?.minRatio,
    maxRatio: opts?.maxRatio,
    learnedThresholds: opts?.learnedThresholds,
    precomputedLabSmall: labSmall,
    precomputedTileGrid: tileGrid,
    hasThinFrameBorder,
  });
}

export interface AnalyzeCuratorCropsInput {
  smallRgba: Uint8ClampedArray;
  smallW: number;
  smallH: number;
  crops: NativeCropBuffer[];
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
  rawBytes?: Uint8Array | ArrayBuffer;
  precomputedForensics?: ForensicsReport;
  hasThinFrameBorder?: boolean;
}

export interface AnalyzeCuratorCropsOptions {
  tone?: ToneFilter;
  strict?: boolean;
  mediaProfile?: MediaProfileFilter;
  query?: string;
  provenance?: ProvenanceInfo;
  minWidth?: number;
  minHeight?: number;
  minRatio?: number;
  maxRatio?: number;
  learnedThresholds?: LearnedThresholds;
  allowSub4k?: boolean;
}

/**
 * Low-RAM Curator Mode analyzer operating on a downscaled preview (~480x270)
 * plus 1-3 native 1:1 crops (<= 512x512 each), matching full-image curator
 * auditing without ever allocating the full 3840x2160x4 RGBA buffer.
 */
export function analyzeCuratorCrops(
  input: AnalyzeCuratorCropsInput,
  opts?: AnalyzeCuratorCropsOptions,
): QualityReport {
  const { smallRgba, smallW, smallH, crops, width: w, height: h, fileSize } = input;
  const forensics: ForensicsReport | undefined =
    input.precomputedForensics ??
    (input.rawBytes ? inspectImageForensics(input.rawBytes) : undefined);

  if (
    w <= 0 ||
    h <= 0 ||
    smallW <= 0 ||
    smallH <= 0 ||
    smallRgba.length < smallW * smallH * 4 ||
    crops.length === 0
  ) {
    return buildZeroRejectReport({
      width: w,
      height: h,
      fileSize,
      dhash: "",
      reason: `Invalid crop buffers (${w}x${h})`,
      forensics,
    });
  }

  const dhash = computeDhash(smallRgba, smallW, smallH);
  // Global pure-black / glare from downscaled full frame; near-black banding checked on smallRgba
  const { oledBandingPct, pureBlackPct, lightGlarePct } = sampleNearBlackAndGlareExact(
    smallRgba,
    smallW,
    smallH,
  );

  return runPreparedAnalysis({
    smallRgba,
    smallW,
    smallH,
    crops,
    width: w,
    height: h,
    fileSize,
    mimeType: input.mimeType,
    dhash,
    oledBandingPct,
    pureBlackPct,
    lightGlarePct,
    forensics,
    theme: CURATOR_NEUTRAL_THEME_INTERNAL,
    layout: CURATOR_MINIMAL_LAYOUT_INTERNAL,
    mode: "curator",
    tone: opts?.tone ?? "any",
    strict: opts?.strict ?? true,
    allowSub4k: opts?.allowSub4k ?? true,
    computeGradedProjection: false,
    mediaProfileFilter: opts?.mediaProfile ?? "auto",
    query: opts?.query,
    provenance: opts?.provenance,
    minWidth: opts?.minWidth,
    minHeight: opts?.minHeight,
    minRatio: opts?.minRatio,
    maxRatio: opts?.maxRatio,
    learnedThresholds: opts?.learnedThresholds,
    hasThinFrameBorder: input.hasThinFrameBorder,
  });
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
