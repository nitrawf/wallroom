import type { MlClassificationResult } from "../lib/types";
import {
  ML_AI_ACCURATE_MODEL_ID,
  ML_AI_FAST_MODEL_ID,
  ML_DINO_MODEL_ID,
  combineGlobalAndCropAiProbabilities,
  l2Normalize,
  parseAiClassifierOutputs,
  type MlAiModelMode,
} from "../lib/ml/scoring";

export type MlDeviceKind = "webgpu" | "wasm";
export type MlTaskKind = "ai" | "dino";

export type MlWorkerRequest =
  | { id: number; type: "load_ai"; modelMode?: MlAiModelMode }
  | { id: number; type: "classify_blob"; blob: Blob; modelMode?: MlAiModelMode }
  | { id: number; type: "load_dino" }
  | { id: number; type: "embed_blob"; blob: Blob }
  | { id: number; type: "unload" };

export interface MlWorkerProgressEvent {
  type: "progress";
  task: MlTaskKind;
  status: string;
  progress?: number;
  file?: string;
  loaded?: number;
  total?: number;
}

export interface MlWorkerLoadAiSuccess {
  id: number;
  type: "load_ai_result";
  ok: true;
  modelId: string;
  device: MlDeviceKind;
}

export interface MlWorkerClassifySuccess {
  id: number;
  type: "classify_blob_result";
  ok: true;
  result: MlClassificationResult;
}

export interface MlWorkerLoadDinoSuccess {
  id: number;
  type: "load_dino_result";
  ok: true;
  modelId: string;
  device: MlDeviceKind;
}

export interface MlWorkerEmbedSuccess {
  id: number;
  type: "embed_blob_result";
  ok: true;
  vector: number[];
  modelId: string;
  device: MlDeviceKind;
  inferenceMs: number;
}

export interface MlWorkerUnloadSuccess {
  id: number;
  type: "unload_result";
  ok: true;
}

export interface MlWorkerErrorResponse {
  id: number;
  type: "error";
  ok: false;
  error: string;
}

export type MlWorkerResponse =
  | MlWorkerProgressEvent
  | MlWorkerLoadAiSuccess
  | MlWorkerClassifySuccess
  | MlWorkerLoadDinoSuccess
  | MlWorkerEmbedSuccess
  | MlWorkerUnloadSuccess
  | MlWorkerErrorResponse;

interface GpuNavigatorLike {
  gpu?: {
    requestAdapter?: () => Promise<unknown | null>;
  };
}

interface RawClassifierOutput {
  label: string;
  score: number;
}

interface ClassifierPipelineLike {
  (
    input: unknown,
    options?: { top_k?: number | null },
  ): Promise<RawClassifierOutput[] | RawClassifierOutput[][]>;
  dispose?: () => Promise<void>;
}

interface TensorLike {
  dims?: number[];
  data: ArrayLike<number>;
}

interface FeatureExtractorPipelineLike {
  (input: unknown, options?: { pool?: boolean }): Promise<TensorLike>;
  dispose?: () => Promise<void>;
}

interface LoadedAiPipeline {
  mode: MlAiModelMode;
  modelId: string;
  device: MlDeviceKind;
  run: ClassifierPipelineLike;
}

interface LoadedDinoPipeline {
  modelId: string;
  device: MlDeviceKind;
  run: FeatureExtractorPipelineLike;
}

type TransformersModule = typeof import("@huggingface/transformers");

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let transformersPromise: Promise<TransformersModule> | null = null;
let loadedAi: LoadedAiPipeline | null = null;
let loadingAiPromise: Promise<LoadedAiPipeline> | null = null;
let loadingAiMode: MlAiModelMode | null = null;

let loadedDino: LoadedDinoPipeline | null = null;
let loadingDinoPromise: Promise<LoadedDinoPipeline> | null = null;

async function loadTransformers(): Promise<TransformersModule> {
  if (!transformersPromise) {
    transformersPromise = import("@huggingface/transformers").then((mod) => {
      mod.env.allowLocalModels = false;
      mod.env.useBrowserCache = true;
      return mod;
    });
  }
  return transformersPromise;
}

async function detectPreferredDevice(): Promise<MlDeviceKind> {
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return "wasm";
  }
  try {
    const gpu = (navigator as unknown as GpuNavigatorLike).gpu;
    if (!gpu || typeof gpu.requestAdapter !== "function") {
      return "wasm";
    }
    const adapter = await gpu.requestAdapter();
    return adapter ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

function createProgressForwarder(task: MlTaskKind) {
  return (info: Record<string, unknown>) => {
    const status = typeof info?.status === "string" ? info.status : "progress";
    const progress =
      typeof info?.progress === "number" && Number.isFinite(info.progress)
        ? info.progress
        : undefined;
    const file = typeof info?.file === "string" ? info.file : undefined;
    const loaded =
      typeof info?.loaded === "number" && Number.isFinite(info.loaded)
        ? info.loaded
        : undefined;
    const total =
      typeof info?.total === "number" && Number.isFinite(info.total)
        ? info.total
        : undefined;

    const event: MlWorkerProgressEvent = {
      type: "progress",
      task,
      status,
      ...(progress !== undefined ? { progress } : {}),
      ...(file !== undefined ? { file } : {}),
      ...(loaded !== undefined ? { loaded } : {}),
      ...(total !== undefined ? { total } : {}),
    };
    workerScope.postMessage(event);
  };
}

async function disposeSafe(target?: { dispose?: () => Promise<void> } | null): Promise<void> {
  if (!target || typeof target.dispose !== "function") return;
  try {
    await target.dispose();
  } catch {
    // Best-effort cleanup of GPU/WASM session buffers
  }
}

function getAiModelSpec(mode: MlAiModelMode): {
  modelId: string;
  dtype: "q8" | "q4f16";
} {
  if (mode === "accurate") {
    return {
      modelId: ML_AI_ACCURATE_MODEL_ID,
      dtype: "q4f16",
    };
  }
  return {
    modelId: ML_AI_FAST_MODEL_ID,
    dtype: "q8",
  };
}

async function createPipelineWithFallback<TPipeline>(
  task: "image-classification" | "image-feature-extraction",
  modelId: string,
  dtype: "q8" | "q4f16",
  progressTask: MlTaskKind,
): Promise<{ pipelineInstance: TPipeline; device: MlDeviceKind }> {
  const tf = await loadTransformers();
  const preferredDevice = await detectPreferredDevice();
  const progress_callback = createProgressForwarder(progressTask);

  // Use untyped pipeline factory reference to prevent TS union explosion across all HF tasks
  const createPipeline = tf.pipeline as unknown as (
    t: string,
    m: string,
    opts: Record<string, unknown>,
  ) => Promise<TPipeline>;

  if (preferredDevice === "webgpu") {
    try {
      const pipelineInstance = await createPipeline(task, modelId, {
        device: "webgpu",
        dtype,
        progress_callback,
      });
      return { pipelineInstance, device: "webgpu" };
    } catch {
      // Automatic fallback to WASM if WebGPU shader/adapter initialization fails
    }
  }

  try {
    const pipelineInstance = await createPipeline(task, modelId, {
      device: "wasm",
      dtype,
      progress_callback,
    });
    return { pipelineInstance, device: "wasm" };
  } catch (err) {
    // Graceful secondary fallback if a browser's WASM build rejects q4f16
    if (dtype === "q4f16") {
      const pipelineInstance = await createPipeline(task, modelId, {
        device: "wasm",
        dtype: "q8",
        progress_callback,
      });
      return { pipelineInstance, device: "wasm" };
    }
    throw err;
  }
}

async function ensureAiPipeline(mode: MlAiModelMode): Promise<LoadedAiPipeline> {
  if (loadedAi && loadedAi.mode === mode) {
    return loadedAi;
  }

  if (loadingAiPromise && loadingAiMode === mode) {
    return loadingAiPromise;
  }

  if (loadingAiPromise) {
    try {
      await loadingAiPromise;
    } catch {
      // Ignore prior failed load before starting requested mode
    }
  }

  if (loadedAi && loadedAi.mode !== mode) {
    const prev = loadedAi;
    loadedAi = null;
    await disposeSafe(prev.run);
  }

  const { modelId, dtype } = getAiModelSpec(mode);
  loadingAiMode = mode;

  const promise = createPipelineWithFallback<ClassifierPipelineLike>(
    "image-classification",
    modelId,
    dtype,
    "ai",
  )
    .then(({ pipelineInstance, device }) => {
      const entry: LoadedAiPipeline = {
        mode,
        modelId,
        device,
        run: pipelineInstance,
      };
      loadedAi = entry;
      return entry;
    })
    .finally(() => {
      if (loadingAiPromise === promise) {
        loadingAiPromise = null;
        loadingAiMode = null;
      }
    });

  loadingAiPromise = promise;
  return promise;
}

async function ensureDinoPipeline(): Promise<LoadedDinoPipeline> {
  if (loadedDino) {
    return loadedDino;
  }
  if (loadingDinoPromise) {
    return loadingDinoPromise;
  }

  const promise = createPipelineWithFallback<FeatureExtractorPipelineLike>(
    "image-feature-extraction",
    ML_DINO_MODEL_ID,
    "q8",
    "dino",
  )
    .then(({ pipelineInstance, device }) => {
      const entry: LoadedDinoPipeline = {
        modelId: ML_DINO_MODEL_ID,
        device,
        run: pipelineInstance,
      };
      loadedDino = entry;
      return entry;
    })
    .finally(() => {
      if (loadingDinoPromise === promise) {
        loadingDinoPromise = null;
      }
    });

  loadingDinoPromise = promise;
  return promise;
}

function normalizeClassifierArray(
  raw: RawClassifierOutput[] | RawClassifierOutput[][],
): RawClassifierOutput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const first = raw[0];
  if (Array.isArray(first)) {
    return first;
  }
  return raw as RawClassifierOutput[];
}

function drawOffscreenView(
  bitmap: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): OffscreenCanvas {
  const canvas = new OffscreenCanvas(dw, dh);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("OffscreenCanvas 2D context is unavailable in ML worker.");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
  return canvas;
}

async function classifyBlob(
  blob: Blob,
  modelMode: MlAiModelMode,
): Promise<MlClassificationResult> {
  if (typeof createImageBitmap === "undefined" || typeof OffscreenCanvas === "undefined") {
    throw new Error("OffscreenCanvas/createImageBitmap unavailable for ML inference.");
  }

  const [tf, aiPipeline] = await Promise.all([
    loadTransformers(),
    ensureAiPipeline(modelMode),
  ]);

  const t0 = performance.now();
  const bitmap = await createImageBitmap(blob);
  try {
    const w = bitmap.width;
    const h = bitmap.height;

    // 1. Global 384px aspect-preserved view
    const scale = Math.min(1, 384 / Math.max(1, Math.max(w, h)));
    const gw = Math.max(16, Math.round(w * scale));
    const gh = Math.max(16, Math.round(h * scale));
    const globalCanvas = drawOffscreenView(bitmap, 0, 0, w, h, gw, gh);
    const globalImage = tf.RawImage.fromCanvas(globalCanvas);

    const globalRaw = await aiPipeline.run(globalImage, { top_k: null });
    const globalParsed = parseAiClassifierOutputs(normalizeClassifierArray(globalRaw));

    // 2. Native 1:1 384x384 center crop for >=1024px images to catch fine synthetic texture artifacts
    let cropAiProb: number | undefined;
    if (w >= 1024 && h >= 1024) {
      const cropSize = 384;
      const sx = Math.floor((w - cropSize) / 2);
      const sy = Math.floor((h - cropSize) / 2);
      const cropCanvas = drawOffscreenView(bitmap, sx, sy, cropSize, cropSize, cropSize, cropSize);
      const cropImage = tf.RawImage.fromCanvas(cropCanvas);

      const cropRaw = await aiPipeline.run(cropImage, { top_k: null });
      const cropParsed = parseAiClassifierOutputs(normalizeClassifierArray(cropRaw));
      cropAiProb = cropParsed.aiProbability;
    }

    const { aiProbability, realProbability } = combineGlobalAndCropAiProbabilities(
      globalParsed.aiProbability,
      cropAiProb,
    );

    return {
      aiProbability,
      realProbability,
      modelId: aiPipeline.modelId,
      device: aiPipeline.device,
      inferenceMs: Math.max(1, Math.round(performance.now() - t0)),
      analyzedAt: Date.now(),
    };
  } finally {
    try {
      bitmap.close();
    } catch {
      // ignore bitmap close errors
    }
  }
}

function extractClsVectorFromTensor(tensor: TensorLike): number[] {
  const data = tensor?.data;
  if (!data || data.length === 0) {
    return [];
  }

  const dims = Array.isArray(tensor.dims) ? tensor.dims : [];
  // DINOv2-small last_hidden_state has dims [1, 257, 384]; token 0 [0..383] is the [CLS] embedding.
  // Also supports 2D [1, 384] or 1D [384] tensors seamlessly.
  const hiddenDim =
    dims.length >= 2 && typeof dims[dims.length - 1] === "number" && dims[dims.length - 1] > 0
      ? dims[dims.length - 1]
      : Math.min(384, data.length);

  const count = Math.min(hiddenDim, data.length);
  const raw = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    raw[i] = Number(data[i]);
  }
  return l2Normalize(raw);
}

async function embedBlob(blob: Blob): Promise<{
  vector: number[];
  modelId: string;
  device: MlDeviceKind;
  inferenceMs: number;
}> {
  if (typeof createImageBitmap === "undefined" || typeof OffscreenCanvas === "undefined") {
    throw new Error("OffscreenCanvas/createImageBitmap unavailable for DINOv2 inference.");
  }

  const [tf, dinoPipeline] = await Promise.all([
    loadTransformers(),
    ensureDinoPipeline(),
  ]);

  const t0 = performance.now();
  const bitmap = await createImageBitmap(blob);
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    const side = Math.max(1, Math.min(w, h));
    const sx = Math.floor((w - side) / 2);
    const sy = Math.floor((h - side) / 2);

    const canvas = drawOffscreenView(bitmap, sx, sy, side, side, 224, 224);
    const rawImage = tf.RawImage.fromCanvas(canvas);
    const tensor = await dinoPipeline.run(rawImage);
    const vector = extractClsVectorFromTensor(tensor);

    if (vector.length === 0) {
      throw new Error("DINOv2 feature extraction returned an empty embedding vector.");
    }

    return {
      vector,
      modelId: dinoPipeline.modelId,
      device: dinoPipeline.device,
      inferenceMs: Math.max(1, Math.round(performance.now() - t0)),
    };
  } finally {
    try {
      bitmap.close();
    } catch {
      // ignore bitmap close errors
    }
  }
}

async function unloadAllPipelines(): Promise<void> {
  const aiToDispose = loadedAi;
  const dinoToDispose = loadedDino;
  loadedAi = null;
  loadedDino = null;
  loadingAiPromise = null;
  loadingAiMode = null;
  loadingDinoPromise = null;

  await Promise.all([
    disposeSafe(aiToDispose?.run),
    disposeSafe(dinoToDispose?.run),
  ]);
}

workerScope.onmessage = async (event: MessageEvent<MlWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "number") {
    return;
  }

  try {
    switch (msg.type) {
      case "load_ai": {
        const mode: MlAiModelMode = msg.modelMode === "accurate" ? "accurate" : "fast";
        const loaded = await ensureAiPipeline(mode);
        const res: MlWorkerLoadAiSuccess = {
          id: msg.id,
          type: "load_ai_result",
          ok: true,
          modelId: loaded.modelId,
          device: loaded.device,
        };
        workerScope.postMessage(res);
        break;
      }

      case "classify_blob": {
        const mode: MlAiModelMode = msg.modelMode === "accurate" ? "accurate" : "fast";
        const result = await classifyBlob(msg.blob, mode);
        const res: MlWorkerClassifySuccess = {
          id: msg.id,
          type: "classify_blob_result",
          ok: true,
          result,
        };
        workerScope.postMessage(res);
        break;
      }

      case "load_dino": {
        const loaded = await ensureDinoPipeline();
        const res: MlWorkerLoadDinoSuccess = {
          id: msg.id,
          type: "load_dino_result",
          ok: true,
          modelId: loaded.modelId,
          device: loaded.device,
        };
        workerScope.postMessage(res);
        break;
      }

      case "embed_blob": {
        const embedded = await embedBlob(msg.blob);
        const res: MlWorkerEmbedSuccess = {
          id: msg.id,
          type: "embed_blob_result",
          ok: true,
          vector: embedded.vector,
          modelId: embedded.modelId,
          device: embedded.device,
          inferenceMs: embedded.inferenceMs,
        };
        workerScope.postMessage(res);
        break;
      }

      case "unload": {
        await unloadAllPipelines();
        const res: MlWorkerUnloadSuccess = {
          id: msg.id,
          type: "unload_result",
          ok: true,
        };
        workerScope.postMessage(res);
        break;
      }

      default: {
        const unknownType = (msg as { type?: string }).type ?? "unknown";
        const errRes: MlWorkerErrorResponse = {
          id: (msg as { id: number }).id,
          type: "error",
          ok: false,
          error: `Unsupported ML worker message type: ${unknownType}`,
        };
        workerScope.postMessage(errRes);
      }
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown ML worker error";
    const errRes: MlWorkerErrorResponse = {
      id: msg.id,
      type: "error",
      ok: false,
      error: message,
    };
    workerScope.postMessage(errRes);
  }
};
