import type {
  MlDeviceKind,
  MlWorkerClassifySuccess,
  MlWorkerEmbedSuccess,
  MlWorkerLoadAiSuccess,
  MlWorkerLoadDinoSuccess,
  MlWorkerProgressEvent,
  MlWorkerRequest,
  MlWorkerResponse,
  MlWorkerUnloadSuccess,
} from "../../workers/ml.worker";
import type { MlClassificationResult } from "../types";
import { computeVisualSimilarityScore, type MlAiModelMode } from "./scoring";

export { computeVisualSimilarityScore };

const LS_ML_PREFS_KEY = "wallroom:ml_prefs_v1";

export interface MlPrefs {
  aiVisionEnabled: boolean;
  dinoEnabled: boolean;
  modelMode: MlAiModelMode;
}

export type MlStatus = "idle" | "loading" | "ready" | "error";

export interface MlRuntimeState {
  aiStatus: MlStatus;
  dinoStatus: MlStatus;
  device: MlDeviceKind | null;
  progressPct: number;
  progressFile?: string;
  error?: string;
}

export interface DinoEmbeddingResult {
  vector: number[];
  modelId: string;
  device: MlDeviceKind;
  inferenceMs: number;
}

const DEFAULT_ML_PREFS: Readonly<MlPrefs> = {
  aiVisionEnabled: false,
  dinoEnabled: false,
  modelMode: "fast",
};

// In-memory fallback for SSR / Node tests / private browsing without localStorage
let memoryMlPrefs: MlPrefs = { ...DEFAULT_ML_PREFS };

function getSafeLocalStorage(): Storage | null {
  try {
    const storage =
      typeof window !== "undefined" && window.localStorage
        ? window.localStorage
        : typeof globalThis !== "undefined" &&
            "localStorage" in globalThis &&
            globalThis.localStorage
          ? globalThis.localStorage
          : null;
    if (!storage) return null;
    const probeKey = "__wallroom_ml_ls_probe__";
    storage.setItem(probeKey, "1");
    storage.removeItem(probeKey);
    return storage;
  } catch {
    return null;
  }
}

function normalizeMlPrefs(raw: unknown): MlPrefs {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ML_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    aiVisionEnabled: typeof obj.aiVisionEnabled === "boolean" ? obj.aiVisionEnabled : false,
    dinoEnabled: typeof obj.dinoEnabled === "boolean" ? obj.dinoEnabled : false,
    modelMode: obj.modelMode === "accurate" ? "accurate" : "fast",
  };
}

/**
 * Loads opt-in ML preferences from localStorage (defaults strictly disabled / "fast").
 */
export function loadMlPrefs(): MlPrefs {
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const raw = ls.getItem(LS_ML_PREFS_KEY);
      if (!raw) {
        return { ...DEFAULT_ML_PREFS };
      }
      const normalized = normalizeMlPrefs(JSON.parse(raw));
      memoryMlPrefs = { ...normalized };
      return normalized;
    } catch {
      return { ...DEFAULT_ML_PREFS };
    }
  }
  return { ...memoryMlPrefs };
}

/**
 * Persists a partial update to opt-in ML preferences and returns the merged state.
 */
export function saveMlPrefs(patch: Partial<MlPrefs>): MlPrefs {
  const current = loadMlPrefs();
  const next = normalizeMlPrefs({
    ...current,
    ...patch,
  });
  memoryMlPrefs = { ...next };

  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(LS_ML_PREFS_KEY, JSON.stringify(next));
    } catch {
      // Quota or private-browsing restriction; keep in-memory copy updated
    }
  }
  return { ...next };
}

/**
 * Resets in-memory ML prefs fallback (primarily for clean test isolation in Node).
 */
export function resetMlPrefsMemory(): void {
  memoryMlPrefs = { ...DEFAULT_ML_PREFS };
}

// ---------------------------------------------------------------------------
// Reactive Runtime State Store (zero worker instantiation until explicitly invoked)
// ---------------------------------------------------------------------------

type MlStateListener = (state: MlRuntimeState) => void;

const listeners = new Set<MlStateListener>();

let runtimeState: MlRuntimeState = {
  aiStatus: "idle",
  dinoStatus: "idle",
  device: null,
  progressPct: 0,
};

let activeAiMode: MlAiModelMode | null = null;

function notifyState(): void {
  const snapshot = getMlRuntimeState();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Isolate subscriber errors
    }
  }
}

function updateRuntimeState(patch: Partial<MlRuntimeState>): void {
  runtimeState = {
    ...runtimeState,
    ...patch,
  };
  notifyState();
}

export function getMlRuntimeState(): MlRuntimeState {
  return { ...runtimeState };
}

export function subscribeMlState(listener: MlStateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Dedicated Lazy Web Worker Controller
// ---------------------------------------------------------------------------

interface PendingMlRequest {
  resolve: (response: Exclude<MlWorkerResponse, MlWorkerProgressEvent>) => void;
  reject: (err: Error) => void;
}

class MlWorkerController {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingMlRequest>();

  private handleProgress(ev: MlWorkerProgressEvent): void {
    let pct = runtimeState.progressPct;
    if (typeof ev.progress === "number" && Number.isFinite(ev.progress)) {
      pct = Math.max(0, Math.min(100, Math.round(ev.progress)));
    } else if (
      typeof ev.loaded === "number" &&
      typeof ev.total === "number" &&
      ev.total > 0
    ) {
      pct = Math.max(0, Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
    } else if (ev.status === "ready") {
      pct = 100;
    }

    const patch: Partial<MlRuntimeState> = {
      progressPct: pct,
      ...(ev.file ? { progressFile: ev.file } : {}),
    };
    if (ev.task === "ai" && runtimeState.aiStatus === "idle") {
      patch.aiStatus = "loading";
    } else if (ev.task === "dino" && runtimeState.dinoStatus === "idle") {
      patch.dinoStatus = "loading";
    }
    updateRuntimeState(patch);
  }

  private handleCrash(message: string): void {
    const dead = this.worker;
    this.worker = null;
    activeAiMode = null;
    if (dead) {
      try {
        dead.terminate();
      } catch {
        // ignore termination errors
      }
    }

    const err = new Error(message);
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();

    updateRuntimeState({
      aiStatus: runtimeState.aiStatus === "loading" ? "error" : "idle",
      dinoStatus: runtimeState.dinoStatus === "loading" ? "error" : "idle",
      error: message,
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    if (typeof window === "undefined" || typeof Worker === "undefined") {
      throw new Error("In-browser ML Web Worker is unavailable in this environment.");
    }

    const worker = new Worker(new URL("../../workers/ml.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<MlWorkerResponse>) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === "progress") {
        this.handleProgress(msg);
        return;
      }

      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);

      if (!msg.ok) {
        entry.reject(new Error(msg.error || "ML worker request failed."));
        return;
      }

      entry.resolve(msg);
    };

    worker.onerror = (event: ErrorEvent) => {
      this.handleCrash(event.message || "ML worker encountered an unexpected error.");
    };

    worker.onmessageerror = () => {
      this.handleCrash("ML worker failed to deserialize response.");
    };

    this.worker = worker;
    return worker;
  }

  send<TRes extends Exclude<MlWorkerResponse, MlWorkerProgressEvent>>(
    buildMessage: (id: number) => MlWorkerRequest,
  ): Promise<TRes> {
    const worker = this.ensureWorker();
    const id = this.nextId++;

    return new Promise<TRes>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (res) => resolve(res as TRes),
        reject,
      });

      try {
        worker.postMessage(buildMessage(id));
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async unload(): Promise<void> {
    const existing = this.worker;
    if (existing) {
      try {
        await Promise.race([
          this.send<MlWorkerUnloadSuccess>((id) => ({ id, type: "unload" })),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      } catch {
        // Proceed to terminate worker even if graceful unload timed out or errored
      }

      if (this.worker === existing) {
        this.worker = null;
      }
      try {
        existing.terminate();
      } catch {
        // ignore termination errors
      }
    }

    const cancelErr = new Error("ML worker was unloaded.");
    for (const entry of this.pending.values()) {
      entry.reject(cancelErr);
    }
    this.pending.clear();
    activeAiMode = null;

    updateRuntimeState({
      aiStatus: "idle",
      dinoStatus: "idle",
      device: null,
      progressPct: 0,
      progressFile: undefined,
      error: undefined,
    });
  }
}

const mlController = new MlWorkerController();

/**
 * Lazily boots the ML Web Worker and downloads/warms the AI Vision detector ONNX model.
 */
export async function preloadMlVision(
  mode?: MlAiModelMode,
): Promise<{ modelId: string; device: MlDeviceKind }> {
  const resolvedMode: MlAiModelMode = mode ?? loadMlPrefs().modelMode;

  updateRuntimeState({
    aiStatus: "loading",
    progressPct: 0,
    progressFile: undefined,
    error: undefined,
  });

  try {
    const res = await mlController.send<MlWorkerLoadAiSuccess>((id) => ({
      id,
      type: "load_ai",
      modelMode: resolvedMode,
    }));
    activeAiMode = resolvedMode;
    updateRuntimeState({
      aiStatus: "ready",
      device: res.device,
      progressPct: 100,
      progressFile: undefined,
      error: undefined,
    });
    return { modelId: res.modelId, device: res.device };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateRuntimeState({
      aiStatus: "error",
      error: message,
    });
    throw err;
  }
}

/**
 * Lazily boots the ML Web Worker and downloads/warms the DINOv2-small embedding model.
 */
export async function preloadDinoEmbeddings(): Promise<{
  modelId: string;
  device: MlDeviceKind;
}> {
  updateRuntimeState({
    dinoStatus: "loading",
    progressPct: 0,
    progressFile: undefined,
    error: undefined,
  });

  try {
    const res = await mlController.send<MlWorkerLoadDinoSuccess>((id) => ({
      id,
      type: "load_dino",
    }));
    updateRuntimeState({
      dinoStatus: "ready",
      device: res.device,
      progressPct: 100,
      progressFile: undefined,
      error: undefined,
    });
    return { modelId: res.modelId, device: res.device };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateRuntimeState({
      dinoStatus: "error",
      error: message,
    });
    throw err;
  }
}

/**
 * Classifies an image Blob for AI generation inside the dedicated ML Web Worker.
 */
export async function classifyBlobWithMl(
  blob: Blob,
  opts?: { modelMode?: MlAiModelMode },
): Promise<MlClassificationResult> {
  const resolvedMode: MlAiModelMode = opts?.modelMode ?? loadMlPrefs().modelMode;

  if (runtimeState.aiStatus !== "ready" || activeAiMode !== resolvedMode) {
    updateRuntimeState({
      aiStatus: "loading",
      progressPct: 0,
      progressFile: undefined,
      error: undefined,
    });
  }

  try {
    const res = await mlController.send<MlWorkerClassifySuccess>((id) => ({
      id,
      type: "classify_blob",
      blob,
      modelMode: resolvedMode,
    }));
    activeAiMode = resolvedMode;
    updateRuntimeState({
      aiStatus: "ready",
      device: res.result.device,
      progressPct: 100,
      progressFile: undefined,
      error: undefined,
    });
    return res.result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateRuntimeState({
      aiStatus: "error",
      error: message,
    });
    throw err;
  }
}

/**
 * Extracts a 384-dim L2-normalized DINOv2-small visual embedding from an image Blob.
 */
export async function extractDinoEmbeddingFromBlob(
  blob: Blob,
): Promise<DinoEmbeddingResult> {
  if (runtimeState.dinoStatus !== "ready") {
    updateRuntimeState({
      dinoStatus: "loading",
      progressPct: 0,
      progressFile: undefined,
      error: undefined,
    });
  }

  try {
    const res = await mlController.send<MlWorkerEmbedSuccess>((id) => ({
      id,
      type: "embed_blob",
      blob,
    }));
    updateRuntimeState({
      dinoStatus: "ready",
      device: res.device,
      progressPct: 100,
      progressFile: undefined,
      error: undefined,
    });
    return {
      vector: res.vector,
      modelId: res.modelId,
      device: res.device,
      inferenceMs: res.inferenceMs,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateRuntimeState({
      dinoStatus: "error",
      error: message,
    });
    throw err;
  }
}

/**
 * Disposes loaded ONNX pipelines, terminates the ML Web Worker, and frees GPU/WASM memory.
 */
export async function unloadMlWorker(): Promise<void> {
  await mlController.unload();
}
