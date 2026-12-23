#!/usr/bin/env node
/**
 * Collects a live evidence bundle from running Wallroom (`http://127.0.0.1:3000`)
 * for the Critic Agent to evaluate:
 *  - 6 diverse real human queries (3 sampled wallpapers each = up to 18 images)
 *  - Thumbnail + full-res raw asset downloaded with strict timeouts
 *  - 3 real rendered headless Chrome UI screenshots (Desktop Home, Desktop Anime, Mobile)
 *    captured via CDP device emulation (`Emulation.setDeviceMetricsOverride`) and live image
 *    readiness waits (up to 15s + 700ms settle).
 *
 * Usage:
 *   node --experimental-websocket scripts/collect-critic-run.mjs [runId]
 *   (Note: `--experimental-websocket` enables native WebSocket on Node 20 for true CDP capture;
 *    Node 22+ includes WebSocket natively.)
 *
 * Output: `.critic/runs/<runId>/bundle.json` + `.critic/runs/<runId>/assets/*`
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const BASE = process.env.WALLROOM_URL || "http://127.0.0.1:3000";
const CDP_PORT = Number(process.env.WALLROOM_CDP_PORT || 9331);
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

async function waitForCdpPageWsUrl(port, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetchBufferWithTimeout(
        `http://127.0.0.1:${port}/json/list`,
        1500,
      );
      if (res.ok && res.buf.byteLength > 0) {
        const targets = JSON.parse(res.buf.toString("utf8"));
        if (Array.isArray(targets)) {
          const page = targets.find(
            (t) => t.type === "page" && typeof t.webSocketDebuggerUrl === "string",
          );
          if (page) return page.webSocketDebuggerUrl;
        }
      }
    } catch {
      // Chrome still booting
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for headless Chrome CDP on port ${port}`);
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out opening CDP WebSocket"));
    }, 8000);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket connection failed"));
      },
      { once: true },
    );
  });

  ws.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(
            new Error(msg.error.message || JSON.stringify(msg.error)),
          );
        } else {
          entry.resolve(msg.result);
        }
      }
    } catch {
      // Ignore non-JSON CDP notifications
    }
  });

  ws.addEventListener("close", () => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CDP WebSocket closed"));
      pending.delete(id);
    }
  });

  const send = (method, params = {}, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const close = () => {
    try {
      ws.close();
    } catch {
      // ignore
    }
  };

  return { send, close };
}

async function captureScreenshotsViaCdp(chromeBin, shots, baseOrigin) {
  const uiScreenshots = [];
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wallroom-cdp-"));
  const chromeProc = spawn(
    chromeBin,
    [
      "--headless=new",
      `--remote-debugging-port=${CDP_PORT}`,
      "--remote-allow-origins=*",
      `--user-data-dir=${userDataDir}`,
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );

  let client = null;
  try {
    const wsUrl = await waitForCdpPageWsUrl(CDP_PORT, 12000);
    client = await createCdpClient(wsUrl);
    await client.send("Page.enable");
    await client.send("Runtime.enable");

    const READY_EXPR = `(() => {
      const imgs = Array.from(document.querySelectorAll('article[data-uid] img'));
      const loaded = imgs.filter((img) => img.complete && img.naturalWidth > 0).length;
      const heroImgs = Array.from(document.querySelectorAll('section img'));
      const heroLoaded = heroImgs.filter((img) => img.complete && img.naturalWidth > 0).length;
      return {
        href: window.location.href,
        readyState: document.readyState,
        imgs: imgs.length,
        loaded,
        heroImgs: heroImgs.length,
        heroLoaded,
      };
    })()`;

    for (const s of shots) {
      const targetPath = path.join(ASSETS_DIR, s.file);
      const targetUrlObj = new URL(s.url);

      try {
        // Reset tab to about:blank and clear origin storage so each viewport boots cleanly
        await client.send("Page.navigate", { url: "about:blank" });
        await sleep(150);
        await client
          .send("Storage.clearDataForOrigin", {
            origin: baseOrigin,
            storageTypes: "local_storage",
          })
          .catch(() => {});

        // True CDP device metrics emulation (bypasses Win32 min-window-width clipping for 390px mobile!)
        await client.send("Emulation.setDeviceMetricsOverride", {
          width: s.width,
          height: s.height,
          deviceScaleFactor: s.deviceScaleFactor,
          mobile: s.mobile,
          screenWidth: s.width,
          screenHeight: s.height,
        });

        await client.send("Page.navigate", { url: s.url });

        // Poll up to 15s until real rendered cards (`article[data-uid] img`) have loaded images
        const deadline = Date.now() + 15000;
        const startedAt = Date.now();
        let lastState = { imgs: 0, loaded: 0, heroImgs: 0, heroLoaded: 0 };

        while (Date.now() < deadline) {
          await sleep(250);
          let val = null;
          try {
            const evalRes = await client.send("Runtime.evaluate", {
              expression: READY_EXPR,
              returnByValue: true,
            });
            val = evalRes?.result?.value || null;
          } catch {
            // Navigation context transition in progress
            continue;
          }
          if (!val || typeof val.href !== "string") continue;

          let onTarget = false;
          try {
            const curUrl = new URL(val.href);
            onTarget =
              curUrl.origin === targetUrlObj.origin &&
              curUrl.pathname === targetUrlObj.pathname;
          } catch {
            onTarget = false;
          }
          if (!onTarget) continue;

          lastState = val;
          const elapsed = Date.now() - startedAt;
          const minCardsNeeded = Math.min(4, Math.max(1, val.imgs));
          const cardsReady = val.imgs > 0 && val.loaded >= minCardsNeeded;
          const heroReady = val.heroImgs === 0 || val.heroLoaded > 0;

          if ((cardsReady && heroReady) || (elapsed >= 10000 && val.loaded > 0)) {
            break;
          }
        }

        // Allow CSS fade-ins, Hero ambient transitions, and fonts to settle cleanly
        await sleep(700);

        const shotRes = await client.send(
          "Page.captureScreenshot",
          { format: "png", captureBeyondViewport: false },
          15000,
        );
        if (shotRes?.data) {
          fs.writeFileSync(targetPath, Buffer.from(shotRes.data, "base64"));
          uiScreenshots.push({
            id: s.id,
            label: s.label,
            url: s.url,
            viewport: s.viewport,
            assetFile: s.file,
          });
          console.log(
            `  ✓ screenshot: ${s.file} (CDP ${s.viewport} @${s.deviceScaleFactor}x, ${lastState.loaded}/${lastState.imgs} card imgs loaded)`,
          );
        } else {
          console.warn(`  [screenshot warn] ${s.file}: empty CDP screenshot payload`);
        }
      } catch (err) {
        console.warn(
          `  [screenshot warn] ${s.file} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } finally {
    client?.close();
    try {
      chromeProc.kill();
    } catch {
      // ignore
    }
    if (process.platform === "win32" && chromeProc.pid) {
      await sleep(300);
      if (chromeProc.exitCode === null) {
        spawnSync("taskkill", ["/PID", String(chromeProc.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }

  return uiScreenshots;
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
  let uiScreenshots = [];
  const chromeBin = findChromeBinary();
  if (chromeBin) {
    const shots = [
      {
        id: "ui_desktop_home",
        label: "Desktop Curated Home",
        url: `${BASE}/`,
        viewport: "1440x900",
        sizeArg: "1440,900",
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
        file: "ui_desktop_home.png",
      },
      {
        id: "ui_desktop_anime",
        label: "Desktop Anime Search",
        url: `${BASE}/?q=anime+night+sky&type=anime`,
        viewport: "1440x900",
        sizeArg: "1440,900",
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
        file: "ui_desktop_anime.png",
      },
      {
        id: "ui_mobile_home",
        label: "Mobile Curated Home",
        url: `${BASE}/`,
        viewport: "390x844",
        sizeArg: "390,844",
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
        file: "ui_mobile_home.png",
      },
    ];

    if (typeof WebSocket !== "undefined") {
      try {
        uiScreenshots = await captureScreenshotsViaCdp(
          chromeBin,
          shots,
          new URL(BASE).origin,
        );
      } catch (err) {
        console.warn(
          `  [cdp warn] CDP screenshot capture failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      console.warn(
        "  [cdp info] Global WebSocket unavailable (run with `node --experimental-websocket scripts/collect-critic-run.mjs` on Node 20 for true CDP device emulation); falling back to legacy --screenshot mode.",
      );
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
          console.log(`  ✓ screenshot: ${s.file} (fallback)`);
        } else {
          console.warn(`  [screenshot warn] ${s.file} failed (status=${res.status})`);
        }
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
