#!/usr/bin/env node
/**
 * Collects a live evidence bundle from running Wallroom (`http://127.0.0.1:3000`)
 * for the Critic Agent to evaluate:
 *  - 6 diverse real human queries (3 sampled wallpapers each = up to 18 images)
 *  - Thumbnail + full-res raw asset downloaded with strict timeouts
 *  - 3 real rendered headless Chrome UI screenshots (Desktop Home, Desktop Anime, Mobile)
 *
 * Output: `.critic/runs/<runId>/bundle.json` + `.critic/runs/<runId>/assets/*`
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const BASE = process.env.WALLROOM_URL || "http://127.0.0.1:3000";
const RUN_ID =
  process.argv[2] ||
  `v1-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;

const RUN_DIR = path.join(process.cwd(), ".critic", "runs", RUN_ID);
const ASSETS_DIR = path.join(RUN_DIR, "assets");
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const QUERIES = [
  {
    id: "01_home_curated",
    label: "Curated Home (Auto)",
    queryText: "",
    requestedProfile: "auto",
    qs: "mediaProfile=auto&aspectRatio=16:9&minResolution=4k&tone=any&strictAiFilter=1&limit=10",
  },
  {
    id: "02_photo_mountains",
    label: "Photos: misty mountains",
    queryText: "misty mountains",
    requestedProfile: "photo",
    qs: "q=misty+mountains&mediaProfile=photo&aspectRatio=16:9&minResolution=4k&strictAiFilter=1&limit=10",
  },
  {
    id: "03_anime_night_sky",
    label: "Anime: anime night sky",
    queryText: "anime night sky",
    requestedProfile: "anime",
    qs: "q=anime+night+sky&mediaProfile=anime&aspectRatio=16:9&minResolution=4k&strictAiFilter=1&limit=10",
  },
  {
    id: "04_auto_frieren",
    label: "Auto Stress-Test: frieren",
    queryText: "frieren",
    requestedProfile: "auto",
    qs: "q=frieren&mediaProfile=auto&aspectRatio=16:9&minResolution=4k&strictAiFilter=1&limit=10",
  },
  {
    id: "05_art_impressionist",
    label: "Fine Art: impressionist landscape",
    queryText: "impressionist landscape painting",
    requestedProfile: "art",
    qs: "q=impressionist+landscape+painting&mediaProfile=art&aspectRatio=16:9&minResolution=4k&strictAiFilter=1&limit=10",
  },
  {
    id: "06_digital_oled",
    label: "Digital OLED: minimalist abstract",
    queryText: "minimalist abstract",
    requestedProfile: "digital",
    qs: "q=minimalist+abstract&mediaProfile=digital&tone=oled&aspectRatio=16:9&minResolution=4k&strictAiFilter=1&limit=10",
  },
];

function extFromContentType(ct, fallbackUrl) {
  const lower = (ct || "").toLowerCase();
  if (lower.includes("png")) return ".png";
  if (lower.includes("webp")) return ".webp";
  if (lower.includes("jpeg") || lower.includes("jpg")) return ".jpg";
  const m = /\.(png|webp|jpe?g)(?:$|\?)/i.exec(fallbackUrl || "");
  return m ? `.${m[1].toLowerCase().replace("jpeg", "jpg")}` : ".jpg";
}

function findChromeBinary() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function fetchBufferWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
    return { ok: res.ok, status: res.status, contentType: res.headers.get("content-type"), buf };
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  console.log(`Collecting Critic Run '${RUN_ID}' from ${BASE}...`);
  const health = await fetchBufferWithTimeout(`${BASE}/api/discover?health=1`, 8000);
  if (!health.ok) {
    throw new Error(`Wallroom server not healthy at ${BASE}: HTTP ${health.status}`);
  }

  const querySummaries = [];
  const items = [];

  for (const q of QUERIES) {
    const t0 = Date.now();
    const res = await fetchBufferWithTimeout(`${BASE}/api/discover?${q.qs}`, 25000);
    const data = JSON.parse(res.buf.toString("utf8"));
    const elapsedMs = Date.now() - t0;

    querySummaries.push({
      queryId: q.id,
      label: q.label,
      totalReturned: (data.candidates || []).length,
      elapsedMs,
      warnings: data.warnings || [],
      resolvedMediaProfile: data.resolvedMediaProfile,
      enabledProviders: data.enabledProviders || [],
      filteredStats: data.filteredStats || null,
    });

    const candidates = data.candidates || [];
    // Pick up to 3 diverse candidates (distinct providers first)
    const chosen = [];
    const seenProv = new Set();
    for (const c of candidates) {
      if (chosen.length >= 3) break;
      if (!seenProv.has(c.provider)) {
        chosen.push(c);
        seenProv.add(c.provider);
      }
    }
    for (const c of candidates) {
      if (chosen.length >= 3) break;
      if (!chosen.includes(c)) chosen.push(c);
    }

    for (let i = 0; i < chosen.length; i++) {
      const c = chosen[i];
      const itemId = `${q.id}_${i + 1}`;
      const safeUid = String(c.uid || itemId).replace(/[^a-zA-Z0-9_-]/g, "");
      let assetFile = "";
      let rawAssetFile = undefined;
      let kbPerMp = null;
      let proxyStatus = null;

      // 1. Download lightweight thumbnail (always fast & reliable for vision inspection)
      try {
        const thumbRes = await fetchBufferWithTimeout(c.thumbUrl || c.url, 10000);
        if (thumbRes.ok && thumbRes.buf.byteLength > 0) {
          const ext = extFromContentType(thumbRes.contentType, c.thumbUrl || c.url);
          assetFile = `${itemId}_${c.provider}_${safeUid}${ext}`;
          fs.writeFileSync(path.join(ASSETS_DIR, assetFile), thumbRes.buf);
        }
      } catch (err) {
        console.warn(`  [thumb warn] ${itemId}: ${err instanceof Error ? err.message : String(err)}`);
      }

      // 2. Download full-res via Wallroom /api/proxy (strict 15s total body timeout)
      try {
        const fullRes = await fetchBufferWithTimeout(
          `${BASE}/api/proxy?url=${encodeURIComponent(c.url)}`,
          15000,
        );
        proxyStatus = fullRes.status;
        if (fullRes.ok && fullRes.buf.byteLength > 0) {
          const ext = extFromContentType(fullRes.contentType, c.url);
          rawAssetFile = `raw_${itemId}_${safeUid}${ext}`;
          fs.writeFileSync(path.join(ASSETS_DIR, rawAssetFile), fullRes.buf);
          if (c.width && c.height) {
            kbPerMp = Math.round((fullRes.buf.byteLength / 1024 / ((c.width * c.height) / 1e6)) * 10) / 10;
          }
          if (!assetFile) {
            assetFile = rawAssetFile;
          }
        }
      } catch (err) {
        console.warn(`  [full warn] ${itemId}: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (!assetFile) {
        console.warn(`  [skip] ${itemId} could not download thumb or full image`);
        continue;
      }

      items.push({
        id: itemId,
        queryId: q.id,
        queryLabel: q.label,
        queryText: q.queryText,
        requestedProfile: q.requestedProfile,
        resolvedProfile: c.provenance?.detectedProfile || data.resolvedMediaProfile || "photo",
        rank: candidates.indexOf(c) + 1,
        uid: c.uid,
        provider: c.provider,
        title: c.title,
        resolutionHint: c.resolutionHint,
        width: c.width,
        height: c.height,
        sourceUrl: c.sourceUrl,
        assetFile,
        rawAssetFile,
        provenance: c.provenance,
        engine: {
          status: "unaudited",
          preScore: c.preScore,
          kbPerMp,
          proxyStatus,
        },
      });
    }

    console.log(
      `  ✓ ${q.id}: ${candidates.length} returned (${elapsedMs}ms), sampled ${chosen.length} warnings=${JSON.stringify(data.warnings || [])}`,
    );
    await sleep(400);
  }

  // 3. Capture real rendered UI screenshots via headless Chrome/Edge
  const uiScreenshots = [];
  const chromeBin = findChromeBinary();
  if (chromeBin) {
    const shots = [
      {
        id: "ui_desktop_home",
        label: "Desktop Curated Home",
        url: `${BASE}/`,
        viewport: "1440x900",
        sizeArg: "1440,900",
        file: "ui_desktop_home.png",
      },
      {
        id: "ui_desktop_anime",
        label: "Desktop Anime Search",
        url: `${BASE}/?q=anime+night+sky&type=anime`,
        viewport: "1440x900",
        sizeArg: "1440,900",
        file: "ui_desktop_anime.png",
      },
      {
        id: "ui_mobile_home",
        label: "Mobile Curated Home",
        url: `${BASE}/`,
        viewport: "390x844",
        sizeArg: "390,844",
        file: "ui_mobile_home.png",
      },
    ];

    for (const s of shots) {
      const targetPath = path.join(ASSETS_DIR, s.file);
      const res = spawnSync(
        chromeBin,
        [
          "--headless=new",
          "--disable-gpu",
          "--hide-scrollbars",
          "--no-first-run",
          "--disable-extensions",
          `--window-size=${s.sizeArg}`,
          "--virtual-time-budget=4500",
          `--screenshot=${targetPath}`,
          s.url,
        ],
        { timeout: 35000, stdio: "ignore" },
      );
      if (res.status === 0 && fs.existsSync(targetPath)) {
        uiScreenshots.push({
          id: s.id,
          label: s.label,
          url: s.url,
          viewport: s.viewport,
          assetFile: s.file,
        });
        console.log(`  ✓ screenshot: ${s.file}`);
      } else {
        console.warn(`  [screenshot warn] ${s.file} failed (status=${res.status})`);
      }
    }
  } else {
    console.warn("No headless Chrome/Edge found for UI screenshots.");
  }

  const bundle = {
    runId: RUN_ID,
    collectedAt: new Date().toISOString(),
    baseUrl: BASE,
    querySummaries,
    items,
    uiScreenshots,
  };

  const bundlePath = path.join(RUN_DIR, "bundle.json");
  fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), "utf8");
  console.log(`\nBundle ready: ${bundlePath}`);
  console.log(`Items: ${items.length} | UI Screenshots: ${uiScreenshots.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
