import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MlClassificationResult, MlEmbeddingRecord } from "@/lib/types";
import {
  ML_AI_ACCURATE_MODEL_ID,
  ML_AI_FAST_MODEL_ID,
  ML_DINO_MODEL_ID,
  combineGlobalAndCropAiProbabilities,
  computeDinoTasteDelta,
  cosineSimilarity,
  evaluateMlAiVerdict,
  l2Normalize,
  parseAiClassifierOutputs,
} from "@/lib/ml/scoring";
import {
  computeVisualSimilarityScore,
  getMlRuntimeState,
  loadMlPrefs,
  resetMlPrefsMemory,
  saveMlPrefs,
  subscribeMlState,
  unloadMlWorker,
} from "@/lib/ml/mlClient";
import {
  MAX_ML_EMBEDDINGS,
  clearMlEmbeddings,
  loadAllMlEmbeddings,
  loadMlEmbedding,
  resetMemoryStorage,
  saveMlEmbedding,
} from "@/lib/storage";

function makeMlResult(aiProbability: number): MlClassificationResult {
  return {
    aiProbability,
    realProbability: Math.max(0, Math.min(1, 1 - aiProbability)),
    modelId: ML_AI_FAST_MODEL_ID,
    device: "webgpu",
    inferenceMs: 42,
    analyzedAt: 1_700_000_000_000,
  };
}

function makeMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("Phase 5A ML Engine — scoring, prefs, and storage", () => {
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

  beforeEach(() => {
    resetMemoryStorage();
    resetMlPrefsMemory();
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  afterEach(async () => {
    await unloadMlWorker();
    if (originalLocalStorage !== undefined) {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  // -------------------------------------------------------------------------
  // 1. Model constants & parseAiClassifierOutputs
  // -------------------------------------------------------------------------
  it("exports the verified ONNX model IDs and parses all AI/Real label schemes cleanly", () => {
    expect(ML_AI_FAST_MODEL_ID).toBe("onnx-community/ai-image-detect-distilled-ONNX");
    expect(ML_AI_ACCURATE_MODEL_ID).toBe("onnx-community/SMOGY-Ai-images-detector-ONNX");
    expect(ML_DINO_MODEL_ID).toBe("Xenova/dinov2-small");

    // fake / real (ai-image-detect-distilled-ONNX)
    const fakeReal = parseAiClassifierOutputs([
      { label: "fake", score: 0.91 },
      { label: "real", score: 0.09 },
    ]);
    expect(fakeReal.aiProbability).toBeCloseTo(0.91, 6);
    expect(fakeReal.realProbability).toBeCloseTo(0.09, 6);
    expect(fakeReal.aiProbability + fakeReal.realProbability).toBeCloseTo(1, 9);

    // artificial / human (SMOGY-Ai-images-detector-ONNX)
    const artHuman = parseAiClassifierOutputs([
      { label: "Human", score: 0.72 },
      { label: "Artificial", score: 0.28 },
    ]);
    expect(artHuman.aiProbability).toBeCloseTo(0.28, 6);
    expect(artHuman.realProbability).toBeCloseTo(0.72, 6);
    expect(artHuman.aiProbability + artHuman.realProbability).toBeCloseTo(1, 9);

    // ai / real & ai_generated / human & hyphenated variants
    const aiReal = parseAiClassifierOutputs([
      { label: "AI", score: 3 },
      { label: "Real", score: 1 },
    ]);
    expect(aiReal.aiProbability).toBeCloseTo(0.75, 6);
    expect(aiReal.realProbability).toBeCloseTo(0.25, 6);

    const aiGen = parseAiClassifierOutputs([
      { label: "ai-generated", score: 0.8 },
      { label: "human", score: 0.2 },
    ]);
    expect(aiGen.aiProbability).toBeCloseTo(0.8, 6);
    expect(aiGen.realProbability).toBeCloseTo(0.2, 6);

    // non-ai must NOT be misclassified as AI
    const nonAi = parseAiClassifierOutputs([
      { label: "non-ai", score: 0.95 },
      { label: "ai_generated", score: 0.05 },
    ]);
    expect(nonAi.aiProbability).toBeCloseTo(0.05, 6);
    expect(nonAi.realProbability).toBeCloseTo(0.95, 6);

    // Single-class output (top_k = 1)
    expect(parseAiClassifierOutputs([{ label: "fake", score: 0.88 }]).aiProbability).toBeCloseTo(
      0.88,
      6,
    );
    expect(parseAiClassifierOutputs([{ label: "human", score: 0.94 }]).aiProbability).toBeCloseTo(
      0.06,
      6,
    );

    // Edge cases: empty, unknown labels, negative / NaN scores
    expect(parseAiClassifierOutputs([])).toEqual({ aiProbability: 0, realProbability: 1 });
    expect(parseAiClassifierOutputs([{ label: "cat", score: 0.99 }])).toEqual({
      aiProbability: 0,
      realProbability: 1,
    });
    expect(
      parseAiClassifierOutputs([
        { label: "fake", score: Number.NaN },
        { label: "real", score: -2 },
      ]),
    ).toEqual({ aiProbability: 0, realProbability: 1 });

    // Global + native crop combination: 0.6/0.4 blend vs strong crop override (>= 0.85)
    expect(combineGlobalAndCropAiProbabilities(0.5, 0.7).aiProbability).toBeCloseTo(0.58, 6);
    expect(combineGlobalAndCropAiProbabilities(0.4, 0.91).aiProbability).toBeCloseTo(0.91, 6);
    expect(combineGlobalAndCropAiProbabilities(0.95, 0.88).aiProbability).toBeCloseTo(0.95, 6);
    expect(combineGlobalAndCropAiProbabilities(0.62).aiProbability).toBeCloseTo(0.62, 6);
  });

  // -------------------------------------------------------------------------
  // 2. l2Normalize, cosineSimilarity, computeVisualSimilarityScore
  // -------------------------------------------------------------------------
  it("computes exact L2 normalization, cosine similarity, and 0..100 visual similarity scores", () => {
    const unit = l2Normalize([3, 4]);
    expect(unit).toHaveLength(2);
    expect(unit[0]).toBeCloseTo(0.6, 6);
    expect(unit[1]).toBeCloseTo(0.8, 6);
    expect(Math.hypot(unit[0], unit[1])).toBeCloseTo(1, 9);

    // Zero & empty vectors
    expect(l2Normalize([0, 0, 0])).toEqual([]);
    expect(l2Normalize([])).toEqual([]);

    // 384-dim embedding normalization
    const vec384 = Array.from({ length: 384 }, (_, i) => Math.sin(i + 1));
    const norm384 = l2Normalize(vec384);
    expect(norm384).toHaveLength(384);
    const normSq = norm384.reduce((acc, v) => acc + v * v, 0);
    expect(normSq).toBeCloseTo(1, 9);

    // Cosine similarity invariants
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 9);
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 9);
    expect(cosineSimilarity([1, 0, 0], [-1, 0, 0])).toBeCloseTo(-1, 9);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);

    // 0..100 visual similarity score
    expect(computeVisualSimilarityScore([1, 0], [1, 0])).toBe(100);
    expect(computeVisualSimilarityScore([1, 0], [0, 1])).toBe(0);
    expect(computeVisualSimilarityScore([1, 0], [-1, 0])).toBe(0);
    expect(computeVisualSimilarityScore([1, 0], [Math.SQRT1_2, Math.SQRT1_2])).toBeCloseTo(
      70.7,
      1,
    );
  });

  // -------------------------------------------------------------------------
  // 3. computeDinoTasteDelta (boost, penalty, clamping, small-sample shrinkage)
  // -------------------------------------------------------------------------
  it("computes DINOv2 taste deltas with positive boost, negative penalty, shrinkage, and strict [-6, +6] clamping", () => {
    const posA = [1, 0, 0, 0];
    const negA = [0, 1, 0, 0];
    const oppPos = [-1, 0, 0, 0];

    // Cold-start -> 0
    expect(computeDinoTasteDelta(posA, [], [])).toBe(0);
    expect(computeDinoTasteDelta([], [posA], [negA])).toBe(0);

    // Small-sample shrinkage: 1 sample < 3 samples < 6 samples
    const d1 = computeDinoTasteDelta(posA, [posA], []);
    const d3 = computeDinoTasteDelta(posA, [posA, posA, posA], []);
    const d6 = computeDinoTasteDelta(posA, [posA, posA, posA, posA, posA, posA], []);
    expect(d1).toBeCloseTo(1, 6);
    expect(d3).toBeCloseTo(3, 6);
    expect(d6).toBeCloseTo(6, 6);
    expect(d1).toBeLessThan(d3);
    expect(d3).toBeLessThan(d6);

    // Negative prototype penalty
    const negPenalty = computeDinoTasteDelta(
      negA,
      [posA, posA, posA],
      [negA, negA, negA],
    );
    expect(negPenalty).toBeCloseTo(-6, 6);

    // Positive match vs negative prototype
    const posBoost = computeDinoTasteDelta(
      posA,
      [posA, posA, posA],
      [negA, negA, negA],
    );
    expect(posBoost).toBeCloseTo(6, 6);

    // Strict [-6, +6] clamping even when posSim = +1 and negSim = -1 (raw diff = 2.0)
    const extremePos = computeDinoTasteDelta(
      posA,
      Array.from({ length: 12 }, () => posA),
      Array.from({ length: 12 }, () => oppPos),
    );
    const extremeNeg = computeDinoTasteDelta(
      oppPos,
      Array.from({ length: 12 }, () => posA),
      Array.from({ length: 12 }, () => oppPos),
    );
    expect(extremePos).toBe(6);
    expect(extremeNeg).toBe(-6);
  });

  // -------------------------------------------------------------------------
  // 4. evaluateMlAiVerdict (stripped-JPEG vs EXIF & Pre-AI false-positive guards)
  // -------------------------------------------------------------------------
  it("enforces stripped-JPEG AI thresholds while protecting verified EXIF and pre-AI scans", () => {
    // Stripped-metadata: >= 0.86 auto-reject
    expect(evaluateMlAiVerdict(makeMlResult(0.86))).toEqual({
      autoReject: true,
      caution: false,
      note: "ML Vision detected likely AI generation (86%+)",
    });
    expect(evaluateMlAiVerdict(makeMlResult(0.97))).toEqual({
      autoReject: true,
      caution: false,
      note: "ML Vision detected likely AI generation (86%+)",
    });

    // Stripped-metadata: 0.65..0.859 caution
    expect(evaluateMlAiVerdict(makeMlResult(0.65))).toEqual({
      autoReject: false,
      caution: true,
      note: "ML Vision caution: possible synthetic texture",
    });
    expect(evaluateMlAiVerdict(makeMlResult(0.859))).toEqual({
      autoReject: false,
      caution: true,
      note: "ML Vision caution: possible synthetic texture",
    });

    // Stripped-metadata: < 0.65 clean
    expect(evaluateMlAiVerdict(makeMlResult(0.649))).toEqual({
      autoReject: false,
      caution: false,
    });
    expect(evaluateMlAiVerdict(makeMlResult(0.05))).toEqual({
      autoReject: false,
      caution: false,
    });

    // Verified pre-AI era scan: NEVER auto-rejected or cautioned even at 99%
    expect(evaluateMlAiVerdict(makeMlResult(0.99), { isPreAiEra: true })).toEqual({
      autoReject: false,
      caution: false,
    });

    // Verified camera EXIF: NEVER auto-rejected; caution ONLY at >= 0.90
    expect(evaluateMlAiVerdict(makeMlResult(0.89), { hasVerifiedCameraExif: true })).toEqual({
      autoReject: false,
      caution: false,
    });
    const exifCaution = evaluateMlAiVerdict(makeMlResult(0.92), {
      hasVerifiedCameraExif: true,
    });
    expect(exifCaution.autoReject).toBe(false);
    expect(exifCaution.caution).toBe(true);
    expect(exifCaution.note).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // 5. Opt-in ML Preferences & Idle Runtime State
  // -------------------------------------------------------------------------
  it("persists strictly opt-in ML prefs via localStorage/memory and stays idle until invoked", () => {
    // Strictly opt-in defaults
    expect(loadMlPrefs()).toEqual({
      aiVisionEnabled: false,
      dinoEnabled: false,
      modelMode: "fast",
    });

    // Idle runtime state before any ML invocation
    expect(getMlRuntimeState()).toEqual({
      aiStatus: "idle",
      dinoStatus: "idle",
      device: null,
      progressPct: 0,
    });

    // Subscribe & unsubscribe works cleanly
    const updates: number[] = [];
    const unsub = subscribeMlState((s) => updates.push(s.progressPct));
    unsub();
    expect(updates).toHaveLength(0);

    // Memory fallback persistence
    const savedMem = saveMlPrefs({ aiVisionEnabled: true, modelMode: "accurate" });
    expect(savedMem).toEqual({
      aiVisionEnabled: true,
      dinoEnabled: false,
      modelMode: "accurate",
    });
    expect(loadMlPrefs()).toEqual(savedMem);

    // localStorage persistence & corrupted JSON resilience
    const mockLs = makeMockStorage();
    (globalThis as { localStorage?: Storage }).localStorage = mockLs;
    expect(loadMlPrefs()).toEqual({
      aiVisionEnabled: false,
      dinoEnabled: false,
      modelMode: "fast",
    });

    saveMlPrefs({ dinoEnabled: true });
    expect(loadMlPrefs()).toEqual({
      aiVisionEnabled: false,
      dinoEnabled: true,
      modelMode: "fast",
    });
    expect(mockLs.getItem("wallroom:ml_prefs_v1")).toBeTruthy();

    saveMlPrefs({ aiVisionEnabled: true, modelMode: "accurate" });
    expect(loadMlPrefs()).toEqual({
      aiVisionEnabled: true,
      dinoEnabled: true,
      modelMode: "accurate",
    });

    // Corrupted JSON falls back cleanly to safe opt-in defaults
    mockLs.setItem("wallroom:ml_prefs_v1", "{bad-json");
    expect(loadMlPrefs()).toEqual({
      aiVisionEnabled: false,
      dinoEnabled: false,
      modelMode: "fast",
    });
  });

  // -------------------------------------------------------------------------
  // 6. storage.ts DB v4 ml_embeddings Store & 600-entry LRU Pruning
  // -------------------------------------------------------------------------
  it("saves, loads, clears, and LRU-prunes ml_embeddings at MAX_ML_EMBEDDINGS (600)", async () => {
    expect(MAX_ML_EMBEDDINGS).toBe(600);
    expect(await loadMlEmbedding("missing-uid")).toBeNull();
    expect(await loadAllMlEmbeddings()).toEqual([]);

    const vecA = l2Normalize(Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0.01)));
    const recA: MlEmbeddingRecord = {
      uid: "wh-ml-1",
      modelId: ML_DINO_MODEL_ID,
      vector: vecA,
      mlAi: makeMlResult(0.14),
      updatedAt: 1_700_000_001_000,
    };
    const recB: MlEmbeddingRecord = {
      uid: "wh-ml-2",
      modelId: ML_DINO_MODEL_ID,
      vector: [],
      mlAi: makeMlResult(0.89),
      updatedAt: 1_700_000_002_000,
    };

    await saveMlEmbedding(recA);
    await saveMlEmbedding(recB);

    const loadedA = await loadMlEmbedding("wh-ml-1");
    expect(loadedA).not.toBeNull();
    expect(loadedA!.vector).toHaveLength(384);
    expect(loadedA!.vector[0]).toBeCloseTo(vecA[0], 6);
    expect(loadedA!.mlAi?.aiProbability).toBeCloseTo(0.14, 6);

    // loadAllMlEmbeddings returns newest-first
    const all = await loadAllMlEmbeddings();
    expect(all.map((r) => r.uid)).toEqual(["wh-ml-2", "wh-ml-1"]);

    // clearMlEmbeddings empties the store
    await clearMlEmbeddings();
    expect(await loadAllMlEmbeddings()).toEqual([]);
    expect(await loadMlEmbedding("wh-ml-1")).toBeNull();

    // LRU pruning above MAX_ML_EMBEDDINGS (600) evicts oldest updatedAt entries
    const totalToInsert = MAX_ML_EMBEDDINGS + 15;
    await Promise.all(
      Array.from({ length: totalToInsert }, (_, idx) =>
        saveMlEmbedding({
          uid: `wh-lru-${idx}`,
          modelId: ML_DINO_MODEL_ID,
          vector: [1, 0, 0, 0],
          updatedAt: 1_700_000_000_000 + idx,
        }),
      ),
    );

    const afterPrune = await loadAllMlEmbeddings();
    expect(afterPrune).toHaveLength(MAX_ML_EMBEDDINGS);
    // Oldest 15 (0..14) evicted; newest (15..614) retained
    expect(await loadMlEmbedding("wh-lru-0")).toBeNull();
    expect(await loadMlEmbedding("wh-lru-14")).toBeNull();
    expect(await loadMlEmbedding("wh-lru-15")).not.toBeNull();
    expect(await loadMlEmbedding(`wh-lru-${totalToInsert - 1}`)).not.toBeNull();

    // resetMemoryStorage also clears ml_embeddings
    resetMemoryStorage();
    expect(await loadAllMlEmbeddings()).toEqual([]);
  });
});
