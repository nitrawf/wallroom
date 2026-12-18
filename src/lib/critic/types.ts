import type { MediaProfile, ProviderId, QualityReport, ProvenanceInfo } from "@/lib/types";

export type CriticVerdict =
  | "keep"
  | "borderline"
  | "reject_slop"
  | "reject_low_quality"
  | "reject_off_topic";

export type CriticFlag =
  | "ai_waxy_texture"
  | "ai_melted_details"
  | "ai_hyper_symmetry"
  | "ai_hdr_slop"
  | "upscaled_soft"
  | "jpeg_artifacts"
  | "gradient_banding"
  | "watermark_or_text"
  | "museum_frame_border"
  | "cluttered_for_icons"
  | "awkward_crop"
  | "off_topic_query"
  | "cosplay_or_photo_leak"
  | "low_effort_logo_slab"
  | "overexposed_glare";

export interface CriticSubScores {
  authenticity: number; // 1..5
  wallpaperUsability: number; // 1..5
  queryMatch: number; // 1..5
  technicalSharpness: number; // 1..5
}

export interface CriticEngineSnapshot {
  status: "verified" | "rejected" | "unaudited";
  preScore: number;
  humanQualityScore?: number;
  aiSlopScore?: number;
  sharpness?: number;
  blockinessRatio?: number;
  bandingIndex?: number;
  kbPerMp?: number | null;
  verdict?: QualityReport["verdict"];
  rejectReason?: string;
  rejectedByGate?: QualityReport["rejectedByGate"];
  mediaProfile?: MediaProfile;
}

export interface CriticItemEvaluation {
  id: string;
  queryId: string;
  queryLabel: string;
  queryText: string;
  requestedProfile: string;
  resolvedProfile: MediaProfile;
  rank: number;
  uid: string;
  provider: ProviderId;
  title: string;
  resolutionHint: string;
  width?: number;
  height?: number;
  sourceUrl?: string;
  assetFile: string; // filename under .critic/runs/<runId>/assets/
  rawAssetFile?: string; // full-res asset for 1:1 zoom & live worker audit
  provenance?: ProvenanceInfo;
  engine: CriticEngineSnapshot;
  critic: {
    verdict: CriticVerdict;
    scores: CriticSubScores;
    flags: string[];
    rationale: string;
    confidence: number; // 0..1
  };
}

export interface CriticUiEvaluation {
  id: string;
  label: string;
  url: string;
  viewport: string;
  assetFile: string;
  verdict: "pass" | "needs_polish" | "fail";
  score: number; // 1..5
  issues: string[];
  rationale: string;
}

export interface CriticRun {
  runId: string;
  criticVersion: string;
  rubricVersion: string;
  createdAt: string;
  modelNote?: string;
  overallScore: number; // 0..10
  executiveSummary: string;
  topDefects: Array<{
    severity: "P0" | "P1" | "P2";
    category: "algorithm" | "discovery" | "ui" | "pipeline";
    title: string;
    detail: string;
  }>;
  querySummaries: Array<{
    queryId: string;
    label: string;
    totalReturned: number;
    elapsedMs: number;
    warnings: string[];
    resolvedMediaProfile?: string;
    enabledProviders?: string[];
  }>;
  items: CriticItemEvaluation[];
  uiCritiques: CriticUiEvaluation[];
}

export type HumanJudgment =
  | "agree"
  | "critic_too_harsh"
  | "critic_too_lenient"
  | "critic_wrong_reason";

export interface HumanItemGrade {
  itemId: string;
  judgment: HumanJudgment;
  humanVerdict: CriticVerdict;
  note?: string;
  gradedAt: string;
}

export interface HumanUiGrade {
  uiId: string;
  judgment: "agree" | "critic_too_harsh" | "critic_too_lenient";
  note?: string;
  gradedAt: string;
}

export interface CriticRunGrades {
  runId: string;
  updatedAt: string;
  itemGrades: Record<string, HumanItemGrade>;
  uiGrades: Record<string, HumanUiGrade>;
  engineBackfills?: Record<string, CriticEngineSnapshot>;
}

export interface CriticSanityMetrics {
  totalItems: number;
  gradedItems: number;
  exactAgreementRate: number | null; // 0..1 (5-class exact verdict match)
  binaryAgreementRate: number | null; // 0..1 (keep/borderline vs reject_*)
  cohensKappa: number | null; // -1..1 (binary keep-vs-reject kappa)
  hallucinationRate: number | null; // 0..1 (critic rejected, human said keep/borderline)
  missRate: number | null; // 0..1 (critic kept, human rejected)
  wrongReasonCount: number;
  engineBinaryAgreementRate: number | null; // Wallroom engine vs human on audited & graded items
  engineAuditedGradedCount: number;
  sanityLabel: "ungraded" | "needs_more_grades" | "unreliable" | "needs_calibration" | "sane";
  byProfile: Record<
    string,
    {
      graded: number;
      binaryAgree: number;
      hallucinations: number;
      misses: number;
    }
  >;
}

export interface CriticRunListEntry {
  runId: string;
  criticVersion: string;
  rubricVersion: string;
  createdAt: string;
  overallScore: number;
  itemCount: number;
  uiCount: number;
  gradedCount: number;
  binaryAgreementRate: number | null;
  cohensKappa: number | null;
  sanityLabel: CriticSanityMetrics["sanityLabel"];
}
