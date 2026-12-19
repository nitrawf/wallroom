import type {
  AnalyzerWorkerRequest,
  AnalyzerWorkerResponse,
  AnalyzeWorkerSuccess,
  Export16BitWorkerSuccess,
  RecomputeLayoutWorkerSuccess,
} from "../workers/analyzer.worker";
import type {
  HarmonizeSettings,
  LayoutPreset,
  LearnedThresholds,
  MediaProfileFilter,
  ProvenanceInfo,
  QualityReport,
  ThemePaletteSpec,
  ToneFilter,
} from "./types";
import type { NativeCropBuffer } from "./analyzer";

const EXPORT_LUT_GRID_SIZE = 33;

const CURATOR_NEUTRAL_THEME: ThemePaletteSpec = {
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

const CURATOR_MINIMAL_LAYOUT: LayoutPreset = {
  id: "minimal",
  name: "Minimal (No Chrome)",
  shortName: "Minimal",
  os: "minimal",
  aspectRatio: "16:9",
  bar: null,
  dock: null,
  widgets: [],
};

interface PendingRequest {
  onResponse: (response: AnalyzerWorkerResponse) => void;
  onError: (reason: Error) => void;
  runFallback: () => void;
}

function cloneRgbaBuffer(rgba: Uint8ClampedArray): ArrayBuffer {
  if (rgba.buffer instanceof ArrayBuffer) {
    return rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.byteLength);
  }
  const copy = new Uint8Array(rgba.byteLength);
  copy.set(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  return copy.buffer;
}

function cloneRawBytesBuffer(rawBytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (rawBytes instanceof ArrayBuffer) {
    return rawBytes.slice(0);
  }
  if (rawBytes.buffer instanceof ArrayBuffer) {
    return rawBytes.buffer.slice(
      rawBytes.byteOffset,
      rawBytes.byteOffset + rawBytes.byteLength,
    );
  }
  const copy = new Uint8Array(rawBytes.byteLength);
  copy.set(rawBytes);
  return copy.buffer;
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

class AnalyzerWorkerClient {
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private workerEverResponded = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  private ensureWorker(): Worker | null {
    if (this.workerUnavailable) {
      return null;
    }
    if (this.worker) {
      return this.worker;
    }
    if (typeof window === "undefined" || typeof Worker === "undefined") {
      this.workerUnavailable = true;
      return null;
    }

    try {
      const worker = new Worker(
        new URL("../workers/analyzer.worker.ts", import.meta.url),
        { type: "module" },
      );

      worker.onmessage = (event: MessageEvent<AnalyzerWorkerResponse>) => {
        this.workerEverResponded = true;
        const msg = event.data;
        if (!msg || typeof msg.id !== "number") {
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) {
          return;
        }
        this.pending.delete(msg.id);

        if (!msg.ok) {
          entry.onError(new Error(msg.error || "Analyzer worker failed."));
          return;
        }
        entry.onResponse(msg);
      };

      worker.onerror = (event: ErrorEvent) => {
        const message =
          event.message || "Analyzer worker encountered an unexpected error.";
        this.handleWorkerCrash(message);
      };

      worker.onmessageerror = () => {
        this.handleWorkerCrash("Analyzer worker failed to deserialize message.");
      };

      this.worker = worker;
      return worker;
    } catch {
      this.workerUnavailable = true;
      return null;
    }
  }

  private handleWorkerCrash(message: string): void {
    const failingWorker = this.worker;
    this.worker = null;
    if (failingWorker) {
      try {
        failingWorker.terminate();
      } catch {
        // ignore termination failures
      }
    }

    const entries = Array.from(this.pending.values());
    this.pending.clear();

    if (!this.workerEverResponded) {
      this.workerUnavailable = true;
      for (const entry of entries) {
        entry.runFallback();
      }
      return;
    }

    const error = new Error(message);
    for (const entry of entries) {
      entry.onError(error);
    }
  }

  send<TResponse extends AnalyzerWorkerResponse, TResult>(
    buildMessage: (id: number) => {
      message: AnalyzerWorkerRequest;
      transfer?: Transferable[];
    },
    extract: (response: TResponse) => TResult,
    fallback: () => Promise<TResult>,
  ): Promise<TResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      return fallback();
    }

    const id = this.nextId++;
    return new Promise<TResult>((resolve, reject) => {
      const entry: PendingRequest = {
        onResponse: (response) => resolve(extract(response as TResponse)),
        onError: reject,
        runFallback: () => {
          fallback().then(resolve, (err) =>
            reject(err instanceof Error ? err : new Error(String(err))),
          );
        },
      };

      this.pending.set(id, entry);

      try {
        const { message, transfer } = buildMessage(id);
        if (transfer && transfer.length > 0) {
          worker.postMessage(message, transfer);
        } else {
          worker.postMessage(message);
        }
      } catch (err) {
        this.pending.delete(id);
        if (!this.workerEverResponded) {
          this.workerUnavailable = true;
          fallback().then(resolve, (fallbackErr) =>
            reject(
              fallbackErr instanceof Error
                ? fallbackErr
                : new Error(String(fallbackErr)),
            ),
          );
        } else {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
  }

  dispose(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    const err = new Error("Analyzer worker was disposed.");
    for (const entry of this.pending.values()) {
      entry.onError(err);
    }
    this.pending.clear();
  }
}

const singletonClient = new AnalyzerWorkerClient();

/**
 * Terminates the singleton analyzer Web Worker and rejects any in-flight jobs.
 */
export function disposeAnalyzerWorker(): void {
  singletonClient.dispose();
}

export interface AuditBlobOptions {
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

export interface AuditBlobResult {
  report: QualityReport;
  previewBlob?: Blob;
}

async function decodeImageSourceMainThread(
  blob: Blob,
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap !== "undefined") {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
      },
    };
  }

  if (typeof Image === "undefined" || typeof URL === "undefined") {
    throw new Error("Image decoding is unavailable in this environment.");
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image blob."));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // ignore
    }
    throw err;
  }
}

function create2dCanvasContext(width: number, height: number): {
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) return { ctx };
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) return { ctx };
  }
  throw new Error("2D canvas context is unavailable in this environment.");
}

async function auditBlobMainThreadFallback(
  blob: Blob,
  opts?: AuditBlobOptions,
): Promise<AuditBlobResult> {
  const [forensicsMod, analyzerMod] = await Promise.all([
    import("./forensics"),
    import("./analyzer"),
  ]);

  // 1. Run full async forensics FIRST before any pixel decode
  const rawBytes = await blob.arrayBuffer();
  const forensics = await forensicsMod.inspectImageForensicsAsync(rawBytes);

  if (forensics.aiDetected || forensics.upscalerDetected) {
    return {
      report: analyzerMod.buildForensicsEarlyRejectReport(forensics, blob.size, {
        mediaProfile: opts?.mediaProfile,
      }),
    };
  }

  // 2. Decode on main thread and extract ONLY 480x270 preview + 3x 512x512 native crops
  const decoded = await decodeImageSourceMainThread(blob);
  try {
    const { source, width: w, height: h } = decoded;
    const isPortrait = h > w;
    const sw = w > 560 || h > 320 ? (isPortrait ? 270 : 480) : Math.max(16, w);
    const sh = w > 560 || h > 320 ? (isPortrait ? 480 : 270) : Math.max(10, h);

    const { ctx: smallCtx } = create2dCanvasContext(sw, sh);
    smallCtx.drawImage(source, 0, 0, sw, sh);
    const smallRgba = smallCtx.getImageData(0, 0, sw, sh).data;

    const cropRects = analyzerMod.computeSalientCropRectsFromSmall(smallRgba, sw, sh, w, h, 512);
    const maxCw = cropRects.reduce((m, r) => Math.max(m, r.cw), 1);
    const maxCh = cropRects.reduce((m, r) => Math.max(m, r.ch), 1);
    const { ctx: cropCtx } = create2dCanvasContext(maxCw, maxCh);

    const crops: NativeCropBuffer[] = [];
    for (const rect of cropRects) {
      cropCtx.clearRect(0, 0, rect.cw, rect.ch);
      cropCtx.drawImage(source, rect.x0, rect.y0, rect.cw, rect.ch, 0, 0, rect.cw, rect.ch);
      const data = cropCtx.getImageData(0, 0, rect.cw, rect.ch).data;
      crops.push({
        rgba: data,
        w: rect.cw,
        h: rect.ch,
        x0: rect.x0,
        y0: rect.y0,
      });
    }

    const report = analyzerMod.analyzeCuratorCrops(
      {
        smallRgba,
        smallW: sw,
        smallH: sh,
        crops,
        width: w,
        height: h,
        fileSize: blob.size,
        mimeType: blob.type,
        precomputedForensics: forensics,
      },
      {
        tone: opts?.tone,
        strict: opts?.strict,
        mediaProfile: opts?.mediaProfile,
        query: opts?.query,
        provenance: opts?.provenance,
        minWidth: opts?.minWidth,
        minHeight: opts?.minHeight,
        minRatio: opts?.minRatio,
        maxRatio: opts?.maxRatio,
        learnedThresholds: opts?.learnedThresholds,
      },
    );

    let previewBlob: Blob | undefined;
    const maxDim = opts?.previewMaxDim ?? 0;
    if (
      maxDim > 0 &&
      !report.rejected &&
      report.verdict !== "rejected" &&
      typeof document !== "undefined"
    ) {
      try {
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const pw = Math.max(32, Math.round(w * scale));
        const ph = Math.max(32, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = pw;
        canvas.height = ph;
        const pCtx = canvas.getContext("2d");
        if (pCtx) {
          pCtx.imageSmoothingEnabled = true;
          pCtx.imageSmoothingQuality = "high";
          pCtx.drawImage(source, 0, 0, pw, ph);
          previewBlob =
            (await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85),
            )) ?? undefined;
        }
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        // Non-fatal fallback
      }
    }

    return { report, previewBlob };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Low-RAM Curator Mode audit directly from an image Blob, optionally returning a lightweight
 * true-aspect Retina preview Blob generated from the already-decoded ImageBitmap.
 */
export async function auditBlobWithPreviewInWorker(
  blob: Blob,
  opts?: AuditBlobOptions,
): Promise<AuditBlobResult> {
  const canUseOffscreenInWorker =
    typeof window !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof createImageBitmap !== "undefined";

  if (!canUseOffscreenInWorker) {
    return auditBlobMainThreadFallback(blob, opts);
  }

  try {
    return await singletonClient.send<AnalyzeWorkerSuccess, AuditBlobResult>(
      (id) => ({
        message: {
          id,
          type: "auditBlob",
          blob,
          tone: opts?.tone,
          strict: opts?.strict,
          mediaProfile: opts?.mediaProfile,
          query: opts?.query,
          provenance: opts?.provenance,
          minWidth: opts?.minWidth,
          minHeight: opts?.minHeight,
          minRatio: opts?.minRatio,
          maxRatio: opts?.maxRatio,
          previewMaxDim: opts?.previewMaxDim,
          learnedThresholds: opts?.learnedThresholds,
        },
      }),
      (res) => ({ report: res.report, previewBlob: res.previewBlob }),
      () => auditBlobMainThreadFallback(blob, opts),
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes("OFFSCREEN_CANVAS_UNAVAILABLE")) {
      return auditBlobMainThreadFallback(blob, opts);
    }
    throw err;
  }
}

/**
 * Low-RAM Curator Mode audit directly from an image Blob:
 * - Runs async binary forensics FIRST (rejects AI/upscalers with zero pixel decode)
 * - Decodes off-main-thread inside the Web Worker via ImageBitmap + OffscreenCanvas
 * - Extracts only 1 preview (~0.5 MiB) + 3 native 512x512 crops (~3 MiB) and closes bitmap
 * - Automatically falls back to the main thread if Web Worker or OffscreenCanvas is unavailable.
 */
export async function auditBlobInWorker(
  blob: Blob,
  opts?: AuditBlobOptions,
): Promise<QualityReport> {
  const { report } = await auditBlobWithPreviewInWorker(blob, opts);
  return report;
}

/**
 * Analyzes wallpaper pixel data off the main thread in the analyzer Web Worker
 * (with automatic main-thread fallback if Web Workers are unavailable).
 */
export function analyzeImageInWorker(
  input: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    fileSize: number;
    mimeType?: string;
    rawBytes?: ArrayBuffer | Uint8Array;
  },
  theme: ThemePaletteSpec,
  layout: LayoutPreset,
  opts?: {
    allowSub4k?: boolean;
    computeGradedProjection?: boolean;
    mode?: "curator" | "theme";
    tone?: ToneFilter;
    strict?: boolean;
    mediaProfile?: MediaProfileFilter;
    query?: string;
    learnedThresholds?: LearnedThresholds;
    rawBytes?: ArrayBuffer | Uint8Array;
    provenance?: ProvenanceInfo;
    minWidth?: number;
    minHeight?: number;
  },
): Promise<QualityReport> {
  const effectiveRawBytes = opts?.rawBytes ?? input.rawBytes;

  const fallback = async (): Promise<QualityReport> => {
    const { analyzeImageData } = await import("./analyzer");
    return analyzeImageData(input, theme, layout, {
      ...opts,
      rawBytes: effectiveRawBytes,
    });
  };

  return singletonClient.send<AnalyzeWorkerSuccess, QualityReport>(
    (id) => {
      const rgbaBuffer = cloneRgbaBuffer(input.rgba);
      const transfer: Transferable[] = [rgbaBuffer];
      let rawBytesBuffer: ArrayBuffer | undefined;
      if (effectiveRawBytes) {
        rawBytesBuffer = cloneRawBytesBuffer(effectiveRawBytes);
        transfer.push(rawBytesBuffer);
      }

      return {
        message: {
          id,
          type: "analyze",
          rgba: rgbaBuffer,
          width: input.width,
          height: input.height,
          fileSize: input.fileSize,
          mimeType: input.mimeType,
          rawBytes: rawBytesBuffer,
          theme,
          layout,
          allowSub4k: opts?.allowSub4k,
          computeGradedProjection: opts?.computeGradedProjection,
          mode: opts?.mode,
          tone: opts?.tone,
          strict: opts?.strict,
          mediaProfile: opts?.mediaProfile,
          query: opts?.query,
          learnedThresholds: opts?.learnedThresholds,
          provenance: opts?.provenance,
          minWidth: opts?.minWidth,
          minHeight: opts?.minHeight,
        },
        transfer,
      };
    },
    (res) => res.report,
    fallback,
  );
}

/**
 * Audits a wallpaper in human-first Curator Mode off the main thread
 * (using a neutral reference theme and minimal layout, with automatic
 * main-thread fallback when Web Workers are unavailable).
 */
export function auditCuratorWallpaperInWorker(
  input: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    fileSize: number;
    mimeType?: string;
    rawBytes?: ArrayBuffer | Uint8Array;
  },
  opts?: {
    tone?: ToneFilter;
    strict?: boolean;
    mediaProfile?: MediaProfileFilter;
    query?: string;
    learnedThresholds?: LearnedThresholds;
    provenance?: ProvenanceInfo;
    minWidth?: number;
    minHeight?: number;
  },
): Promise<QualityReport> {
  return analyzeImageInWorker(input, CURATOR_NEUTRAL_THEME, CURATOR_MINIMAL_LAYOUT, {
    allowSub4k: true,
    computeGradedProjection: false,
    mode: "curator",
    tone: opts?.tone ?? "any",
    strict: opts?.strict ?? true,
    mediaProfile: opts?.mediaProfile,
    query: opts?.query,
    learnedThresholds: opts?.learnedThresholds,
    rawBytes: input.rawBytes,
    provenance: opts?.provenance,
    minWidth: opts?.minWidth,
    minHeight: opts?.minHeight,
  });
}

/**
 * Recomputes widget quietness and chrome bar legibility for a new layout preset
 * off the main thread (with automatic main-thread fallback).
 */
export function recomputeLayoutInWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  layout: LayoutPreset,
): Promise<{ widgetQuietScore: number; barLegibility: number }> {
  const fallback = async (): Promise<{
    widgetQuietScore: number;
    barLegibility: number;
  }> => {
    const { recomputeWidgetQuietScore } = await import("./analyzer");
    return recomputeWidgetQuietScore(rgba, width, height, layout);
  };

  return singletonClient.send<
    RecomputeLayoutWorkerSuccess,
    { widgetQuietScore: number; barLegibility: number }
  >(
    (id) => {
      const rgbaBuffer = cloneRgbaBuffer(rgba);
      return {
        message: {
          id,
          type: "recomputeLayout",
          rgba: rgbaBuffer,
          width,
          height,
          layout,
        },
        transfer: [rgbaBuffer],
      };
    },
    (res) => ({
      widgetQuietScore: res.widgetQuietScore,
      barLegibility: res.barLegibility,
    }),
    fallback,
  );
}

/**
 * Builds a 33^3 OKLab 3D LUT, applies trilinear interpolation, and encodes a true
 * 16-bit-per-channel RGB PNG in the Web Worker (with automatic main-thread fallback).
 */
export function exportPng16BitInWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  paletteHex: string[],
  settings: HarmonizeSettings,
): Promise<Blob> {
  const fallback = async (): Promise<Blob> => {
    const { applyLutTrilinearRgb, buildOklabLut, encodePng16Bit } = await import(
      "./oklab"
    );
    const useIdentity =
      (settings.strength <= 0.001 && !settings.oledBlack) ||
      paletteHex.length === 0;

    const lut = useIdentity
      ? buildIdentityLut(EXPORT_LUT_GRID_SIZE)
      : buildOklabLut(paletteHex, {
          gridSize: EXPORT_LUT_GRID_SIZE,
          strength: settings.strength,
          preserveLuminance: settings.preserveLuminance,
          protectHighlights: settings.protectHighlights,
          oledBlack: settings.oledBlack,
          chromaScale: settings.chromaScale,
        });

    const rgbFloat = applyLutTrilinearRgb(
      rgba,
      width,
      height,
      lut,
      EXPORT_LUT_GRID_SIZE,
      { oledBlack: settings.oledBlack },
    );
    const pngBytes = await encodePng16Bit(rgbFloat, width, height);
    const pngBuffer = toExactArrayBuffer(pngBytes);
    return new Blob([pngBuffer], { type: "image/png" });
  };

  return singletonClient.send<Export16BitWorkerSuccess, Blob>(
    (id) => {
      const rgbaBuffer = cloneRgbaBuffer(rgba);
      return {
        message: {
          id,
          type: "export16Bit",
          rgba: rgbaBuffer,
          width,
          height,
          paletteHex,
          settings,
        },
        transfer: [rgbaBuffer],
      };
    },
    (res) => new Blob([res.pngBuffer], { type: "image/png" }),
    fallback,
  );
}
