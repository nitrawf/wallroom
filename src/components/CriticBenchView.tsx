"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Eye,
  FileCode2,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  ShieldAlert,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  CriticEngineSnapshot,
  CriticItemEvaluation,
  CriticRun,
  CriticRunGrades,
  CriticRunListEntry,
  CriticSanityMetrics,
  CriticVerdict,
  HumanJudgment,
} from "@/lib/critic/types";
import { isRejectVerdict, verdictLabel } from "@/lib/critic/metrics";
import { auditBlobInWorker } from "@/lib/workerClient";

type ActiveTab = "grade" | "ui" | "overview" | "calibration";
type ItemFilter = "all" | "ungraded" | "disagreements";

interface LoadedRunPayload {
  run: CriticRun;
  grades: CriticRunGrades;
  metrics: CriticSanityMetrics;
  calibrationPrompt: string;
  rubric: string;
}

const VERDICT_OPTIONS: Array<{ id: CriticVerdict; label: string; tone: string }> = [
  { id: "keep", label: "Keep", tone: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200" },
  { id: "borderline", label: "Borderline", tone: "border-amber-500/40 bg-amber-500/15 text-amber-200" },
  { id: "reject_slop", label: "AI Slop", tone: "border-rose-500/40 bg-rose-500/15 text-rose-200" },
  { id: "reject_low_quality", label: "Low Quality", tone: "border-orange-500/40 bg-orange-500/15 text-orange-200" },
  { id: "reject_off_topic", label: "Off-Topic", tone: "border-purple-500/40 bg-purple-500/15 text-purple-200" },
];

function verdictPillClass(v: CriticVerdict): string {
  const found = VERDICT_OPTIONS.find((x) => x.id === v);
  return found ? found.tone : "border-white/15 bg-white/5 text-white/80";
}

function sanityBadge(label: CriticSanityMetrics["sanityLabel"]): { text: string; cls: string } {
  switch (label) {
    case "sane":
      return { text: "SANE (Trustworthy)", cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" };
    case "needs_calibration":
      return { text: "NEEDS CALIBRATION", cls: "border-amber-500/40 bg-amber-500/15 text-amber-300" };
    case "unreliable":
      return { text: "UNRELIABLE", cls: "border-rose-500/40 bg-rose-500/15 text-rose-300" };
    case "needs_more_grades":
      return { text: "GRADE 5+ FOR VERDICT", cls: "border-sky-500/40 bg-sky-500/15 text-sky-300" };
    default:
      return { text: "UNGRADED", cls: "border-white/15 bg-white/5 text-white/70" };
  }
}

function fmtPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${Math.round(v * 100)}%`;
}

function assetUrl(runId: string, file: string): string {
  return `/api/critic/asset?runId=${encodeURIComponent(runId)}&file=${encodeURIComponent(file)}`;
}

export function CriticBenchView() {
  const [runs, setRuns] = useState<CriticRunListEntry[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [payload, setPayload] = useState<LoadedRunPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<ActiveTab>("grade");
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [currentIdx, setCurrentIdx] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [fullscreenMedia, setFullscreenMedia] = useState<{
    src: string;
    title: string;
    subtitle: string;
  } | null>(null);
  const [fullscreenZoom, setFullscreenZoom] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const fsContainerRef = useRef<HTMLDivElement | null>(null);

  const [noteDraft, setNoteDraft] = useState("");
  const [autoAdvanceOnAgree, setAutoAdvanceOnAgree] = useState(false);
  const [pinnedItemId, setPinnedItemId] = useState<string | null>(null);
  const [savingGrade, setSavingGrade] = useState(false);
  const [auditingEngine, setAuditingEngine] = useState(false);
  const [auditProgress, setAuditProgress] = useState<string>("");
  const [applyingRubric, setApplyingRubric] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const loadRunList = useCallback(async () => {
    const res = await fetch("/api/critic", { cache: "no-store" });
    if (!res.ok) throw new Error(`Failed to list critic runs (HTTP ${res.status})`);
    const data = (await res.json()) as { runs: CriticRunListEntry[] };
    setRuns(data.runs || []);
    return data.runs || [];
  }, []);

  const loadRunDetail = useCallback(async (runId: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/critic?runId=${encodeURIComponent(runId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Failed to load run ${runId} (HTTP ${res.status})`);
      const data = (await res.json()) as LoadedRunPayload;
      setPayload(data);
      setSelectedRunId(runId);
      setCurrentIdx(0);
      setZoomed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load critic run");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = await loadRunList();
        if (!active) return;
        if (list.length > 0) {
          await loadRunDetail(list[0].runId);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load Critic workbench");
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadRunList, loadRunDetail]);

  const filteredItems = useMemo(() => {
    if (!payload) return [];
    const grades = payload.grades.itemGrades;
    return payload.run.items.filter((item) => {
      const g = grades[item.id];
      if (filter === "ungraded") return !g || item.id === pinnedItemId;
      if (filter === "disagreements") {
        return (
          item.id === pinnedItemId ||
          Boolean(g && (g.judgment !== "agree" || g.humanVerdict !== item.critic.verdict))
        );
      }
      return true;
    });
  }, [payload, filter, pinnedItemId]);

  const safeIdx = Math.min(currentIdx, Math.max(0, filteredItems.length - 1));
  const currentItem: CriticItemEvaluation | null = filteredItems[safeIdx] ?? null;
  const currentGrade = currentItem ? payload?.grades.itemGrades[currentItem.id] : undefined;
  const currentEngine: CriticEngineSnapshot | undefined = currentItem
    ? payload?.grades.engineBackfills?.[currentItem.id] ?? currentItem.engine
    : undefined;

  useEffect(() => {
    setZoomed(false);
  }, [currentItem?.id]);

  useEffect(() => {
    setNoteDraft(currentGrade?.note ?? "");
  }, [currentItem?.id, currentGrade?.note]);

  const openCurrentFullscreen = useCallback(() => {
    if (!payload || !currentItem) return;
    setFullscreenZoom(false);
    setFullscreenMedia({
      src: assetUrl(payload.run.runId, currentItem.rawAssetFile || currentItem.assetFile),
      title: currentItem.title,
      subtitle: `${currentItem.queryLabel} · ${currentItem.provider} · ${currentItem.resolutionHint}`,
    });
  }, [payload, currentItem]);

  const closeFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setFullscreenMedia(null);
    setFullscreenZoom(false);
  }, []);

  const toggleNativeFullscreen = useCallback(() => {
    const el = fsContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsNativeFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const submitItemGrade = useCallback(
    async (
      item: CriticItemEvaluation,
      judgment: HumanJudgment,
      humanVerdict: CriticVerdict,
      noteText?: string,
      autoAdvance = false,
    ) => {
      if (!payload) return;
      setSavingGrade(true);
      try {
        const res = await fetch("/api/critic", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: payload.run.runId,
            itemGrade: {
              itemId: item.id,
              judgment,
              humanVerdict,
              note: noteText !== undefined ? noteText : noteDraft,
            },
          }),
        });
        if (!res.ok) throw new Error(`Save failed (${res.status})`);
        const updated = (await res.json()) as {
          grades: CriticRunGrades;
          metrics: CriticSanityMetrics;
          calibrationPrompt: string;
        };
        setPayload((prev) =>
          prev
            ? {
                ...prev,
                grades: updated.grades,
                metrics: updated.metrics,
                calibrationPrompt: updated.calibrationPrompt,
              }
            : prev,
        );
        void loadRunList();

        if (autoAdvance) {
          setPinnedItemId(null);
          setCurrentIdx((idx) => {
            if (filter === "ungraded") return Math.min(idx, Math.max(0, filteredItems.length - 2));
            return Math.min(idx + 1, Math.max(0, filteredItems.length - 1));
          });
        } else {
          // Keep current item pinned if filtering by ungraded/disagreements so user can edit verdict/note cleanly
          setPinnedItemId(item.id);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to save grade");
      } finally {
        setSavingGrade(false);
      }
    },
    [payload, noteDraft, loadRunList, filter, filteredItems.length, notify],
  );

  const quickGrade = useCallback(
    (judgment: HumanJudgment, advance: boolean) => {
      if (!currentItem) return;
      let defaultVerdict: CriticVerdict = currentItem.critic.verdict;
      if (judgment === "critic_too_harsh") {
        defaultVerdict = isRejectVerdict(currentItem.critic.verdict) ? "keep" : "keep";
      } else if (judgment === "critic_too_lenient") {
        defaultVerdict = isRejectVerdict(currentItem.critic.verdict)
          ? currentItem.critic.verdict
          : "reject_slop";
      }
      void submitItemGrade(currentItem, judgment, defaultVerdict, noteDraft, advance);
    },
    [currentItem, noteDraft, submitItemGrade],
  );

  // Keyboard triage shortcuts in Grade tab + Fullscreen modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (fullscreenMedia) {
        if (e.key === "Escape" || e.key.toLowerCase() === "f") {
          e.preventDefault();
          closeFullscreen();
        } else if (e.key.toLowerCase() === "z") {
          e.preventDefault();
          setFullscreenZoom((z) => !z);
        }
        return;
      }
      if (tab !== "grade" || !currentItem) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      if (e.key === "ArrowRight" || e.key.toLowerCase() === "j") {
        e.preventDefault();
        setPinnedItemId(null);
        setCurrentIdx((i) => Math.min(i + 1, Math.max(0, filteredItems.length - 1)));
      } else if (e.key === "ArrowLeft" || e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPinnedItemId(null);
        setCurrentIdx((i) => Math.max(0, i - 1));
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        openCurrentFullscreen();
      } else if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        setZoomed((z) => !z);
      } else if (e.key === "1") {
        e.preventDefault();
        quickGrade("agree", autoAdvanceOnAgree);
      } else if (e.key === "2") {
        e.preventDefault();
        quickGrade("critic_too_harsh", false);
      } else if (e.key === "3") {
        e.preventDefault();
        quickGrade("critic_too_lenient", false);
      } else if (e.key === "4") {
        e.preventDefault();
        quickGrade("critic_wrong_reason", false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    fullscreenMedia,
    closeFullscreen,
    openCurrentFullscreen,
    tab,
    currentItem,
    filteredItems.length,
    quickGrade,
    autoAdvanceOnAgree,
  ]);

  const submitUiGrade = useCallback(
    async (uiId: string, judgment: "agree" | "critic_too_harsh" | "critic_too_lenient", note?: string) => {
      if (!payload) return;
      try {
        const res = await fetch("/api/critic", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: payload.run.runId,
            uiGrade: { uiId, judgment, note },
          }),
        });
        if (!res.ok) throw new Error(`Save failed (${res.status})`);
        const updated = (await res.json()) as {
          grades: CriticRunGrades;
          metrics: CriticSanityMetrics;
          calibrationPrompt: string;
        };
        setPayload((prev) =>
          prev
            ? {
                ...prev,
                grades: updated.grades,
                metrics: updated.metrics,
                calibrationPrompt: updated.calibrationPrompt,
              }
            : prev,
        );
        notify("Saved UI grade");
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to save UI grade");
      }
    },
    [payload, notify],
  );

  // Run Wallroom's real OffscreenCanvas Worker pixel/forensics auditor locally on each asset
  const runLiveEngineAudit = useCallback(async () => {
    if (!payload || auditingEngine) return;
    setAuditingEngine(true);
    let done = 0;
    const total = payload.run.items.length;

    try {
      for (const item of payload.run.items) {
        done++;
        setAuditProgress(`Auditing ${done}/${total}: ${item.title.slice(0, 28)}...`);
        const fileToAudit = item.rawAssetFile || item.assetFile;
        const imgRes = await fetch(assetUrl(payload.run.runId, fileToAudit));
        if (!imgRes.ok) continue;
        const blob = await imgRes.blob();

        const report = await auditBlobInWorker(blob, {
          tone: item.queryId.includes("oled") ? "oled" : "any",
          strict: true,
          mediaProfile:
            item.requestedProfile === "photo" ||
            item.requestedProfile === "anime" ||
            item.requestedProfile === "art" ||
            item.requestedProfile === "digital"
              ? item.requestedProfile
              : "auto",
          query: item.queryText,
          provenance: item.provenance,
          minWidth: 3840,
          minHeight: 2160,
        });

        const snapshot: CriticEngineSnapshot = {
          status: report.rejected || report.verdict === "rejected" ? "rejected" : "verified",
          preScore: item.engine.preScore,
          humanQualityScore: report.humanQualityScore,
          aiSlopScore: report.aiSlopScore,
          sharpness: report.sharpness,
          blockinessRatio: report.blockinessRatio,
          bandingIndex: report.bandingIndex,
          kbPerMp: report.kbPerMp ?? item.engine.kbPerMp,
          verdict: report.verdict,
          rejectReason: report.rejectReason,
          rejectedByGate: report.rejectedByGate,
          mediaProfile: report.mediaProfile,
        };

        const postRes = await fetch("/api/critic", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: payload.run.runId,
            engineBackfill: { itemId: item.id, snapshot },
          }),
        });
        if (postRes.ok) {
          const updated = (await postRes.json()) as {
            grades: CriticRunGrades;
            metrics: CriticSanityMetrics;
            calibrationPrompt: string;
          };
          setPayload((prev) =>
            prev
              ? {
                  ...prev,
                  grades: updated.grades,
                  metrics: updated.metrics,
                  calibrationPrompt: updated.calibrationPrompt,
                }
              : prev,
          );
        }
      }
      notify(`Wallroom pixel & forensics engine audited ${done} wallpapers.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Engine audit failed");
    } finally {
      setAuditingEngine(false);
      setAuditProgress("");
    }
  }, [payload, auditingEngine, notify]);

  const applyCalibrationToRubric = useCallback(async () => {
    if (!payload || applyingRubric) return;
    setApplyingRubric(true);
    try {
      const res = await fetch("/api/critic", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: payload.run.runId }),
      });
      if (!res.ok) throw new Error(`Failed (${res.status})`);
      const data = (await res.json()) as { rubric: string };
      setPayload((prev) => (prev ? { ...prev, rubric: data.rubric } : prev));
      notify("Saved calibration rules to critic/rubric.md — next Critic run will use them!");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to update rubric");
    } finally {
      setApplyingRubric(false);
    }
  }, [payload, applyingRubric, notify]);

  const copyCalibration = useCallback(() => {
    if (!payload) return;
    void navigator.clipboard.writeText(payload.calibrationPrompt);
    notify("Copied calibration patch to clipboard");
  }, [payload, notify]);

  const metrics = payload?.metrics;
  const sBadge = metrics ? sanityBadge(metrics.sanityLabel) : sanityBadge("ungraded");

  return (
    <div className="min-h-screen bg-[#08090c] text-[#eef1f6]">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#08090c]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-white/80 hover:bg-white/[0.08]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Wallroom
            </Link>
            <div>
              <h1 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-white">
                <Sparkles className="h-4 w-4 text-sky-400" />
                Critic Evaluation & Calibration Bench
              </h1>
              <p className="text-[11px] text-[#828b9c]">
                Grade the Critic Agent to measure sanity (Cohen&apos;s κ) and feed overrides into v2+
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {runs.length > 0 && (
              <select
                value={selectedRunId}
                onChange={(e) => void loadRunDetail(e.target.value)}
                className="rounded-lg border border-white/10 bg-[#11131a] px-2.5 py-1.5 text-xs text-white focus:border-sky-500/50 focus:outline-none"
                aria-label="Select critic run"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.runId} ({r.criticVersion}) · {r.gradedCount}/{r.itemCount} graded
                    {r.cohensKappa !== null ? ` · κ=${r.cohensKappa.toFixed(2)}` : ""}
                  </option>
                ))}
              </select>
            )}

            {payload && (
              <button
                type="button"
                onClick={() => void runLiveEngineAudit()}
                disabled={auditingEngine}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
                title="Runs Wallroom's real OffscreenCanvas pixel & forensics worker on all local images so you can compare Wallroom vs Critic vs You"
              >
                {auditingEngine ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cpu className="h-3.5 w-3.5" />
                )}
                {auditingEngine ? auditProgress || "Auditing..." : "Run Wallroom Pixel Audit"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-5">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-24 text-sm text-[#828b9c]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading Critic run...
          </div>
        )}

        {!loading && error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">
            {error}
          </div>
        )}

        {!loading && !error && !payload && (
          <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-8 text-center">
            <ShieldAlert className="mx-auto mb-3 h-8 w-8 text-amber-400" />
            <h2 className="text-base font-semibold text-white">No Critic runs found yet</h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-[#828b9c]">
              Collect a live run bundle under <code>.critic/runs/&lt;runId&gt;/</code> and have the Critic Agent write{" "}
              <code>critic.json</code> to start grading.
            </p>
          </div>
        )}

        {!loading && payload && metrics && (
          <div className="space-y-5">
            {/* Live Sanity Scorecard Strip */}
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Critic Sanity</div>
                <div className="mt-1.5">
                  <span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${sBadge.cls}`}>
                    {sBadge.text}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-[#828b9c]">
                  {metrics.gradedItems}/{metrics.totalItems} graded
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Critic vs You</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-white">
                  {fmtPct(metrics.binaryAgreementRate)}
                </div>
                <div className="text-[11px] text-[#828b9c]">
                  Exact 5-way: {fmtPct(metrics.exactAgreementRate)}
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Cohen&apos;s κ (vs Chance)</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-white">
                  {metrics.cohensKappa === null ? "—" : metrics.cohensKappa.toFixed(2)}
                </div>
                <div className="text-[11px] text-[#828b9c]">Target: ≥ 0.60</div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Hallucination (Too Harsh)</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-amber-300">
                  {fmtPct(metrics.hallucinationRate)}
                </div>
                <div className="text-[11px] text-[#828b9c]">False rejects on good art</div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Miss Rate (Too Lenient)</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-rose-300">
                  {fmtPct(metrics.missRate)}
                </div>
                <div className="text-[11px] text-[#828b9c]">Slop Critic approved</div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3">
                <div className="text-[11px] text-[#828b9c]">Wallroom Engine vs You</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-sky-300">
                  {fmtPct(metrics.engineBinaryAgreementRate)}
                </div>
                <div className="text-[11px] text-[#828b9c]">
                  {metrics.engineAuditedGradedCount > 0
                    ? `${metrics.engineAuditedGradedCount} audited+graded`
                    : "Click Run Pixel Audit"}
                </div>
              </div>
            </section>

            {/* Tab Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "grade", label: `Grade Wallpapers (${metrics.gradedItems}/${metrics.totalItems})`, icon: Eye },
                    { id: "ui", label: `UI Screenshots (${payload.run.uiCritiques.length})`, icon: Monitor },
                    { id: "overview", label: `Defects & Summary (${payload.run.topDefects.length})`, icon: AlertTriangle },
                    { id: "calibration", label: "Improve Critic (Rubric Patch)", icon: FileCode2 },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? "bg-white text-[#08090c]"
                          : "bg-white/[0.04] text-white/75 hover:bg-white/[0.08]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {tab === "grade" && (
                <div className="flex items-center gap-1.5 text-xs">
                  {(["all", "ungraded", "disagreements"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => {
                        setPinnedItemId(null);
                        setFilter(f);
                        setCurrentIdx(0);
                      }}
                      className={`rounded-md px-2.5 py-1 capitalize ${
                        filter === f
                          ? "bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40"
                          : "bg-white/[0.04] text-[#828b9c] hover:text-white"
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* TAB 1: FAST LIGHTROOM GRADING VIEW */}
            {tab === "grade" && (
              <>
                {!currentItem ? (
                  <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-10 text-center">
                    <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-400" />
                    <div className="text-sm font-medium text-white">
                      {filter === "ungraded"
                        ? "You graded every wallpaper in this run!"
                        : "No items match this filter."}
                    </div>
                    <button
                      type="button"
                      onClick={() => setFilter("all")}
                      className="mt-3 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white hover:bg-white/10"
                    >
                      Show all wallpapers
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                    {/* Left: Image Viewer */}
                    <div className="space-y-3 lg:col-span-7">
                      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#050608]">
                        <div className="flex items-center justify-between border-b border-white/10 bg-[#0c0e14] px-3.5 py-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-white/90">
                              {safeIdx + 1} / {filteredItems.length}
                            </span>
                            <span className="font-medium text-white">{currentItem.queryLabel}</span>
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-300">
                              {currentItem.resolvedProfile}
                            </span>
                            <span className="text-[#828b9c]">
                              {currentItem.provider} · {currentItem.resolutionHint}
                              {currentEngine?.kbPerMp ? ` · ${currentEngine.kbPerMp} KB/MP` : ""}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setZoomed((z) => !z)}
                              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10"
                            >
                              {zoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
                              {zoomed ? "Fit (Z)" : "1:1 Zoom (Z)"}
                            </button>
                            <button
                              type="button"
                              onClick={openCurrentFullscreen}
                              className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20"
                              title="Open full-resolution fullscreen preview (F)"
                            >
                              <Maximize2 className="h-3.5 w-3.5" />
                              Fullscreen (F)
                            </button>
                          </div>
                        </div>

                        <div
                          onClick={() => setZoomed((z) => !z)}
                          className={`relative cursor-zoom-in ${
                            zoomed ? "max-h-[620px] overflow-auto cursor-zoom-out" : "flex h-[480px] items-center justify-center"
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={assetUrl(
                              payload.run.runId,
                              zoomed && currentItem.rawAssetFile
                                ? currentItem.rawAssetFile
                                : currentItem.assetFile,
                            )}
                            alt={currentItem.title}
                            className={
                              zoomed
                                ? "max-w-none"
                                : "max-h-full max-w-full object-contain"
                            }
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#0c0e14] px-3.5 py-2 text-[11px] text-[#828b9c]">
                          <div className="truncate font-medium text-white/90" title={currentItem.title}>
                            {currentItem.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {currentItem.provenance?.camera && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                                {currentItem.provenance.camera}
                              </span>
                            )}
                            {currentItem.provenance?.isPreAiEra && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                                Pre-AI {currentItem.provenance.createdYear ?? ""}
                              </span>
                            )}
                            {currentItem.provenance?.isHumanJuried && (
                              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                                Human-Juried
                              </span>
                            )}
                            {currentItem.sourceUrl && (
                              <a
                                href={currentItem.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="underline hover:text-white"
                              >
                                Source ↗
                              </a>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Navigation + Filmstrip */}
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPinnedItemId(null);
                            setCurrentIdx((i) => Math.max(0, i - 1));
                          }}
                          disabled={safeIdx === 0}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] disabled:opacity-30"
                        >
                          <ChevronLeft className="h-4 w-4" /> Prev (K)
                        </button>
                        <div className="text-[11px] text-[#828b9c]">
                          Hotkeys: <kbd className="rounded bg-white/10 px-1 text-white">1–4</kbd> Grade ·{" "}
                          <kbd className="rounded bg-white/10 px-1 text-white">F</kbd> Fullscreen ·{" "}
                          <kbd className="rounded bg-white/10 px-1 text-white">Z</kbd> 1:1 Zoom ·{" "}
                          <kbd className="rounded bg-white/10 px-1 text-white">J/K</kbd> Move
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setPinnedItemId(null);
                            setCurrentIdx((i) => Math.min(i + 1, Math.max(0, filteredItems.length - 1)));
                          }}
                          disabled={safeIdx >= filteredItems.length - 1}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] disabled:opacity-30"
                        >
                          Next (J) <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex gap-1.5 overflow-x-auto pb-1">
                        {filteredItems.map((it, idx) => {
                          const g = payload.grades.itemGrades[it.id];
                          const active = idx === safeIdx;
                          const ring = !g
                            ? "border-white/15"
                            : g.judgment === "agree"
                              ? "border-emerald-400"
                              : "border-amber-400";
                          return (
                            <button
                              key={it.id}
                              type="button"
                              onClick={() => {
                                setPinnedItemId(null);
                                setCurrentIdx(idx);
                              }}
                              className={`relative h-12 w-20 shrink-0 overflow-hidden rounded-md border-2 transition ${ring} ${
                                active ? "scale-[1.04] ring-2 ring-sky-400" : "opacity-75 hover:opacity-100"
                              }`}
                              title={`${it.queryLabel}: ${it.title}`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={assetUrl(payload.run.runId, it.assetFile)}
                                alt=""
                                className="h-full w-full object-cover"
                              />
                              {g && (
                                <span
                                  className={`absolute right-0.5 top-0.5 rounded px-1 text-[9px] font-bold ${
                                    g.judgment === "agree"
                                      ? "bg-emerald-500 text-black"
                                      : "bg-amber-400 text-black"
                                  }`}
                                >
                                  {g.judgment === "agree" ? "✓" : "!"}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Right: Side-by-Side Engine + Critic + Human Grading Controls */}
                    <div className="space-y-3 lg:col-span-5">
                      {/* 1. Wallroom Algorithm Card */}
                      <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#828b9c]">
                            Wallroom Algorithm
                          </span>
                          {currentEngine?.status === "verified" ? (
                            <span className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                              Verified · Score {currentEngine.humanQualityScore ?? currentEngine.preScore}
                            </span>
                          ) : currentEngine?.status === "rejected" ? (
                            <span className="rounded-md border border-rose-500/30 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                              Rejected ({currentEngine.rejectedByGate || "gate"})
                            </span>
                          ) : (
                            <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-[#828b9c]">
                              Pre-Score {currentItem.engine.preScore} (click Run Pixel Audit)
                            </span>
                          )}
                        </div>
                        {currentEngine && currentEngine.status !== "unaudited" && (
                          <div className="mt-2 grid grid-cols-4 gap-1.5 text-center text-[11px]">
                            <div className="rounded bg-white/[0.03] p-1.5">
                              <div className="text-[#828b9c]">AI Slop</div>
                              <div className="font-mono text-white">
                                {currentEngine.aiSlopScore !== undefined
                                  ? Math.round(currentEngine.aiSlopScore)
                                  : "—"}
                              </div>
                            </div>
                            <div className="rounded bg-white/[0.03] p-1.5">
                              <div className="text-[#828b9c]">Sharp</div>
                              <div className="font-mono text-white">
                                {currentEngine.sharpness !== undefined
                                  ? currentEngine.sharpness.toFixed(1)
                                  : "—"}
                              </div>
                            </div>
                            <div className="rounded bg-white/[0.03] p-1.5">
                              <div className="text-[#828b9c]">Block</div>
                              <div className="font-mono text-white">
                                {currentEngine.blockinessRatio !== undefined
                                  ? currentEngine.blockinessRatio.toFixed(2)
                                  : "—"}
                              </div>
                            </div>
                            <div className="rounded bg-white/[0.03] p-1.5">
                              <div className="text-[#828b9c]">Banding</div>
                              <div className="font-mono text-white">
                                {currentEngine.bandingIndex !== undefined
                                  ? currentEngine.bandingIndex.toFixed(2)
                                  : "—"}
                              </div>
                            </div>
                          </div>
                        )}
                        {currentEngine?.rejectReason && (
                          <div className="mt-2 text-xs text-rose-300/90">
                            Engine reason: {currentEngine.rejectReason}
                          </div>
                        )}
                      </div>

                      {/* 2. Critic Agent Card */}
                      <div className="rounded-xl border border-white/10 bg-[#0e1017] p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                            Critic Agent ({payload.run.criticVersion})
                          </span>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${verdictPillClass(
                              currentItem.critic.verdict,
                            )}`}
                          >
                            {verdictLabel(currentItem.critic.verdict)} ·{" "}
                            {Math.round(currentItem.critic.confidence * 100)}%
                          </span>
                        </div>

                        <p className="mt-2.5 text-sm leading-relaxed text-white/90">
                          {currentItem.critic.rationale}
                        </p>

                        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                          {(
                            [
                              ["Authenticity", currentItem.critic.scores.authenticity],
                              ["Wallpaper Fit", currentItem.critic.scores.wallpaperUsability],
                              ["Query Match", currentItem.critic.scores.queryMatch],
                              ["Sharpness", currentItem.critic.scores.technicalSharpness],
                            ] as const
                          ).map(([lbl, val]) => (
                            <div key={lbl} className="rounded-lg bg-white/[0.03] px-2.5 py-1.5">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-[#828b9c]">{lbl}</span>
                                <span className="font-mono font-semibold text-white">{val}/5</span>
                              </div>
                              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                                <div
                                  className={`h-full rounded-full ${
                                    val >= 4
                                      ? "bg-emerald-400"
                                      : val === 3
                                        ? "bg-amber-400"
                                        : "bg-rose-400"
                                  }`}
                                  style={{ width: `${Math.max(10, Math.min(100, (val / 5) * 100))}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>

                        {currentItem.critic.flags.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap gap-1">
                            {currentItem.critic.flags.map((flag) => (
                              <span
                                key={flag}
                                className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-200"
                              >
                                {flag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 3. Your Human Grade Card */}
                      <div className="rounded-xl border border-sky-500/25 bg-[#101420] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-white">
                            Your Grade (Is the Critic Sane Here?)
                          </span>
                          <div className="flex items-center gap-3">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#828b9c] hover:text-white">
                              <input
                                type="checkbox"
                                checked={autoAdvanceOnAgree}
                                onChange={(e) => setAutoAdvanceOnAgree(e.target.checked)}
                                className="h-3 w-3 rounded border-white/20 bg-[#08090c] accent-sky-400"
                              />
                              Auto-next on Agree
                            </label>
                            {currentGrade && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                                <Check className="h-3.5 w-3.5" /> Saved
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={savingGrade}
                            onClick={() => quickGrade("agree", autoAdvanceOnAgree)}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
                              currentGrade?.judgment === "agree"
                                ? "border-emerald-400 bg-emerald-500/25 text-emerald-100"
                                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                            }`}
                          >
                            <ThumbsUp className="h-3.5 w-3.5" />
                            1. Critic is Right
                          </button>

                          <button
                            type="button"
                            disabled={savingGrade}
                            onClick={() => quickGrade("critic_too_harsh", false)}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
                              currentGrade?.judgment === "critic_too_harsh"
                                ? "border-amber-400 bg-amber-500/25 text-amber-100"
                                : "border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                            }`}
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            2. Too Harsh / Hallucinated
                          </button>

                          <button
                            type="button"
                            disabled={savingGrade}
                            onClick={() => quickGrade("critic_too_lenient", false)}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
                              currentGrade?.judgment === "critic_too_lenient"
                                ? "border-rose-400 bg-rose-500/25 text-rose-100"
                                : "border-rose-500/30 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                            }`}
                          >
                            <ThumbsDown className="h-3.5 w-3.5" />
                            3. Missed Slop / Lenient
                          </button>

                          <button
                            type="button"
                            disabled={savingGrade}
                            onClick={() => quickGrade("critic_wrong_reason", false)}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
                              currentGrade?.judgment === "critic_wrong_reason"
                                ? "border-purple-400 bg-purple-500/25 text-purple-100"
                                : "border-purple-500/30 bg-purple-500/10 text-purple-200 hover:bg-purple-500/20"
                            }`}
                          >
                            <AlertTriangle className="h-3.5 w-3.5" />
                            4. Wrong Reason
                          </button>
                        </div>

                        {/* Override True Verdict */}
                        <div className="mt-3">
                          <div className="mb-1.5 text-[11px] text-[#828b9c]">
                            Your Ground-Truth Verdict:
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {VERDICT_OPTIONS.map((opt) => {
                              const selected =
                                (currentGrade?.humanVerdict ?? currentItem.critic.verdict) === opt.id &&
                                Boolean(currentGrade);
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  disabled={savingGrade}
                                  onClick={() => {
                                    const derivedJudgment: HumanJudgment =
                                      opt.id === currentItem.critic.verdict
                                        ? "agree"
                                        : isRejectVerdict(currentItem.critic.verdict) && !isRejectVerdict(opt.id)
                                          ? "critic_too_harsh"
                                          : !isRejectVerdict(currentItem.critic.verdict) && isRejectVerdict(opt.id)
                                            ? "critic_too_lenient"
                                            : "critic_wrong_reason";
                                    void submitItemGrade(currentItem, derivedJudgment, opt.id, noteDraft, false);
                                  }}
                                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                                    selected
                                      ? `${opt.tone} ring-1 ring-white/50`
                                      : "border-white/10 bg-white/[0.03] text-white/70 hover:bg-white/[0.08]"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Optional Calibration Note */}
                        <div className="mt-3 flex gap-2">
                          <input
                            type="text"
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && currentGrade) {
                                void submitItemGrade(
                                  currentItem,
                                  currentGrade.judgment,
                                  currentGrade.humanVerdict,
                                  noteDraft,
                                  true,
                                );
                              }
                            }}
                            placeholder="Optional note (Enter = Save & Next)..."
                            className="flex-1 rounded-lg border border-white/10 bg-[#08090c] px-2.5 py-1.5 text-xs text-white placeholder:text-[#828b9c] focus:border-sky-500/50 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingGrade || !currentGrade}
                            onClick={() => {
                              if (!currentGrade) return;
                              void submitItemGrade(
                                currentItem,
                                currentGrade.judgment,
                                currentGrade.humanVerdict,
                                noteDraft,
                                true,
                              );
                            }}
                            className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:bg-white/10 disabled:text-white/40"
                          >
                            Save & Next →
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* TAB 2: UI SCREENSHOT CRITIQUES */}
            {tab === "ui" && (
              <div className="space-y-5">
                {payload.run.uiCritiques.map((ui) => {
                  const ug = payload.grades.uiGrades[ui.id];
                  return (
                    <div
                      key={ui.id}
                      className="grid grid-cols-1 gap-4 rounded-2xl border border-white/10 bg-[#0e1017] p-4 lg:grid-cols-12"
                    >
                      <div
                        onClick={() => {
                          setFullscreenZoom(false);
                          setFullscreenMedia({
                            src: assetUrl(payload.run.runId, ui.assetFile),
                            title: ui.label,
                            subtitle: `${ui.viewport} · ${ui.url}`,
                          });
                        }}
                        className="group relative cursor-zoom-in overflow-hidden rounded-xl border border-white/10 bg-black lg:col-span-7"
                        title="Click to inspect fullscreen"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={assetUrl(payload.run.runId, ui.assetFile)}
                          alt={ui.label}
                          className="max-h-[460px] w-full object-contain"
                        />
                        <span className="pointer-events-none absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-2 py-1 text-[11px] text-white opacity-0 transition group-hover:opacity-100">
                          <Maximize2 className="h-3 w-3" /> Fullscreen
                        </span>
                      </div>
                      <div className="space-y-3 lg:col-span-5">
                        <div className="flex items-center justify-between">
                          <div>
                            <h3 className="text-sm font-semibold text-white">{ui.label}</h3>
                            <p className="text-[11px] text-[#828b9c]">
                              {ui.viewport} · {ui.url}
                            </p>
                          </div>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-xs font-semibold uppercase ${
                              ui.verdict === "pass"
                                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                : ui.verdict === "needs_polish"
                                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                            }`}
                          >
                            {ui.verdict.replace("_", " ")} · {ui.score}/5
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-white/85">{ui.rationale}</p>
                        {ui.issues.length > 0 && (
                          <ul className="list-disc space-y-1 pl-4 text-xs text-amber-200/90">
                            {ui.issues.map((iss, idx) => (
                              <li key={idx}>{iss}</li>
                            ))}
                          </ul>
                        )}
                        <div className="flex flex-wrap gap-2 pt-2">
                          {(
                            [
                              ["agree", "Critic is Right"],
                              ["critic_too_harsh", "Too Nitpicky"],
                              ["critic_too_lenient", "Missed UI Bug"],
                            ] as const
                          ).map(([j, lbl]) => (
                            <button
                              key={j}
                              type="button"
                              onClick={() => void submitUiGrade(ui.id, j)}
                              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                                ug?.judgment === j
                                  ? "border-sky-400 bg-sky-500/20 text-sky-100"
                                  : "border-white/10 bg-white/[0.04] text-white/80 hover:bg-white/[0.08]"
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* TAB 3: OVERVIEW & TOP DEFECTS */}
            {tab === "overview" && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-7">
                  <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white">Critic Executive Summary</h2>
                      <span className="rounded-lg bg-white/10 px-2.5 py-1 text-sm font-bold text-white">
                        {payload.run.overallScore.toFixed(1)} / 10
                      </span>
                    </div>
                    <p className="mt-2.5 text-sm leading-relaxed text-white/85">
                      {payload.run.executiveSummary}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                    <h3 className="text-sm font-semibold text-white">Severity-Ranked Defects Found</h3>
                    <div className="mt-3 space-y-2.5">
                      {payload.run.topDefects.map((d, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl border border-white/10 bg-white/[0.02] p-3"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                d.severity === "P0"
                                  ? "bg-rose-500/25 text-rose-200"
                                  : d.severity === "P1"
                                    ? "bg-amber-500/25 text-amber-200"
                                    : "bg-sky-500/20 text-sky-200"
                              }`}
                            >
                              {d.severity}
                            </span>
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-[#828b9c]">
                              {d.category}
                            </span>
                            <span className="text-xs font-semibold text-white">{d.title}</span>
                          </div>
                          <p className="mt-1.5 text-xs leading-relaxed text-white/75">{d.detail}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-4 lg:col-span-5">
                  <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                    <h3 className="text-sm font-semibold text-white">Per-Query Pipeline Health</h3>
                    <div className="mt-3 space-y-2">
                      {payload.run.querySummaries.map((q) => (
                        <div
                          key={q.queryId}
                          className="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-xs"
                        >
                          <div>
                            <div className="font-medium text-white">{q.label}</div>
                            <div className="text-[11px] text-[#828b9c]">
                              {(q.enabledProviders || []).join(", ")} · {q.elapsedMs}ms
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono text-white">{q.totalReturned} hits</div>
                            {q.warnings.length > 0 && (
                              <div className="text-[10px] text-amber-300">{q.warnings.length} warning</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {Object.keys(metrics.byProfile).length > 0 && (
                    <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                      <h3 className="text-sm font-semibold text-white">Sanity Breakdown by Media Profile</h3>
                      <div className="mt-3 space-y-2 text-xs">
                        {Object.entries(metrics.byProfile).map(([prof, stat]) => (
                          <div
                            key={prof}
                            className="flex items-center justify-between rounded-lg bg-white/[0.03] px-3 py-2"
                          >
                            <span className="font-medium capitalize text-white">{prof}</span>
                            <span className="font-mono text-[#828b9c]">
                              {stat.binaryAgree}/{stat.graded} agree · {stat.hallucinations} harsh ·{" "}
                              {stat.misses} missed
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: IMPROVE CRITIC / CALIBRATION PATCH */}
            {tab === "calibration" && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Generated Calibration Patch (For Critic v2+)
                      </h2>
                      <p className="text-[11px] text-[#828b9c]">
                        Built automatically from every item where you overruled the Critic.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={copyCalibration}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs text-white hover:bg-white/10"
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy
                      </button>
                      <button
                        type="button"
                        disabled={applyingRubric || metrics.gradedItems === 0}
                        onClick={() => void applyCalibrationToRubric()}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
                      >
                        {applyingRubric ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        Save Into critic/rubric.md
                      </button>
                    </div>
                  </div>
                  <pre className="mt-3 max-h-[520px] overflow-auto whitespace-pre-wrap rounded-xl border border-white/10 bg-[#08090c] p-3.5 font-mono text-[11px] leading-relaxed text-white/85">
                    {payload.calibrationPrompt}
                  </pre>
                </div>

                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                  <h2 className="text-sm font-semibold text-white">Current critic/rubric.md</h2>
                  <p className="text-[11px] text-[#828b9c]">
                    Versioned in Git — every next Critic Agent reads this file before grading.
                  </p>
                  <pre className="mt-3 max-h-[520px] overflow-auto whitespace-pre-wrap rounded-xl border border-white/10 bg-[#08090c] p-3.5 font-mono text-[11px] leading-relaxed text-white/75">
                    {payload.rubric || "(critic/rubric.md not found)"}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {fullscreenMedia && (
        <div
          ref={fsContainerRef}
          className="fixed inset-0 z-50 flex flex-col bg-black/95 backdrop-blur-sm"
        >
          <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-black/80 px-4 py-2.5 text-xs">
            <div className="min-w-0">
              <div className="truncate font-semibold text-white">{fullscreenMedia.title}</div>
              <div className="truncate text-[11px] text-[#828b9c]">{fullscreenMedia.subtitle}</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setFullscreenZoom((z) => !z)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/15"
              >
                {fullscreenZoom ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
                {fullscreenZoom ? "Fit Screen (Z)" : "1:1 Native Pixels (Z)"}
              </button>
              <button
                type="button"
                onClick={toggleNativeFullscreen}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/15"
                title="Expand to full OS monitor"
              >
                {isNativeFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
                {isNativeFullscreen ? "Exit Monitor" : "True Monitor Fullscreen"}
              </button>
              <button
                type="button"
                onClick={closeFullscreen}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/20"
              >
                <X className="h-3.5 w-3.5" /> Close (Esc)
              </button>
            </div>
          </div>

          <div
            onClick={() => setFullscreenZoom((z) => !z)}
            className={`flex-1 ${
              fullscreenZoom
                ? "cursor-zoom-out overflow-auto p-2"
                : "flex cursor-zoom-in items-center justify-center overflow-hidden p-3"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fullscreenMedia.src}
              alt={fullscreenMedia.title}
              className={
                fullscreenZoom
                  ? "max-w-none"
                  : "max-h-full max-w-full object-contain"
              }
            />
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-white/15 bg-[#121622] px-4 py-2.5 text-xs font-medium text-white shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
