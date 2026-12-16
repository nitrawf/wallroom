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
  QualityReport,
  ThemePaletteSpec,
} from "./types";

const EXPORT_LUT_GRID_SIZE = 33;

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
        { type: "module" }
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
      // Worker failed during boot/load (e.g. unsupported module worker or CSP) -> fall back transparently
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
    fallback: () => Promise<TResult>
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
            reject(err instanceof Error ? err : new Error(String(err)))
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
                : new Error(String(fallbackErr))
            )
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
  },
  theme: ThemePaletteSpec,
  layout: LayoutPreset,
  opts?: { allowSub4k?: boolean; computeGradedProjection?: boolean }
): Promise<QualityReport> {
  const fallback = async (): Promise<QualityReport> => {
    const { analyzeImageData } = await import("./analyzer");
    return analyzeImageData(input, theme, layout, opts);
  };

  return singletonClient.send<AnalyzeWorkerSuccess, QualityReport>(
    (id) => {
      const rgbaBuffer = cloneRgbaBuffer(input.rgba);
      return {
        message: {
          id,
          type: "analyze",
          rgba: rgbaBuffer,
          width: input.width,
          height: input.height,
          fileSize: input.fileSize,
          mimeType: input.mimeType,
          theme,
          layout,
          allowSub4k: opts?.allowSub4k,
          computeGradedProjection: opts?.computeGradedProjection,
        },
        transfer: [rgbaBuffer],
      };
    },
    (res) => res.report,
    fallback
  );
}

/**
 * Recomputes widget quietness and chrome bar legibility for a new layout preset
 * off the main thread (with automatic main-thread fallback).
 */
export function recomputeLayoutInWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  layout: LayoutPreset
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
    fallback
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
  settings: HarmonizeSettings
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
      { oledBlack: settings.oledBlack }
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
    fallback
  );
}
