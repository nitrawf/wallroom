import type {
  CriticItemEvaluation,
  CriticRun,
  CriticRunGrades,
  CriticSanityMetrics,
  CriticVerdict,
} from "./types";

export function isRejectVerdict(v: CriticVerdict): boolean {
  return v === "reject_slop" || v === "reject_low_quality" || v === "reject_off_topic";
}

export function verdictLabel(v: CriticVerdict): string {
  switch (v) {
    case "keep":
      return "Keep";
    case "borderline":
      return "Borderline";
    case "reject_slop":
      return "Reject: AI Slop";
    case "reject_low_quality":
      return "Reject: Low Quality";
    case "reject_off_topic":
      return "Reject: Off-Topic";
  }
}

/**
 * Compute sanity & alignment metrics comparing Critic verdicts against Human ground-truth grades,
 * plus a direct benchmark against Wallroom's own pixel/forensics engine when available.
 */
export function computeCriticSanityMetrics(
  run: CriticRun,
  grades: CriticRunGrades | null | undefined,
): CriticSanityMetrics {
  const itemGrades = grades?.itemGrades ?? {};
  const engineBackfills = grades?.engineBackfills ?? {};
  const totalItems = run.items.length;

  let gradedItems = 0;
  let exactAgree = 0;
  let binaryAgree = 0;
  let wrongReasonCount = 0;

  // Binary confusion matrix (positive = "reject", negative = "accept" [keep | borderline])
  let tp = 0; // Critic reject, Human reject
  let tn = 0; // Critic accept, Human accept
  let fp = 0; // Critic reject, Human accept (Hallucination / Too Harsh)
  let fn = 0; // Critic accept, Human reject (Miss / Too Lenient)

  let engineAuditedGradedCount = 0;
  let engineBinaryAgree = 0;

  const byProfile: CriticSanityMetrics["byProfile"] = {};

  for (const item of run.items) {
    const g = itemGrades[item.id];
    if (!g) continue;
    gradedItems++;

    const profKey = item.resolvedProfile || "photo";
    if (!byProfile[profKey]) {
      byProfile[profKey] = { graded: 0, binaryAgree: 0, hallucinations: 0, misses: 0 };
    }
    byProfile[profKey].graded++;

    const criticRej = isRejectVerdict(item.critic.verdict);
    const humanRej = isRejectVerdict(g.humanVerdict);

    if (item.critic.verdict === g.humanVerdict && g.judgment === "agree") {
      exactAgree++;
    }
    if (g.judgment === "critic_wrong_reason") {
      wrongReasonCount++;
    }

    if (criticRej === humanRej) {
      binaryAgree++;
      byProfile[profKey].binaryAgree++;
      if (criticRej) tp++;
      else tn++;
    } else if (criticRej && !humanRej) {
      fp++;
      byProfile[profKey].hallucinations++;
    } else {
      fn++;
      byProfile[profKey].misses++;
    }

    const effectiveEngine = engineBackfills[item.id] ?? item.engine;
    if (effectiveEngine && effectiveEngine.status !== "unaudited") {
      engineAuditedGradedCount++;
      const engineRej = effectiveEngine.status === "rejected";
      if (engineRej === humanRej) {
        engineBinaryAgree++;
      }
    }
  }

  if (gradedItems === 0) {
    return {
      totalItems,
      gradedItems: 0,
      exactAgreementRate: null,
      binaryAgreementRate: null,
      cohensKappa: null,
      hallucinationRate: null,
      missRate: null,
      wrongReasonCount: 0,
      engineBinaryAgreementRate: null,
      engineAuditedGradedCount: 0,
      sanityLabel: "ungraded",
      byProfile,
    };
  }

  const po = binaryAgree / gradedItems;
  const criticPosRate = (tp + fp) / gradedItems;
  const criticNegRate = (tn + fn) / gradedItems;
  const humanPosRate = (tp + fn) / gradedItems;
  const humanNegRate = (tn + fp) / gradedItems;
  const pe = criticPosRate * humanPosRate + criticNegRate * humanNegRate;

  // Handle degenerate single-class agreement cleanly
  let cohensKappa: number;
  if (Math.abs(1 - pe) < 1e-9) {
    cohensKappa = po >= 0.9999 ? 1.0 : 0.0;
  } else {
    cohensKappa = (po - pe) / (1 - pe);
  }
  cohensKappa = Math.max(-1, Math.min(1, Math.round(cohensKappa * 1000) / 1000));

  const humanAccepted = tn + fp;
  const humanRejected = tp + fn;
  const hallucinationRate = humanAccepted > 0 ? fp / humanAccepted : 0;
  const missRate = humanRejected > 0 ? fn / humanRejected : 0;

  let sanityLabel: CriticSanityMetrics["sanityLabel"];
  if (gradedItems < 5) {
    sanityLabel = "needs_more_grades";
  } else if (po >= 0.8 && cohensKappa >= 0.6 && hallucinationRate <= 0.25 && missRate <= 0.25) {
    sanityLabel = "sane";
  } else if (po >= 0.65 && cohensKappa >= 0.35) {
    sanityLabel = "needs_calibration";
  } else {
    sanityLabel = "unreliable";
  }

  return {
    totalItems,
    gradedItems,
    exactAgreementRate: exactAgree / gradedItems,
    binaryAgreementRate: po,
    cohensKappa,
    hallucinationRate,
    missRate,
    wrongReasonCount,
    engineBinaryAgreementRate:
      engineAuditedGradedCount > 0 ? engineBinaryAgree / engineAuditedGradedCount : null,
    engineAuditedGradedCount,
    sanityLabel,
    byProfile,
  };
}

/**
 * Generates a structured Markdown calibration patch from human overrides on a Critic run.
 * Paste or feed this into `critic/rubric.md` to upgrade Critic v1 -> v2 with concrete few-shot rules.
 */
export function buildCalibrationPrompt(
  run: CriticRun,
  grades: CriticRunGrades | null | undefined,
): string {
  const metrics = computeCriticSanityMetrics(run, grades);
  const itemGrades = grades?.itemGrades ?? {};
  const uiGrades = grades?.uiGrades ?? {};

  const disagreements: Array<{
    item: CriticItemEvaluation;
    judgment: string;
    humanVerdict: CriticVerdict;
    note?: string;
  }> = [];

  for (const item of run.items) {
    const g = itemGrades[item.id];
    if (!g) continue;
    if (g.judgment !== "agree" || g.humanVerdict !== item.critic.verdict) {
      disagreements.push({
        item,
        judgment: g.judgment,
        humanVerdict: g.humanVerdict,
        note: g.note?.trim() || undefined,
      });
    }
  }

  const uiDisagreements = run.uiCritiques
    .map((u) => ({ ui: u, grade: uiGrades[u.id] }))
    .filter((x) => x.grade && x.grade.judgment !== "agree");

  const pct = (v: number | null) => (v === null ? "n/a" : `${Math.round(v * 100)}%`);

  const lines: string[] = [
    `## Calibration Patch From Run \`${run.runId}\` (${run.criticVersion} -> next version)`,
    ``,
    `- **Graded:** ${metrics.gradedItems}/${metrics.totalItems} wallpapers`,
    `- **Binary Agreement:** ${pct(metrics.binaryAgreementRate)} | **Exact Match:** ${pct(metrics.exactAgreementRate)} | **Cohen's κ:** ${metrics.cohensKappa ?? "n/a"}`,
    `- **Hallucination / Too-Harsh Rate:** ${pct(metrics.hallucinationRate)} | **Miss / Too-Lenient Rate:** ${pct(metrics.missRate)}`,
    `- **Sanity Verdict:** \`${metrics.sanityLabel}\``,
    ``,
  ];

  if (disagreements.length === 0 && uiDisagreements.length === 0) {
    lines.push("No disagreements recorded yet — grade more items or click Disagree where the Critic was wrong.");
    return lines.join("\n");
  }

  const tooHarsh = disagreements.filter((d) => d.judgment === "critic_too_harsh");
  const tooLenient = disagreements.filter((d) => d.judgment === "critic_too_lenient");
  const wrongReason = disagreements.filter((d) => d.judgment === "critic_wrong_reason");

  if (tooHarsh.length > 0) {
    lines.push(`### Stop False Alarms (${tooHarsh.length} cases where Critic was TOO HARSH)`);
    for (const d of tooHarsh) {
      lines.push(
        `- **[${d.item.resolvedProfile} | ${d.item.provider}] "${d.item.title}"** (query: \`${d.item.queryText || "(home)"}\`) — Critic said \`${d.item.critic.verdict}\` (${d.item.critic.flags.join(", ") || "no flags"}), Human ground truth: \`${d.humanVerdict}\`.${d.note ? ` Human note: "${d.note}"` : ""}`,
      );
    }
    lines.push("");
  }

  if (tooLenient.length > 0) {
    lines.push(`### Catch Missed Slop / Bad Wallpapers (${tooLenient.length} cases where Critic was TOO LENIENT)`);
    for (const d of tooLenient) {
      lines.push(
        `- **[${d.item.resolvedProfile} | ${d.item.provider}] "${d.item.title}"** (query: \`${d.item.queryText || "(home)"}\`) — Critic said \`${d.item.critic.verdict}\`, Human ground truth: \`${d.humanVerdict}\`.${d.note ? ` Human note: "${d.note}"` : ""}`,
      );
    }
    lines.push("");
  }

  if (wrongReason.length > 0) {
    lines.push(`### Fix Rationale / Attribution (${wrongReason.length} cases where Critic gave the WRONG REASON)`);
    for (const d of wrongReason) {
      lines.push(
        `- **[${d.item.resolvedProfile} | ${d.item.provider}] "${d.item.title}"** — Critic said \`${d.item.critic.verdict}\` ("${d.item.critic.rationale}"), Human verdict: \`${d.humanVerdict}\`.${d.note ? ` Human note: "${d.note}"` : ""}`,
      );
    }
    lines.push("");
  }

  if (uiDisagreements.length > 0) {
    lines.push(`### UI Critique Corrections (${uiDisagreements.length})`);
    for (const u of uiDisagreements) {
      lines.push(
        `- **${u.ui.label} (${u.ui.viewport})** — Critic said \`${u.ui.verdict}\`, Human: \`${u.grade!.judgment}\`.${u.grade!.note ? ` Note: "${u.grade!.note}"` : ""}`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
