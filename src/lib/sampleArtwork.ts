/**
 * High-Detail Procedural 1920x1080 Sample Artworks for Wallroom Darkroom Studio.
 *
 * Designed specifically to exercise QD-OLED pure-black & near-black banding
 * diagnostics, highlight protection, perceptual OKLab LUT grading, sharpness,
 * and desktop widget safe-zone quietness right out of the box.
 */

export interface SampleArtworkMeta {
  id: string;
  name: string;
  subtitle: string;
  recommendedThemeId: string;
  width: number;
  height: number;
}

export const SAMPLE_ARTWORKS: SampleArtworkMeta[] = [
  {
    id: "oled-prism",
    name: "OLED Prism Void",
    subtitle:
      "Pure #000000 QD-OLED abyss with refracted indigo-cyan-rose glass ribbons & near-black test halo",
    recommendedThemeId: "oled-continuum",
    width: 1920,
    height: 1080,
  },
  {
    id: "alpine-dusk",
    name: "Alpine Twilight Ridge",
    subtitle:
      "Layered emerald-slate mountain ridges, misty glacial lake reflection & calm starry clock sky",
    recommendedThemeId: "nord",
    width: 1920,
    height: 1080,
  },
  {
    id: "washi-pines",
    name: "Washi Pines & Vermilion Seal",
    subtitle:
      "Warm handmade mulberry paper grain, sumi-e indigo washes & restrained vermilion sun seal",
    recommendedThemeId: "kyoto-washi",
    width: 1920,
    height: 1080,
  },
];

// Deterministic Mulberry32 PRNG so sample renders are reproducible & flicker-free
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 1D value noise for organic ridge profiles & atmospheric wisps
function makeNoise1D(seed: number, size = 512): (x: number) => number {
  const rand = mulberry32(seed);
  const table = new Float32Array(size);
  for (let i = 0; i < size; i++) table[i] = rand();

  return (x: number) => {
    const xi = ((Math.floor(x) % size) + size) % size;
    const x1 = (xi + 1) % size;
    const f = x - Math.floor(x);
    const u = f * f * (3 - 2 * f);
    return table[xi] * (1 - u) + table[x1] * u;
  };
}

function fbm1D(noise: (x: number) => number, x: number, octaves = 5): number {
  let amp = 0.5;
  let freq = 1.0;
  let sum = 0.0;
  let norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

type Canvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function applySelectiveFilmGrain(
  ctx: Canvas2DContext,
  w: number,
  h: number,
  strength: number,
  seed: number,
  preservePureBlack: boolean,
): void {
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  let state = seed >>> 0;
  const amp = strength;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    if (preservePureBlack) {
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      // Preserve true #000000 OLED void and intentional near-black halo untouched
      if (mx <= 14) continue;
    }

    // Fast inline xorshift32 triangular-ish grain
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const n1 = ((state & 0xffff) / 65535.0) - 0.5;
    const n2 = (((state >>> 16) & 0xffff) / 65535.0) - 0.5;
    const delta = Math.round((n1 + n2) * amp);

    if (delta !== 0) {
      const nr = r + delta;
      const ng = g + delta;
      const nb = b + delta;
      data[i] = nr < 0 ? 0 : nr > 255 ? 255 : nr;
      data[i + 1] = ng < 0 ? 0 : ng > 255 ? 255 : ng;
      data[i + 2] = nb < 0 ? 0 : nb > 255 ? 255 : nb;
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

// ---------------------------------------------------------------------------
// Artwork 1: OLED Prism Void
// ---------------------------------------------------------------------------

function drawOledPrism(ctx: Canvas2DContext, w: number, h: number): void {
  const rand = mulberry32(0x01ed7711);

  // 1. Strict true #000000 QD-OLED abyss
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);

  // 2. Deliberate subtle near-black banding test halo (RGB ~5..10) behind the prism core
  //    so users can inspect the OLED Banding Heatmap and see OLED Black Floor snap it clean.
  const halo = ctx.createRadialGradient(
    w * 0.58,
    h * 0.52,
    w * 0.04,
    w * 0.58,
    h * 0.52,
    w * 0.44,
  );
  halo.addColorStop(0.0, "rgb(10, 11, 16)");
  halo.addColorStop(0.45, "rgb(7, 8, 10)");
  halo.addColorStop(0.78, "rgb(4, 5, 7)");
  halo.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // 3. Crisp deep-space starfield (concentrated away from top-left clock corner)
  for (let i = 0; i < 360; i++) {
    const sx = rand() * w;
    const sy = rand() * h;
    // Keep top-left clock zone calm & clean
    if (sx < w * 0.28 && sy < h * 0.28 && rand() < 0.78) continue;

    const mag = Math.pow(rand(), 3.2);
    const radius = 0.45 + mag * 1.6;
    const alpha = 0.22 + mag * 0.72;
    const tint = rand();
    const color =
      tint < 0.35
        ? `rgba(186, 218, 255, ${alpha.toFixed(2)})`
        : tint < 0.65
          ? `rgba(226, 232, 255, ${alpha.toFixed(2)})`
          : tint < 0.85
            ? `rgba(255, 212, 224, ${alpha.toFixed(2)})`
            : `rgba(140, 240, 255, ${alpha.toFixed(2)})`;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fill();

    // Subtle diffraction spikes on a few hero stars
    if (mag > 0.86) {
      ctx.save();
      ctx.strokeStyle = `rgba(210, 235, 255, ${(alpha * 0.45).toFixed(2)})`;
      ctx.lineWidth = 0.9;
      const spike = 6 + mag * 14;
      ctx.beginPath();
      ctx.moveTo(sx - spike, sy);
      ctx.lineTo(sx + spike, sy);
      ctx.moveTo(sx, sy - spike);
      ctx.lineTo(sx, sy + spike);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Sculpted volumetric glass ribbons (additive light dispersion passes)
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  const ribbons: Array<{
    yStart: number;
    yEnd: number;
    cp1x: number;
    cp1y: number;
    cp2x: number;
    cp2y: number;
    colorA: string;
    colorB: string;
    colorC: string;
    strands: number;
    spread: number;
  }> = [
    {
      yStart: h * 0.84,
      yEnd: h * 0.24,
      cp1x: w * 0.34,
      cp1y: h * 0.88,
      cp2x: w * 0.62,
      cp2y: h * 0.14,
      colorA: "rgba(103, 117, 228, 0.22)",
      colorB: "rgba(0, 212, 255, 0.34)",
      colorC: "rgba(140, 92, 214, 0.14)",
      strands: 26,
      spread: 115,
    },
    {
      yStart: h * 0.96,
      yEnd: h * 0.42,
      cp1x: w * 0.44,
      cp1y: h * 0.56,
      cp2x: w * 0.72,
      cp2y: h * 0.86,
      colorA: "rgba(140, 92, 214, 0.20)",
      colorB: "rgba(253, 70, 99, 0.30)",
      colorC: "rgba(103, 117, 228, 0.12)",
      strands: 22,
      spread: 98,
    },
    {
      yStart: h * 0.64,
      yEnd: h * 0.12,
      cp1x: w * 0.46,
      cp1y: h * 0.22,
      cp2x: w * 0.74,
      cp2y: h * 0.62,
      colorA: "rgba(0, 212, 255, 0.18)",
      colorB: "rgba(103, 117, 228, 0.26)",
      colorC: "rgba(253, 70, 99, 0.16)",
      strands: 18,
      spread: 76,
    },
  ];

  for (const rb of ribbons) {
    const grad = ctx.createLinearGradient(w * 0.18, rb.yStart, w * 0.95, rb.yEnd);
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.18, rb.colorA);
    grad.addColorStop(0.54, rb.colorB);
    grad.addColorStop(0.84, rb.colorC);
    grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");

    for (let s = 0; s < rb.strands; s++) {
      const t = s / (rb.strands - 1) - 0.5;
      const offset = t * rb.spread;
      const twist = Math.sin(t * Math.PI) * 52;
      const edgeWeight = Math.abs(t) > 0.4 ? 1.8 : 1.0;

      ctx.strokeStyle = grad;
      ctx.lineWidth = (1.1 + (1 - Math.abs(t) * 1.6) * 2.4) * edgeWeight;
      ctx.beginPath();
      ctx.moveTo(w * 0.14, rb.yStart + offset * 0.9);
      ctx.bezierCurveTo(
        rb.cp1x + twist,
        rb.cp1y + offset * 1.25,
        rb.cp2x - twist * 0.8,
        rb.cp2y - offset * 0.85,
        w * 1.02,
        rb.yEnd + offset * 0.55,
      );
      ctx.stroke();
    }

    // Crisp specular glass rim highlights along ribbon spine
    const rimGrad = ctx.createLinearGradient(w * 0.25, rb.yStart, w * 0.92, rb.yEnd);
    rimGrad.addColorStop(0.0, "rgba(255, 255, 255, 0)");
    rimGrad.addColorStop(0.42, "rgba(210, 240, 255, 0.65)");
    rimGrad.addColorStop(0.65, "rgba(255, 232, 242, 0.55)");
    rimGrad.addColorStop(1.0, "rgba(255, 255, 255, 0)");

    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(w * 0.14, rb.yStart - rb.spread * 0.48);
    ctx.bezierCurveTo(
      rb.cp1x + 12,
      rb.cp1y - rb.spread * 0.6,
      rb.cp2x - 10,
      rb.cp2y + rb.spread * 0.42,
      w * 1.02,
      rb.yEnd - rb.spread * 0.26,
    );
    ctx.stroke();
  }

  // 5. Faceted diagonal refractive crystal shard & prismatic caustic beam
  const cx = w * 0.6;
  const cy = h * 0.5;
  const facets: Array<{ pts: Array<[number, number]>; fill: [string, string] }> = [
    {
      pts: [
        [cx - 110, cy + 170],
        [cx - 15, cy - 230],
        [cx + 68, cy - 85],
        [cx + 12, cy + 195],
      ],
      fill: ["rgba(0, 212, 255, 0.22)", "rgba(103, 117, 228, 0.04)"],
    },
    {
      pts: [
        [cx - 15, cy - 230],
        [cx + 148, cy - 35],
        [cx + 68, cy - 85],
      ],
      fill: ["rgba(220, 240, 255, 0.30)", "rgba(140, 92, 214, 0.06)"],
    },
    {
      pts: [
        [cx + 68, cy - 85],
        [cx + 148, cy - 35],
        [cx + 85, cy + 210],
        [cx + 12, cy + 195],
      ],
      fill: ["rgba(253, 70, 99, 0.24)", "rgba(140, 92, 214, 0.05)"],
    },
  ];

  for (const facet of facets) {
    const fGrad = ctx.createLinearGradient(
      facet.pts[0][0],
      facet.pts[0][1],
      facet.pts[2][0],
      facet.pts[2][1],
    );
    fGrad.addColorStop(0, facet.fill[0]);
    fGrad.addColorStop(1, facet.fill[1]);

    ctx.fillStyle = fGrad;
    ctx.beginPath();
    ctx.moveTo(facet.pts[0][0], facet.pts[0][1]);
    for (let i = 1; i < facet.pts.length; i++) {
      ctx.lineTo(facet.pts[i][0], facet.pts[i][1]);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(215, 240, 255, 0.42)";
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  // Luminous prism core specular flare
  const coreGlow = ctx.createRadialGradient(cx + 28, cy - 55, 2, cx + 28, cy - 55, 190);
  coreGlow.addColorStop(0.0, "rgba(240, 248, 255, 0.72)");
  coreGlow.addColorStop(0.18, "rgba(0, 212, 255, 0.32)");
  coreGlow.addColorStop(0.55, "rgba(103, 117, 228, 0.10)");
  coreGlow.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = coreGlow;
  ctx.beginPath();
  ctx.arc(cx + 28, cy - 55, 190, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // 6. Selective fine grain on luminous ribbons while preserving pure #000000 void
  applySelectiveFilmGrain(ctx, w, h, 8.5, 0x51a94d12, true);
}

// ---------------------------------------------------------------------------
// Artwork 2: Alpine Twilight Ridge
// ---------------------------------------------------------------------------

function drawAlpineDusk(ctx: Canvas2DContext, w: number, h: number): void {
  const rand = mulberry32(0xa1b2c3d4);
  const lakeY = Math.round(h * 0.75);

  // 1. Calm twilight Nordic sky gradient (quiet top-left for Clock widget)
  const skyGrad = ctx.createLinearGradient(0, 0, 0, lakeY);
  skyGrad.addColorStop(0.0, "#1c2330");
  skyGrad.addColorStop(0.32, "#283244");
  skyGrad.addColorStop(0.68, "#3a4a60");
  skyGrad.addColorStop(0.92, "#567089");
  skyGrad.addColorStop(1.0, "#7598ad");
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, lakeY + 2);

  // 2. Soft horizon moon-glow off to right-center
  const glow = ctx.createRadialGradient(
    w * 0.72,
    lakeY * 0.88,
    20,
    w * 0.72,
    lakeY * 0.82,
    w * 0.45,
  );
  glow.addColorStop(0.0, "rgba(155, 210, 224, 0.32)");
  glow.addColorStop(0.45, "rgba(129, 161, 193, 0.14)");
  glow.addColorStop(1.0, "rgba(46, 52, 64, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, lakeY);

  // 3. Delicate Nordic aurora curtains in upper-right sky (leaving top-left calm)
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const auroraNoise = makeNoise1D(9012, 256);
  for (let band = 0; band < 3; band++) {
    const baseY = h * (0.14 + band * 0.065);
    const startX = w * (0.36 + band * 0.06);
    const endX = w * 0.96;
    const steps = 160;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const x = startX + (endX - startX) * t;
      const env = Math.sin(t * Math.PI);
      const wave =
        Math.sin(t * 7.5 + band * 1.9) * 28 +
        (fbm1D(auroraNoise, t * 6.0 + band * 4.3, 4) - 0.5) * 65;
      const yTop = baseY + wave - 55 * env;
      const yBot = baseY + wave + 85 * env;

      const curtainGrad = ctx.createLinearGradient(x, yTop, x, yBot);
      const alpha = (0.042 + 0.032 * (band === 1 ? 1 : 0.6)) * env;
      curtainGrad.addColorStop(0.0, "rgba(136, 192, 208, 0)");
      curtainGrad.addColorStop(0.35, `rgba(163, 190, 140, ${(alpha * 0.85).toFixed(4)})`);
      curtainGrad.addColorStop(0.7, `rgba(136, 192, 208, ${alpha.toFixed(4)})`);
      curtainGrad.addColorStop(1.0, "rgba(94, 129, 172, 0)");

      ctx.fillStyle = curtainGrad;
      ctx.fillRect(x, yTop, (endX - startX) / steps + 2.5, yBot - yTop);
    }
  }
  ctx.restore();

  // 4. Crisp twilight stars & subtle crescent moon
  for (let i = 0; i < 240; i++) {
    const sx = rand() * w;
    const sy = rand() * lakeY * 0.72;
    const fade = 1.0 - sy / (lakeY * 0.75);
    if (sx < w * 0.26 && sy < h * 0.25 && rand() < 0.72) continue;
    const size = 0.5 + Math.pow(rand(), 3.0) * 1.3;
    const alpha = (0.18 + rand() * 0.65) * fade;
    ctx.fillStyle = `rgba(236, 239, 244, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, size, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crescent moon (upper right)
  const mx = w * 0.76;
  const my = h * 0.17;
  const mr = 22;
  const moonHalo = ctx.createRadialGradient(mx, my, mr * 0.5, mx, my, mr * 5.2);
  moonHalo.addColorStop(0, "rgba(236, 239, 244, 0.28)");
  moonHalo.addColorStop(0.4, "rgba(136, 192, 208, 0.08)");
  moonHalo.addColorStop(1, "rgba(136, 192, 208, 0)");
  ctx.fillStyle = moonHalo;
  ctx.beginPath();
  ctx.arc(mx, my, mr * 5.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(mx, my, mr, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#e8edf2";
  ctx.fillRect(mx - mr, my - mr, mr * 2, mr * 2);
  ctx.fillStyle = "#263142";
  ctx.beginPath();
  ctx.arc(mx - mr * 0.42, my - mr * 0.16, mr * 0.94, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 5. Six sculpted layered alpine mountain ridges with faceted ridges & valley mist
  interface RidgeLayer {
    baseY: number;
    amp: number;
    freq: number;
    seed: number;
    fillTop: string;
    fillBot: string;
    rimColor: string;
    facetLight: string;
    mistAlpha: number;
    peakShift: number;
  }

  const ridges: RidgeLayer[] = [
    {
      baseY: lakeY - 195,
      amp: 140,
      freq: 0.0022,
      seed: 101,
      fillTop: "#5a7188",
      fillBot: "#485d73",
      rimColor: "rgba(216, 232, 242, 0.36)",
      facetLight: "rgba(176, 208, 224, 0.14)",
      mistAlpha: 0.32,
      peakShift: 1.2,
    },
    {
      baseY: lakeY - 148,
      amp: 155,
      freq: 0.0028,
      seed: 202,
      fillTop: "#495d74",
      fillBot: "#3b4c60",
      rimColor: "rgba(196, 220, 234, 0.32)",
      facetLight: "rgba(155, 192, 214, 0.13)",
      mistAlpha: 0.28,
      peakShift: 4.1,
    },
    {
      baseY: lakeY - 108,
      amp: 145,
      freq: 0.0034,
      seed: 303,
      fillTop: "#3d4c5f",
      fillBot: "#303d4e",
      rimColor: "rgba(168, 204, 220, 0.28)",
      facetLight: "rgba(136, 176, 198, 0.12)",
      mistAlpha: 0.24,
      peakShift: 7.4,
    },
    {
      baseY: lakeY - 70,
      amp: 118,
      freq: 0.0042,
      seed: 404,
      fillTop: "#323d4c",
      fillBot: "#26303d",
      rimColor: "rgba(136, 192, 208, 0.22)",
      facetLight: "rgba(120, 162, 184, 0.10)",
      mistAlpha: 0.20,
      peakShift: 2.9,
    },
    {
      baseY: lakeY - 34,
      amp: 82,
      freq: 0.0054,
      seed: 505,
      fillTop: "#27303c",
      fillBot: "#1e2530",
      rimColor: "rgba(136, 192, 208, 0.16)",
      facetLight: "rgba(94, 129, 172, 0.08)",
      mistAlpha: 0.14,
      peakShift: 9.7,
    },
  ];

  const ridgeProfiles: Float32Array[] = [];

  for (const r of ridges) {
    const noise = makeNoise1D(r.seed, 512);
    const pts = new Float32Array(w + 1);
    for (let x = 0; x <= w; x++) {
      // Ridged multifractal shaping for crisp alpine crags
      const n1 = Math.abs(fbm1D(noise, x * r.freq + r.peakShift, 5) * 2.0 - 1.0);
      const ridgeShape = Math.pow(1.0 - n1, 1.45);
      // Slight central valley bowl to reveal moonlit horizon
      const valleyDip = 0.68 + 0.32 * Math.abs((x / w) * 2.0 - 1.0);
      pts[x] = r.baseY - ridgeShape * r.amp * valleyDip;
    }
    ridgeProfiles.push(pts);

    // Mountain body fill
    const bodyGrad = ctx.createLinearGradient(0, r.baseY - r.amp, 0, lakeY);
    bodyGrad.addColorStop(0, r.fillTop);
    bodyGrad.addColorStop(1, r.fillBot);
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(0, lakeY + 2);
    for (let x = 0; x <= w; x += 2) {
      ctx.lineTo(x, pts[x]);
    }
    ctx.lineTo(w, lakeY + 2);
    ctx.closePath();
    ctx.fill();

    // Sculpted sunlit right-facing snow/rock facets descending from local peaks
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, lakeY + 2);
    for (let x = 0; x <= w; x += 2) ctx.lineTo(x, pts[x]);
    ctx.lineTo(w, lakeY + 2);
    ctx.closePath();
    ctx.clip();

    ctx.fillStyle = r.facetLight;
    for (let x = 24; x < w - 24; x += 36) {
      if (pts[x] <= pts[x - 16] && pts[x] <= pts[x + 16]) {
        ctx.beginPath();
        ctx.moveTo(x, pts[x]);
        ctx.lineTo(x + 68, pts[Math.min(w, x + 68)] + 38);
        ctx.lineTo(x + 28, lakeY);
        ctx.lineTo(x - 12, lakeY);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();

    // Crisp rim-lit mountain crest highlight
    ctx.strokeStyle = r.rimColor;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 3) {
      if (x === 0) ctx.moveTo(x, pts[x]);
      else ctx.lineTo(x, pts[x]);
    }
    ctx.stroke();

    // Atmospheric valley mist blanket between layers
    const mistGrad = ctx.createLinearGradient(0, r.baseY - 12, 0, lakeY);
    mistGrad.addColorStop(0.0, "rgba(136, 192, 208, 0)");
    mistGrad.addColorStop(0.55, `rgba(148, 184, 206, ${(r.mistAlpha * 0.55).toFixed(3)})`);
    mistGrad.addColorStop(1.0, `rgba(129, 161, 193, ${r.mistAlpha.toFixed(3)})`);
    ctx.fillStyle = mistGrad;
    ctx.fillRect(0, r.baseY - 12, w, lakeY - (r.baseY - 12));
  }

  // 6. Foreground conifer spruce treeline flanking left & right shore banks
  ctx.fillStyle = "#19202a";
  ctx.beginPath();
  ctx.moveTo(0, lakeY + 2);
  ctx.lineTo(0, lakeY - 26);
  ctx.quadraticCurveTo(w * 0.16, lakeY - 16, w * 0.34, lakeY + 2);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(w, lakeY + 2);
  ctx.lineTo(w, lakeY - 32);
  ctx.quadraticCurveTo(w * 0.82, lakeY - 18, w * 0.62, lakeY + 2);
  ctx.closePath();
  ctx.fill();

  const drawPine = (tx: number, baseY: number, treeH: number) => {
    const tiers = 5;
    for (let t = 0; t < tiers; t++) {
      const f0 = t / tiers;
      const f1 = (t + 1.25) / tiers;
      const halfW = (treeH * 0.24) * (0.28 + 0.72 * f1);
      ctx.beginPath();
      ctx.moveTo(tx, baseY - treeH * (1 - f0 * 0.78));
      ctx.lineTo(tx - halfW, baseY - treeH * (1 - f1 * 0.85));
      ctx.lineTo(tx + halfW, baseY - treeH * (1 - f1 * 0.85));
      ctx.closePath();
      ctx.fill();
    }
  };

  for (let x = 8; x < w * 0.31; x += 10 + rand() * 14) {
    const shoreLift = (1 - x / (w * 0.32)) * 20;
    const th = 22 + rand() * 54 * (1 - x / (w * 0.38));
    drawPine(x, lakeY - shoreLift + 6, th);
  }
  for (let x = w * 0.66; x < w - 6; x += 10 + rand() * 14) {
    const frac = (x - w * 0.65) / (w * 0.35);
    const shoreLift = frac * 24;
    const th = 24 + rand() * 58 * frac;
    drawPine(x, lakeY - shoreLift + 6, th);
  }

  // 7. Glacial mirror lake reflection (lower 25% of canvas)
  const lakeGrad = ctx.createLinearGradient(0, lakeY, 0, h);
  lakeGrad.addColorStop(0.0, "#3b5268");
  lakeGrad.addColorStop(0.35, "#2b394b");
  lakeGrad.addColorStop(0.75, "#1f2836");
  lakeGrad.addColorStop(1.0, "#171d27");
  ctx.fillStyle = lakeGrad;
  ctx.fillRect(0, lakeY, w, h - lakeY);

  // Soft reflected mountain silhouettes & aurora shimmer in lake
  const reflGrad = ctx.createRadialGradient(
    w * 0.72,
    lakeY + 55,
    10,
    w * 0.72,
    lakeY + 80,
    w * 0.35,
  );
  reflGrad.addColorStop(0.0, "rgba(136, 192, 208, 0.28)");
  reflGrad.addColorStop(0.5, "rgba(163, 190, 140, 0.10)");
  reflGrad.addColorStop(1.0, "rgba(30, 38, 50, 0)");
  ctx.fillStyle = reflGrad;
  ctx.fillRect(0, lakeY, w, h - lakeY);

  // Inverted reflection of the nearest two ridges
  const nearRidge = ridgeProfiles[ridgeProfiles.length - 1];
  ctx.fillStyle = "rgba(24, 31, 42, 0.58)";
  ctx.beginPath();
  ctx.moveTo(0, lakeY);
  for (let x = 0; x <= w; x += 4) {
    const ry = lakeY + (lakeY - nearRidge[x]) * 0.85;
    ctx.lineTo(x, ry);
  }
  ctx.lineTo(w, lakeY);
  ctx.closePath();
  ctx.fill();

  // Horizontal micro-ripples across the water surface
  for (let i = 0; i < 420; i++) {
    const ry = lakeY + 3 + Math.pow(rand(), 1.35) * (h - lakeY - 8);
    const depth = (ry - lakeY) / (h - lakeY);
    const rx = rand() * w;
    const rLen = 14 + rand() * (90 + depth * 120);
    const isHighlight = Math.abs(rx - w * 0.72) < w * 0.26 && rand() < 0.6;
    ctx.fillStyle = isHighlight
      ? `rgba(182, 222, 232, ${(0.07 + (1 - depth) * 0.14).toFixed(3)})`
      : `rgba(216, 228, 238, ${(0.03 + (1 - depth) * 0.06).toFixed(3)})`;
    ctx.fillRect(rx, ry, rLen, 1.0 + depth * 1.1);
  }

  // Subtle shoreline mist line
  const shoreGlow = ctx.createLinearGradient(0, lakeY - 4, 0, lakeY + 8);
  shoreGlow.addColorStop(0, "rgba(186, 214, 226, 0.18)");
  shoreGlow.addColorStop(0.5, "rgba(210, 230, 238, 0.26)");
  shoreGlow.addColorStop(1, "rgba(136, 192, 208, 0)");
  ctx.fillStyle = shoreGlow;
  ctx.fillRect(0, lakeY - 4, w, 12);

  // Subtle photographic grain for rich micro-texture & native sharpness
  applySelectiveFilmGrain(ctx, w, h, 7.5, 0x3377aacc, false);
}

// ---------------------------------------------------------------------------
// Artwork 3: Washi Pines & Vermilion Seal
// ---------------------------------------------------------------------------

function drawWashiPines(ctx: Canvas2DContext, w: number, h: number): void {
  const rand = mulberry32(0x7a51f00d);

  // 1. Warm handmade Kyoto washi alabaster sky (strictly < 245 so zero bright-white glare)
  const paperGrad = ctx.createLinearGradient(0, 0, w * 0.2, h);
  paperGrad.addColorStop(0.0, "#f1ede5");
  paperGrad.addColorStop(0.45, "#ece5d8");
  paperGrad.addColorStop(0.8, "#e4dac9");
  paperGrad.addColorStop(1.0, "#dcd0bc");
  ctx.fillStyle = paperGrad;
  ctx.fillRect(0, 0, w, h);

  // Soft warm sunlit paper glow behind sun seal
  const sunX = w * 0.66;
  const sunY = h * 0.30;
  const sunAura = ctx.createRadialGradient(sunX, sunY, 30, sunX, sunY, 360);
  sunAura.addColorStop(0.0, "rgba(220, 172, 138, 0.24)");
  sunAura.addColorStop(0.45, "rgba(218, 196, 168, 0.12)");
  sunAura.addColorStop(1.0, "rgba(236, 229, 216, 0)");
  ctx.fillStyle = sunAura;
  ctx.fillRect(0, 0, w, h);

  // 2. Organic handmade mulberry paper fiber threads across the sheet
  ctx.save();
  for (let i = 0; i < 1400; i++) {
    const fx = rand() * w;
    const fy = rand() * h;
    const len = 8 + rand() * 32;
    const ang = (rand() - 0.5) * 0.45 + (rand() < 0.25 ? Math.PI * 0.5 : 0);
    const isLight = rand() < 0.52;
    ctx.strokeStyle = isLight
      ? `rgba(244, 240, 232, ${(0.18 + rand() * 0.22).toFixed(2)})`
      : `rgba(186, 174, 154, ${(0.07 + rand() * 0.11).toFixed(2)})`;
    ctx.lineWidth = 0.6 + rand() * 0.9;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.quadraticCurveTo(
      fx + Math.cos(ang) * len * 0.5 + (rand() - 0.5) * 4,
      fy + Math.sin(ang) * len * 0.5 + (rand() - 0.5) * 4,
      fx + Math.cos(ang) * len,
      fy + Math.sin(ang) * len,
    );
    ctx.stroke();
  }
  ctx.restore();

  // 3. Restrained vermilion sun disc with delicate ink-bleed edge
  const sunR = 76;
  const sunGrad = ctx.createRadialGradient(sunX - 10, sunY - 10, 8, sunX, sunY, sunR);
  sunGrad.addColorStop(0.0, "#c84634");
  sunGrad.addColorStop(0.82, "#b83a29");
  sunGrad.addColorStop(1.0, "#a43222");
  ctx.fillStyle = sunGrad;
  ctx.beginPath();
  ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
  ctx.fill();

  // Subtle paper-grain cutout stipples over the vermilion sun so it feels printed on washi
  ctx.fillStyle = "rgba(240, 234, 224, 0.16)";
  for (let i = 0; i < 160; i++) {
    const a = rand() * Math.PI * 2;
    const rad = Math.sqrt(rand()) * sunR;
    ctx.fillRect(sunX + Math.cos(a) * rad, sunY + Math.sin(a) * rad, 1.5 + rand() * 2.5, 1.0);
  }

  // 4. Five atmospheric sumi-e indigo & charcoal mountain washes
  interface InkWashLayer {
    baseY: number;
    amp: number;
    freq: number;
    seed: number;
    topColor: string;
    midColor: string;
    botFade: string;
    ridgeStroke: string;
    shift: number;
  }

  const washes: InkWashLayer[] = [
    {
      baseY: h * 0.56,
      amp: 135,
      freq: 0.0018,
      seed: 1101,
      topColor: "rgba(134, 148, 170, 0.42)",
      midColor: "rgba(156, 168, 184, 0.22)",
      botFade: "rgba(235, 228, 215, 0.0)",
      ridgeStroke: "rgba(96, 114, 142, 0.25)",
      shift: 0.4,
    },
    {
      baseY: h * 0.64,
      amp: 150,
      freq: 0.0023,
      seed: 2202,
      topColor: "rgba(86, 108, 142, 0.58)",
      midColor: "rgba(116, 134, 160, 0.28)",
      botFade: "rgba(232, 224, 210, 0.0)",
      ridgeStroke: "rgba(59, 87, 138, 0.34)",
      shift: 3.7,
    },
    {
      baseY: h * 0.72,
      amp: 145,
      freq: 0.0029,
      seed: 3303,
      topColor: "rgba(59, 87, 138, 0.76)",
      midColor: "rgba(74, 98, 136, 0.38)",
      botFade: "rgba(226, 218, 204, 0.0)",
      ridgeStroke: "rgba(42, 64, 104, 0.45)",
      shift: 6.2,
    },
    {
      baseY: h * 0.81,
      amp: 120,
      freq: 0.0036,
      seed: 4404,
      topColor: "rgba(42, 52, 68, 0.86)",
      midColor: "rgba(52, 62, 78, 0.52)",
      botFade: "rgba(224, 215, 198, 0.06)",
      ridgeStroke: "rgba(29, 32, 38, 0.55)",
      shift: 9.1,
    },
    {
      baseY: h * 0.90,
      amp: 95,
      freq: 0.0044,
      seed: 5505,
      topColor: "rgba(29, 26, 20, 0.94)",
      midColor: "rgba(38, 34, 28, 0.88)",
      botFade: "rgba(29, 26, 20, 0.92)",
      ridgeStroke: "rgba(22, 19, 14, 0.75)",
      shift: 12.8,
    },
  ];

  for (let li = 0; li < washes.length; li++) {
    const wl = washes[li];
    const noise = makeNoise1D(wl.seed, 512);
    const pts = new Float32Array(w + 1);

    for (let x = 0; x <= w; x++) {
      const f = fbm1D(noise, x * wl.freq + wl.shift, 5);
      // Graceful asymmetric mountain rise toward right & far left, keeping mid-left valley calm
      const compositionWeight =
        li === washes.length - 1
          ? 0.25 + 0.95 * Math.pow(x / w, 1.8)
          : 0.55 + 0.45 * Math.sin((x / w) * Math.PI * 1.15 + li * 0.55);
      pts[x] = wl.baseY - Math.pow(f, 1.15) * wl.amp * Math.max(0.2, compositionWeight);
    }

    const washGrad = ctx.createLinearGradient(0, wl.baseY - wl.amp, 0, Math.min(h, wl.baseY + 135));
    washGrad.addColorStop(0.0, wl.topColor);
    washGrad.addColorStop(0.55, wl.midColor);
    washGrad.addColorStop(1.0, wl.botFade);

    ctx.fillStyle = washGrad;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 3) {
      ctx.lineTo(x, pts[x]);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // Expressive dry-brush ridge ink stroke
    ctx.strokeStyle = wl.ridgeStroke;
    ctx.lineWidth = li < 2 ? 1.4 : 2.2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 3) {
      if (x === 0) ctx.moveTo(x, pts[x]);
      else ctx.lineTo(x, pts[x]);
    }
    ctx.stroke();

    // Soft floating horizontal mist wisps between middle ridges
    if (li >= 1 && li <= 3) {
      const mistY = wl.baseY + 16;
      const mistGrad = ctx.createLinearGradient(0, mistY - 24, 0, mistY + 38);
      mistGrad.addColorStop(0, "rgba(241, 236, 226, 0)");
      mistGrad.addColorStop(0.5, "rgba(240, 234, 222, 0.42)");
      mistGrad.addColorStop(1, "rgba(241, 236, 226, 0)");
      ctx.fillStyle = mistGrad;
      ctx.fillRect(0, mistY - 24, w, 62);
    }
  }

  // 5. Sumi-e Japanese black-pine branches & needle clusters on right foreground promontory
  const drawSumiPine = (baseX: number, baseY: number, scale: number, lean: number) => {
    ctx.save();
    ctx.strokeStyle = "#1d1a14";
    ctx.fillStyle = "#1d1a14";
    ctx.lineCap = "round";

    // Gnarled trunk
    const topX = baseX + lean * 75 * scale;
    const topY = baseY - 210 * scale;
    ctx.lineWidth = 10 * scale;
    ctx.beginPath();
    ctx.moveTo(baseX, baseY);
    ctx.bezierCurveTo(
      baseX + lean * 18 * scale,
      baseY - 75 * scale,
      baseX + lean * 62 * scale,
      baseY - 135 * scale,
      topX,
      topY,
    );
    ctx.stroke();

    // Sweeping horizontal branches + fan-shaped ink needle pads
    const branches: Array<[number, number, number, number]> = [
      [0.42, -92 * scale, -18 * scale, 1.0],
      [0.58, 86 * scale, -24 * scale, 0.92],
      [0.74, -108 * scale, -12 * scale, 1.05],
      [0.88, 66 * scale, -16 * scale, 0.85],
      [1.0, -32 * scale, -26 * scale, 0.95],
    ];

    for (const [t, dx, dy, padScale] of branches) {
      const bx = baseX + (topX - baseX) * t;
      const by = baseY + (topY - baseY) * t;
      const ex = bx + dx;
      const ey = by + dy;

      ctx.lineWidth = Math.max(2.0, (5.5 - t * 3.0) * scale);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + dx * 0.5, by + dy * 0.25 + 8 * scale, ex, ey);
      ctx.stroke();

      // Layered fan-tuft ink pine needles
      const tufts = 5;
      for (let k = 0; k < tufts; k++) {
        const tf = 0.48 + (k / (tufts - 1)) * 0.56;
        const nx = bx + dx * tf;
        const ny = by + dy * tf - 4 * scale;
        const padW = (24 + (k % 2) * 10) * scale * padScale;
        const padH = (10 + (k % 3) * 3) * scale * padScale;

        for (let n = 0; n < 18; n++) {
          const ang = -Math.PI + (n / 17) * Math.PI;
          const rLen = padW * (0.55 + 0.45 * rand());
          ctx.lineWidth = 1.4 * scale;
          ctx.beginPath();
          ctx.moveTo(nx, ny + padH * 0.3);
          ctx.lineTo(nx + Math.cos(ang) * rLen, ny + Math.sin(ang) * padH * 1.4);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  };

  drawSumiPine(w * 0.84, h * 0.94, 1.18, -0.85);
  drawSumiPine(w * 0.93, h * 0.96, 0.82, -0.55);
  drawSumiPine(w * 0.11, h * 0.97, 0.68, 0.72);

  // 6. Small authentic square vermilion hanko artist stamp in lower-right margin
  const stampX = w - 82;
  const stampY = h - 86;
  const stampS = 34;
  ctx.save();
  ctx.fillStyle = "#b83a29";
  ctx.fillRect(stampX, stampY, stampS, stampS);
  ctx.strokeStyle = "#efe9dd";
  ctx.lineWidth = 2.0;
  ctx.strokeRect(stampX + 4, stampY + 4, stampS - 8, stampS - 8);
  // Stylized geometric seal glyph inside hanko
  ctx.beginPath();
  ctx.moveTo(stampX + 10, stampY + 12);
  ctx.lineTo(stampX + stampS - 10, stampY + 12);
  ctx.moveTo(stampX + stampS / 2, stampY + 9);
  ctx.lineTo(stampX + stampS / 2, stampY + stampS - 9);
  ctx.moveTo(stampX + 11, stampY + 21);
  ctx.lineTo(stampX + stampS - 11, stampY + 21);
  ctx.stroke();
  ctx.restore();

  // 7. Gentle warm paper micro-grain across entire washi sheet
  applySelectiveFilmGrain(ctx, w, h, 6.5, 0x8923cd11, false);
}

// ---------------------------------------------------------------------------
// Public Canvas-to-Blob Renderer
// ---------------------------------------------------------------------------

/**
 * Render one of the curated procedural 1920x1080 sample artworks to a crisp
 * lossless PNG Blob in the browser (or Web Worker via OffscreenCanvas).
 */
export async function renderSampleToBlob(
  id: string,
): Promise<{ blob: Blob; width: number; height: number; name: string }> {
  const meta = SAMPLE_ARTWORKS.find((item) => item.id === id) ?? SAMPLE_ARTWORKS[0];
  const { width, height, name } = meta;

  let ctx: Canvas2DContext | null = null;
  let htmlCanvas: HTMLCanvasElement | null = null;
  let offscreenCanvas: OffscreenCanvas | null = null;

  if (typeof document !== "undefined") {
    htmlCanvas = document.createElement("canvas");
    htmlCanvas.width = width;
    htmlCanvas.height = height;
    ctx = htmlCanvas.getContext("2d", { willReadFrequently: true });
  } else if (typeof OffscreenCanvas !== "undefined") {
    offscreenCanvas = new OffscreenCanvas(width, height);
    ctx = offscreenCanvas.getContext("2d", { willReadFrequently: true });
  }

  if (!ctx) {
    throw new Error("2D canvas context is unavailable in this environment");
  }

  if (meta.id === "oled-prism") {
    drawOledPrism(ctx, width, height);
  } else if (meta.id === "alpine-dusk") {
    drawAlpineDusk(ctx, width, height);
  } else {
    drawWashiPines(ctx, width, height);
  }

  let blob: Blob;
  if (htmlCanvas) {
    blob = await new Promise<Blob>((resolve, reject) => {
      htmlCanvas!.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error(`Failed to encode sample artwork "${meta.id}" to PNG`));
        },
        "image/png",
      );
    });
  } else {
    blob = await offscreenCanvas!.convertToBlob({ type: "image/png" });
  }

  return { blob, width, height, name };
}
