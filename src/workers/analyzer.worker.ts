import { analyzeImageData, recomputeWidgetQuietScore } from "../lib/analyzer";
import { applyLutTrilinearRgb, buildOklabLut, encodePng16Bit } from "../lib/oklab";
import type {
  HarmonizeSettings,
  LayoutPreset,
  QualityReport,
  ThemePaletteSpec,
} from "../lib/types";

export interface AnalyzeWorkerRequest {
  id: number;
  type: "analyze";
  rgba: ArrayBuffer;
  width: number;
  height: number;
  fileSize: number;
  mimeType?: string;
  theme: ThemePaletteSpec;
  layout: LayoutPreset;
  allowSub4k?: boolean;
  computeGradedProjection?: boolean;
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
  | RecomputeLayoutWorkerRequest
  | Export16BitWorkerRequest;

export interface AnalyzeWorkerSuccess {
  id: number;
  ok: true;
  report: QualityReport;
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
          }
        );
        const response: AnalyzeWorkerSuccess = {
          id: msg.id,
          ok: true,
          report,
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
          msg.layout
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
          { oledBlack: msg.settings.oledBlack }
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
