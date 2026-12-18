import { beforeEach, describe, expect, it } from "vitest";
import type {
  DiscoveryCandidate,
  EntityReputationRecord,
  MediaProfile,
  QualityReport,
} from "@/lib/types";
import {
  blockEntry,
  isEntryBlocked,
  loadBlocklist,
  loadEntityReputations,
  loadFeedbackEvents,
  resetMemoryStorage,
  unblockEntry,
} from "@/lib/storage";
import {
  TASTE_FEATURE_LABELS,
  buildKnnPrototypeVector,
  buildTasteFeatureVector,
  buildTechFeatureVector,
  extractFeedbackSnapshot,
} from "@/lib/learning/features";
import {
  DEFAULT_PROFILE_THRESHOLDS,
  HALF_LIFE_MS,
  THRESHOLD_BOUNDS,
  replayProfileThresholds,
} from "@/lib/learning/thresholds";
import {
  computeRbfKnnScore,
  fitBayesianLogisticIRLS,
  predictProbitCalibrated,
  type WeightedBinarySample,
} from "@/lib/learning/logistic";
import { computeEntityRisk } from "@/lib/learning/reputation";
import {
  evaluateCandidateWithLearning,
  forgetEntity,
  getLearnedThresholdsForProfile,
  getLearningSummary,
  isLearningPaused,
  recordExplicitFeedback,
  recordImplicitFeedback,
  recordSessionPairwise,
  resetProfileGate,
  resetTasteModels,
  setEntityTrust,
  setLearningPaused,
  upgradeFeedbackReason,
  wipeAllLearning,
} from "@/lib/learning/engine";
import { exportCalibrationJsonl } from "@/lib/learning/exportDataset";
import {
  clusterRowsByDhash,
  runOfflineCalibration,
} from "../scripts/calibrate";

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

function makeCandidate(overrides: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate {
  const uid = overrides.uid ?? "wh-test-1";
  return {
    uid,
    title: overrides.title ?? "Alpine Ridge Dawn",
    filename: overrides.filename ?? `${uid}.jpg`,
    url: overrides.url ?? `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
    thumbUrl: overrides.thumbUrl ?? `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
    provider: overrides.provider ?? "wallhaven",
    resolutionHint: overrides.resolutionHint ?? "3840x2160",
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 2_400_000,
    preScore: overrides.preScore ?? 85,
    provenance: overrides.provenance ?? {
      uploader: "clean_photographer",
      sourceDomain: "unsplash.com",
      tags: ["mountains", "mist", "4k"],
      detectedProfile: "photo",
    },
  };
}

function makeReport(overrides: Partial<QualityReport> = {}): QualityReport {
  return {
    width: overrides.width ?? 3840,
    height: overrides.height ?? 2160,
    fileSize: overrides.fileSize ?? 2_400_000,
    dhash: overrides.dhash ?? "0123456789abcdef",
    totalScore: overrides.totalScore ?? 84.0,
    qualityScore: overrides.qualityScore ?? 84.0,
    conformityScore: overrides.conformityScore ?? 80.0,
    gradedConformity: overrides.gradedConformity ?? 86.0,
    barLegibility: overrides.barLegibility ?? 82.0,
    widgetQuietScore: overrides.widgetQuietScore ?? 78.0,
    sharpness: overrides.sharpness ?? 0.88,
    activeTileRatio: overrides.activeTileRatio ?? 0.62,
    uniqueColorBins: overrides.uniqueColorBins ?? 140,
    meanLuma: overrides.meanLuma ?? 0.32,
    darkRatio: overrides.darkRatio ?? 0.58,
    pureBlackPct: overrides.pureBlackPct ?? 6.0,
    meanChroma: overrides.meanChroma ?? 0.055,
    oledBandingPct: overrides.oledBandingPct ?? 1.2,
    lightGlarePct: overrides.lightGlarePct ?? 1.5,
    mediaProfile: overrides.mediaProfile ?? "photo",
    kbPerMp: overrides.kbPerMp ?? 282.0,
    blockinessRatio: overrides.blockinessRatio ?? 1.03,
    edgeRingingScore: overrides.edgeRingingScore ?? 2.0,
    bandingIndex: overrides.bandingIndex ?? 1.0,
    logoSlabScore: overrides.logoSlabScore ?? 0,
    aiSlopScore: overrides.aiSlopScore ?? 12.0,
    aiSubScores: overrides.aiSubScores ?? {
      hyperSat: 4.0,
      neonPush: 3.0,
      plastic: 3.0,
      hdrGlare: 2.0,
    },
    negativeSpaceScore: overrides.negativeSpaceScore ?? 72.0,
    warmCoolBias: overrides.warmCoolBias ?? -0.02,
    humanQualityScore: overrides.humanQualityScore ?? 84.0,
    verdict: overrides.verdict ?? "verified",
    verdictReasons: overrides.verdictReasons ?? ["Native 4K crisp", "Clean compression"],
    rejectedByGate: overrides.rejectedByGate,
    rejected: overrides.rejected ?? false,
    rejectReason: overrides.rejectReason ?? "",
    badges: overrides.badges ?? ["4K", "Verified Sharp"],
    hygieneNotes: overrides.hygieneNotes ?? [],
    dominantHex: overrides.dominantHex ?? ["#16202a", "#3c5468"],
  };
}

describe("Wallroom local self-learning engine & storage v2", () => {
  beforeEach(async () => {
    resetMemoryStorage();
    setLearningPaused(false);
    await wipeAllLearning();
  });

  // -------------------------------------------------------------------------
  // 1. Cold-start N=0 & Pause Invariants
  // -------------------------------------------------------------------------
  it("N=0 cold-start and paused mode match baseline identically across all 4 profiles", async () => {
    const profiles: MediaProfile[] = ["photo", "anime", "art", "digital"];
    for (const profile of profiles) {
      const thresholds = await getLearnedThresholdsForProfile(profile);
      expect(thresholds).toEqual(DEFAULT_PROFILE_THRESHOLDS[profile]);
    }

    const cand = makeCandidate();
    const report = makeReport({ humanQualityScore: 83.4, totalScore: 83.4 });
    const adj = await evaluateCandidateWithLearning(cand, report);

    expect(adj.calibratedTechScore).toBe(83.4);
    expect(adj.tasteDelta).toBe(0);
    expect(adj.finalRankScore).toBe(83.4);
    expect(adj.entityAutoReject).toBe(false);
    expect(adj.entityRisk).toBe(0);

    // Feature vectors & labels have exact expected dimensions
    const snap = extractFeedbackSnapshot(report, cand);
    expect(buildTechFeatureVector(snap, "photo", 0)).toHaveLength(16);
    expect(buildTasteFeatureVector(snap, "photo")).toHaveLength(12);
    expect(TASTE_FEATURE_LABELS).toHaveLength(12);
    expect(buildKnnPrototypeVector(snap)).toHaveLength(6);

    // After recording feedback, pausing restores exact baseline behavior
    await recordExplicitFeedback({
      candidate: cand,
      report: makeReport({ aiSlopScore: 58, sharpness: 0.56 }),
      reason: "ai_slop",
    });
    const shiftedBeforePause = await getLearnedThresholdsForProfile("photo");
    expect(shiftedBeforePause.aiSlopMax).toBeLessThan(DEFAULT_PROFILE_THRESHOLDS.photo.aiSlopMax);

    setLearningPaused(true);
    expect(isLearningPaused()).toBe(true);
    expect(await getLearnedThresholdsForProfile("photo")).toEqual(DEFAULT_PROFILE_THRESHOLDS.photo);
    const pausedAdj = await evaluateCandidateWithLearning(cand, report);
    expect(pausedAdj.calibratedTechScore).toBe(83.4);
    expect(pausedAdj.tasteDelta).toBe(0);
    expect(pausedAdj.finalRankScore).toBe(83.4);
    expect(pausedAdj.entityAutoReject).toBe(false);
    expect(pausedAdj.activePromptQuestion).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // 2. Strict Axis Separation: not_my_taste & off_topic NEVER shift technical gates
  // -------------------------------------------------------------------------
  it("not_my_taste, off_topic, and cluttered_wallpaper NEVER shift technical thresholds or tech logistic weights", async () => {
    const reasons = ["not_my_taste", "off_topic", "cluttered_wallpaper"] as const;
    for (let i = 0; i < 9; i++) {
      const reason = reasons[i % reasons.length];
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-taste-${i}` }),
        report: makeReport({
          mediaProfile: "photo",
          sharpness: 0.55,
          blockinessRatio: 1.26,
          aiSlopScore: 68,
          kbPerMp: 52,
          humanQualityScore: 76,
        }),
        reason,
      });
    }

    const thresholds = await getLearnedThresholdsForProfile("photo");
    expect(thresholds).toEqual(DEFAULT_PROFILE_THRESHOLDS.photo);

    const summary = await getLearningSummary();
    expect(summary.profiles.photo.techEffectiveN).toBe(0);
    expect(summary.profiles.photo.gateEffectiveN).toEqual({
      sharpnessMin: 0,
      blockinessMax: 0,
      aiSlopMax: 0,
      kbPerMpMin: 0,
    });

    // Tech score remains untouched by purely subjective feedback
    const probeReport = makeReport({ humanQualityScore: 79.5 });
    const adj = await evaluateCandidateWithLearning(makeCandidate({ uid: "wh-probe" }), probeReport);
    expect(adj.calibratedTechScore).toBe(79.5);
    expect(adj.entityAutoReject).toBe(false);
    expect(adj.tasteDelta).toBeGreaterThanOrEqual(-12);
    expect(adj.tasteDelta).toBeLessThanOrEqual(12);

    // Immutable forensic gates are NEVER loosened by keep_anyway
    await recordImplicitFeedback({
      candidate: makeCandidate({ uid: "wh-forensic-1" }),
      report: makeReport({
        rejected: true,
        rejectedByGate: "forensics_ai",
        aiSlopScore: 95,
      }),
      signalKind: "keep_anyway",
    });
    await recordImplicitFeedback({
      candidate: makeCandidate({ uid: "wh-forensic-2" }),
      report: makeReport({
        rejected: true,
        rejectedByGate: "forensics_upscaler",
        sharpness: 0.25,
      }),
      signalKind: "keep_anyway",
    });
    expect(await getLearnedThresholdsForProfile("photo")).toEqual(DEFAULT_PROFILE_THRESHOLDS.photo);
  });

  // -------------------------------------------------------------------------
  // 3. Adversarial Misclicks & Attribution Guardrails Stay Strictly Clamped
  // -------------------------------------------------------------------------
  it("10+ adversarial misclicks stay strictly within safe THRESHOLD_BOUNDS and respect attribution guardrails", async () => {
    // Attribution guardrail: ai_slop on clean low-slop image (< 25) must NOT tighten aiSlopMax
    // Attribution guardrail: blurry_upscaled on razor-sharp image (> 0.85) must NOT tighten sharpnessMin
    for (let i = 0; i < 6; i++) {
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-guard-ai-${i}` }),
        report: makeReport({ mediaProfile: "photo", aiSlopScore: 10, sharpness: 0.92 }),
        reason: "ai_slop",
      });
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-guard-blur-${i}` }),
        report: makeReport({ mediaProfile: "photo", aiSlopScore: 10, sharpness: 0.96 }),
        reason: "blurry_upscaled",
      });
    }
    expect(await getLearnedThresholdsForProfile("photo")).toEqual(DEFAULT_PROFILE_THRESHOLDS.photo);

    // Now hammer 12 extreme adversarial events per gate across photo and anime
    for (let i = 0; i < 12; i++) {
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-adv-blur-${i}` }),
        report: makeReport({ mediaProfile: "photo", sharpness: 0.84 }),
        reason: "blurry_upscaled",
      });
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-adv-slop-${i}` }),
        report: makeReport({ mediaProfile: "photo", aiSlopScore: 26 }),
        reason: "ai_slop",
      });
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-adv-comp-${i}` }),
        report: makeReport({ mediaProfile: "photo", blockinessRatio: 1.09, kbPerMp: 140 }),
        reason: "compression_artifacts",
      });
      await recordImplicitFeedback({
        candidate: makeCandidate({ uid: `wh-adv-keep-${i}` }),
        report: makeReport({
          mediaProfile: "anime",
          rejected: true,
          rejectedByGate: "sharpness",
          sharpness: 0.05,
        }),
        signalKind: "keep_anyway",
      });
    }

    const photoT = await getLearnedThresholdsForProfile("photo");
    const photoB = THRESHOLD_BOUNDS.photo;
    expect(photoT.sharpnessMin).toBeGreaterThanOrEqual(photoB.sharpnessMin[0]);
    expect(photoT.sharpnessMin).toBeLessThanOrEqual(photoB.sharpnessMin[1]);
    expect(photoT.blockinessMax).toBeGreaterThanOrEqual(photoB.blockinessMax[0]);
    expect(photoT.blockinessMax).toBeLessThanOrEqual(photoB.blockinessMax[1]);
    expect(photoT.aiSlopMax).toBeGreaterThanOrEqual(photoB.aiSlopMax[0]);
    expect(photoT.aiSlopMax).toBeLessThanOrEqual(photoB.aiSlopMax[1]);
    expect(photoT.kbPerMpMin).toBeGreaterThanOrEqual(photoB.kbPerMpMin[0]);
    expect(photoT.kbPerMpMin).toBeLessThanOrEqual(photoB.kbPerMpMin[1]);

    const animeT = await getLearnedThresholdsForProfile("anime");
    const animeB = THRESHOLD_BOUNDS.anime;
    expect(animeT.sharpnessMin).toBeGreaterThanOrEqual(animeB.sharpnessMin[0]);
    expect(animeT.sharpnessMin).toBeLessThanOrEqual(animeB.sharpnessMin[1]);
    expect(animeT.sharpnessMin).toBeLessThan(DEFAULT_PROFILE_THRESHOLDS.anime.sharpnessMin);

    // Per-gate reset cleanly restores a single gate while preserving other calibrated gates
    await resetProfileGate("photo", "sharpnessMin");
    const afterGateReset = await getLearnedThresholdsForProfile("photo");
    expect(afterGateReset.sharpnessMin).toBe(DEFAULT_PROFILE_THRESHOLDS.photo.sharpnessMin);
    expect(afterGateReset.aiSlopMax).toBeLessThan(DEFAULT_PROFILE_THRESHOLDS.photo.aiSlopMax);
  });

  // -------------------------------------------------------------------------
  // 4. Exact Undo / upgradeFeedbackReason
  // -------------------------------------------------------------------------
  it("upgradeFeedbackReason cleanly moves a not_my_taste event to ai_slop updating reputation & thresholds", async () => {
    const cand = makeCandidate({
      uid: "wh-upgrade-1",
      provenance: {
        uploader: "suspicious_bot",
        sourceDomain: "example-ai.art",
        tags: ["cyberpunk"],
        detectedProfile: "photo",
      },
    });
    const report = makeReport({
      mediaProfile: "photo",
      aiSlopScore: 56,
      humanQualityScore: 72,
    });

    const ev = await recordExplicitFeedback({
      candidate: cand,
      report,
      reason: "not_my_taste",
    });

    // Before upgrade: thresholds untouched, uploader has tasteNegWeight > 0 and aiSlopWeight === 0
    expect(await getLearnedThresholdsForProfile("photo")).toEqual(DEFAULT_PROFILE_THRESHOLDS.photo);
    let reps = await loadEntityReputations();
    let upRep = reps.find((r) => r.entityKey === "uploader:wallhaven:suspicious_bot");
    expect(upRep).toBeDefined();
    expect(upRep!.aiSlopWeight).toBe(0);
    expect(upRep!.tasteNegWeight).toBeGreaterThan(0);

    // Upgrade to ai_slop
    await upgradeFeedbackReason(ev.id, "ai_slop");

    const afterThresholds = await getLearnedThresholdsForProfile("photo");
    expect(afterThresholds.aiSlopMax).toBeLessThan(DEFAULT_PROFILE_THRESHOLDS.photo.aiSlopMax);

    reps = await loadEntityReputations();
    upRep = reps.find((r) => r.entityKey === "uploader:wallhaven:suspicious_bot");
    expect(upRep).toBeDefined();
    expect(upRep!.aiSlopWeight).toBeGreaterThan(1.5);
    expect(upRep!.tasteNegWeight).toBeCloseTo(0, 5);
    expect(upRep!.eventCount).toBe(1);

    const summary = await getLearningSummary();
    expect(summary.profiles.photo.tasteEffectiveN).toBe(0);
    expect(summary.profiles.photo.techEffectiveN).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // 5. Newton-IRLS & Pairwise Preference Convergence (< 5 ms at N=250)
  // -------------------------------------------------------------------------
  it("fitBayesianLogisticIRLS converges accurately in < 5ms at N=250 and learns pairwise taste preferences", async () => {
    const d = 16;
    const p = d + 1;
    const priorW = new Array<number>(p).fill(0);
    const priorQ = new Array<number>(p).fill(1.5);

    // Cold-start N=0 returns exact prior
    const emptyFit = fitBayesianLogisticIRLS([], priorW, priorQ);
    expect(emptyFit.weights).toEqual(priorW);
    expect(emptyFit.precisionDiag).toEqual(priorQ);
    expect(emptyFit.effectiveN).toBe(0);

    // Deterministic synthetic dataset (N=250, d=16)
    const trueW = [
      1.6, -1.2, 0.9, -0.4, -1.4, -1.0, -0.8, -0.5, -0.3, 0.6, 0.5, 1.1, 0.9, 0.7, 0.4, -0.8,
      0.2,
    ];
    let seed = 1337;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const samples: WeightedBinarySample[] = [];
    for (let i = 0; i < 250; i++) {
      const x = new Array<number>(d);
      let z = trueW[d];
      for (let j = 0; j < d; j++) {
        x[j] = (nextRand() - 0.5) * 3.0;
        z += trueW[j] * x[j];
      }
      samples.push({ x, y: z >= 0 ? 1 : -1, weight: 1.0 });
    }

    // Warmup JIT so we measure steady-state solver speed rather than one-time compilation
    for (let w = 0; w < 3; w++) {
      fitBayesianLogisticIRLS(samples, priorW, priorQ);
    }

    const t0 = performance.now();
    const fit = fitBayesianLogisticIRLS(samples, priorW, priorQ);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(5.0);
    expect(fit.effectiveN).toBe(250);
    expect(fit.weights).toHaveLength(p);
    expect(fit.precisionDiag).toHaveLength(p);

    let correct = 0;
    for (const s of samples) {
      const pred = predictProbitCalibrated(s.x, fit.weights, fit.precisionDiag);
      expect(pred.prob).toBeGreaterThan(0);
      expect(pred.prob).toBeLessThan(1);
      expect(pred.entropy).toBeGreaterThanOrEqual(0);
      expect(pred.entropy).toBeLessThanOrEqual(1);
      if ((pred.prob >= 0.5 ? 1 : -1) === s.y) correct++;
    }
    expect(correct / samples.length).toBeGreaterThan(0.92);

    // Pairwise Bradley-Terry preference learning via engine
    const darkCalmReport = makeReport({
      meanLuma: 0.14,
      darkRatio: 0.86,
      pureBlackPct: 35,
      meanChroma: 0.03,
      negativeSpaceScore: 88,
      barLegibility: 94,
      widgetQuietScore: 92,
      activeTileRatio: 0.42,
      lightGlarePct: 0.2,
    });
    const brightBusyReport = makeReport({
      meanLuma: 0.82,
      darkRatio: 0.05,
      pureBlackPct: 0,
      meanChroma: 0.16,
      negativeSpaceScore: 22,
      barLegibility: 30,
      widgetQuietScore: 25,
      activeTileRatio: 0.95,
      lightGlarePct: 24,
    });

    for (let s = 0; s < 5; s++) {
      await recordSessionPairwise({
        sessionId: `sess-${s}`,
        mediaProfile: "photo",
        winner: {
          uid: `wh-dark-${s}`,
          candidate: makeCandidate({ uid: `wh-dark-${s}` }),
          report: darkCalmReport,
        },
        losers: [
          {
            uid: `wh-bright-${s}`,
            candidate: makeCandidate({ uid: `wh-bright-${s}` }),
            report: brightBusyReport,
            fromLightbox: true,
          },
        ],
      });
    }

    const darkAdj = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-eval-dark" }),
      darkCalmReport,
    );
    const brightAdj = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-eval-bright" }),
      brightBusyReport,
    );

    expect(darkAdj.tasteDelta).toBeGreaterThan(brightAdj.tasteDelta + 2.0);
    expect(darkAdj.tasteDelta).toBeLessThanOrEqual(12);
    expect(brightAdj.tasteDelta).toBeGreaterThanOrEqual(-12);

    // Resetting taste models clears tasteDelta back to 0 without touching thresholds
    await resetTasteModels();
    const afterTasteReset = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-eval-dark-2" }),
      darkCalmReport,
    );
    expect(afterTasteReset.tasteDelta).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 6. Multimodal RBF kNN Taste (Dark OLED + Bright Pastel vs Harsh Mid-Luma Clutter)
  // -------------------------------------------------------------------------
  it("multimodal RBF kNN boosts BOTH dark OLED (luma 0.08) AND bright pastel (luma 0.85) while penalizing harsh mid-luma clutter", async () => {
    const darkOled = makeReport({
      meanLuma: 0.08,
      darkRatio: 0.94,
      pureBlackPct: 55,
      meanChroma: 0.03,
      negativeSpaceScore: 84,
      activeTileRatio: 0.36,
      warmCoolBias: -0.02,
      lightGlarePct: 0,
    });
    const brightPastel = makeReport({
      meanLuma: 0.85,
      darkRatio: 0.04,
      pureBlackPct: 0,
      meanChroma: 0.045,
      negativeSpaceScore: 82,
      activeTileRatio: 0.40,
      warmCoolBias: 0.03,
      lightGlarePct: 2.0,
    });
    const harshMidClutter = makeReport({
      meanLuma: 0.48,
      darkRatio: 0.25,
      pureBlackPct: 0,
      meanChroma: 0.18,
      negativeSpaceScore: 14,
      activeTileRatio: 0.96,
      warmCoolBias: 0.0,
      lightGlarePct: 22.0,
    });

    // Direct RBF kNN kernel check
    const uDark = buildKnnPrototypeVector(extractFeedbackSnapshot(darkOled));
    const uPastel = buildKnnPrototypeVector(extractFeedbackSnapshot(brightPastel));
    const uMid = buildKnnPrototypeVector(extractFeedbackSnapshot(harshMidClutter));

    const posEx = [
      { u: uDark, w: 1.4 },
      { u: uDark, w: 1.4 },
      { u: uPastel, w: 1.4 },
      { u: uPastel, w: 1.4 },
    ];
    const negEx = [
      { u: uMid, w: 1.3 },
      { u: uMid, w: 1.3 },
      { u: uMid, w: 1.3 },
    ];

    const sDark = computeRbfKnnScore(uDark, posEx, negEx);
    const sPastel = computeRbfKnnScore(uPastel, posEx, negEx);
    const sMid = computeRbfKnnScore(uMid, posEx, negEx);

    expect(sDark).toBeGreaterThan(0.35);
    expect(sDark).toBeLessThan(1.0);
    expect(sPastel).toBeGreaterThan(0.35);
    expect(sPastel).toBeLessThan(1.0);
    expect(sMid).toBeLessThan(-0.35);
    expect(sMid).toBeGreaterThan(-1.0);

    // End-to-end engine check across both positive taste modes vs negative mid-luma clutter
    for (let i = 0; i < 3; i++) {
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-oled-like-${i}` }),
        report: darkOled,
        reason: "great_wallpaper",
      });
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-pastel-like-${i}` }),
        report: brightPastel,
        reason: "great_wallpaper",
      });
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-mid-dislike-${i}` }),
        report: harshMidClutter,
        reason: "not_my_taste",
      });
    }

    const darkEval = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-q-dark" }),
      darkOled,
    );
    const pastelEval = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-q-pastel" }),
      brightPastel,
    );
    const midEval = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-q-mid" }),
      harshMidClutter,
    );

    expect(darkEval.tasteDelta).toBeGreaterThan(0);
    expect(pastelEval.tasteDelta).toBeGreaterThan(0);
    expect(midEval.tasteDelta).toBeLessThan(0);
    expect(darkEval.tasteDelta).toBeGreaterThan(midEval.tasteDelta + 3);
    expect(pastelEval.tasteDelta).toBeGreaterThan(midEval.tasteDelta + 3);
  });

  // -------------------------------------------------------------------------
  // 7. Beta-Binomial Uploader Reputation
  // -------------------------------------------------------------------------
  it("Beta-Binomial uploader reputation: 1 flag = no penalty, 6 flags = auto-filter, trusted override clears risk", async () => {
    const spamUploader = "slop_factory_99";
    const makeSpamCand = (idx: number) =>
      makeCandidate({
        uid: `wh-spam-${idx}`,
        provenance: {
          uploader: spamUploader,
          detectedProfile: "photo",
        },
      });
    const probeReport = makeReport({ humanQualityScore: 80.0, aiSlopScore: 20 });

    // 1 flag -> no caution, no auto-filter, zero entity risk penalty
    await recordExplicitFeedback({
      candidate: makeSpamCand(1),
      report: makeReport({ aiSlopScore: 65 }),
      reason: "ai_slop",
    });

    const after1 = await evaluateCandidateWithLearning(makeSpamCand(100), probeReport);
    expect(after1.entityAutoReject).toBe(false);
    expect(after1.entityRisk).toBe(0);
    expect(after1.entityCautionNote).toBeUndefined();

    // 5 more flags (total 6 flags) -> auto-filter triggered
    for (let i = 2; i <= 6; i++) {
      await recordExplicitFeedback({
        candidate: makeSpamCand(i),
        report: makeReport({ aiSlopScore: 68 }),
        reason: "ai_slop",
      });
    }

    const after6 = await evaluateCandidateWithLearning(makeSpamCand(101), probeReport);
    expect(after6.entityAutoReject).toBe(true);
    expect(after6.entityRisk).toBeGreaterThan(0.5);
    expect(after6.entityCautionNote).toBeTruthy();

    // Trusted override clears all risk immediately
    const entityKey = `uploader:wallhaven:${spamUploader}`;
    await setEntityTrust(entityKey, "trusted");

    const afterTrusted = await evaluateCandidateWithLearning(makeSpamCand(102), probeReport);
    expect(afterTrusted.entityAutoReject).toBe(false);
    expect(afterTrusted.entityRisk).toBe(0);
    expect(afterTrusted.entityCautionNote).toBeUndefined();

    // Forget entity removes it from storage and summary
    await forgetEntity(entityKey);
    const summary = await getLearningSummary();
    expect(summary.allEntities.some((e) => e.entityKey === entityKey)).toBe(false);

    // Verify lazy 180-day exponential decay halves risk weight
    const now = 2_000_000_000_000;
    const staleRec: EntityReputationRecord = {
      entityKey: "uploader:wallhaven:old_user",
      kind: "uploader",
      displayName: "old_user",
      aiSlopWeight: 4.0,
      lowTechWeight: 0,
      cleanWeight: 0,
      tastePosWeight: 0,
      tasteNegWeight: 0,
      eventCount: 2,
      lastDecayedAt: now - HALF_LIFE_MS,
      updatedAt: now - HALF_LIFE_MS,
    };
    const freshRisk = computeEntityRisk(staleRec, staleRec.lastDecayedAt);
    const decayedRisk = computeEntityRisk(staleRec, now);
    expect(decayedRisk.meanRisk).toBeLessThan(freshRisk.meanRisk);
    expect(decayedRisk.shouldCaution).toBe(false); // 4.0 * 0.5 = 2.0 < 2.5
  });

  // -------------------------------------------------------------------------
  // 8. Storage v2: Linked Blocklist Restore & Parallel Write Serialization
  // -------------------------------------------------------------------------
  it("storage.ts unblocks BOTH uid and linked dhash, preserves shared dhash, and serializes concurrent writes", async () => {
    const hashA = "1111222233334444";
    const hashShared = "aaaa5555bbbb6666";

    await blockEntry({
      uid: "wh-linked-1",
      dhash: hashA,
      title: "Bad AI Render",
      thumbUrl: "https://th.wallhaven.cc/lg/ab/linked1.jpg",
      reason: "ai_slop",
    });

    let bl = await loadBlocklist();
    expect(bl.entries).toHaveLength(1);
    expect(bl.entries![0].dhash).toBe(hashA);
    expect(bl.entries![0].reason).toBe("ai_slop");
    expect(isEntryBlocked(bl, { uid: "wh-linked-1" })).toBe(true);
    expect(isEntryBlocked(bl, { dhash: hashA })).toBe(true);

    // Unblock by UID -> removes BOTH uid AND its linked dHash!
    bl = await unblockEntry({ uid: "wh-linked-1" });
    expect(bl.uids).not.toContain("wh-linked-1");
    expect(bl.dhashes).not.toContain(hashA);
    expect(bl.entries).toHaveLength(0);
    expect(isEntryBlocked(bl, { uid: "wh-linked-1", dhash: hashA })).toBe(false);

    // Shared dHash stays blocked until ALL entries referencing it are unblocked
    await blockEntry({ uid: "wh-share-1", dhash: hashShared });
    await blockEntry({ uid: "wh-share-2", dhash: hashShared });
    bl = await unblockEntry({ uid: "wh-share-1" });
    expect(bl.uids).toEqual(["wh-share-2"]);
    expect(bl.dhashes).toContain(hashShared);
    expect(bl.entries).toHaveLength(1);

    // Unblocking by dhash also removes linked entries
    bl = await unblockEntry({ dhash: hashShared });
    expect(bl.dhashes).not.toContain(hashShared);
    expect(bl.entries).toHaveLength(0);
    expect(bl.uids).toHaveLength(0);

    // Concurrent parallel blockEntry calls must NEVER drop entries
    const parallelWrites = Array.from({ length: 15 }, (_, idx) =>
      blockEntry({
        uid: `wh-par-${idx}`,
        dhash: idx.toString(16).padStart(16, "0"),
        title: `Parallel ${idx}`,
      }),
    );
    await Promise.all(parallelWrites);
    const finalBl = await loadBlocklist();
    expect(finalBl.uids).toHaveLength(15);
    expect(finalBl.dhashes).toHaveLength(15);
    expect(finalBl.entries).toHaveLength(15);
  });

  // -------------------------------------------------------------------------
  // 9. Zero-PII Calibration JSONL Export
  // -------------------------------------------------------------------------
  it("exportCalibrationJsonl strips PII (filenames, paths, queries, local UIDs, usernames) and outputs valid JSONL", async () => {
    await recordExplicitFeedback({
      candidate: makeCandidate({
        uid: "local:C:\\Users\\anish\\Pictures\\SecretFamilyTrip.jpg",
        title: "SecretFamilyTrip",
        filename: "C:\\Users\\anish\\Pictures\\SecretFamilyTrip.jpg",
        provider: "wallhaven",
        provenance: {
          uploader: "john_doe_realname",
          sourceDomain: "unsplash.com",
          tags: ["alpine"],
          detectedProfile: "photo",
        },
      }),
      report: makeReport({ dhash: "abcdef0123456789", aiSlopScore: 60 }),
      reason: "ai_slop",
      query: "my super private search query 12345",
      zoom1to1Ms: 2400,
    });

    const exported = await exportCalibrationJsonl();
    expect(exported.filename).toMatch(/^wallroom-calibration-\d{4}-\d{2}-\d{2}\.jsonl$/);
    expect(exported.rowCount).toBe(1);

    // Zero PII leakage in raw JSONL text
    expect(exported.content).not.toContain("SecretFamilyTrip");
    expect(exported.content).not.toContain("C:\\Users\\anish");
    expect(exported.content).not.toContain("my super private search query");
    expect(exported.content).not.toContain("john_doe_realname");

    const parsed = JSON.parse(exported.content.trim());
    expect(parsed.schemaVersion).toBe(1);
    expect(typeof parsed.analyzerVersion).toBe("string");
    expect(parsed.uid).toMatch(/^local_[0-9a-f]{16}$/);
    expect(parsed.mediaProfile).toBe("photo");
    expect(parsed.dhash).toBe("abcdef0123456789");
    expect(parsed.signalKind).toBe("explicit");
    expect(parsed.reason).toBe("ai_slop");
    expect(parsed.zoom1to1Ms).toBe(2400);
    expect(parsed.features.aiSlopScore).toBe(60);
    expect(parsed.systemSnapshot).toBeDefined();
    expect(parsed.provenanceMeta.sourceDomain).toBe("unsplash.com");
    expect(parsed.provenanceMeta.uploaderHash).toMatch(/^up_[0-9a-f]{16}$/);
    expect(parsed.filename).toBeUndefined();
    expect(parsed.query).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // 10. Active Learning Fatigue Budget & Offline Calibration Script Smoke Test
  // -------------------------------------------------------------------------
  it("activePromptQuestion fires only on borderline uncertain items and caps at 2 prompts per session", async () => {
    // Clear confident item -> no active prompt
    const crispAdj = await evaluateCandidateWithLearning(
      makeCandidate({ uid: "wh-crisp-0" }),
      makeReport({ sharpness: 0.96, aiSlopScore: 8 }),
    );
    expect(crispAdj.activeUncertainty).toBeLessThan(0.65);
    expect(crispAdj.activePromptQuestion).toBeUndefined();

    // Borderline items right on sharpnessMin (0.54) -> fires at most 2 prompts in a session
    const borderlineReport = makeReport({ sharpness: 0.55, aiSlopScore: 15 });
    const p1 = await evaluateCandidateWithLearning(makeCandidate({ uid: "wh-b-1" }), borderlineReport);
    const p2 = await evaluateCandidateWithLearning(makeCandidate({ uid: "wh-b-2" }), borderlineReport);
    const p3 = await evaluateCandidateWithLearning(makeCandidate({ uid: "wh-b-3" }), borderlineReport);

    expect(p1.activeUncertainty).toBeGreaterThanOrEqual(0.65);
    expect(p1.activePromptQuestion?.kind).toBe("sharpness");
    expect(p2.activePromptQuestion?.kind).toBe("sharpness");
    expect(p3.activePromptQuestion).toBeUndefined(); // Session budget of 2 exhausted
  });

  it("offline calibration clusters near-duplicate dHashes (<=8 bits) and enforces FPR <= 4% in CV", async () => {
    // SplitMix64 helper so distinct wallpapers have ~32-bit Hamming separation
    const splitMix64Hex = (seedVal: bigint): string => {
      const MASK = 0xffffffffffffffffn;
      let z = (seedVal + 0x9e3779b97f4a7c15n) & MASK;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
      z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK;
      z = (z ^ (z >> 31n)) & MASK;
      return z.toString(16).padStart(16, "0");
    };

    // Build 12 distinct clean photo clusters and 12 distinct defective photo clusters (with 1 near-dupe)
    const firstCleanHash = splitMix64Hex(1n);
    for (let i = 0; i < 12; i++) {
      const cleanHash = splitMix64Hex(BigInt(i + 1));
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-cal-clean-${i}` }),
        report: makeReport({
          dhash: cleanHash,
          sharpness: 0.85,
          blockinessRatio: 1.02,
          aiSlopScore: 14,
          kbPerMp: 260,
        }),
        reason: "great_wallpaper",
      });

      const badHash = splitMix64Hex(BigInt(i + 1001));
      await recordExplicitFeedback({
        candidate: makeCandidate({ uid: `wh-cal-bad-${i}` }),
        report: makeReport({
          dhash: badHash,
          sharpness: 0.48,
          blockinessRatio: 1.30,
          aiSlopScore: 76,
          kbPerMp: 40,
        }),
        reason: "ai_slop",
      });
    }

    // Add a near-duplicate exactly 2 bits away from firstCleanHash
    const nearDupHash = (BigInt(`0x${firstCleanHash}`) ^ 0x3n).toString(16).padStart(16, "0");
    await recordExplicitFeedback({
      candidate: makeCandidate({ uid: "wh-cal-clean-dup" }),
      report: makeReport({
        dhash: nearDupHash,
        sharpness: 0.84,
        blockinessRatio: 1.03,
        aiSlopScore: 15,
        kbPerMp: 250,
      }),
      reason: "great_wallpaper",
    });

    const exported = await exportCalibrationJsonl();
    const rows = exported.content
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    const clusters = clusterRowsByDhash(
      rows.map((row) => ({ row })),
      8,
    );
    expect(clusters.length).toBe(24); // 25 rows -> 24 clusters (1 near-duplicate merged!)

    const report = runOfflineCalibration(rows, { maxFpr: 0.04 });
    const photo = report.profiles.photo;
    expect(photo.sampleCount).toBe(25);
    expect(photo.folds).toBe(5);
    expect(photo.calibratedCvMetrics.fpr).toBeLessThanOrEqual(0.04);
    expect(photo.calibratedCvMetrics.recall).toBeGreaterThan(0.8);
    expect(photo.logisticCvRocAuc).toBeGreaterThan(0.9);
    expect(photo.logisticCvEce).toBeGreaterThanOrEqual(0);
    expect(photo.logisticCvEce).toBeLessThanOrEqual(1);

    // Direct replay helper also verifies exact event count in storage
    const storedEvents = await loadFeedbackEvents();
    expect(storedEvents).toHaveLength(25);
    const replayed = replayProfileThresholds("photo", storedEvents);
    expect(replayed.aiSlopMax).toBeLessThanOrEqual(DEFAULT_PROFILE_THRESHOLDS.photo.aiSlopMax);
  });
});
