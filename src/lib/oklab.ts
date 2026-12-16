/**
 * Perceptual OKLab / OKLCH Color Science, Displacement RBF 3D-LUT Engine,
 * QD-OLED Black Floor Clamp, and Lossless 16-bit PNG Encoder.
 *
 * Uses Björn Ottosson's exact OKLab matrices and IEC 61966-2-1 sRGB transfer curves.
 */

export interface BuildOklabLutOptions {
  gridSize?: number;
  strength: number;
  preserveLuminance: number;
  protectHighlights: number;
  oledBlack: boolean;
  chromaScale?: number;
  linearBlend?: boolean;
}

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Parse `#rrggbb`, `#rgb`, `rrggbb`, `rgb`, or `#rrggbbaa` into normalized sRGB [0, 1]^3.
 */
export function hexToRgb01(hex: string): [number, number, number] {
  let s = hex.trim();
  if (s.startsWith("#")) s = s.slice(1);
  else if (s.startsWith("0x") || s.startsWith("0X")) s = s.slice(2);

  if (s.length === 3 || s.length === 4) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  } else if (s.length === 8) {
    s = s.slice(0, 6);
  }

  if (s.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(s)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }

  const r = parseInt(s.slice(0, 2), 16) / 255.0;
  const g = parseInt(s.slice(2, 4), 16) / 255.0;
  const b = parseInt(s.slice(4, 6), 16) / 255.0;
  return [r, g, b];
}

/**
 * Convert normalized sRGB [0, 1]^3 to lowercase `#rrggbb`.
 */
export function rgb01ToHex(r: number, g: number, b: number): string {
  const ri = Math.round(clamp01(r) * 255);
  const gi = Math.round(clamp01(g) * 255);
  const bi = Math.round(clamp01(b) * 255);
  return (
    "#" +
    ri.toString(16).padStart(2, "0") +
    gi.toString(16).padStart(2, "0") +
    bi.toString(16).padStart(2, "0")
  );
}

/**
 * Convert a normalized sRGB channel in [0, 1] to linear light (IEC 61966-2-1).
 */
export function srgbToLinear(c: number): number {
  if (c <= 0.0) return 0.0;
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Convert a linear light channel in [0, 1] to gamma-encoded sRGB (IEC 61966-2-1).
 */
export function linearToSrgb(c: number): number {
  if (c <= 0.0) return 0.0;
  if (c >= 1.0) return 1.0;
  if (c <= 0.0031308) return 12.92 * c;
  return 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
}

/**
 * Björn Ottosson exact Linear sRGB -> OKLab transform.
 */
function linearSrgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l > 0 ? l : 0);
  const m_ = Math.cbrt(m > 0 ? m : 0);
  const s_ = Math.cbrt(s > 0 ? s : 0);

  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bOut = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  return [L, a, bOut];
}

/**
 * Björn Ottosson exact OKLab -> Linear sRGB transform (unclipped).
 */
function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bOut = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [r, g, bOut];
}

/**
 * Convert sRGB in [0, 1]^3 -> perceptual OKLab [L, a, b].
 */
export function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
  return linearSrgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
}

/**
 * Convert perceptual OKLab [L, a, b] -> clipped sRGB in [0, 1]^3.
 */
export function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const [r, g, bLin] = oklabToLinearSrgb(L, a, b);
  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(bLin)];
}

/**
 * Convert sRGB in [0, 1]^3 -> polar OKLCH [L, C, Hdeg] with H in [0, 360).
 */
export function srgbToOklch(r: number, g: number, b: number): [number, number, number] {
  const [rawL, a, bVal] = srgbToOklab(r, g, b);
  const L = clamp01(rawL);
  const C = Math.hypot(a, bVal);
  let H = 0.0;
  if (C > 1e-7) {
    H = ((Math.atan2(bVal, a) * 180.0) / Math.PI + 360.0) % 360.0;
  }
  return [L, C, H];
}

function inLinearSrgbGamut(r: number, g: number, b: number, eps = 0.0): boolean {
  return (
    r >= -eps &&
    r <= 1.0 + eps &&
    g >= -eps &&
    g <= 1.0 + eps &&
    b >= -eps &&
    b <= 1.0 + eps
  );
}

/**
 * Convert OKLCH (L in [0,1], C >= 0, Hdeg in degrees) to sRGB [0,1]^3 using exact
 * binary-search chroma bisection whenever (L, C, H) lies outside the sRGB cube,
 * preserving target lightness L and hue H without channel-clipping hue drift.
 */
export function oklchToSrgbGamutMapped(
  L: number,
  C: number,
  Hdeg: number,
): [number, number, number] {
  const cL = clamp01(L);
  const cC = C > 0 ? C : 0;
  const cH = ((Hdeg % 360.0) + 360.0) % 360.0;

  if (cL <= 0.0) return [0.0, 0.0, 0.0];
  if (cL >= 1.0) return [1.0, 1.0, 1.0];

  const rad = (cH * Math.PI) / 180.0;
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  let [r, g, b] = oklabToLinearSrgb(cL, cC * cosH, cC * sinH);
  if (!inLinearSrgbGamut(r, g, b, 1e-6)) {
    let lo = 0.0;
    let hi = cC;
    for (let iter = 0; iter < 28; iter++) {
      const mid = 0.5 * (lo + hi);
      const [rm, gm, bm] = oklabToLinearSrgb(cL, mid * cosH, mid * sinH);
      if (inLinearSrgbGamut(rm, gm, bm, 0.0)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    [r, g, b] = oklabToLinearSrgb(cL, lo * cosH, lo * sinH);
  }

  return [linearToSrgb(clamp01(r)), linearToSrgb(clamp01(g)), linearToSrgb(clamp01(b))];
}

/**
 * Smooth C1 smoothstep OLED pure-black floor clamp on [0, 1] sRGB values.
 * Pixels with max(r, g, b) <= loLsb/255 snap strictly to 0.0; pixels in
 * (loLsb/255, hiLsb/255) ease smoothly via cubic Hermite smoothstep.
 */
export function applyOledBlackFloorSrgb(
  r: number,
  g: number,
  b: number,
  loLsb = 3.5,
  hiLsb = 11.0,
): [number, number, number] {
  const mx = Math.max(r, g, b);
  const lo = loLsb / 255.0;
  const hi = hiLsb / 255.0;
  const u = clamp01((mx - lo) / Math.max(1e-6, hi - lo));
  const ramp = u * u * (3.0 - 2.0 * u);
  return [r * ramp, g * ramp, b * ramp];
}

// ---------------------------------------------------------------------------
// Perceptual OKLab Displacement RBF 3D-LUT Builder with LRU Cache
// ---------------------------------------------------------------------------

const MAX_LUT_CACHE_ENTRIES = 48;
const lutCache = new Map<string, Float32Array>();

/**
 * Build a smooth (G x G x G x 3) Float32Array sRGB 3D LUT in perceptual OKLab
 * using displacement-based Gaussian RBF interpolation.
 *
 * CRITICAL MEMORY LAYOUT (zero-transpose WebGL2 TEXTURE_3D upload):
 *   b is outermost (0..G-1), g is middle (0..G-1), r is innermost (0..G-1):
 *   idx = ((bi * G + gi) * G + ri) * 3 -> [outR, outG, outB] in [0, 1].
 */
export function buildOklabLut(
  paletteHex: string[],
  opts: BuildOklabLutOptions,
): Float32Array {
  const G = Math.max(2, Math.floor(opts.gridSize ?? 33));
  const effStrength = clamp01(opts.strength);
  const preserveLum = clamp01(opts.preserveLuminance);
  const hlProtect = clamp01(opts.protectHighlights);
  const oledBlack = Boolean(opts.oledBlack);
  const chromaScale = opts.chromaScale ?? 1.0;
  const linearBlend = opts.linearBlend ?? true;

  const cleanPalette =
    paletteHex.length > 0 ? paletteHex.map((h) => h.trim().toLowerCase()) : ["#111111", "#eeeeee"];

  const cacheKey = [
    cleanPalette.join(","),
    G,
    effStrength.toFixed(3),
    preserveLum.toFixed(2),
    hlProtect.toFixed(2),
    oledBlack ? 1 : 0,
    chromaScale.toFixed(2),
    linearBlend ? 1 : 0,
  ].join("|");

  const cached = lutCache.get(cacheKey);
  if (cached) {
    // Refresh LRU recency
    lutCache.delete(cacheKey);
    lutCache.set(cacheKey, cached);
    return cached;
  }

  // Convert real palette anchors to OKLab
  const K = cleanPalette.length;
  const realL = new Float64Array(K);
  const realA = new Float64Array(K);
  const realB = new Float64Array(K);

  let maxPalChroma = 0.0;
  let minL = Infinity;
  let minLIdx = 0;
  let maxL = -Infinity;
  let maxLIdx = 0;

  for (let i = 0; i < K; i++) {
    const [pr, pg, pb] = hexToRgb01(cleanPalette[i]);
    const [pL, pA, pB] = srgbToOklab(pr, pg, pb);
    realL[i] = pL;
    realA[i] = pA;
    realB[i] = pB;
    const ch = Math.hypot(pA, pB);
    if (ch > maxPalChroma) maxPalChroma = ch;
    if (pL < minL) {
      minL = pL;
      minLIdx = i;
    }
    if (pL > maxL) {
      maxL = pL;
      maxLIdx = i;
    }
  }

  const isMono = maxPalChroma < 0.03;

  // Add subtle dark/bright stability anchors if absent so shadows/highlights stay smooth
  const addDark = minL > 0.10;
  const addBright = maxL < 0.92;
  const M = K + (addDark ? 1 : 0) + (addBright ? 1 : 0);

  const ancL = new Float64Array(M);
  const ancA = new Float64Array(M);
  const ancB = new Float64Array(M);
  ancL.set(realL);
  ancA.set(realA);
  ancB.set(realB);

  let extraCursor = K;
  if (addDark) {
    ancL[extraCursor] = Math.max(0.0, realL[minLIdx] * 0.45);
    ancA[extraCursor] = realA[minLIdx] * 0.4;
    ancB[extraCursor] = realB[minLIdx] * 0.4;
    extraCursor++;
  }
  if (addBright) {
    ancL[extraCursor] = Math.min(0.98, realL[maxLIdx] + (1.0 - realL[maxLIdx]) * 0.55);
    ancA[extraCursor] = realA[maxLIdx] * 0.35;
    ancB[extraCursor] = realB[maxLIdx] * 0.35;
  }

  // Precompute axis values & linear axis values
  const axis = new Float64Array(G);
  const linAxis = new Float64Array(G);
  const invGm1 = 1.0 / (G - 1);
  for (let i = 0; i < G; i++) {
    const v = i * invGm1;
    axis[i] = v;
    linAxis[i] = srgbToLinear(v);
  }

  // Preallocated scratch buffers (zero heap allocation inside the 35,937 loop)
  const dLBuf = new Float64Array(M);
  const dABuf = new Float64Array(M);
  const dBBuf = new Float64Array(M);
  const d2Buf = new Float64Array(M);

  const invTwoSigmaDir2 = 1.0 / (2.0 * 0.145 * 0.145);
  const invTwoSigmaLock2 = 1.0 / (2.0 * 0.045 * 0.045);
  const invTwoSigmaPull2 = 1.0 / (2.0 * 0.34 * 0.34);

  const lut = new Float32Array(G * G * G * 3);
  const oneMinusStrength = 1.0 - effStrength;
  const oneMinusPreserveLum = 1.0 - preserveLum;

  // Memory layout: b outermost, g middle, r innermost
  for (let bi = 0; bi < G; bi++) {
    const bSrgb = axis[bi];
    const bLin = linAxis[bi];
    for (let gi = 0; gi < G; gi++) {
      const gSrgb = axis[gi];
      const gLin = linAxis[gi];
      const rowBase = (bi * G + gi) * G;

      for (let ri = 0; ri < G; ri++) {
        const rSrgb = axis[ri];
        const rLin = linAxis[ri];

        // Grid color in OKLab
        const lCone = 0.4122214708 * rLin + 0.5363325363 * gLin + 0.0514459929 * bLin;
        const mCone = 0.2119034982 * rLin + 0.6806995451 * gLin + 0.1073969566 * bLin;
        const sCone = 0.0883024619 * rLin + 0.2817188376 * gLin + 0.6299787005 * bLin;

        const l_ = Math.cbrt(lCone > 0 ? lCone : 0);
        const m_ = Math.cbrt(mCone > 0 ? mCone : 0);
        const s_ = Math.cbrt(sCone > 0 ? sCone : 0);

        const gL = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
        const gA = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
        const gB = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

        // Displacement vectors & weighted OKLab squared distances
        let minD2 = Infinity;
        let minRealD2 = Infinity;
        for (let m = 0; m < M; m++) {
          const dL = ancL[m] - gL;
          const dA = ancA[m] - gA;
          const dB = ancB[m] - gB;
          const wL = dL * 1.15;
          const wA = dA * 1.65;
          const wB = dB * 1.65;
          const d2 = wL * wL + wA * wA + wB * wB;

          dLBuf[m] = dL;
          dABuf[m] = dA;
          dBBuf[m] = dB;
          d2Buf[m] = d2;

          if (d2 < minD2) minD2 = d2;
          if (m < K && d2 < minRealD2) minRealD2 = d2;
        }

        // Sharp local direction weights
        let dirWSum = 0.0;
        let tdL = 0.0;
        let tdA = 0.0;
        let tdB = 0.0;
        let rawPullSum = 0.0;

        for (let m = 0; m < M; m++) {
          const d2 = d2Buf[m];
          const dw = Math.exp(-(d2 - minD2) * invTwoSigmaDir2);
          dirWSum += dw;
          tdL += dw * dLBuf[m];
          tdA += dw * dABuf[m];
          tdB += dw * dBBuf[m];
          if (!isMono) {
            rawPullSum += Math.exp(-d2 * invTwoSigmaPull2);
          }
        }

        const invDirSum = 1.0 / (dirWSum + 1e-8);
        tdL *= invDirSum;
        tdA *= invDirSum;
        tdB *= invDirSum;

        // Fixed-point lock on real palette anchors
        const onPaletteDamp = 1.0 - Math.exp(-minRealD2 * invTwoSigmaLock2);

        // Unnormalized attraction envelope (monochrome themes keep full pull)
        const pull = isMono
          ? 1.0
          : 0.42 + 0.58 * (rawPullSum / (0.28 + rawPullSum));

        const effScale = onPaletteDamp * pull;
        const effDL = tdL * effScale;
        const effDA = tdA * effScale;
        const effDB = tdB * effScale;

        // Neutral-gray protection on chromatic themes
        let abGate = 1.0;
        if (!isMono) {
          const origChroma = Math.hypot(gA, gB);
          const tc = clamp01((origChroma - 0.018) / (0.080 - 0.018));
          abGate = tc * tc * (3.0 - 2.0 * tc);
        }

        // Smooth highlight protection (L in 0.76..0.96)
        let hlWeight = 1.0;
        if (hlProtect > 0.0) {
          const thl = clamp01((gL - 0.76) / (0.96 - 0.76));
          const hlSmooth = thl * thl * (3.0 - 2.0 * thl);
          hlWeight = 1.0 - hlProtect * hlSmooth;
        }

        let LOut = gL + oneMinusPreserveLum * effDL * hlWeight;
        let aOut = (gA + effDA * abGate * hlWeight) * chromaScale;
        let bOut = (gB + effDB * abGate * hlWeight) * chromaScale;

        // OLED toe & near-black desaturation
        if (oledBlack) {
          const toe = clamp01((LOut - 0.04) / 0.14);
          const toeSmooth = toe * toe * (3.0 - 2.0 * toe);
          if (LOut < 0.18) {
            LOut = LOut * (0.35 + 0.65 * toeSmooth);
          }
          if (LOut < 0.055) {
            LOut = LOut * (LOut / 0.055);
          }
          const chromaGate = clamp01((LOut - 0.03) / 0.10);
          aOut *= chromaGate;
          bOut *= chromaGate;
        }

        LOut = clamp01(LOut);

        // OKLab -> Linear sRGB -> sRGB
        const ol_ = LOut + 0.3963377774 * aOut + 0.2158037573 * bOut;
        const om_ = LOut - 0.1055613458 * aOut - 0.0638541728 * bOut;
        const os_ = LOut - 0.0894841775 * aOut - 1.2914855480 * bOut;

        const ol = ol_ * ol_ * ol_;
        const om = om_ * om_ * om_;
        const os = os_ * os_ * os_;

        const mRLin = clamp01(+4.0767416621 * ol - 3.3077115913 * om + 0.2309699292 * os);
        const mGLin = clamp01(-1.2684380046 * ol + 2.6097574011 * om - 0.3413193965 * os);
        const mBLin = clamp01(-0.0041960863 * ol - 0.7034186147 * om + 1.7076147010 * os);

        let outR: number;
        let outG: number;
        let outB: number;

        if (linearBlend) {
          outR = linearToSrgb(rLin * oneMinusStrength + mRLin * effStrength);
          outG = linearToSrgb(gLin * oneMinusStrength + mGLin * effStrength);
          outB = linearToSrgb(bLin * oneMinusStrength + mBLin * effStrength);
        } else {
          outR = rSrgb * oneMinusStrength + linearToSrgb(mRLin) * effStrength;
          outG = gSrgb * oneMinusStrength + linearToSrgb(mGLin) * effStrength;
          outB = bSrgb * oneMinusStrength + linearToSrgb(mBLin) * effStrength;
        }

        // Post-blend smooth OLED pure-black clamp so strength < 1 never re-lifts near-blacks
        if (oledBlack) {
          [outR, outG, outB] = applyOledBlackFloorSrgb(outR, outG, outB, 4.5, 12.0);
        }

        const idx = (rowBase + ri) * 3;
        lut[idx] = outR;
        lut[idx + 1] = outG;
        lut[idx + 2] = outB;
      }
    }
  }

  if (lutCache.size >= MAX_LUT_CACHE_ENTRIES) {
    const oldestKey = lutCache.keys().next().value;
    if (oldestKey !== undefined) {
      lutCache.delete(oldestKey);
    }
  }
  lutCache.set(cacheKey, lut);

  return lut;
}

/**
 * Apply a 3D LUT (b outermost, g middle, r innermost) via trilinear interpolation
 * to an RGBA byte buffer, returning Float32Array RGB in [0, 1] of length width * height * 3.
 */
export function applyLutTrilinearRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lut: Float32Array,
  gridSize: number,
  opts?: { oledBlack?: boolean },
): Float32Array {
  const pixelCount = width * height;
  const out = new Float32Array(pixelCount * 3);
  const G = gridSize;
  const scale = (G - 1) / 255.0;
  const maxIdx = G - 2;
  const strideG = G * 3;
  const strideB = G * G * 3;
  const applyOled = Boolean(opts?.oledBlack);

  for (let p = 0; p < pixelCount; p++) {
    const src = p * 4;
    const rc = rgba[src] * scale;
    const gc = rgba[src + 1] * scale;
    const bc = rgba[src + 2] * scale;

    const r0 = rc >= maxIdx ? maxIdx : rc | 0;
    const g0 = gc >= maxIdx ? maxIdx : gc | 0;
    const b0 = bc >= maxIdx ? maxIdx : bc | 0;

    const fr = rc - r0;
    const fg = gc - g0;
    const fb = bc - b0;
    const omFr = 1.0 - fr;
    const omFg = 1.0 - fg;
    const omFb = 1.0 - fb;

    const base = ((b0 * G + g0) * G + r0) * 3;
    const i000 = base;
    const i100 = base + 3;
    const i010 = base + strideG;
    const i110 = base + strideG + 3;
    const i001 = base + strideB;
    const i101 = base + strideB + 3;
    const i011 = base + strideB + strideG;
    const i111 = base + strideB + strideG + 3;

    // Interpolate along R, then G, then B for each channel
    const c00R = lut[i000] * omFr + lut[i100] * fr;
    const c10R = lut[i010] * omFr + lut[i110] * fr;
    const c01R = lut[i001] * omFr + lut[i101] * fr;
    const c11R = lut[i011] * omFr + lut[i111] * fr;
    let outR = (c00R * omFg + c10R * fg) * omFb + (c01R * omFg + c11R * fg) * fb;

    const c00G = lut[i000 + 1] * omFr + lut[i100 + 1] * fr;
    const c10G = lut[i010 + 1] * omFr + lut[i110 + 1] * fr;
    const c01G = lut[i001 + 1] * omFr + lut[i101 + 1] * fr;
    const c11G = lut[i011 + 1] * omFr + lut[i111 + 1] * fr;
    let outG = (c00G * omFg + c10G * fg) * omFb + (c01G * omFg + c11G * fg) * fb;

    const c00B = lut[i000 + 2] * omFr + lut[i100 + 2] * fr;
    const c10B = lut[i010 + 2] * omFr + lut[i110 + 2] * fr;
    const c01B = lut[i001 + 2] * omFr + lut[i101 + 2] * fr;
    const c11B = lut[i011 + 2] * omFr + lut[i111 + 2] * fr;
    let outB = (c00B * omFg + c10B * fg) * omFb + (c01B * omFg + c11B * fg) * fb;

    if (applyOled) {
      [outR, outG, outB] = applyOledBlackFloorSrgb(outR, outG, outB, 3.5, 10.5);
    }

    const dst = p * 3;
    out[dst] = outR;
    out[dst + 1] = outG;
    out[dst + 2] = outB;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Spec-Compliant Lossless 16-bit RGB PNG Encoder (IHDR=16/RGB, sRGB, Sub bpp=6)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Chunks(tag: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < tag.length; i++) {
    c = CRC32_TABLE[(c ^ tag[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(tagStr: string, data: Uint8Array): Uint8Array {
  const tag = new Uint8Array([
    tagStr.charCodeAt(0),
    tagStr.charCodeAt(1),
    tagStr.charCodeAt(2),
    tagStr.charCodeAt(3),
  ]);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk.set(tag, 4);
  chunk.set(data, 8);
  const crc = crc32Chunks(tag, data);
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();

  // Stream in 1 MiB slices concurrently with reading so large 4K buffers never backpressure-deadlock
  const writePromise = (async () => {
    const sliceSize = 1024 * 1024;
    for (let offset = 0; offset < raw.byteLength; offset += sliceSize) {
      const end = Math.min(raw.byteLength, offset + sliceSize);
      const slice = raw.subarray(offset, end);
      await writer.write(slice as unknown as BufferSource);
    }
    await writer.close();
  })();

  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.byteLength;
  }

  await writePromise;

  const compressed = new Uint8Array(totalLen);
  let pos = 0;
  for (const ch of chunks) {
    compressed.set(ch, pos);
    pos += ch.byteLength;
  }
  return compressed;
}

/**
 * Encode a Float32Array [0, 1] RGB buffer (width * height * 3) as a spec-compliant
 * lossless 16-bit RGB PNG (IHDR bitDepth=16, colorType=2, sRGB chunk, PNG Sub filter bpp=6,
 * big-endian >u2 samples, zlib-wrapped IDAT via Web CompressionStream("deflate")).
 */
export async function encodePng16Bit(
  rgbFloat: Float32Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  if (width <= 0 || height <= 0 || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expectedLen = width * height * 3;
  if (rgbFloat.length < expectedLen) {
    throw new Error(
      `Expected rgbFloat length >= ${expectedLen} for ${width}x${height}, got ${rgbFloat.length}`,
    );
  }

  const rowBytes = width * 6 + 1;
  const filtered = new Uint8Array(height * rowBytes);

  for (let y = 0; y < height; y++) {
    let dst = y * rowBytes;
    filtered[dst++] = 1; // PNG Sub filter (bpp = 6 bytes for 16-bit RGB)

    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    let p4 = 0;
    let p5 = 0;

    let src = y * width * 3;
    for (let x = 0; x < width; x++) {
      const r16 = clamp(Math.round(clamp01(rgbFloat[src++]) * 65535.0), 0, 65535);
      const g16 = clamp(Math.round(clamp01(rgbFloat[src++]) * 65535.0), 0, 65535);
      const b16 = clamp(Math.round(clamp01(rgbFloat[src++]) * 65535.0), 0, 65535);

      const b0 = (r16 >>> 8) & 0xff;
      const b1 = r16 & 0xff;
      const b2 = (g16 >>> 8) & 0xff;
      const b3 = g16 & 0xff;
      const b4 = (b16 >>> 8) & 0xff;
      const b5 = b16 & 0xff;

      filtered[dst++] = (b0 - p0) & 0xff;
      filtered[dst++] = (b1 - p1) & 0xff;
      filtered[dst++] = (b2 - p2) & 0xff;
      filtered[dst++] = (b3 - p3) & 0xff;
      filtered[dst++] = (b4 - p4) & 0xff;
      filtered[dst++] = (b5 - p5) & 0xff;

      p0 = b0;
      p1 = b1;
      p2 = b2;
      p3 = b3;
      p4 = b4;
      p5 = b5;
    }
  }

  const idatData = await zlibDeflate(filtered);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 16; // bit depth
  ihdrData[9] = 2; // color type: Truecolour RGB
  ihdrData[10] = 0; // compression method: deflate
  ihdrData[11] = 0; // filter method: adaptive
  ihdrData[12] = 0; // interlace method: none

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrChunk = makePngChunk("IHDR", ihdrData);
  const srgbChunk = makePngChunk("sRGB", new Uint8Array([0x00]));
  const idatChunk = makePngChunk("IDAT", idatData);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const totalBytes =
    sig.length + ihdrChunk.length + srgbChunk.length + idatChunk.length + iendChunk.length;
  const out = new Uint8Array(totalBytes);
  let pos = 0;
  for (const part of [sig, ihdrChunk, srgbChunk, idatChunk, iendChunk]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
