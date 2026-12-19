import {
  analyzeCuratorCrops,
  analyzeImageData,
  buildForensicsEarlyRejectReport,
  computeSalientCropRectsFromSmall,
  detectThinFrameBorderFromStrips,
  recomputeWidgetQuietScore,
  type NativeCropBuffer,
} from "../lib/analyzer";
import { inspectImageForensicsAsync } from "../lib/forensics";
import { applyLutTrilinearRgb, buildOklabLut, encodePng16Bit } from "../lib/oklab";
import type {
  HarmonizeSettings,
  LayoutPreset,
  LearnedThresholds,
  MediaProfileFilter,
  ProvenanceInfo,
  QualityReport,
  ThemePaletteSpec,
  ToneFilter,
} from "../lib/types";

export interface AnalyzeWorkerRequest {
  id: number;
  type: "analyze";
  rgba: ArrayBuffer;
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
  rawBytes?: ArrayBuffer;
  theme: ThemePaletteSpec;
  layout: LayoutPreset;
  allowSub4k?: boolean;
  computeGradedProjection?: boolean;
  mode?: "curator" | "theme";
  tone?: ToneFilter;
  strict?: boolean;
  mediaProfile?: MediaProfileFilter;
  query?: string;
  learnedThresholds?: LearnedThresholds;
  provenance?: ProvenanceInfo;
  minWidth?: number;
  minHeight?: number;
}

export interface AuditBlobWorkerRequest {
  id: number;
  type: "auditBlob";
  blob: Blob;
  tone?: ToneFilter;
  strict?: boolean;
  mediaProfile?: MediaProfileFilter;
  query?: string;
  provenance?: ProvenanceInfo;
  minWidth?: number;
  minHeight?: number;
  minRatio?: number;
  maxRatio?: number;
  previewMaxDim?: number;
  learnedThresholds?: LearnedThresholds;
}

export interface RecomputeLayoutWorkerRequest {
  id: number;
  type: "recomputeLayout";
  rgba: ArrayBuffer;
  width: number;
  height: number;
  layout: LayoutPreset;
}

export interface Export16BitWorkerRequest {
  id: number;
  type: "export16Bit";
  rgba: ArrayBuffer;
  width: number;
  height: number;
  paletteHex: string[];
  settings: HarmonizeSettings;
}

export type AnalyzerWorkerRequest =
  | AnalyzeWorkerRequest
  | AuditBlobWorkerRequest
  | RecomputeLayoutWorkerRequest
  | Export16BitWorkerRequest;

export interface AnalyzeWorkerSuccess {
  id: number;
  ok: true;
  report: QualityReport;
  previewBlob?: Blob;
}

export interface RecomputeLayoutWorkerSuccess {
  id: number;
  ok: true;
  widgetQuietScore: number;
  barLegibility: number;
}

export interface Export16BitWorkerSuccess {
  id: number;
  ok: true;
  pngBuffer: ArrayBuffer;
}

export interface AnalyzerWorkerError {
  id: number;
  ok: false;
  error: string;
}

export type AnalyzerWorkerResponse =
  | AnalyzeWorkerSuccess
  | RecomputeLayoutWorkerSuccess
  | Export16BitWorkerSuccess
  | AnalyzerWorkerError;

const EXPORT_LUT_GRID_SIZE = 33;

function buildIdentityLut(gridSize: number): Float32Array {
  const lut = new Float32Array(gridSize * gridSize * gridSize * 3);
  const inv = 1 / (gridSize - 1);
  let idx = 0;
  for (let bi = 0; bi < gridSize; bi++) {
    const b = bi * inv;
    for (let gi = 0; gi < gridSize; gi++) {
      const g = gi * inv;
      for (let ri = 0; ri < gridSize; ri++) {
        lut[idx++] = ri * inv;
        lut[idx++] = g;
        lut[idx++] = b;
      }
    }
  }
  return lut;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function auditBlobWithOffscreenCanvas(
  msg: AuditBlobWorkerRequest,
): Promise<{ report: QualityReport; previewBlob?: Blob }> {
  // 1. Read raw bytes & run full async binary forensics FIRST (zTXt/iTXt + stealth LSB + C2PA)
  const rawBytes = await msg.blob.arrayBuffer();
  const forensics = await inspectImageForensicsAsync(rawBytes);

  if (forensics.aiDetected || forensics.upscalerDetected) {
    return {
      report: buildForensicsEarlyRejectReport(forensics, msg.blob.size, {
        mediaProfile: msg.mediaProfile,
      }),
    };
  }

  // 2. Decode off-main-thread via ImageBitmap + OffscreenCanvas (~3.5 MiB peak instead of 31-91 MiB)
  if (typeof createImageBitmap === "undefined" || typeof OffscreenCanvas === "undefined") {
    throw new Error("OFFSCREEN_CANVAS_UNAVAILABLE");
  }

  const bitmap = await createImageBitmap(msg.blob);
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    const ratio = w / Math.max(1, h);

    const belowRes =
      (msg.minWidth !== undefined && w < msg.minWidth) ||
      (msg.minHeight !== undefined && h < msg.minHeight);
    const badAspect =
      (msg.minRatio !== undefined && ratio < msg.minRatio) ||
      (msg.maxRatio !== undefined && ratio > msg.maxRatio);

    if (belowRes || badAspect) {
      const reqW = msg.minWidth ?? 0;
      const reqH = msg.minHeight ?? 0;
      const reason = belowRes
        ? `Below minimum resolution (${w}x${h}, need ${reqW}x${reqH})`
        : `Orientation/aspect mismatch (${w}x${h}, ratio ${ratio.toFixed(2)})`;
      return {
        report: {
          width: w,
          height: h,
          fileSize: msg.blob.size,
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
          kbPerMp:
            msg.blob.size > 0
              ? Math.round((msg.blob.size / 1024 / Math.max(1, (w * h) / 1_000_000)) * 10) / 10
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
          forensics,
          verdict: "rejected",
          verdictReasons: [reason],
          rejectedByGate: "resolution",
          rejected: true,
          rejectReason: reason,
          badges: [],
          hygieneNotes: [],
          dominantHex: [],
        },
      };
    }

    // Draw 1 downscaled preview (480x270 landscape or 270x480 portrait -> ~0.5 MiB)
    const isPortrait = h > w;
    const sw = w > 560 || h > 320 ? (isPortrait ? 270 : 480) : Math.max(16, w);
    const sh = w > 560 || h > 320 ? (isPortrait ? 480 : 270) : Math.max(10, h);

    const smallCanvas = new OffscreenCanvas(sw, sh);
    const smallCtx = smallCanvas.getContext("2d", { willReadFrequently: true });
    if (!smallCtx) {
      throw new Error("OFFSCREEN_CANVAS_UNAVAILABLE");
    }
    smallCtx.drawImage(bitmap, 0, 0, sw, sh);
    const smallRgba = smallCtx.getImageData(0, 0, sw, sh).data;

    // Pick center + top-2 salient 512x512 native 1:1 crops
    const cropRects = computeSalientCropRectsFromSmall(smallRgba, sw, sh, w, h, 512);
    const crops: NativeCropBuffer[] = [];

    const maxCw = cropRects.reduce((m, r) => Math.max(m, r.cw), 1);
    const maxCh = cropRects.reduce((m, r) => Math.max(m, r.ch), 1);
    const cropCanvas = new OffscreenCanvas(maxCw, maxCh);
    const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
    if (!cropCtx) {
      throw new Error("OFFSCREEN_CANVAS_UNAVAILABLE");
    }

    for (const rect of cropRects) {
      cropCtx.clearRect(0, 0, rect.cw, rect.ch);
      cropCtx.drawImage(bitmap, rect.x0, rect.y0, rect.cw, rect.ch, 0, 0, rect.cw, rect.ch);
      const data = cropCtx.getImageData(0, 0, rect.cw, rect.ch).data;
      crops.push({
        rgba: data,
        w: rect.cw,
        h: rect.ch,
        x0: rect.x0,
        y0: rect.y0,
      });
    }

    // Sample 4 tiny native-depth outer edge strips (~48 KiB total) to catch thin 2..20px
    // screenshot bezels that get averaged away on the 480x270 preview.
    let hasThinFrameBorder = false;
    const minDim = Math.min(w, h);
    const stripDepth = Math.min(24, Math.floor(minDim / 8));
    const sampleLen = Math.min(256, minDim);
    if (stripDepth >= 8 && sampleLen >= 32) {
      const hStripCanvas = new OffscreenCanvas(sampleLen, stripDepth);
      const hStripCtx = hStripCanvas.getContext("2d", { willReadFrequently: true });
      const vStripCanvas = new OffscreenCanvas(stripDepth, sampleLen);
      const vStripCtx = vStripCanvas.getContext("2d", { willReadFrequently: true });
      if (hStripCtx && vStripCtx) {
        hStripCtx.imageSmoothingEnabled = false;
        vStripCtx.imageSmoothingEnabled = false;

        hStripCtx.clearRect(0, 0, sampleLen, stripDepth);
        hStripCtx.drawImage(bitmap, 0, 0, w, stripDepth, 0, 0, sampleLen, stripDepth);
        const top = hStripCtx.getImageData(0, 0, sampleLen, stripDepth).data;

        hStripCtx.clearRect(0, 0, sampleLen, stripDepth);
        hStripCtx.drawImage(bitmap, 0, h - stripDepth, w, stripDepth, 0, 0, sampleLen, stripDepth);
        const bottom = hStripCtx.getImageData(0, 0, sampleLen, stripDepth).data;

        vStripCtx.clearRect(0, 0, stripDepth, sampleLen);
        vStripCtx.drawImage(bitmap, 0, 0, stripDepth, h, 0, 0, stripDepth, sampleLen);
        const left = vStripCtx.getImageData(0, 0, stripDepth, sampleLen).data;

        vStripCtx.clearRect(0, 0, stripDepth, sampleLen);
        vStripCtx.drawImage(bitmap, w - stripDepth, 0, stripDepth, h, 0, 0, stripDepth, sampleLen);
        const right = vStripCtx.getImageData(0, 0, stripDepth, sampleLen).data;

        hasThinFrameBorder = detectThinFrameBorderFromStrips({
          top,
          bottom,
          left,
          right,
          sampleLen,
          stripDepth,
        });
      }
    }

    const report = analyzeCuratorCrops(
      {
        smallRgba,
        smallW: sw,
        smallH: sh,
        crops,
        width: w,
        height: h,
        fileSize: msg.blob.size,
        mimeType: msg.blob.type,
        precomputedForensics: forensics,
        hasThinFrameBorder,
      },
      {
        tone: msg.tone,
        strict: msg.strict,
        mediaProfile: msg.mediaProfile,
        query: msg.query,
        provenance: msg.provenance,
        minWidth: msg.minWidth,
        minHeight: msg.minHeight,
        minRatio: msg.minRatio,
        maxRatio: msg.maxRatio,
        learnedThresholds: msg.learnedThresholds,
      },
    );

    // Optional lightweight true-aspect Retina preview (~30 KiB JPEG) for Wallhaven cards,
    // whose upstream `/orig/` thumbs are 169x300 (uncropped but 1x on Retina mobile displays).
    let previewBlob: Blob | undefined;
    const maxDim = msg.previewMaxDim ?? 0;
    if (maxDim > 0 && !report.rejected && report.verdict !== "rejected") {
      try {
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const pw = Math.max(32, Math.round(w * scale));
        const ph = Math.max(32, Math.round(h * scale));
        const prevCanvas = new OffscreenCanvas(pw, ph);
        const prevCtx = prevCanvas.getContext("2d");
        if (prevCtx) {
          prevCtx.imageSmoothingEnabled = true;
          prevCtx.imageSmoothingQuality = "high";
          prevCtx.drawImage(bitmap, 0, 0, pw, ph);
          previewBlob = await prevCanvas.convertToBlob({
            type: "image/jpeg",
            quality: 0.85,
          });
        }
      } catch {
        // Non-fatal: card still has crisp server thumbUrl fallback
      }
    }

    return { report, previewBlob };
  } finally {
    try {
      bitmap.close();
    } catch {
      // ignore close errors
    }
  }
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (event: MessageEvent<AnalyzerWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "number") {
    return;
  }

  try {
    switch (msg.type) {
      case "analyze": {
        const rgba = new Uint8ClampedArray(msg.rgba);
        const report = analyzeImageData(
          {
            rgba,
            width: msg.width,
            height: msg.height,
            fileSize: msg.fileSize,
            mimeType: msg.mimeType,
          },
          msg.theme,
          msg.layout,
          {
            allowSub4k: msg.allowSub4k,
            computeGradedProjection: msg.computeGradedProjection,
            mode: msg.mode,
            tone: msg.tone,
            strict: msg.strict,
            mediaProfile: msg.mediaProfile,
            query: msg.query,
            learnedThresholds: msg.learnedThresholds,
            rawBytes: msg.rawBytes,
            provenance: msg.provenance,
            minWidth: msg.minWidth,
            minHeight: msg.minHeight,
          },
        );
        const response: AnalyzeWorkerSuccess = {
          id: msg.id,
          ok: true,
          report,
        };
        workerScope.postMessage(response);
        break;
      }

      case "auditBlob": {
        const { report, previewBlob } = await auditBlobWithOffscreenCanvas(msg);
        const response: AnalyzeWorkerSuccess = {
          id: msg.id,
          ok: true,
          report,
          previewBlob,
        };
        workerScope.postMessage(response);
        break;
      }

      case "recomputeLayout": {
        const rgba = new Uint8ClampedArray(msg.rgba);
        const { widgetQuietScore, barLegibility } = recomputeWidgetQuietScore(
          rgba,
          msg.width,
          msg.height,
          msg.layout,
        );
        const response: RecomputeLayoutWorkerSuccess = {
          id: msg.id,
          ok: true,
          widgetQuietScore,
          barLegibility,
        };
        workerScope.postMessage(response);
        break;
      }

      case "export16Bit": {
        const rgba = new Uint8ClampedArray(msg.rgba);
        const useIdentity =
          (msg.settings.strength <= 0.001 && !msg.settings.oledBlack) ||
          msg.paletteHex.length === 0;

        const lut = useIdentity
          ? buildIdentityLut(EXPORT_LUT_GRID_SIZE)
          : buildOklabLut(msg.paletteHex, {
              gridSize: EXPORT_LUT_GRID_SIZE,
              strength: msg.settings.strength,
              preserveLuminance: msg.settings.preserveLuminance,
              protectHighlights: msg.settings.protectHighlights,
              oledBlack: msg.settings.oledBlack,
              chromaScale: msg.settings.chromaScale,
            });

        const rgbFloat = applyLutTrilinearRgb(
          rgba,
          msg.width,
          msg.height,
          lut,
          EXPORT_LUT_GRID_SIZE,
          { oledBlack: msg.settings.oledBlack },
        );

        const pngBytes = await encodePng16Bit(rgbFloat, msg.width, msg.height);
        const pngBuffer = toExactArrayBuffer(pngBytes);

        const response: Export16BitWorkerSuccess = {
          id: msg.id,
          ok: true,
          pngBuffer,
        };
        workerScope.postMessage(response, [pngBuffer]);
        break;
      }

      default: {
        const unknownType = (msg as { type?: string }).type ?? "unknown";
        const response: AnalyzerWorkerError = {
          id: (msg as { id: number }).id,
          ok: false,
          error: `Unsupported analyzer worker message type: ${unknownType}`,
        };
        workerScope.postMessage(response);
      }
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown worker error";
    const response: AnalyzerWorkerError = {
      id: msg.id,
      ok: false,
      error: message,
    };
    workerScope.postMessage(response);
  }
};
