"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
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
import {
  fetchCrowdStatus,
  isCrowdShieldEnabled,
  setCrowdShieldEnabled,
} from "@/lib/crowd/crowdClient";
import {
  getMlRuntimeState,
  loadMlPrefs,
  preloadDinoEmbeddings,
  preloadMlVision,
  saveMlPrefs,
  subscribeMlState,
  unloadMlWorker,
  type MlPrefs,
  type MlRuntimeState,
} from "@/lib/ml/mlClient";
import { clearMlEmbeddings, loadAllMlEmbeddings } from "@/lib/storage";
import type { CalibratableGateId, MediaProfile } from "@/lib/types";

export interface LearningInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  onModelChanged: () => void;
  onNotify: (msg: string) => void;
}

const PROFILE_TABS: Array<{ id: MediaProfile; label: string }> = [
  { id: "photo", label: "Photography" },
  { id: "anime", label: "Anime" },
  { id: "art", label: "Fine Art" },
  { id: "digital", label: "Digital & 3D" },
];

const GATE_LABELS: Record<
  CalibratableGateId,
  { label: string; format: (v: number) => string }
> = {
  sharpnessMin: { label: "Sharpness floor", format: (v) => `${v.toFixed(2)}×` },
  blockinessMax: { label: "Compression limit", format: (v) => `${v.toFixed(2)}` },
  aiSlopMax: { label: "Synthetic filter", format: (v) => `${Math.round(v)}` },
  kbPerMpMin: { label: "Detail density", format: (v) => `${Math.round(v)} KB/MP` },
};

export function LearningInspectorDrawer({
  open,
  onClose,
  onModelChanged,
  onNotify,
}: LearningInspectorDrawerProps) {
  const [summary, setSummary] = useState<LearningSummary | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<MediaProfile>("photo");
  const [thresholdsOpen, setThresholdsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [mlPrefs, setMlPrefs] = useState<MlPrefs>(() => loadMlPrefs());
  const [mlRuntime, setMlRuntime] = useState<MlRuntimeState>(() => getMlRuntimeState());
  const [embeddingCount, setEmbeddingCount] = useState(0);
  const [crowdEnabled, setCrowdEnabled] = useState(false);
  const [crowdBackendStatus, setCrowdBackendStatus] = useState<{
    enabled: boolean;
    mode: string;
  } | null>(null);
  const [entered, setEntered] = useState(false);

  const refresh = useCallback(async () => {
    const [s, embs] = await Promise.all([
      getLearningSummary(),
      loadAllMlEmbeddings().catch(() => []),
    ]);
    setSummary(s);
    setEmbeddingCount(embs.length);
  }, []);

  useEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => setEntered(true));
    setConfirmClearAll(false);
    setMlPrefs(loadMlPrefs());
    setMlRuntime(getMlRuntimeState());
    setCrowdEnabled(isCrowdShieldEnabled());
    void refresh();
    void fetchCrowdStatus().then(setCrowdBackendStatus).catch(() => {});
    const unsub = subscribeMlState(setMlRuntime);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      unsub();
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, refresh]);

  if (!open) return null;

  const activeProf = summary?.profiles[selectedProfile];

  const handleExport = async () => {
    setExporting(true);
    try {
      const { filename, content, rowCount } = await exportCalibrationJsonl();
      if (rowCount === 0) {
        onNotify("No saved preferences to export yet.");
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
      onNotify(
        `Exported ${rowCount} anonymized ${rowCount === 1 ? "record" : "records"} to ${filename}`
      );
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
      aria-label="Your Taste"
      className={`fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[3px] transition-opacity duration-200 motion-reduce:transition-none ${
        entered ? "opacity-100" : "opacity-0"
      }`}
      onClick={onClose}
    >
      <div
        className={`flex h-full w-full max-w-[440px] flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-recessed)] text-[var(--ink-primary)] shadow-[var(--popover-shadow)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          entered ? "translate-x-0 opacity-100" : "translate-x-6 opacity-0"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-4 pt-[max(1.25rem,env(safe-area-inset-top))] pb-4 sm:px-6 sm:py-5">
          <div className="space-y-1">
            <h2 className="font-serif text-[22px] leading-tight font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
              Your Taste
            </h2>
            <p className="text-[12px] text-[var(--ink-muted)]">
              Stored locally on this device · adapts quietly as you save and hide.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Your Taste drawer"
            className="wr-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] sm:h-8 sm:w-8 sm:rounded-[5px]"
          >
            <X className="h-4 w-4" strokeWidth={1.65} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
          {summary && (
            <>
              {/* Overview & Pause Control */}
              <div className="flex items-center justify-between gap-3 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                    <span className="font-mono-tabular">{summary.totalFeedback}</span>{" "}
                    {summary.totalFeedback === 1 ? "preference" : "preferences"} noted
                  </div>
                  <div className="text-[11.5px] text-[var(--ink-muted)]">
                    {summary.paused
                      ? "Paused — showing default gallery order"
                      : "Shaping your For You mix and rankings"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLearningPaused(!summary.paused);
                    void refresh();
                    onModelChanged();
                  }}
                  className={`wr-press flex shrink-0 items-center gap-1.5 rounded-[5px] border px-3 py-1.5 text-[12px] font-medium ${
                    summary.paused
                      ? "border-[var(--warn)]/45 bg-[var(--warn)]/10 text-[var(--warn)]"
                      : "border-[var(--border-subtle)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-visible)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {summary.paused ? (
                    <>
                      <Play className="h-3 w-3" strokeWidth={1.75} />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3 w-3" strokeWidth={1.75} />
                      <span>Pause</span>
                    </>
                  )}
                </button>
              </div>

              {/* Unboxed Typographic Profile Tabs */}
              <div className="space-y-4">
                <div className="scrollbar-none flex items-center gap-5 overflow-x-auto border-b border-[var(--border-subtle)]">
                  {PROFILE_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedProfile(t.id)}
                      className={`wr-press-sm -mb-px shrink-0 whitespace-nowrap border-b-[1.5px] pb-2.5 text-[12.5px] font-medium transition-colors ${
                        selectedProfile === t.id
                          ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                          : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {activeProf && (
                  <div className="space-y-4">
                    {/* What You Gravitate Toward */}
                    <div className="space-y-2.5">
                      <div className="flex items-baseline justify-between">
                        <span className="text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                          Affinities
                        </span>
                        <div className="flex items-center gap-3">
                          {activeProf.tasteN > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                void resetTasteModels().then(() => {
                                  void refresh();
                                  onModelChanged();
                                  onNotify("Reset taste preferences");
                                });
                              }}
                              className="wr-press-sm text-[11px] text-[var(--ink-muted)] underline-offset-4 transition-colors hover:text-[var(--accent-brass)] hover:underline"
                              title="Reset learned taste across all categories"
                            >
                              Reset all
                            </button>
                          )}
                        </div>
                      </div>

                      {activeProf.topTasteTendencies.length === 0 ? (
                        <p className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                          Save, download, or hide a few wallpapers here so Wallroom can learn the light, color, and mood you return to.
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {activeProf.topTasteTendencies.map((t) => (
                            <span
                              key={t.featureKey}
                              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11.5px] ${
                                t.delta >= 0
                                  ? "border-[var(--ok)]/30 bg-[var(--ok-dim)] text-[var(--ok)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)]"
                              }`}
                            >
                              <span className="font-mono-tabular text-[11px] opacity-80">
                                {t.delta >= 0 ? "+" : ""}
                                {t.delta.toFixed(1)}
                              </span>
                              <span>{t.label}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Collapsible Fine-Grained Quality Thresholds */}
                    <div className="border-t border-[var(--border-subtle)] pt-3">
                      <button
                        type="button"
                        aria-expanded={thresholdsOpen}
                        onClick={() => setThresholdsOpen((v) => !v)}
                        className="wr-press-sm flex w-full items-center justify-between py-1 text-left text-[12px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                      >
                        <span>Quality thresholds</span>
                        <ChevronRight
                          className={`h-3.5 w-3.5 text-[var(--ink-muted)] transition-transform duration-200 ${
                            thresholdsOpen ? "rotate-90 text-[var(--ink-primary)]" : ""
                          }`}
                          strokeWidth={1.7}
                        />
                      </button>

                      {thresholdsOpen && (
                        <div className="mt-2.5 space-y-1.5">
                          {(Object.keys(GATE_LABELS) as CalibratableGateId[]).map((gateId) => {
                            const meta = GATE_LABELS[gateId];
                            const defVal = activeProf.defaultThresholds[gateId];
                            const curVal = activeProf.learnedThresholds[gateId];
                            const changed = Math.abs(curVal - defVal) > 0.005;
                            return (
                              <div
                                key={gateId}
                                className="flex items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12px]"
                              >
                                <span className="text-[var(--ink-secondary)]">
                                  {meta.label}
                                </span>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono-tabular text-[11.5px] text-[var(--ink-primary)]">
                                    {changed ? (
                                      <>
                                        <span className="text-[var(--ink-muted)] line-through">
                                          {meta.format(defVal)}
                                        </span>{" "}
                                        →{" "}
                                        <span className="text-[var(--accent-brass)]">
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
                                          onNotify(`Reset ${meta.label.toLowerCase()}`);
                                        });
                                      }}
                                      aria-label={`Reset ${meta.label}`}
                                      className="wr-press-sm text-[var(--ink-muted)] transition-colors hover:text-[var(--accent-brass)]"
                                      title="Reset to default"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Trusted & Muted Creators / Tags */}
              <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                    Sources &amp; Tags
                  </span>
                  {summary.entities.length > 0 && (
                    <span className="font-mono-tabular text-[11px] text-[var(--ink-muted)]">
                      {summary.entities.length}
                    </span>
                  )}
                </div>

                {summary.entities.length === 0 ? (
                  <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    Creators, sources, and tags you favor or mute appear here automatically.
                  </p>
                ) : (
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                    {summary.entities.slice(0, 20).map((ent) => (
                      <div
                        key={ent.entityKey}
                        className="flex items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular text-[10px] text-[var(--ink-muted)] uppercase">
                              {ent.kind}
                            </span>
                            <span className="truncate font-medium text-[var(--ink-primary)]">
                              {ent.displayName}
                            </span>
                          </div>
                          <div className="font-mono-tabular text-[10.5px] text-[var(--ink-muted)]">
                            {ent.cleanWeight.toFixed(1)} kept · {ent.aiSlopWeight.toFixed(1)} flagged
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
                            aria-label={`Trust ${ent.displayName}`}
                            className={`wr-press-sm rounded p-1.5 transition-colors ${
                              ent.userPinnedTrust === "trusted"
                                ? "bg-[var(--ok-dim)] text-[var(--ok)]"
                                : "text-[var(--ink-muted)] hover:text-[var(--ok)]"
                            }`}
                            title="Trust source or tag"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.7} />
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
                            aria-label={`Mute ${ent.displayName}`}
                            className={`wr-press-sm rounded p-1.5 transition-colors ${
                              ent.userPinnedTrust === "muted"
                                ? "bg-[var(--danger-dim)] text-[var(--danger)]"
                                : "text-[var(--ink-muted)] hover:text-[var(--danger)]"
                            }`}
                            title="Mute source or tag"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.7} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void forgetEntity(ent.entityKey).then(() => {
                                void refresh();
                                onModelChanged();
                              });
                            }}
                            aria-label={`Forget ${ent.displayName}`}
                            className="wr-press-sm rounded p-1.5 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
                            title="Forget"
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={1.7} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Phase 5: Opt-In On-Device ML Vision, DINOv2 & Community AI Shield */}
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                <span className="block text-[11px] font-medium tracking-[0.04em] text-[var(--ink-muted)] uppercase">
                  On-Device ML &amp; Community
                </span>

                {/* 1. AI Vision Stripped-JPEG Detector */}
                <div className="space-y-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
                        <span>On-Device AI Vision</span>
                        {mlRuntime.device && (
                          <span className="font-mono-tabular rounded border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-1.5 py-0.5 text-[10px] text-[var(--accent-brass)] uppercase">
                            {mlRuntime.device}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                        Catches stripped-JPEG AI images locally in your browser (
                        {mlPrefs.modelMode === "accurate" ? "~50 MB" : "14.6 MB"} cached once).
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={mlPrefs.aiVisionEnabled}
                      aria-label="Toggle On-Device AI Vision"
                      onClick={() => {
                        const next = !mlPrefs.aiVisionEnabled;
                        const updated = saveMlPrefs({ aiVisionEnabled: next });
                        setMlPrefs(updated);
                        if (next) {
                          void preloadMlVision(updated.modelMode).catch((err) => {
                            onNotify(
                              err instanceof Error
                                ? `AI Vision error: ${err.message}`
                                : "Could not load AI Vision model"
                            );
                          });
                        } else if (!updated.dinoEnabled) {
                          void unloadMlWorker();
                        }
                      }}
                      className={`wr-press mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${
                        mlPrefs.aiVisionEnabled
                          ? "bg-[var(--cta-bg)]"
                          : "bg-[var(--border-visible)]"
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full transition-transform duration-200 ${
                          mlPrefs.aiVisionEnabled
                            ? "translate-x-4 bg-[var(--cta-ink)]"
                            : "translate-x-0 bg-[var(--ink-muted)]"
                        }`}
                      />
                    </button>
                  </div>

                  {mlPrefs.aiVisionEnabled && (
                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                      <span className="text-[var(--ink-muted)]">Precision</span>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            { id: "fast", label: "Fast · 15 MB" },
                            { id: "accurate", label: "SMOGY · 50 MB" },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              const updated = saveMlPrefs({ modelMode: m.id });
                              setMlPrefs(updated);
                              void preloadMlVision(m.id).catch(() => {});
                            }}
                            className={`wr-press-sm rounded-[4px] border px-2 py-0.5 text-[10.5px] transition-colors ${
                              mlPrefs.modelMode === m.id
                                ? "border-[var(--border-visible)] bg-[var(--bg-recessed)] font-medium text-[var(--ink-primary)]"
                                : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {mlRuntime.aiStatus === "loading" && (
                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between text-[10.5px] text-[var(--ink-muted)]">
                        <span className="truncate">
                          Loading {mlRuntime.progressFile || "ONNX weights"}…
                        </span>
                        <span className="font-mono-tabular">{Math.round(mlRuntime.progressPct)}%</span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-chip)]">
                        <div
                          className="h-full bg-[var(--accent-brass)] transition-[width] duration-200"
                          style={{ width: `${Math.max(5, Math.min(100, mlRuntime.progressPct))}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {mlRuntime.aiStatus === "error" && mlRuntime.error && (
                    <p className="text-[11px] text-[var(--danger)]">{mlRuntime.error}</p>
                  )}
                </div>

                {/* 2. DINOv2 Visual Similarity & Taste */}
                <div className="space-y-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
                        <span>DINOv2 Visual Memory</span>
                        {embeddingCount > 0 && (
                          <span className="font-mono-tabular text-[10.5px] text-[var(--ink-muted)]">
                            {embeddingCount} indexed
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                        384-dim visual embeddings for richer Similar &amp; taste ranking (23.3 MB cached once).
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={mlPrefs.dinoEnabled}
                      aria-label="Toggle DINOv2 Visual Memory"
                      onClick={() => {
                        const next = !mlPrefs.dinoEnabled;
                        const updated = saveMlPrefs({ dinoEnabled: next });
                        setMlPrefs(updated);
                        if (next) {
                          void preloadDinoEmbeddings().catch((err) => {
                            onNotify(
                              err instanceof Error
                                ? `DINOv2 error: ${err.message}`
                                : "Could not load DINOv2 model"
                            );
                          });
                        } else if (!updated.aiVisionEnabled) {
                          void unloadMlWorker();
                        }
                      }}
                      className={`wr-press mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${
                        mlPrefs.dinoEnabled
                          ? "bg-[var(--cta-bg)]"
                          : "bg-[var(--border-visible)]"
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full transition-transform duration-200 ${
                          mlPrefs.dinoEnabled
                            ? "translate-x-4 bg-[var(--cta-ink)]"
                            : "translate-x-0 bg-[var(--ink-muted)]"
                        }`}
                      />
                    </button>
                  </div>

                  {mlRuntime.dinoStatus === "loading" && (
                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between text-[10.5px] text-[var(--ink-muted)]">
                        <span className="truncate">
                          Loading {mlRuntime.progressFile || "DINOv2 weights"}…
                        </span>
                        <span className="font-mono-tabular">{Math.round(mlRuntime.progressPct)}%</span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-chip)]">
                        <div
                          className="h-full bg-[var(--accent-brass)] transition-[width] duration-200"
                          style={{ width: `${Math.max(5, Math.min(100, mlRuntime.progressPct))}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. Community AI Shield (Opt-In Crowd Consensus) */}
                <div className="space-y-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                        Community AI Shield
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                        Anonymous technical flags only (AI slop / blur / artifacts) with Wilson 95% quorum. Personal taste stays local.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={crowdEnabled}
                      aria-label="Toggle Community AI Shield"
                      onClick={() => {
                        const next = !crowdEnabled;
                        setCrowdShieldEnabled(next);
                        setCrowdEnabled(next);
                        onModelChanged();
                      }}
                      className={`wr-press mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${
                        crowdEnabled
                          ? "bg-[var(--cta-bg)]"
                          : "bg-[var(--border-visible)]"
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full transition-transform duration-200 ${
                          crowdEnabled
                            ? "translate-x-4 bg-[var(--cta-ink)]"
                            : "translate-x-0 bg-[var(--ink-muted)]"
                        }`}
                      />
                    </button>
                  </div>
                  <div className="font-mono-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {crowdBackendStatus === null
                      ? "Checking sync status…"
                      : crowdBackendStatus.enabled
                        ? `Sync connected (${crowdBackendStatus.mode})`
                        : "Local-only · add Upstash Redis env vars to enable shared sync"}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Actions: Export & Clear */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-4 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="wr-press flex w-full items-center justify-center gap-2 rounded-[5px] border border-[var(--border-visible)] bg-[var(--bg-surface)] px-3 py-2 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
          >
            {exporting ? (
              <CheckCircle2 className="h-3.5 w-3.5 animate-pulse text-[var(--ok)]" />
            ) : (
              <Download className="h-3.5 w-3.5 text-[var(--ink-secondary)]" strokeWidth={1.7} />
            )}
            <span>Export taste history (JSONL)</span>
          </button>

          {confirmClearAll ? (
            <div className="wr-popover-enter flex items-center justify-between gap-2 rounded-[5px] border border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3 py-2 text-[11.5px]">
              <span className="text-[var(--danger)]">Erase all local taste data?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="wr-press-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearAll(false);
                    void Promise.all([wipeAllLearning(), clearMlEmbeddings()]).then(() => {
                      void refresh();
                      onModelChanged();
                      onNotify("Cleared all local taste & visual memory");
                    });
                  }}
                  className="wr-press-sm font-medium text-[var(--danger)] hover:underline"
                >
                  Confirm
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="wr-press flex w-full items-center justify-center gap-1.5 rounded-[5px] px-3 py-1.5 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--danger)]"
            >
              <Trash2 className="h-3 w-3" strokeWidth={1.7} />
              <span>Clear taste memory</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
