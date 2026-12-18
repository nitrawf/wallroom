import * as fs from "node:fs";
import type { LearnedThresholds, MediaProfile } from "../src/lib/types";
import { hammingDistance } from "../src/lib/storage";
import {
  ALL_MEDIA_PROFILES,
  TECH_FEATURE_DIM,
  TECH_FEATURE_NAMES,
  buildTechFeatureVector,
} from "../src/lib/learning/features";
import {
  DEFAULT_PROFILE_THRESHOLDS,
  THRESHOLD_BOUNDS,
} from "../src/lib/learning/thresholds";
import {
  fitBayesianLogisticIRLS,
  predictProbitCalibrated,
  type WeightedBinarySample,
} from "../src/lib/learning/logistic";
import type { CalibrationJsonlRow } from "../src/lib/learning/exportDataset";

export interface LabeledTechRow {
  row: CalibrationJsonlRow;
  /** 1 = clean wallpaper (good), -1 = technical defect (should be rejected) */
  y: 1 | -1;
  weight: number;
}

export interface ClassificationMetrics {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  fpr: number;
  f1: number;
}

export interface ProfileCalibrationReport {
  profile: MediaProfile;
  sampleCount: number;
  defectCount: number;
  cleanCount: number;
  clusterCount: number;
  folds: number;
  baselineThresholds: LearnedThresholds;
  baselineMetrics: ClassificationMetrics;
  calibratedThresholds: LearnedThresholds;
  calibratedCvMetrics: ClassificationMetrics;
  logisticCvRocAuc: number;
  logisticCvEce: number;
  recommendedPriorWeights: number[];
  recommendedPriorPrecision: number[];
  topTechWeights: Array<{ feature: string; weight: number }>;
  note?: string;
}

export interface CalibrationReport {
  generatedAt: string;
  totalRowsRead: number;
  technicalRowsUsed: number;
  maxFprConstraint: number;
  profiles: Record<MediaProfile, ProfileCalibrationReport>;
}

const VALID_DHASH_RE = /^[0-9a-f]{16}$/i;

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Map a CalibrationJsonlRow to a binary technical quality label:
 * - y = -1 (defect): ai_slop, blurry_upscaled, compression_artifacts
 * - y = +1 (clean): great_wallpaper, download, save_pin, keep_anyway, zoom_1to1_confirm
 * - null: subjective taste / off-topic / exploratory rows ignored for technical calibration.
 */
export function labelRowForTechnicalCalibration(row: CalibrationJsonlRow): LabeledTechRow | null {
  if (!row || !row.features) return null;

  if (row.signalKind === "explicit") {
    switch (row.reason) {
      case "ai_slop":
        return { row, y: -1, weight: 1.5 };
      case "blurry_upscaled":
      case "compression_artifacts":
        return { row, y: -1, weight: 1.3 };
      case "great_wallpaper":
        return { row, y: 1, weight: 1.2 };
      default:
        return null;
    }
  }

  switch (row.signalKind) {
    case "download":
      return { row, y: 1, weight: 1.0 };
    case "save_pin":
      return { row, y: 1, weight: 0.85 };
    case "keep_anyway":
      if (
        row.rejectedByGate === "forensics_ai" ||
        row.rejectedByGate === "forensics_upscaler"
      ) {
        return null;
      }
      return { row, y: 1, weight: 0.9 };
    case "zoom_1to1_confirm":
      return { row, y: 1, weight: 0.7 };
    default:
      return null;
  }
}

/**
 * Cluster rows into connected components where two rows are linked if both have valid
 * 64-bit hex dHashes within Hamming distance <= `maxDist` (default 8).
 * Guarantees near-duplicate wallpapers never leak across train/validation CV folds.
 */
export function clusterRowsByDhash<T extends { row: { dhash: string } }>(
  items: T[],
  maxDist = 8,
): number[][] {
  const n = items.length;
  if (n === 0) return [];

  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let curr = x;
    while (parent[curr] !== r) {
      const next = parent[curr];
      parent[curr] = r;
      curr = next;
    }
    return r;
  };

  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const hashes = items.map((it) => (it.row.dhash ?? "").trim().toLowerCase());
  const validFlags = hashes.map((h) => VALID_DHASH_RE.test(h));

  for (let i = 0; i < n; i++) {
    if (!validFlags[i]) continue;
    for (let j = i + 1; j < n; j++) {
      if (!validFlags[j]) continue;
      if (hammingDistance(hashes[i], hashes[j]) <= maxDist) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  }
  return Array.from(groups.values());
}

/**
 * Assign dHash clusters to `k` folds using group-stratified greedy balancing so
 * every cluster stays completely intact in one fold and defect/clean ratios stay balanced.
 */
function buildGroupStratifiedFolds(
  items: LabeledTechRow[],
  clusters: number[][],
  maxFolds = 5,
): number[][] {
  const k = Math.min(maxFolds, clusters.length);
  if (k <= 1) {
    return [items.map((_, i) => i)];
  }

  const defectClusters: number[][] = [];
  const cleanClusters: number[][] = [];

  for (const c of clusters) {
    let defCount = 0;
    for (const idx of c) {
      if (items[idx].y === -1) defCount++;
    }
    if (defCount * 2 >= c.length) {
      defectClusters.push(c);
    } else {
      cleanClusters.push(c);
    }
  }

  // Largest clusters first for optimal size balancing
  defectClusters.sort((a, b) => b.length - a.length);
  cleanClusters.sort((a, b) => b.length - a.length);

  const folds: number[][] = Array.from({ length: k }, () => []);
  const foldDefects = new Int32Array(k);
  const foldTotals = new Int32Array(k);

  const assignGroup = (group: number[], isDefectGroup: boolean) => {
    let bestFold = 0;
    for (let f = 1; f < k; f++) {
      if (isDefectGroup) {
        if (
          foldDefects[f] < foldDefects[bestFold] ||
          (foldDefects[f] === foldDefects[bestFold] && foldTotals[f] < foldTotals[bestFold])
        ) {
          bestFold = f;
        }
      } else {
        if (foldTotals[f] < foldTotals[bestFold]) {
          bestFold = f;
        }
      }
    }
    for (const idx of group) {
      folds[bestFold].push(idx);
      foldTotals[bestFold]++;
      if (items[idx].y === -1) foldDefects[bestFold]++;
    }
  };

  for (const g of defectClusters) assignGroup(g, true);
  for (const g of cleanClusters) assignGroup(g, false);

  return folds.filter((f) => f.length > 0);
}

/**
 * Evaluate whether a row's technical features would be rejected by `thresholds`.
 */
export function wouldThresholdsReject(
  row: CalibrationJsonlRow,
  thresholds: LearnedThresholds,
): boolean {
  const f = row.features;
  const highRes = f.width >= 2560 || f.height >= 2560 || (f.width === 0 && f.height === 0);
  if (highRes && f.sharpness < thresholds.sharpnessMin) {
    return true;
  }
  if (f.blockinessRatio >= thresholds.blockinessMax) {
    return true;
  }
  if (!f.hasCameraExif && !f.isPreAi && f.aiSlopScore >= thresholds.aiSlopMax) {
    return true;
  }
  if (f.isLossy && f.kbPerMp > 0 && thresholds.kbPerMpMin > 0 && f.kbPerMp < thresholds.kbPerMpMin) {
    return true;
  }
  return false;
}

/**
 * Compute binary defect-detection classification metrics.
 * Positive event = defect (y = -1) rejected; False Positive = clean wallpaper (y = +1) falsely rejected.
 */
export function computeClassificationMetrics(
  items: LabeledTechRow[],
  predictedReject: boolean[],
): ClassificationMetrics {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  for (let i = 0; i < items.length; i++) {
    const isDefect = items[i].y === -1;
    const predRej = predictedReject[i];
    if (isDefect && predRej) tp++;
    else if (!isDefect && predRej) fp++;
    else if (!isDefect && !predRej) tn++;
    else fn++;
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    tp,
    fp,
    tn,
    fn,
    precision: round4(precision),
    recall: round4(recall),
    fpr: round4(fpr),
    f1: round4(f1),
  };
}

/**
 * Exact ROC-AUC via rank-sum Mann-Whitney U statistic with tie averaging.
 * `labels[i] === 1` denotes positive class, `scores[i]` higher => more likely positive.
 */
export function computeRocAuc(labels: Array<0 | 1>, scores: number[]): number {
  const n = Math.min(labels.length, scores.length);
  let posCount = 0;
  let negCount = 0;
  const pairs: Array<{ score: number; label: 0 | 1 }> = [];
  for (let i = 0; i < n; i++) {
    if (labels[i] === 1) posCount++;
    else negCount++;
    pairs.push({ score: scores[i], label: labels[i] });
  }
  if (posCount === 0 || negCount === 0) return 0.5;

  pairs.sort((a, b) => a.score - b.score);

  let rankSumPos = 0;
  let i = 0;
  while (i < n) {
    let j = i + 1;
    while (j < n && pairs[j].score === pairs[i].score) j++;
    const avgRank = (i + 1 + j) / 2.0; // 1-based average rank for ties
    for (let k = i; k < j; k++) {
      if (pairs[k].label === 1) rankSumPos += avgRank;
    }
    i = j;
  }

  const u = rankSumPos - (posCount * (posCount + 1)) / 2.0;
  return round4(u / (posCount * negCount));
}

/**
 * Expected Calibration Error (ECE) over `numBins` equal-width probability bins in [0, 1].
 */
export function computeEce(labels: Array<0 | 1>, probs: number[], numBins = 10): number {
  const n = Math.min(labels.length, probs.length);
  if (n === 0) return 0;

  const binCount = new Int32Array(numBins);
  const binAccSum = new Float64Array(numBins);
  const binConfSum = new Float64Array(numBins);

  for (let i = 0; i < n; i++) {
    const p = Math.min(1, Math.max(0, probs[i]));
    const b = Math.min(numBins - 1, Math.floor(p * numBins));
    binCount[b]++;
    binAccSum[b] += labels[i];
    binConfSum[b] += p;
  }

  let ece = 0;
  for (let b = 0; b < numBins; b++) {
    if (binCount[b] === 0) continue;
    const acc = binAccSum[b] / binCount[b];
    const conf = binConfSum[b] / binCount[b];
    ece += (binCount[b] / n) * Math.abs(acc - conf);
  }
  return round4(ece);
}

function makeLinspace(lo: number, hi: number, steps: number, decimals: number, includeVal: number): number[] {
  const set = new Set<number>();
  const factor = Math.pow(10, decimals);
  const round = (v: number) => Math.round(v * factor) / factor;
  set.add(round(includeVal));
  if (hi <= lo || steps <= 1) {
    set.add(round(lo));
    return Array.from(set).sort((a, b) => a - b);
  }
  for (let i = 0; i < steps; i++) {
    const val = lo + ((hi - lo) * i) / (steps - 1);
    set.add(round(val));
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Cost-constrained grid search over THRESHOLD_BOUNDS[profile] maximizing defect recall
 * subject to clean-wallpaper False Positive Rate <= `maxFpr` (default 4%).
 */
function gridSearchThresholds(
  profile: MediaProfile,
  trainItems: LabeledTechRow[],
  maxFpr: number,
): LearnedThresholds {
  const defaults = DEFAULT_PROFILE_THRESHOLDS[profile];
  const bounds = THRESHOLD_BOUNDS[profile];

  if (trainItems.length === 0) {
    return { ...defaults };
  }

  const sharpGrid = makeLinspace(bounds.sharpnessMin[0], bounds.sharpnessMin[1], 7, 3, defaults.sharpnessMin);
  const blockGrid = makeLinspace(bounds.blockinessMax[0], bounds.blockinessMax[1], 6, 3, defaults.blockinessMax);
  const slopGrid = makeLinspace(bounds.aiSlopMax[0], bounds.aiSlopMax[1], 7, 1, defaults.aiSlopMax);
  const kbGrid = makeLinspace(bounds.kbPerMpMin[0], bounds.kbPerMpMin[1], 6, 1, defaults.kbPerMpMin);

  const normDistFromDefault = (cand: LearnedThresholds): number => {
    const d1 = (cand.sharpnessMin - defaults.sharpnessMin) / Math.max(1e-6, bounds.sharpnessMin[1] - bounds.sharpnessMin[0]);
    const d2 = (cand.blockinessMax - defaults.blockinessMax) / Math.max(1e-6, bounds.blockinessMax[1] - bounds.blockinessMax[0]);
    const d3 = (cand.aiSlopMax - defaults.aiSlopMax) / Math.max(1e-6, bounds.aiSlopMax[1] - bounds.aiSlopMax[0]);
    const d4 = (cand.kbPerMpMin - defaults.kbPerMpMin) / Math.max(1e-6, bounds.kbPerMpMin[1] - bounds.kbPerMpMin[0]);
    return Math.sqrt(d1 * d1 + d2 * d2 + d3 * d3 + d4 * d4);
  };

  let bestFeasible: LearnedThresholds | null = null;
  let bestFeasibleScore = -1;
  let bestFeasibleF1 = -1;
  let bestFeasibleDist = Infinity;

  let fallbackBest: LearnedThresholds = { ...defaults };
  let fallbackFpr = Infinity;
  let fallbackRecall = -1;

  for (const sharpnessMin of sharpGrid) {
    for (const blockinessMax of blockGrid) {
      for (const aiSlopMax of slopGrid) {
        for (const kbPerMpMin of kbGrid) {
          const cand: LearnedThresholds = {
            sharpnessMin,
            blockinessMax,
            aiSlopMax,
            kbPerMpMin,
          };

          let tp = 0;
          let fp = 0;
          let tn = 0;
          let fn = 0;
          for (let i = 0; i < trainItems.length; i++) {
            const rej = wouldThresholdsReject(trainItems[i].row, cand);
            const isDef = trainItems[i].y === -1;
            if (isDef && rej) tp++;
            else if (!isDef && rej) fp++;
            else if (!isDef && !rej) tn++;
            else fn++;
          }

          const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;
          const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
          const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
          const f1 = prec + recall > 0 ? (2 * prec * recall) / (prec + recall) : 0;

          if (fpr <= maxFpr + 1e-9) {
            const dist = normDistFromDefault(cand);
            const better =
              recall > bestFeasibleScore + 1e-9 ||
              (Math.abs(recall - bestFeasibleScore) <= 1e-9 && f1 > bestFeasibleF1 + 1e-9) ||
              (Math.abs(recall - bestFeasibleScore) <= 1e-9 &&
                Math.abs(f1 - bestFeasibleF1) <= 1e-9 &&
                dist < bestFeasibleDist);
            if (better) {
              bestFeasible = cand;
              bestFeasibleScore = recall;
              bestFeasibleF1 = f1;
              bestFeasibleDist = dist;
            }
          }

          if (
            fpr < fallbackFpr - 1e-9 ||
            (Math.abs(fpr - fallbackFpr) <= 1e-9 && recall > fallbackRecall)
          ) {
            fallbackBest = cand;
            fallbackFpr = fpr;
            fallbackRecall = recall;
          }
        }
      }
    }
  }

  return bestFeasible ?? fallbackBest;
}

/**
 * Run leakage-free dHash-clustered 5-fold CV calibration across all 4 MediaProfiles.
 */
export function runOfflineCalibration(
  rows: CalibrationJsonlRow[],
  opts?: { maxFpr?: number; dhashClusterDist?: number },
): CalibrationReport {
  const maxFpr = opts?.maxFpr ?? 0.04;
  const dhashClusterDist = opts?.dhashClusterDist ?? 8;

  const techByProfile: Record<MediaProfile, LabeledTechRow[]> = {
    photo: [],
    anime: [],
    art: [],
    digital: [],
  };

  let technicalRowsUsed = 0;
  for (const row of rows) {
    const labeled = labelRowForTechnicalCalibration(row);
    if (!labeled) continue;
    const profile = ALL_MEDIA_PROFILES.includes(row.mediaProfile) ? row.mediaProfile : "photo";
    techByProfile[profile].push(labeled);
    technicalRowsUsed++;
  }

  const priorW0 = new Array<number>(TECH_FEATURE_DIM + 1).fill(0);
  const priorQ0 = new Array<number>(TECH_FEATURE_DIM + 1)
    .fill(2.5)
    .map((v, i) => (i === TECH_FEATURE_DIM ? 1.5 : v));

  const profiles = {} as Record<MediaProfile, ProfileCalibrationReport>;

  for (const profile of ALL_MEDIA_PROFILES) {
    const items = techByProfile[profile];
    const defaults = { ...DEFAULT_PROFILE_THRESHOLDS[profile] };
    const defectCount = items.filter((it) => it.y === -1).length;
    const cleanCount = items.length - defectCount;

    if (items.length === 0) {
      profiles[profile] = {
        profile,
        sampleCount: 0,
        defectCount: 0,
        cleanCount: 0,
        clusterCount: 0,
        folds: 0,
        baselineThresholds: defaults,
        baselineMetrics: computeClassificationMetrics([], []),
        calibratedThresholds: defaults,
        calibratedCvMetrics: computeClassificationMetrics([], []),
        logisticCvRocAuc: 0.5,
        logisticCvEce: 0,
        recommendedPriorWeights: [...priorW0],
        recommendedPriorPrecision: [...priorQ0],
        topTechWeights: [],
        note: "No technical feedback rows for this profile.",
      };
      continue;
    }

    const clusters = clusterRowsByDhash(items, dhashClusterDist);
    const folds = buildGroupStratifiedFolds(items, clusters, 5);

    const baselinePreds = items.map((it) => wouldThresholdsReject(it.row, defaults));
    const baselineMetrics = computeClassificationMetrics(items, baselinePreds);

    const techVectors = items.map((it) => buildTechFeatureVector(it.row.features, profile, 0));

    // Leakage-free out-of-fold CV evaluation
    const oofThresholdReject = new Array<boolean>(items.length).fill(false);
    const oofCleanProbs = new Array<number>(items.length).fill(0.5);

    if (folds.length >= 2) {
      for (let f = 0; f < folds.length; f++) {
        const valSet = new Set(folds[f]);
        const trainItems: LabeledTechRow[] = [];
        const trainSamples: WeightedBinarySample[] = [];

        for (let i = 0; i < items.length; i++) {
          if (valSet.has(i)) continue;
          trainItems.push(items[i]);
          trainSamples.push({
            x: techVectors[i],
            y: items[i].y,
            weight: items[i].weight,
          });
        }

        const foldThresh = gridSearchThresholds(profile, trainItems, maxFpr);
        const foldFit = fitBayesianLogisticIRLS(trainSamples, priorW0, priorQ0);

        for (const valIdx of folds[f]) {
          oofThresholdReject[valIdx] = wouldThresholdsReject(items[valIdx].row, foldThresh);
          const pred = predictProbitCalibrated(
            techVectors[valIdx],
            foldFit.weights,
            foldFit.precisionDiag,
          );
          oofCleanProbs[valIdx] = pred.prob;
        }
      }
    } else {
      const fullThresh = gridSearchThresholds(profile, items, maxFpr);
      const fullFit = fitBayesianLogisticIRLS(
        items.map((it, i) => ({ x: techVectors[i], y: it.y, weight: it.weight })),
        priorW0,
        priorQ0,
      );
      for (let i = 0; i < items.length; i++) {
        oofThresholdReject[i] = wouldThresholdsReject(items[i].row, fullThresh);
        oofCleanProbs[i] = predictProbitCalibrated(
          techVectors[i],
          fullFit.weights,
          fullFit.precisionDiag,
        ).prob;
      }
    }

    const calibratedThresholds = gridSearchThresholds(profile, items, maxFpr);
    const calibratedCvMetrics = computeClassificationMetrics(items, oofThresholdReject);

    // Binary labels for logistic clean-probability ROC-AUC & ECE (1 = clean, 0 = defect)
    const cleanLabels: Array<0 | 1> = items.map((it) => (it.y === 1 ? 1 : 0));
    const logisticCvRocAuc = computeRocAuc(cleanLabels, oofCleanProbs);
    const logisticCvEce = computeEce(cleanLabels, oofCleanProbs, 10);

    // Full-profile IRLS fit for recommended prior weights
    const fullFit = fitBayesianLogisticIRLS(
      items.map((it, i) => ({ x: techVectors[i], y: it.y, weight: it.weight })),
      priorW0,
      priorQ0,
    );

    const topTechWeights = TECH_FEATURE_NAMES.map((feature, idx) => ({
      feature,
      weight: round4(fullFit.weights[idx] ?? 0),
    }))
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
      .slice(0, 6);

    profiles[profile] = {
      profile,
      sampleCount: items.length,
      defectCount,
      cleanCount,
      clusterCount: clusters.length,
      folds: folds.length,
      baselineThresholds: defaults,
      baselineMetrics,
      calibratedThresholds,
      calibratedCvMetrics,
      logisticCvRocAuc,
      logisticCvEce,
      recommendedPriorWeights: fullFit.weights.map(round4),
      recommendedPriorPrecision: fullFit.precisionDiag.map(round4),
      topTechWeights,
      ...(folds.length < 2
        ? { note: "Fewer than 2 distinct dHash clusters; CV metrics are in-sample." }
        : defectCount === 0 || cleanCount === 0
          ? { note: "Only one class present; ROC-AUC defaults to 0.50." }
          : {}),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    totalRowsRead: rows.length,
    technicalRowsUsed,
    maxFprConstraint: maxFpr,
    profiles,
  };
}

export function parseJsonlFile(filePath: string): CalibrationJsonlRow[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const rows: CalibrationJsonlRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as CalibrationJsonlRow;
      if (parsed && typeof parsed === "object" && parsed.features) {
        rows.push(parsed);
      }
    } catch {
      // Skip malformed line cleanly
    }
  }
  return rows;
}

export function formatCalibrationReport(report: CalibrationReport): string {
  const out: string[] = [];
  out.push("========================================================================");
  out.push(" Wallroom Offline Calibration Report (dHash-Clustered 5-Fold CV)");
  out.push("========================================================================");
  out.push(
    `Generated: ${report.generatedAt} | Rows read: ${report.totalRowsRead} | Technical rows: ${report.technicalRowsUsed} | Max FPR: ${(report.maxFprConstraint * 100).toFixed(1)}%`,
  );
  out.push("");

  for (const profile of ALL_MEDIA_PROFILES) {
    const p = report.profiles[profile];
    out.push(`--- Profile: ${profile.toUpperCase()} ---`);
    if (p.sampleCount === 0) {
      out.push("  No technical calibration rows available.");
      out.push("");
      continue;
    }

    out.push(
      `  Samples: ${p.sampleCount} (clean=${p.cleanCount}, defects=${p.defectCount}) | dHash clusters: ${p.clusterCount} | CV folds: ${p.folds}`,
    );
    out.push(
      `  Baseline Thresholds   : sharp>=${p.baselineThresholds.sharpnessMin}, block<${p.baselineThresholds.blockinessMax}, slop<${p.baselineThresholds.aiSlopMax}, kb/MP>=${p.baselineThresholds.kbPerMpMin}`,
    );
    out.push(
      `  Calibrated Thresholds : sharp>=${p.calibratedThresholds.sharpnessMin}, block<${p.calibratedThresholds.blockinessMax}, slop<${p.calibratedThresholds.aiSlopMax}, kb/MP>=${p.calibratedThresholds.kbPerMpMin}`,
    );
    out.push(
      `  Baseline Metrics      : Prec=${(p.baselineMetrics.precision * 100).toFixed(1)}%  Rec=${(p.baselineMetrics.recall * 100).toFixed(1)}%  FPR=${(p.baselineMetrics.fpr * 100).toFixed(1)}%  F1=${(p.baselineMetrics.f1 * 100).toFixed(1)}%`,
    );
    out.push(
      `  Calibrated CV Metrics : Prec=${(p.calibratedCvMetrics.precision * 100).toFixed(1)}%  Rec=${(p.calibratedCvMetrics.recall * 100).toFixed(1)}%  FPR=${(p.calibratedCvMetrics.fpr * 100).toFixed(1)}%  F1=${(p.calibratedCvMetrics.f1 * 100).toFixed(1)}%`,
    );
    out.push(
      `  Bayesian Logistic CV  : ROC-AUC=${round3(p.logisticCvRocAuc).toFixed(3)}  ECE=${round3(p.logisticCvEce).toFixed(3)}`,
    );
    if (p.topTechWeights.length > 0) {
      const weightsStr = p.topTechWeights
        .map((w) => `${w.feature}=${w.weight >= 0 ? "+" : ""}${w.weight.toFixed(3)}`)
        .join(", ");
      out.push(`  Top IRLS Prior Weights: ${weightsStr}`);
    }
    if (p.note) {
      out.push(`  Note: ${p.note}`);
    }
    out.push("");
  }

  return out.join("\n");
}

function parseCliArgs(argv: string[]): { input?: string; out?: string; maxFpr: number } {
  let input: string | undefined;
  let out: string | undefined;
  let maxFpr = 0.04;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--input" || arg === "-i") && i + 1 < argv.length) {
      input = argv[++i];
    } else if ((arg === "--out" || arg === "-o") && i + 1 < argv.length) {
      out = argv[++i];
    } else if (arg === "--max-fpr" && i + 1 < argv.length) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1) {
        maxFpr = parsed;
      }
    }
  }
  return { input, out, maxFpr };
}

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1] ?? "";
  return /(?:^|[\\/])calibrate\.(ts|mts|js|mjs)$/i.test(entry);
}

if (isDirectCliInvocation()) {
  const { input, out, maxFpr } = parseCliArgs(process.argv.slice(2));
  if (!input) {
    console.error("Usage: npx tsx scripts/calibrate.ts --input <dataset.jsonl> [--out <report.json>] [--max-fpr 0.04]");
    process.exit(1);
  }
  if (!fs.existsSync(input)) {
    console.error(`Input file not found: ${input}`);
    process.exit(1);
  }

  const rows = parseJsonlFile(input);
  const report = runOfflineCalibration(rows, { maxFpr });
  console.log(formatCalibrationReport(report));

  if (out) {
    fs.writeFileSync(out, JSON.stringify(report, null, 2), "utf8");
    console.log(`Saved calibration report JSON to ${out}`);
  }
}
