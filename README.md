# Wallroom

**Human-first 4K wallpaper curator, multi-layer anti-AI forensics & perceptual auditor, and WebGL2 OKLab 3D-LUT Darkroom Studio.**

**Live deployment:** [`wallroom.vercel.app`](https://wallroom.vercel.app)

Zero LLMs. Zero server GPUs. Wallroom combines multi-provider 4K discovery, binary metadata forensics, optional client-side WebGPU vision models, Proof-of-Work crowd consensus, on-device taste learning, and a full WebGL2 wallpaper darkroom—built to deploy cleanly on Vercel.

---

## Core Capabilities

### 1. Discovery-First 4K Gallery & Multi-Provider Curation
- **6 Interest Tabs & 50 Curated Moods:** Browse `For You`, `Photos`, `Anime`, `Fine Art`, `Digital / 3D`, and `OLED` across 4 media profiles (`photo`, `anime`, `art`, `digital`, plus self-correcting `auto` routing).
- **11 Wallpaper Sources (7 Zero-Key Out of the Box):**

| Tier | Providers | Notes |
|---|---|---|
| **Zero-Key (Default)** | **Wallhaven v1**, **Wikimedia Commons** (Featured & Quality), **Cleveland Museum of Art** (CC0), **NASA Image Library**, **ESA Webb / Hubble & ESO** (CC BY 4.0), **Blender Artists** (3D), **Konachan** (Anime) | Round-robin interleaved with sliding-window pacing, quota governors, and progressive 2K–5K direct-CDN loading (zero background `/api/proxy` burn) |
| **Optional Keyed** | **Pixabay**, **Flickr**, **Wallhaven API Key** (`Sketchy 110` purity) | Automatically enabled when configured in environment variables |
| **Local BYOK Only** | **Pexels**, **Unsplash** | Supported for local/personal use only; leave unset on public deployments per Unsplash/Pexels standalone-wallpaper API terms |

- **Theater Browsing & Native Sharing:** Bento hero grid with `HeroSpotlight`, YouTube-style ambient `WallpaperLightbox`, mobile portrait aspect enforcement & smart framing (`smartCrop.ts`), session tab view cache, browser Back/Forward history, and direct shareable `?wp=` wallpaper URLs.
- **Saved Named Boards & Dynamic OpenGraph:** Organize favorites into color-coded named boards with JSON library backup/import, shareable board URLs, and dynamic `/api/og` OpenGraph link previews (including 2×2 board collage cards).

---

### 2. Multi-Layer Human-First Anti-AI, Forensics & Perceptual Audit
Wallroom stacks four independent signal layers to filter AI slop, watermarks, ESA press infographics, fake-4K upscales, and flat logo slabs without paying for server GPUs:

1. **Binary Metadata Forensics (`src/lib/forensics.ts`):** Parses raw PNG/JPEG headers, XMP/EXIF/zTXt chunks, C2PA/JUMBF provenance boxes, and stealth PNG alpha watermarks directly in-browser.
2. **Client-Side WebGPU / ONNX ML Vision (`src/workers/ml.worker.ts`):** Optional local inference via `@huggingface/transformers` running distilled (`ai-image-detect-distilled-ONNX`) or high-accuracy (`SMOGY-Ai-images-detector-ONNX`) AI detectors plus `Xenova/dinov2-small` visual taste embeddings directly on the user's device.
3. **Proof-of-Work Crowd Consensus (`src/lib/crowd/*`, `/api/crowd`):** Privacy-preserving community flagging gated by client Proof-of-Work and Wilson 95% lower-bound thresholds across distinct sessions, subnets, and days—with stricter verified-EXIF canary thresholds to prevent false rejections. Backed optionally by Upstash Redis or Turso.
4. **Perceptual OKLab & Technical Scorer (`src/lib/analyzer.ts`, `src/workers/analyzer.worker.ts`):**
   - **OKLab Theme Conformity:** Deterministic 8-cluster Björn Ottosson OKLab k-means with 2.8× chroma weighting, hue-clash penalties, multi-tone coverage bonuses, and polarity/chroma/OLED checks.
   - **Fake-4K & Composition Gates:** Center + off-center 512×512 Laplacian variance vs. 2× downscale sharpness ratio, 8×5 tile spatial activity flat-slab killer, letterbox detection, and crop-invariant perceptual deduplication (`src/lib/discovery/dedup.ts`).
   - **QD-OLED & Desktop Ergonomics:** Pixel-exact (`NEAREST`) **near-black banding (`1–10/255`)** and **glare (`≥246/255`)** telemetry, bar-edge legibility, and live **widget safe-zone quietness**.

---

### 3. On-Device Self-Learning & Critic Calibration Workbench
- **Local Taste Engine (`src/lib/learning/*`):** Learns from explicit actions and implicit browsing signals inside IndexedDB using online logistic regression, pairwise preferences, uploader/tag/domain reputation, and per-gate threshold calibration—inspectable and exportable via `LearningInspectorDrawer`.
- **Critic Agent Workbench (`/critic`, local dev/localhost only):** Human-vs-Critic grading interface with fullscreen preview (`F`), rubric (`critic/rubric.md`), Cohen's κ agreement tracking, CDP run collector (`scripts/collect-critic-run.mjs`), and calibration patcher (`scripts/calibrate.ts`).

---

### 4. Flagship WebGL2 Darkroom Wallpaper Studio
Drop one or dozens of local wallpapers (or press `Ctrl+V` to paste, or click any discovered wallpaper) to grade, crop, audit, and export locally on your GPU:

- **WebGL2 `sampler3D` OKLab 33³ 3D-LUT Harmonizer (`src/lib/oklab.ts`, `src/lib/webglLut.ts`):** Displacement-based Gaussian RBF lookup table with exact fixed-point palette locking, neutral-gray protection, highlight protection (`Off | Whisper | Balanced | Full`), linear-light blending, post-blend smoothstep OLED `#000000` floor, and ±0.6 LSB triangular-PDF anti-banding dither.
- **Studio Adjustments & Curated Looks (`src/lib/darkroomStudio.ts`):** Live GPU Exposure, Filmic Contrast, Saturation, Icon-Friendly Dim, Radial Vignette, Lockscreen Silk Blur, and Organic Film Grain—plus 6 one-click looks (`Original`, `OLED Midnight`, `Quiet Icons`, `Lockscreen Silk`, `Silver Mono`, `Warm Film`) and 5 smart device crop presets (`Original`, `16:9`, `16:10`, `21:9`, `9:19.5`).
- **Diagnostic Overlays & Theme Inputs:** Live Before/After split curtain, GPU **OLED 1–10 banding & glare heatmaps**, **7 OS desktop safe-zone layouts** with draggable widgets (Hyprland Top/Left, macOS, Windows 11, Ultrawide, Phone Lockscreen, Minimal), **12 curated palettes**, deterministic 1-seed OKLCH generator, hex/CSS/Base16/Kitty config paste, and **Extract Palette from Desktop Screenshot**.
- **Lossless Export:** Full-resolution **8-bit PNG** (hardware WebGL2) and **16-bit lossless RGB PNG** (striped float32 trilinear LUT in a Web Worker).

---

## Architecture & Routes

```text
src/
├── app/
│   ├── page.tsx                 # SSR entry + dynamic metadata for ?wp= and shared boards
│   ├── critic/page.tsx          # Local Critic Agent grading workbench
│   └── api/
│       ├── discover/route.ts    # Multi-provider 4K discovery, pacing & Edge Cache-Control
│       ├── wallpaper/route.ts   # Single-wallpaper canonical resolver for ?wp= deep links
│       ├── proxy/route.ts       # SSRF-hardened, CDN-allowlisted CORS image proxy (40 MiB cap)
│       ├── crowd/route.ts       # PoW crowd consensus votes & tallies
│       ├── og/route.ts          # Dynamic OpenGraph image & 2x2 board collage generator
│       ├── track-download/route.ts # Non-blocking Unsplash download attribution ping
│       └── critic/              # Localhost-only critic run & asset endpoints
├── components/                  # CuratorView, HeroSpotlight, WallpaperLightbox, LightTableCanvas,
│                                # InspectorRail, SavedView, CriticBenchView, LearningInspectorDrawer
├── lib/                         # oklab, analyzer, forensics, darkroomStudio, webglLut, palettes,
│                                # layouts, boards, storage, smartCrop, discovery/*, learning/*, ml/*, crowd/*
└── workers/
    ├── analyzer.worker.ts       # Off-thread perceptual scoring, forensics & 16-bit PNG export
    └── ml.worker.ts             # Off-thread WebGPU/ONNX AI detection & DINOv2 embeddings
```

---

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000` (and `http://localhost:3000/critic` for the local Critic grading workbench).

### Verification

```bash
npm test        # 279 Vitest tests across 13 suites
npm run typecheck
npm run build
```

---

## Deploy to Vercel

1. Import [`nitrawf/wallroom`](https://github.com/nitrawf/wallroom) in [Vercel](https://vercel.com/new) and deploy—all 7 zero-key sources, WebGL2 Darkroom, forensics, WebGPU ML, local learning, boards, and dynamic OG previews work with **zero required secrets**.
2. Configure optional environment variables in **Vercel Project Settings → Environment Variables**:

| Variable | Purpose | Public Deploy Guidance |
|---|---|---|
| `WALLROOM_CONTACT_EMAIL` | Reachable operator email in HTTP `User-Agent` (Wikimedia Commons policy) | Recommended |
| `WALLHAVEN_API_KEY` | Unlocks Wallhaven `Sketchy` (`110`) purity (does not change 45 req/min limit) | Optional |
| `PIXABAY_API_KEY` / `FLICKR_API_KEY` | Enables Pixabay and Flickr 4K search providers | Optional |
| `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` | Persistent crowd consensus store (or `TURSO_DATABASE_URL` & `TURSO_AUTH_TOKEN`) | Optional |
| `CROWD_HASH_SECRET` | HMAC salt for anonymized crowd session/subnet hashing | Optional |
| `NEXT_PUBLIC_SITE_URL` | Canonical origin override for OpenGraph URLs (falls back to `VERCEL_PROJECT_PRODUCTION_URL`) | Optional |
| `PEXELS_API_KEY` / `UNSPLASH_ACCESS_KEY` | Pexels & Unsplash photography search | **Local/personal BYOK only** — leave unset on public deploys due to Unsplash/Pexels standalone-wallpaper API restrictions |
