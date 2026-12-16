# Wallroom

**Perceptual 4K Wallpaper Curator, OLED & Widget-Zone Auditor, and WebGL2 OKLab 3D-LUT Darkroom.**

Zero LLMs. Zero server GPUs. Runs perceptual auditing in a Web Worker, live 3D-LUT grading & OLED banding heatmaps on your GPU via WebGL2, and multi-source 4K discovery via lightweight Vercel API routes.

## What Makes Wallroom Different

- **Multi-Source 4K Discovery (Zero-Key Out of the Box):** Queries Wallhaven v1 (with `ai_art_filter=1` + OKLab 5-swatch pre-ranking), Wikimedia Commons Featured Pictures, and NASA Image Library concurrently with round-robin interleaving. Add optional `WALLHAVEN_API_KEY`, `PEXELS_API_KEY`, or `UNSPLASH_ACCESS_KEY` on Vercel to unlock higher limits and Pexels/Unsplash 4K photography.
- **Perceptual OKLab & Technical Quality Audit (Web Worker):**
  - 8-cluster Björn Ottosson OKLab k-means palette conformity (2.8× chroma weighting, hue-clash penalty, multi-tone coverage bonus, polarity/chroma/OLED checks)
  - Fake-4K sharpness detector (center + off-center 512×512 Laplacian variance vs. 2× downscale)
  - Flat logo-slab killer (8×5 tile spatial activity + quantized OKLab richness bins)
  - Exact pixel-level **QD-OLED near-black banding (`1–10/255`)** and **light-mode glare (`≥246/255`)** measurements
  - **Bar-edge legibility** and **draggable desktop widget safe-zone quietness** across Hyprland, macOS, Windows 11, Ultrawide, and Mobile Lockscreen layouts
  - **64-bit perceptual dHash** deduplication & persistent IndexedDB blocklist/pins
- **Live WebGL2 `sampler3D` OKLab 3D-LUT Harmonizer:**
  - Displacement-based Gaussian RBF 33³ 3D-LUT with exact fixed-point palette locking, neutral-gray protection, highlight protection (`Whisper | Balanced | Full`), linear-light strength blending, and post-blend smoothstep OLED `#000000` floor clamping
  - Live Before/After split curtain + GPU OLED near-black banding & glare diagnostic heatmap
  - Full-resolution **8-bit PNG** (with triangular-PDF ±0.6 LSB anti-banding dither) and **16-bit lossless RGB PNG** export
- **Zero-Friction Theme Input:** 12 curated developer/editorial/OLED themes, deterministic 1-seed OKLCH palette generator, hex/CSS/config paste, and **Extract from Desktop Screenshot** via OKLab k-means.

## Local Development

```bash
npm install
npm run dev
```

Run unit tests and typecheck:

```bash
npm test
npm run typecheck
npm run build
```

## Deploy to Vercel

1. Push this repo to GitHub and import it in [Vercel](https://vercel.com/new).
2. *(Optional)* Add any of `WALLHAVEN_API_KEY`, `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY` in Vercel Project Settings → Environment Variables. Everything works out of the box without them.
