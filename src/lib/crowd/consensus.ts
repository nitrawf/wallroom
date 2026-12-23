import type { CrowdSignalSummary } from "@/lib/types";

/** 97.5th percentile of standard normal distribution (two-sided 95% confidence). */
export const WILSON_Z_95 = 1.959963984540054;

export const CROWD_CONSENSUS_THRESHOLDS = {
  baseMinSessions: 5,
  baseMinSubnets: 3,
  entityMinDays: 2,
  standardAutoFilterAiLb95: 0.5,
  standardAutoFilterDefectLb95: 0.62,
  standardAutoCautionAiLb95: 0.32,
  standardAutoCautionDefectLb95: 0.42,
  canaryExifMinSessions: 8,
  canaryExifMinSubnets: 4,
  canaryExifAutoFilterAiLb95: 0.65,
  canaryExifAutoCautionDefectLb95: 0.58,
} as const;

export interface RawCrowdTally {
  key: string;
  aiVotes: number;
  lowTechVotes: number;
  cleanVotes: number;
  distinctSessions: number;
  distinctSubnets: number;
  distinctDays: number;
  hasVerifiedExif?: boolean;
  isEntityKey?: boolean;
}

const ENTITY_KEY_PREFIX_RE = /^(?:entity:)?(?:uploader|tag|domain):/i;

function nonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * Exact 95% Wilson score lower bound for a binomial proportion `positives / total`.
 * Clamped to `[0, 1]`; returns `0` whenever `total <= 0`.
 */
export function wilsonLowerBound95(positives: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }
  const n = total;
  const k = Math.max(0, Math.min(n, Number.isFinite(positives) ? positives : 0));
  const p = k / n;
  const z = WILSON_Z_95;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  const lb = (center - margin) / denom;
  if (!Number.isFinite(lb)) return 0;
  return Math.max(0, Math.min(1, lb));
}

/**
 * Evaluates raw anonymized crowd vote tallies against anti-Sybil quorums,
 * cross-day entity rules, Canary EXIF protections, and 95% Wilson lower bounds.
 */
export function evaluateCrowdConsensus(tally: RawCrowdTally): CrowdSignalSummary {
  const aiVotes = nonNegativeInt(tally.aiVotes);
  const lowTechVotes = nonNegativeInt(tally.lowTechVotes);
  const cleanVotes = nonNegativeInt(tally.cleanVotes);
  const distinctSessions = nonNegativeInt(tally.distinctSessions);
  const distinctSubnets = nonNegativeInt(tally.distinctSubnets);
  const distinctDays = nonNegativeInt(tally.distinctDays);

  const totalVotes = aiVotes + lowTechVotes + cleanVotes;
  const defectVotes = aiVotes + lowTechVotes;
  const wilsonAiLb95 = wilsonLowerBound95(aiVotes, totalVotes);
  const wilsonDefectLb95 = wilsonLowerBound95(defectVotes, totalVotes);

  const isEntity =
    tally.isEntityKey !== undefined
      ? Boolean(tally.isEntityKey)
      : ENTITY_KEY_PREFIX_RE.test(tally.key);
  const hasVerifiedExif = tally.hasVerifiedExif === true;

  const minSessions = hasVerifiedExif
    ? CROWD_CONSENSUS_THRESHOLDS.canaryExifMinSessions
    : CROWD_CONSENSUS_THRESHOLDS.baseMinSessions;
  const minSubnets = hasVerifiedExif
    ? CROWD_CONSENSUS_THRESHOLDS.canaryExifMinSubnets
    : CROWD_CONSENSUS_THRESHOLDS.baseMinSubnets;

  const baseQuorumMet = distinctSessions >= minSessions && distinctSubnets >= minSubnets;
  const entityDayQuorumMet =
    !isEntity || distinctDays >= CROWD_CONSENSUS_THRESHOLDS.entityMinDays;
  const quorumMet = baseQuorumMet && entityDayQuorumMet;

  let crowdAutoFilter = false;
  let crowdAutoCaution = false;
  let label: string | undefined;

  if (quorumMet) {
    if (hasVerifiedExif) {
      crowdAutoFilter =
        wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.canaryExifAutoFilterAiLb95;
      crowdAutoCaution =
        !crowdAutoFilter &&
        wilsonDefectLb95 >= CROWD_CONSENSUS_THRESHOLDS.canaryExifAutoCautionDefectLb95;

      if (crowdAutoFilter) {
        label = "Community flagged as AI-generated";
      } else if (crowdAutoCaution) {
        label =
          wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.canaryExifAutoCautionDefectLb95
            ? "Community caution — possible AI"
            : "Community caution — possible quality issue";
      }
    } else {
      crowdAutoFilter =
        wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoFilterAiLb95 ||
        wilsonDefectLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoFilterDefectLb95;
      crowdAutoCaution =
        !crowdAutoFilter &&
        (wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoCautionAiLb95 ||
          wilsonDefectLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoCautionDefectLb95);

      if (crowdAutoFilter) {
        label =
          wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoFilterAiLb95
            ? "Community flagged as AI-generated"
            : "Community flagged quality issue";
      } else if (crowdAutoCaution) {
        label =
          wilsonAiLb95 >= CROWD_CONSENSUS_THRESHOLDS.standardAutoCautionAiLb95
            ? "Community caution — possible AI"
            : "Community caution — possible quality issue";
      }
    }
  }

  return {
    key: tally.key,
    aiVotes,
    lowTechVotes,
    cleanVotes,
    totalVotes,
    distinctSessions,
    distinctSubnets,
    distinctDays,
    wilsonAiLb95,
    wilsonDefectLb95,
    crowdAutoCaution,
    crowdAutoFilter,
    ...(label ? { label } : {}),
  };
}
