import type { MlClassificationResult } from "../types";

export const ML_AI_FAST_MODEL_ID = "onnx-community/ai-image-detect-distilled-ONNX";
export const ML_AI_ACCURATE_MODEL_ID = "onnx-community/SMOGY-Ai-images-detector-ONNX";
export const ML_DINO_MODEL_ID = "Xenova/dinov2-small";

export type MlAiModelMode = "fast" | "accurate";

export const ML_AI_AUTO_REJECT_THRESHOLD = 0.86;
export const ML_AI_CAUTION_THRESHOLD = 0.65;
export const ML_AI_EXIF_CAUTION_THRESHOLD = 0.90;
export const ML_DINO_TASTE_MAX_DELTA = 6;
export const ML_DINO_TASTE_FULL_CONFIDENCE_SAMPLES = 6;

const REAL_EXACT_LABELS = new Set([
  "real",
  "human",
  "human_made",
  "human_created",
  "human_art",
  "authentic",
  "original",
  "natural",
  "non_ai",
  "not_ai",
  "real_image",
  "real_photo",
  "photograph",
  "photo",
]);

const AI_EXACT_LABELS = new Set([
  "fake",
  "artificial",
  "ai",
  "ai_generated",
  "ai_image",
  "ai_art",
  "generated",
  "synthetic",
  "deepfake",
  "aigc",
  "computer_generated",
  "cgi",
]);

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function classifyLabelPolarity(rawLabel: string): "ai" | "real" | null {
  const norm = (rawLabel ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");

  if (!norm) return null;
  if (REAL_EXACT_LABELS.has(norm)) return "real";
  if (AI_EXACT_LABELS.has(norm)) return "ai";

  // Check explicit negative-AI / human markers before generic AI tokens
  if (
    norm.includes("non_ai") ||
    norm.includes("not_ai") ||
    norm.includes("human") ||
    norm.includes("real") ||
    norm.includes("authentic")
  ) {
    return "real";
  }

  if (
    norm.includes("fake") ||
    norm.includes("artificial") ||
    norm.includes("synthetic") ||
    norm.includes("generated") ||
    norm.includes("deepfake") ||
    norm.includes("aigc") ||
    /(^|_)ai($|_)/.test(norm)
  ) {
    return "ai";
  }

  return null;
}

/**
 * Parses image-classification pipeline outputs from heterogeneous AI-image detector
 * label schemes (`fake`/`real`, `artificial`/`human`, `ai`/`real`, `ai_generated`/`human`)
 * into normalized probabilities in [0, 1] summing to 1.
 */
export function parseAiClassifierOutputs(
  outputs: Array<{ label: string; score: number }>,
): { aiProbability: number; realProbability: number } {
  if (!Array.isArray(outputs) || outputs.length === 0) {
    return { aiProbability: 0, realProbability: 1 };
  }

  let aiSum = 0;
  let realSum = 0;
  let aiMatched = false;
  let realMatched = false;

  for (const item of outputs) {
    if (!item || typeof item.label !== "string") continue;
    const score = typeof item.score === "number" && Number.isFinite(item.score)
      ? Math.max(0, item.score)
      : 0;
    const polarity = classifyLabelPolarity(item.label);
    if (polarity === "ai") {
      aiSum += score;
      aiMatched = true;
    } else if (polarity === "real") {
      realSum += score;
      realMatched = true;
    }
  }

  if (!aiMatched && !realMatched) {
    return { aiProbability: 0, realProbability: 1 };
  }

  if (aiMatched && !realMatched) {
    const aiProbability = clamp01(aiSum);
    return { aiProbability, realProbability: clamp01(1 - aiProbability) };
  }

  if (realMatched && !aiMatched) {
    const realProbability = clamp01(realSum);
    return { aiProbability: clamp01(1 - realProbability), realProbability };
  }

  const total = aiSum + realSum;
  if (total <= 0) {
    return { aiProbability: 0, realProbability: 1 };
  }

  const aiProbability = clamp01(aiSum / total);
  const realProbability = clamp01(1 - aiProbability);
  return { aiProbability, realProbability };
}

/**
 * Combines the global 384px view probability (0.6) with a native 1:1 384x384
 * center crop probability (0.4), preserving strong crop-level synthetic texture
 * detections (>= 0.85) via max().
 */
export function combineGlobalAndCropAiProbabilities(
  globalAiProb: number,
  cropAiProb?: number,
): { aiProbability: number; realProbability: number } {
  const g = clamp01(globalAiProb);
  if (typeof cropAiProb !== "number" || !Number.isFinite(cropAiProb)) {
    return { aiProbability: g, realProbability: clamp01(1 - g) };
  }
  const c = clamp01(cropAiProb);
  const combined = c >= 0.85 ? Math.max(g, c) : 0.6 * g + 0.4 * c;
  const aiProbability = clamp01(combined);
  return { aiProbability, realProbability: clamp01(1 - aiProbability) };
}

/**
 * L2-normalizes a numeric vector to unit length.
 * Returns an empty array if the vector is empty or has zero norm.
 */
export function l2Normalize(vec: ArrayLike<number>): number[] {
  const len = vec?.length ?? 0;
  if (len === 0) return [];

  const clean = new Array<number>(len);
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const raw = vec[i];
    const v = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    clean[i] = v;
    sumSq += v * v;
  }

  if (sumSq <= 0 || !Number.isFinite(sumSq)) {
    return [];
  }

  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < len; i++) {
    clean[i] *= invNorm;
  }
  return clean;
}

/**
 * Computes cosine similarity between two equal-length vectors, clamped to [-1, 1].
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = a?.length ?? 0;
  if (len === 0 || !b || b.length !== len) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = typeof a[i] === "number" && Number.isFinite(a[i]) ? a[i] : 0;
    const vb = typeof b[i] === "number" && Number.isFinite(b[i]) ? b[i] : 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  const denom = Math.sqrt(normA * normB);
  if (denom <= 0 || !Number.isFinite(denom)) {
    return 0;
  }

  const raw = dot / denom;
  if (!Number.isFinite(raw)) return 0;
  if (raw > 1) return 1;
  if (raw < -1) return -1;
  return raw;
}

/**
 * Converts DINOv2 cosine similarity into an intuitive 0..100 visual match score.
 */
export function computeVisualSimilarityScore(
  seedVec: ArrayLike<number>,
  candidateVec: ArrayLike<number>,
): number {
  const sim = cosineSimilarity(seedVec, candidateVec);
  const clamped = Math.max(0, Math.min(1, sim));
  return Math.round(clamped * 1000) / 10;
}

function buildNormalizedMeanPrototype(vectors: number[][], expectedDim: number): {
  prototype: number[];
  count: number;
} {
  const sum = new Array<number>(expectedDim).fill(0);
  let count = 0;

  for (const rawVec of vectors) {
    if (!Array.isArray(rawVec) || rawVec.length !== expectedDim) continue;
    const unit = l2Normalize(rawVec);
    if (unit.length !== expectedDim) continue;
    for (let i = 0; i < expectedDim; i++) {
      sum[i] += unit[i];
    }
    count++;
  }

  if (count === 0) {
    return { prototype: [], count: 0 };
  }

  return { prototype: l2Normalize(sum), count };
}

/**
 * Computes a bounded visual-semantic taste delta in [-6, +6] points from DINOv2 embeddings.
 * Uses similarity to the mean positive prototype minus similarity to the mean negative
 * prototype, smoothly shrunk at low sample counts via min(1, (pos + neg) / 6).
 */
export function computeDinoTasteDelta(
  vec: number[],
  positives: number[][],
  negatives: number[][],
): number {
  const query = l2Normalize(vec);
  if (query.length === 0) return 0;

  const dim = query.length;
  const posList = Array.isArray(positives) ? positives : [];
  const negList = Array.isArray(negatives) ? negatives : [];

  const { prototype: posProto, count: posCount } = buildNormalizedMeanPrototype(posList, dim);
  const { prototype: negProto, count: negCount } = buildNormalizedMeanPrototype(negList, dim);

  const totalSamples = posCount + negCount;
  if (totalSamples === 0) return 0;

  const posSim = posProto.length === dim ? cosineSimilarity(query, posProto) : 0;
  const negSim = negProto.length === dim ? cosineSimilarity(query, negProto) : 0;

  const confidence = Math.min(1, totalSamples / ML_DINO_TASTE_FULL_CONFIDENCE_SAMPLES);
  const rawDelta = (posSim - negSim) * ML_DINO_TASTE_MAX_DELTA * confidence;

  if (!Number.isFinite(rawDelta) || rawDelta === 0) return 0;
  return Math.max(-ML_DINO_TASTE_MAX_DELTA, Math.min(ML_DINO_TASTE_MAX_DELTA, rawDelta));
}

/**
 * Evaluates an in-browser ML AI-vision classification with provenance false-positive guards:
 * - Verified pre-AI museum/era scans (`isPreAiEra === true`) are NEVER auto-rejected or flagged.
 * - Verified camera EXIF (`hasVerifiedCameraExif === true`) is NEVER auto-rejected (caution only at >= 0.90).
 * - Stripped-metadata images auto-reject at >= 0.86 and raise caution at >= 0.65.
 */
export function evaluateMlAiVerdict(
  ml: MlClassificationResult,
  opts?: { hasVerifiedCameraExif?: boolean; isPreAiEra?: boolean },
): { autoReject: boolean; caution: boolean; note?: string } {
  const aiProb = clamp01(ml?.aiProbability ?? 0);

  if (opts?.isPreAiEra === true) {
    return { autoReject: false, caution: false };
  }

  if (opts?.hasVerifiedCameraExif === true) {
    if (aiProb >= ML_AI_EXIF_CAUTION_THRESHOLD) {
      return {
        autoReject: false,
        caution: true,
        note: "ML Vision caution: possible synthetic texture despite camera EXIF",
      };
    }
    return { autoReject: false, caution: false };
  }

  if (aiProb >= ML_AI_AUTO_REJECT_THRESHOLD) {
    return {
      autoReject: true,
      caution: false,
      note: "ML Vision detected likely AI generation (86%+)",
    };
  }

  if (aiProb >= ML_AI_CAUTION_THRESHOLD) {
    return {
      autoReject: false,
      caution: true,
      note: "ML Vision caution: possible synthetic texture",
    };
  }

  return { autoReject: false, caution: false };
}
