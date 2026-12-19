# Wallroom

**Perceptual 4K Wallpaper Curator, OLED & Widget-Zone Auditor, and WebGL2 OKLab 3D-LUT Darkroom.**

Zero LLMs. Zero server GPUs. Runs perceptual auditing in a Web Worker, live 3D-LUT grading & OLED banding heatmaps on your GPU via WebGL2, and multi-source 4K discovery via lightweight Vercel API routes.

## What Makes Wallroom Different

- **Multi-Source 4K Discovery (Zero-Key Out of the Box):** Queries Wallhaven v1 (with `ai_art_filter=1` + OKLab 5-swatch pre-ranking), Wikimedia Commons Featured & Quality Pictures, Cleveland Museum of Art Open Access (CC0), NASA Image Library, and Konachan concurrently with round-robin interleaving. Optional `WALLHAVEN_API_KEY` unlocks Wallhaven `Sketchy` purity (`110`; does **not** raise Wallhaven's standard 45 req/min rate limit). Optional `PEXELS_API_KEY` and `UNSPLASH_ACCESS_KEY` are supported for local/personal BYOK use only (leave unset on public deploys due to Unsplash/Pexels Production standalone-wallpaper API terms).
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
2. *(Optional)* Configure `WALLHAVEN_API_KEY` (unlocks Wallhaven `Sketchy` purity `110`; does **not** raise Wallhaven's standard 45 req/min rate limit) and `WALLROOM_CONTACT_EMAIL` (recommended for Wikimedia Commons User-Agent contact compliance) in Vercel Project Settings → Environment Variables.
3. **BYOK Policy Note (`UNSPLASH_ACCESS_KEY`, `PEXELS_API_KEY`):** Unsplash and Pexels Production API terms restrict standalone wallpaper applications. Use `UNSPLASH_ACCESS_KEY` and `PEXELS_API_KEY` strictly as optional local/personal BYOK keys and leave them unset on public deployments. Everything works out of the box without them.
