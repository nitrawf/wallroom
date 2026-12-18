import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import type {
  CriticEngineSnapshot,
  CriticRun,
  CriticRunGrades,
  CriticRunListEntry,
  HumanItemGrade,
  HumanUiGrade,
} from "@/lib/critic/types";
import { buildCalibrationPrompt, computeCriticSanityMetrics } from "@/lib/critic/metrics";

export const runtime = "nodejs";

const RUN_ID_RE = /^[a-zA-Z0-9._-]{1,80}$/;

function isLocalWorkbenchAllowed(req: NextRequest): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  try {
    const host = new URL(req.url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function getRunsRoot(): string {
  return path.join(process.cwd(), ".critic", "runs");
}

function getRubricPath(): string {
  return path.join(process.cwd(), "critic", "rubric.md");
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function loadRunAndGrades(runId: string): { run: CriticRun; grades: CriticRunGrades } | null {
  if (!RUN_ID_RE.test(runId)) return null;
  const runDir = path.join(getRunsRoot(), runId);
  const run = readJsonFile<CriticRun>(path.join(runDir, "critic.json"));
  if (!run) return null;

  const grades =
    readJsonFile<CriticRunGrades>(path.join(runDir, "grades.json")) ?? {
      runId,
      updatedAt: new Date(0).toISOString(),
      itemGrades: {},
      uiGrades: {},
      engineBackfills: {},
    };
  return { run, grades };
}

function saveGrades(runId: string, grades: CriticRunGrades): void {
  const runDir = path.join(getRunsRoot(), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const target = path.join(runDir, "grades.json");
  const tmp = path.join(runDir, `grades.${Date.now()}.tmp.json`);
  fs.writeFileSync(tmp, JSON.stringify(grades, null, 2), "utf8");
  fs.renameSync(tmp, target);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!isLocalWorkbenchAllowed(req)) {
    return NextResponse.json({ error: "Critic workbench is local-only" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const runId = searchParams.get("runId")?.trim();

  if (runId) {
    const loaded = loadRunAndGrades(runId);
    if (!loaded) {
      return NextResponse.json({ error: `Run '${runId}' not found` }, { status: 404 });
    }
    const metrics = computeCriticSanityMetrics(loaded.run, loaded.grades);
    const calibrationPrompt = buildCalibrationPrompt(loaded.run, loaded.grades);
    const rubric = fs.existsSync(getRubricPath())
      ? fs.readFileSync(getRubricPath(), "utf8")
      : "";
    return NextResponse.json(
      { run: loaded.run, grades: loaded.grades, metrics, calibrationPrompt, rubric },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const runsRoot = getRunsRoot();
  const entries: CriticRunListEntry[] = [];
  if (fs.existsSync(runsRoot)) {
    for (const dirName of fs.readdirSync(runsRoot)) {
      if (!RUN_ID_RE.test(dirName)) continue;
      const loaded = loadRunAndGrades(dirName);
      if (!loaded) continue;
      const metrics = computeCriticSanityMetrics(loaded.run, loaded.grades);
      entries.push({
        runId: loaded.run.runId,
        criticVersion: loaded.run.criticVersion,
        rubricVersion: loaded.run.rubricVersion,
        createdAt: loaded.run.createdAt,
        overallScore: loaded.run.overallScore,
        itemCount: loaded.run.items.length,
        uiCount: loaded.run.uiCritiques.length,
        gradedCount: metrics.gradedItems,
        binaryAgreementRate: metrics.binaryAgreementRate,
        cohensKappa: metrics.cohensKappa,
        sanityLabel: metrics.sanityLabel,
      });
    }
  }

  entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return NextResponse.json(
    { runs: entries },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

interface GradePostBody {
  runId?: string;
  itemGrade?: HumanItemGrade;
  removeItemGradeId?: string;
  uiGrade?: HumanUiGrade;
  engineBackfill?: { itemId: string; snapshot: CriticEngineSnapshot };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isLocalWorkbenchAllowed(req)) {
    return NextResponse.json({ error: "Critic workbench is local-only" }, { status: 404 });
  }

  let body: GradePostBody;
  try {
    body = (await req.json()) as GradePostBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const runId = body.runId?.trim();
  if (!runId || !RUN_ID_RE.test(runId)) {
    return NextResponse.json({ error: "Missing or invalid runId" }, { status: 400 });
  }

  const loaded = loadRunAndGrades(runId);
  if (!loaded) {
    return NextResponse.json({ error: `Run '${runId}' not found` }, { status: 404 });
  }

  const grades: CriticRunGrades = {
    runId,
    updatedAt: new Date().toISOString(),
    itemGrades: { ...loaded.grades.itemGrades },
    uiGrades: { ...loaded.grades.uiGrades },
    engineBackfills: { ...(loaded.grades.engineBackfills ?? {}) },
  };

  if (body.itemGrade && body.itemGrade.itemId) {
    const cleanNote =
      typeof body.itemGrade.note === "string"
        ? body.itemGrade.note.trim().slice(0, 400)
        : undefined;
    grades.itemGrades[body.itemGrade.itemId] = {
      itemId: body.itemGrade.itemId,
      judgment: body.itemGrade.judgment,
      humanVerdict: body.itemGrade.humanVerdict,
      note: cleanNote || undefined,
      gradedAt: new Date().toISOString(),
    };
  }

  if (body.removeItemGradeId) {
    delete grades.itemGrades[body.removeItemGradeId];
  }

  if (body.uiGrade && body.uiGrade.uiId) {
    const cleanNote =
      typeof body.uiGrade.note === "string" ? body.uiGrade.note.trim().slice(0, 400) : undefined;
    grades.uiGrades[body.uiGrade.uiId] = {
      uiId: body.uiGrade.uiId,
      judgment: body.uiGrade.judgment,
      note: cleanNote || undefined,
      gradedAt: new Date().toISOString(),
    };
  }

  if (body.engineBackfill && body.engineBackfill.itemId && body.engineBackfill.snapshot) {
    grades.engineBackfills![body.engineBackfill.itemId] = body.engineBackfill.snapshot;
  }

  saveGrades(runId, grades);

  const metrics = computeCriticSanityMetrics(loaded.run, grades);
  const calibrationPrompt = buildCalibrationPrompt(loaded.run, grades);
  return NextResponse.json(
    { grades, metrics, calibrationPrompt },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * PUT /api/critic -> Appends a human-graded calibration patch into `critic/rubric.md`
 * so the next Critic run (v2+) learns directly from your overrides.
 */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  if (!isLocalWorkbenchAllowed(req)) {
    return NextResponse.json({ error: "Critic workbench is local-only" }, { status: 404 });
  }

  let body: { runId?: string };
  try {
    body = (await req.json()) as { runId?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const runId = body.runId?.trim();
  if (!runId || !RUN_ID_RE.test(runId)) {
    return NextResponse.json({ error: "Missing or invalid runId" }, { status: 400 });
  }

  const loaded = loadRunAndGrades(runId);
  if (!loaded) {
    return NextResponse.json({ error: `Run '${runId}' not found` }, { status: 404 });
  }

  const patch = buildCalibrationPrompt(loaded.run, loaded.grades);
  const rubricPath = getRubricPath();
  fs.mkdirSync(path.dirname(rubricPath), { recursive: true });
  const existing = fs.existsSync(rubricPath) ? fs.readFileSync(rubricPath, "utf8") : "";
  const marker = `<!-- calibration-run:${runId} -->`;

  let nextRubric: string;
  if (existing.includes(marker)) {
    // Replace previous calibration section for the same runId idempotently
    const endMarker = `<!-- /calibration-run:${runId} -->`;
    const re = new RegExp(
      `<!-- calibration-run:${runId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} -->[\\s\\S]*?<!-- \\/calibration-run:${runId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} -->`,
    );
    nextRubric = existing.replace(re, `${marker}\n${patch}\n${endMarker}`);
  } else {
    const endMarker = `<!-- /calibration-run:${runId} -->`;
    nextRubric = `${existing.trimEnd()}\n\n${marker}\n${patch}\n${endMarker}\n`;
  }

  fs.writeFileSync(rubricPath, nextRubric, "utf8");
  return NextResponse.json(
    { ok: true, rubricPath: "critic/rubric.md", rubric: nextRubric },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
