"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Brain,
  CheckCircle2,
  Download,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  forgetEntity,
  getLearningSummary,
  resetProfileGate,
  resetTasteModels,
  setEntityTrust,
  setLearningPaused,
  wipeAllLearning,
  type LearningSummary,
} from "@/lib/learning/engine";
import { exportCalibrationJsonl } from "@/lib/learning/exportDataset";
import type { CalibratableGateId, MediaProfile } from "@/lib/types";

interface LearningInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  onModelChanged: () => void;
  onNotify: (msg: string) => void;
}

const PROFILE_TABS: Array<{ id: MediaProfile; label: string }> = [
  { id: "photo", label: "Photos" },
  { id: "anime", label: "Anime" },
  { id: "art", label: "Fine Art" },
  { id: "digital", label: "Digital / 3D" },
];

const GATE_LABELS: Record<
  CalibratableGateId,
  { label: string; format: (v: number) => string }
> = {
  sharpnessMin: { label: "Sharpness Floor", format: (v) => `${v.toFixed(2)}×` },
  blockinessMax: { label: "JPEG Blockiness Cap", format: (v) => `${v.toFixed(2)}` },
  aiSlopMax: { label: "Synthetic Slop Cap", format: (v) => `${Math.round(v)}` },
  kbPerMpMin: { label: "JPEG Density Floor", format: (v) => `${Math.round(v)} KB/MP` },
};

export function LearningInspectorDrawer({
  open,
  onClose,
  onModelChanged,
  onNotify,
}: LearningInspectorDrawerProps) {
  const [summary, setSummary] = useState<LearningSummary | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<MediaProfile>("photo");
  const [exporting, setExporting] = useState(false);

  const refresh = useCallback(async () => {
    const s = await getLearningSummary();
    setSummary(s);
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, refresh]);

  if (!open) return null;

  const activeProf = summary?.profiles[selectedProfile];

  const handleExport = async () => {
    setExporting(true);
    try {
      const { filename, content, rowCount } = await exportCalibrationJsonl();
      if (rowCount === 0) {
        onNotify("No feedback events recorded yet to export.");
        return;
      }
      const blob = new Blob([content], { type: "application/x-ndjson" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      onNotify(`Exported ${rowCount} anonymized records to ${filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="What Wallroom Learned"
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-[460px] flex-col border-l border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                What Wallroom Learned
              </h2>
              <p className="text-[11px] text-[var(--ink-muted)]">
                100% local in your browser · technical gates isolated from taste
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close learning inspector"
            className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {summary && (
            <>
              {/* Overview & Pause Control */}
              <div className="flex items-center justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-3">
                <div className="space-y-0.5">
                  <div className="font-mono-tabular text-xs font-medium text-[var(--ink-primary)]">
                    {summary.totalFeedback} feedback signals · {summary.totalPairwise} pairwise prefs
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {summary.paused
                      ? "Learning paused — baseline thresholds active"
                      : "Adapting thresholds, taste ranking & uploader reputation"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLearningPaused(!summary.paused);
                    void refresh();
                    onModelChanged();
                  }}
                  className={`flex shrink-0 items-center gap-1.5 rounded-[5px] border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    summary.paused
                      ? "border-[var(--warn)]/60 bg-[var(--warn)]/15 text-[var(--warn)]"
                      : "border-[var(--border-strong)] bg-[var(--bg-raised)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {summary.paused ? (
                    <>
                      <Play className="h-3 w-3" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3 w-3" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
              </div>

              {/* Profile Tabs */}
              <div className="space-y-3">
                <div className="grid grid-cols-4 gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-0.5 text-xs">
                  {PROFILE_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedProfile(t.id)}
                      className={`rounded-[4px] py-1 text-[11px] font-medium transition-colors ${
                        selectedProfile === t.id
                          ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {activeProf && (
                  <>
                    {/* Calibrated Technical Gates */}
                    <div className="space-y-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
                          Technical Quality Gates
                        </span>
                        <span className="font-mono-tabular text-[var(--ink-muted)]">
                          {Math.round(activeProf.techN)} tech signals
                        </span>
                      </div>
                      <div className="space-y-2">
                        {(Object.keys(GATE_LABELS) as CalibratableGateId[]).map((gateId) => {
                          const meta = GATE_LABELS[gateId];
                          const defVal = activeProf.defaultThresholds[gateId];
                          const curVal = activeProf.learnedThresholds[gateId];
                          const changed = Math.abs(curVal - defVal) > 0.005;
                          return (
                            <div
                              key={gateId}
                              className="flex items-center justify-between gap-2 rounded-[4px] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs"
                            >
                              <span className="text-[var(--ink-secondary)]">
                                {meta.label}
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-tabular text-[11px] text-[var(--ink-primary)]">
                                  {changed ? (
                                    <>
                                      <span className="text-[var(--ink-muted)] line-through">
                                        {meta.format(defVal)}
                                      </span>{" "}
                                      →{" "}
                                      <span className="text-[var(--accent)]">
                                        {meta.format(curVal)}
                                      </span>
                                    </>
                                  ) : (
                                    meta.format(curVal)
                                  )}
                                </span>
                                {changed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void resetProfileGate(selectedProfile, gateId).then(() => {
                                        void refresh();
                                        onModelChanged();
                                        onNotify(`Reset ${meta.label}`);
                                      });
                                    }}
                                    className="text-[var(--ink-muted)] hover:text-[var(--accent)]"
                                    title="Reset gate to default"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Taste Tendencies */}
                    <div className="space-y-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
                          Learned Taste Tendencies
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-[var(--ink-muted)]">
                            {Math.round(activeProf.tasteN)} signals
                          </span>
                          {activeProf.tasteN > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                void resetTasteModels().then(() => {
                                  void refresh();
                                  onModelChanged();
                                  onNotify("Reset taste ranking weights");
                                });
                              }}
                              className="text-[10px] text-[var(--accent)] hover:underline"
                            >
                              Reset Taste
                            </button>
                          )}
                        </div>
                      </div>

                      {activeProf.topTasteTendencies.length === 0 ? (
                        <p className="text-[11px] text-[var(--ink-muted)]">
                          Download, save, or rate a few wallpapers in this category to teach Wallroom your aesthetic preferences (±12 pt soft rerank).
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {activeProf.topTasteTendencies.map((t) => (
                            <span
                              key={t.featureKey}
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
                                t.delta >= 0
                                  ? "border-[var(--ok)]/40 bg-[var(--ok-dim)] text-[var(--ok)]"
                                  : "border-[var(--warn)]/40 bg-[var(--warn)]/10 text-[var(--warn)]"
                              }`}
                            >
                              <span className="font-mono-tabular">
                                {t.delta >= 0 ? "+" : ""}
                                {t.delta.toFixed(1)}
                              </span>
                              <span>{t.label}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Uploader / Tag / Domain Reputation Memory */}
              <div className="space-y-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
                    Uploader & Tag Reputation ({summary.entities.length})
                  </span>
                </div>

                {summary.entities.length === 0 ? (
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Repeat AI uploaders and source domains appear here as you flag AI slop or download clean originals.
                  </p>
                ) : (
                  <div className="max-h-52 space-y-1.5 overflow-y-auto">
                    {summary.entities.slice(0, 20).map((ent) => (
                      <div
                        key={ent.entityKey}
                        className="flex items-center justify-between gap-2 rounded-[4px] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-[var(--bg-recessed)] px-1 font-mono-tabular text-[9px] text-[var(--ink-muted)] uppercase">
                              {ent.kind}
                            </span>
                            <span className="truncate font-medium text-[var(--ink-primary)]">
                              {ent.displayName}
                            </span>
                          </div>
                          <div className="font-mono-tabular text-[10px] text-[var(--ink-muted)]">
                            {ent.aiSlopWeight.toFixed(1)} AI · {ent.cleanWeight.toFixed(1)} clean
                            {ent.userPinnedTrust ? ` · ${ent.userPinnedTrust}` : ""}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const next =
                                ent.userPinnedTrust === "trusted" ? undefined : "trusted";
                              void setEntityTrust(ent.entityKey, next).then(() => {
                                void refresh();
                                onModelChanged();
                              });
                            }}
                            className={`rounded p-1 ${
                              ent.userPinnedTrust === "trusted"
                                ? "bg-[var(--ok-dim)] text-[var(--ok)]"
                                : "text-[var(--ink-muted)] hover:text-[var(--ok)]"
                            }`}
                            title="Trust uploader/tag"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next =
                                ent.userPinnedTrust === "muted" ? undefined : "muted";
                              void setEntityTrust(ent.entityKey, next).then(() => {
                                void refresh();
                                onModelChanged();
                              });
                            }}
                            className={`rounded p-1 ${
                              ent.userPinnedTrust === "muted"
                                ? "bg-[var(--danger-dim)] text-[var(--danger)]"
                                : "text-[var(--ink-muted)] hover:text-[var(--danger)]"
                            }`}
                            title="Mute / auto-filter uploader"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void forgetEntity(ent.entityKey).then(() => {
                                void refresh();
                                onModelChanged();
                              });
                            }}
                            className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                            title="Forget entity history"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer Actions: Export JSONL & Wipe */}
        <div className="space-y-2 border-t border-[var(--border-hairline)] bg-[var(--bg-recessed)] p-4">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="flex w-full items-center justify-center gap-2 rounded-[6px] border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-3 py-2 text-xs font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20 disabled:opacity-50"
          >
            {exporting ? (
              <CheckCircle2 className="h-3.5 w-3.5 animate-pulse" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>Export Anonymized Calibration Dataset (JSONL)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void wipeAllLearning().then(() => {
                void refresh();
                onModelChanged();
                onNotify("Wiped all learned weights, thresholds & reputation data");
              });
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11px] text-[var(--ink-muted)] hover:border-[var(--danger)]/50 hover:text-[var(--danger)]"
          >
            <Trash2 className="h-3 w-3" />
            <span>Wipe All Learned Data</span>
          </button>
        </div>
      </div>
    </div>
  );
}
