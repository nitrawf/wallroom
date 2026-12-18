import { describe, expect, it } from "vitest";
import { buildCalibrationPrompt, computeCriticSanityMetrics } from "@/lib/critic/metrics";
import type { CriticItemEvaluation, CriticRun, CriticRunGrades } from "@/lib/critic/types";

function makeItem(
  id: string,
  criticVerdict: CriticItemEvaluation["critic"]["verdict"],
  engineStatus: "verified" | "rejected" | "unaudited" = "verified",
  profile: "photo" | "anime" | "art" | "digital" = "photo",
): CriticItemEvaluation {
  return {
    id,
    queryId: "q1",
    queryLabel: "Test Query",
    queryText: "misty mountains",
    requestedProfile: profile,
    resolvedProfile: profile,
    rank: 1,
    uid: `wh-${id}`,
    provider: "wallhaven",
    title: `Sample ${id}`,
    resolutionHint: "3840x2160",
    assetFile: `${id}.jpg`,
    engine: { status: engineStatus, preScore: 85 },
    critic: {
      verdict: criticVerdict,
      scores: { authenticity: 4, wallpaperUsability: 4, queryMatch: 4, technicalSharpness: 4 },
      flags: criticVerdict === "reject_slop" ? ["ai_waxy_texture"] : [],
      rationale: "Test rationale",
      confidence: 0.85,
    },
  };
}

function makeRun(items: CriticItemEvaluation[]): CriticRun {
  return {
    runId: "run-test-001",
    criticVersion: "v1",
    rubricVersion: "v1",
    createdAt: "2026-12-18T16:00:00Z",
    overallScore: 7.5,
    executiveSummary: "Test run",
    topDefects: [],
    querySummaries: [],
    items,
    uiCritiques: [],
  };
}

describe("Critic sanity metrics & calibration prompt", () => {
  it("reports ungraded cleanly when zero grades exist", () => {
    const run = makeRun([makeItem("1", "keep"), makeItem("2", "reject_slop")]);
    const m = computeCriticSanityMetrics(run, null);
    expect(m.sanityLabel).toBe("ungraded");
    expect(m.gradedItems).toBe(0);
    expect(m.cohensKappa).toBeNull();
  });

  it("classifies a high-agreement critic as sane with strong Cohen's kappa and engine comparison", () => {
    const run = makeRun([
      makeItem("1", "keep", "verified", "photo"),
      makeItem("2", "keep", "verified", "anime"),
      makeItem("3", "borderline", "verified", "art"),
      makeItem("4", "reject_slop", "verified", "photo"),
      makeItem("5", "reject_low_quality", "rejected", "digital"),
      makeItem("6", "reject_off_topic", "verified", "anime"),
    ]);
    const grades: CriticRunGrades = {
      runId: run.runId,
      updatedAt: "2026-12-18T16:10:00Z",
      itemGrades: {
        "1": { itemId: "1", judgment: "agree", humanVerdict: "keep", gradedAt: "2026-12-18T16:10:00Z" },
        "2": { itemId: "2", judgment: "agree", humanVerdict: "keep", gradedAt: "2026-12-18T16:10:00Z" },
        "3": { itemId: "3", judgment: "agree", humanVerdict: "borderline", gradedAt: "2026-12-18T16:10:00Z" },
        "4": { itemId: "4", judgment: "agree", humanVerdict: "reject_slop", gradedAt: "2026-12-18T16:10:00Z" },
        "5": { itemId: "5", judgment: "agree", humanVerdict: "reject_low_quality", gradedAt: "2026-12-18T16:10:00Z" },
        "6": { itemId: "6", judgment: "agree", humanVerdict: "reject_off_topic", gradedAt: "2026-12-18T16:10:00Z" },
      },
      uiGrades: {},
    };

    const m = computeCriticSanityMetrics(run, grades);
    expect(m.sanityLabel).toBe("sane");
    expect(m.binaryAgreementRate).toBe(1);
    expect(m.exactAgreementRate).toBe(1);
    expect(m.cohensKappa).toBe(1);
    expect(m.hallucinationRate).toBe(0);
    expect(m.missRate).toBe(0);
    // Wallroom engine agreed on 4/6 (verified 1,2,3 + rejected 5; missed slop 4 and off-topic 6)
    expect(m.engineAuditedGradedCount).toBe(6);
    expect(m.engineBinaryAgreementRate).toBeCloseTo(4 / 6, 4);
  });

  it("flags an over-harsh hallucinating critic as unreliable and builds actionable calibration patch", () => {
    const run = makeRun([
      makeItem("1", "reject_slop", "verified", "anime"),
      makeItem("2", "reject_slop", "verified", "anime"),
      makeItem("3", "reject_slop", "verified", "photo"),
      makeItem("4", "keep", "verified", "photo"),
      makeItem("5", "keep", "verified", "digital"),
    ]);
    const grades: CriticRunGrades = {
      runId: run.runId,
      updatedAt: "2026-12-18T16:15:00Z",
      itemGrades: {
        "1": {
          itemId: "1",
          judgment: "critic_too_harsh",
          humanVerdict: "keep",
          note: "Real Makoto Shinkai style cel art, not AI",
          gradedAt: "2026-12-18T16:15:00Z",
        },
        "2": {
          itemId: "2",
          judgment: "critic_too_harsh",
          humanVerdict: "keep",
          note: "Clean hand-drawn anime background",
          gradedAt: "2026-12-18T16:15:00Z",
        },
        "3": {
          itemId: "3",
          judgment: "agree",
          humanVerdict: "reject_slop",
          gradedAt: "2026-12-18T16:15:00Z",
        },
        "4": {
          itemId: "4",
          judgment: "critic_too_lenient",
          humanVerdict: "reject_low_quality",
          note: "Visibly soft 1080p upscale",
          gradedAt: "2026-12-18T16:15:00Z",
        },
        "5": {
          itemId: "5",
          judgment: "agree",
          humanVerdict: "keep",
          gradedAt: "2026-12-18T16:15:00Z",
        },
      },
      uiGrades: {},
    };

    const m = computeCriticSanityMetrics(run, grades);
    expect(m.sanityLabel).toBe("unreliable");
    expect(m.hallucinationRate).toBeCloseTo(2 / 3, 4);
    expect(m.missRate).toBeCloseTo(1 / 2, 4);

    const prompt = buildCalibrationPrompt(run, grades);
    expect(prompt).toContain("Stop False Alarms (2 cases where Critic was TOO HARSH)");
    expect(prompt).toContain("Real Makoto Shinkai style cel art, not AI");
    expect(prompt).toContain("Catch Missed Slop / Bad Wallpapers (1 cases where Critic was TOO LENIENT)");
    expect(prompt).toContain("Visibly soft 1080p upscale");
  });
});
