import type {
  ExplicitFeedbackReason,
  FeedbackEventRecord,
  FeedbackFeatureSnapshot,
  ImplicitSignalKind,
  MediaProfile,
  RejectGateId,
} from "../types";
import { loadFeedbackEvents } from "../storage";

export interface CalibrationProvenanceMeta {
  provider: FeedbackEventRecord["provider"];
  hasCameraExif: boolean;
  isPreAi: boolean;
  isHumanJuried: boolean;
  sourceDomain?: string;
  uploaderHash?: string;
  tagCount: number;
}

export interface CalibrationJsonlRow {
  schemaVersion: 1;
  analyzerVersion: string;
  uid: string;
  mediaProfile: MediaProfile;
  dhash: string;
  features: FeedbackFeatureSnapshot;
  signalKind: "explicit" | ImplicitSignalKind;
  reason?: ExplicitFeedbackReason;
  rejectedByGate?: RejectGateId;
  zoom1to1Ms?: number;
  systemSnapshot: FeedbackEventRecord["systemSnapshot"];
  provenanceMeta: CalibrationProvenanceMeta;
}

/**
 * Deterministic 128-bit non-reversible hex hash (two independent 64-bit FNV-1a passes
 * with distinct seeds) for zero-PII anonymization in browser and Node without WebCrypto
 * async overhead or Node-only imports.
 */
export function anonymizeHash(input: string, salt: string): string {
  const text = `${salt}\u0000${input}`;
  const FNV_PRIME = 0x100000001b3n;
  const MASK_64 = 0xffffffffffffffffn;

  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;

  for (let i = 0; i < text.length; i++) {
    const c = BigInt(text.charCodeAt(i));
    h1 ^= c;
    h1 = (h1 * FNV_PRIME) & MASK_64;
    h2 ^= c + BigInt(i & 0xff);
    h2 = (h2 * FNV_PRIME) & MASK_64;
  }

  // Final avalanche mixing
  h1 ^= h1 >> 33n;
  h1 = (h1 * 0xff51afd7ed558ccdn) & MASK_64;
  h1 ^= h1 >> 33n;

  h2 ^= h2 >> 33n;
  h2 = (h2 * 0xc4ceb9fe1a85ec53n) & MASK_64;
  h2 ^= h2 >> 33n;

  return `${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
}

function looksLikeLocalOrPathUid(uid: string, provider: FeedbackEventRecord["provider"]): boolean {
  if (provider === "local") return true;
  if (!uid) return true;
  if (/^(local|upload|paste|file|blob)[:\-_/]/i.test(uid)) return true;
  if (/[\\/]|^[a-zA-Z]:/.test(uid)) return true;
  if (/\.(jpe?g|png|webp|bmp|tiff?|avif|heic)$/i.test(uid)) return true;
  return false;
}

function sanitizePublicDomain(raw?: string): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[\\]/.test(trimmed)) return undefined;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(withScheme).hostname.toLowerCase().replace(/^www\./, "");
    if (
      !host ||
      !host.includes(".") ||
      host === "localhost" ||
      host.endsWith(".local") ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ) {
      return undefined;
    }
    return host;
  } catch {
    return undefined;
  }
}

function sanitizeEventToCalibrationRow(ev: FeedbackEventRecord): CalibrationJsonlRow {
  const safeUid = looksLikeLocalOrPathUid(ev.uid, ev.provider)
    ? `local_${anonymizeHash(ev.uid, "wallroom:uid:v1").slice(0, 16)}`
    : ev.uid.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 64);

  const safeDomain =
    ev.provider !== "local" ? sanitizePublicDomain(ev.provenanceEntities?.sourceDomain) : undefined;
  const uploaderHash =
    ev.provenanceEntities?.uploader && ev.provenanceEntities.uploader.trim().length > 0
      ? `up_${anonymizeHash(
          `${ev.provider}:${ev.provenanceEntities.uploader.trim().toLowerCase()}`,
          "wallroom:uploader:v1",
        ).slice(0, 16)}`
      : undefined;

  const provenanceMeta: CalibrationProvenanceMeta = {
    provider: ev.provider,
    hasCameraExif: Boolean(ev.features.hasCameraExif),
    isPreAi: Boolean(ev.features.isPreAi),
    isHumanJuried: Boolean(ev.features.isHumanJuried),
    ...(safeDomain ? { sourceDomain: safeDomain } : {}),
    ...(uploaderHash ? { uploaderHash } : {}),
    tagCount: Array.isArray(ev.provenanceEntities?.tags)
      ? ev.provenanceEntities.tags.length
      : 0,
  };

  return {
    schemaVersion: ev.schemaVersion,
    analyzerVersion: ev.analyzerVersion,
    uid: safeUid,
    mediaProfile: ev.mediaProfile,
    dhash: (ev.dhash ?? "").trim().toLowerCase(),
    features: {
      ...ev.features,
      aiSubScores: { ...ev.features.aiSubScores },
    },
    signalKind: ev.signalKind,
    ...(ev.reason ? { reason: ev.reason } : {}),
    ...(ev.rejectedByGate ? { rejectedByGate: ev.rejectedByGate } : {}),
    ...(ev.zoom1to1Ms !== undefined ? { zoom1to1Ms: Math.round(ev.zoom1to1Ms) } : {}),
    systemSnapshot: { ...ev.systemSnapshot },
    provenanceMeta,
  };
}

/**
 * Serialize a list of FeedbackEventRecords into strictly zero-PII JSONL.
 * Strips local filenames, paths, titles, URLs, search queries, and raw usernames.
 */
export function serializeFeedbackEventsToJsonl(events: FeedbackEventRecord[]): {
  content: string;
  rowCount: number;
} {
  if (!Array.isArray(events) || events.length === 0) {
    return { content: "", rowCount: 0 };
  }
  const lines: string[] = [];
  for (const ev of events) {
    if (!ev || !ev.features) continue;
    const row = sanitizeEventToCalibrationRow(ev);
    lines.push(JSON.stringify(row));
  }
  return {
    content: lines.join("\n"),
    rowCount: lines.length,
  };
}

/**
 * Export all locally stored feedback events as a zero-PII calibration JSONL dataset.
 */
export async function exportCalibrationJsonl(): Promise<{
  filename: string;
  content: string;
  rowCount: number;
}> {
  const events = await loadFeedbackEvents();
  const { content, rowCount } = serializeFeedbackEventsToJsonl(events);
  const dateStamp = new Date().toISOString().slice(0, 10);
  return {
    filename: `wallroom-calibration-${dateStamp}.jsonl`,
    content,
    rowCount,
  };
}
