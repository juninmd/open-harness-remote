import type { SQL } from "bun";
import { computeNextRun } from "./cron";
import { parseCronField } from "./routines";
import { SessionError } from "./sessions";
import { normalizeRepository, parseRepositoryField, type CiMetricsSummary } from "./ci-metrics";

export const GOAL_METRICS = ["ci_p90_ms", "ci_p50_ms"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];
export type GoalStatus = "met" | "missed" | "insufficient_data";

export interface CiGoal {
  id: string;
  ownerId: string;
  repository: string;
  metric: GoalMetric;
  targetMs: number;
  windowDays: number;
  scheduleCron: string;
  enabled: boolean;
  lastEvaluatedAt: string | null;
  lastMeasuredMs: number | null;
  lastStatus: GoalStatus | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface GoalCreateInput {
  repository: string;
  metric: GoalMetric;
  targetMs: number;
  windowDays: number;
  scheduleCron: string;
  enabled: boolean;
}

export interface GoalPatch {
  repository?: string;
  metric?: GoalMetric;
  targetMs?: number;
  windowDays?: number;
  scheduleCron?: string;
  enabled?: boolean;
}

export interface GoalEvaluation {
  status: GoalStatus;
  met: boolean;
  measuredMs: number | null;
  targetMs: number;
  metric: GoalMetric;
  summary: CiMetricsSummary;
}

type GoalRow = {
  id: string;
  owner_id: string;
  repository: string;
  metric: GoalMetric;
  target_ms: number;
  window_days: number;
  schedule_cron: string;
  enabled: boolean;
  last_evaluated_at: string | Date | null;
  last_measured_ms: number | null;
  last_status: GoalStatus | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const iso = (value: string | Date | null): string | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : value;
};

function mapGoal(row: GoalRow): CiGoal {
  return {
    id: row.id,
    ownerId: row.owner_id,
    repository: row.repository,
    metric: row.metric,
    targetMs: Number(row.target_ms),
    windowDays: Number(row.window_days),
    scheduleCron: row.schedule_cron,
    enabled: Boolean(row.enabled),
    lastEvaluatedAt: iso(row.last_evaluated_at),
    lastMeasuredMs: row.last_measured_ms === null || row.last_measured_ms === undefined ? null : Number(row.last_measured_ms),
    lastStatus: row.last_status,
    createdAt: iso(row.created_at) ?? undefined,
    updatedAt: iso(row.updated_at) ?? undefined,
  };
}

function parseMetricField(value: unknown): GoalMetric {
  if (typeof value !== "string") throw new SessionError(400, "Escolha uma métrica de CI válida (p90 ou p50).");
  const key = value.trim().toLowerCase();
  if (key === "ci_p90_ms" || key === "p90" || key === "p90_ms") return "ci_p90_ms";
  if (key === "ci_p50_ms" || key === "p50" || key === "p50_ms") return "ci_p50_ms";
  throw new SessionError(400, "Escolha uma métrica de CI válida (p90 ou p50).");
}

function parseTargetField(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0 || value > 86_400_000) {
    throw new SessionError(400, "Informe a meta de duração em milissegundos (inteiro positivo até 24 horas).");
  }
  return value;
}

function parseWindowField(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 90) {
    throw new SessionError(400, "Informe uma janela de análise entre 1 e 90 dias.");
  }
  return value;
}

function parseEnabledField(value: unknown, message: string): boolean {
  if (typeof value !== "boolean") throw new SessionError(400, message);
  return value;
}

export function parseGoalCreate(input: unknown): GoalCreateInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SessionError(400, "Dados da meta inválidos.");
  const fields = input as Record<string, unknown>;
  return {
    repository: parseRepositoryField(fields.repository),
    metric: fields.metric === undefined ? "ci_p90_ms" : parseMetricField(fields.metric),
    targetMs: parseTargetField(fields.targetMs),
    windowDays: fields.windowDays === undefined ? 7 : parseWindowField(fields.windowDays),
    scheduleCron: fields.scheduleCron === undefined ? "0 9 * * 1" : parseCronField(fields.scheduleCron),
    enabled: fields.enabled === undefined ? true : parseEnabledField(fields.enabled, "A opção de ativar a meta deve ser booleana."),
  };
}

export function parseGoalPatch(input: unknown): GoalPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SessionError(400, "Dados da meta inválidos.");
  const fields = input as Record<string, unknown>;
  const patch: GoalPatch = {};
  if (fields.repository !== undefined) patch.repository = parseRepositoryField(fields.repository);
  if (fields.metric !== undefined) patch.metric = parseMetricField(fields.metric);
  if (fields.targetMs !== undefined) patch.targetMs = parseTargetField(fields.targetMs);
  if (fields.windowDays !== undefined) patch.windowDays = parseWindowField(fields.windowDays);
  if (fields.scheduleCron !== undefined) patch.scheduleCron = parseCronField(fields.scheduleCron);
  if (fields.enabled !== undefined) patch.enabled = parseEnabledField(fields.enabled, "A opção de ativar a meta deve ser booleana.");
  return patch;
}

export function evaluateGoal(goal: Pick<CiGoal, "metric" | "targetMs">, summary: CiMetricsSummary): GoalEvaluation {
  const measured = goal.metric === "ci_p50_ms" ? summary.p50Ms : summary.p90Ms;
  if (summary.count === 0) {
    return {
      status: "insufficient_data",
      met: false,
      measuredMs: null,
      targetMs: goal.targetMs,
      metric: goal.metric,
      summary,
    };
  }
  const measuredMs = Math.round(measured);
  const met = measuredMs <= goal.targetMs;
  return {
    status: met ? "met" : "missed",
    met,
    measuredMs,
    targetMs: goal.targetMs,
    metric: goal.metric,
    summary,
  };
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "sem dados";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(totalSeconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

export function buildGoalPrompt(goal: Pick<CiGoal, "repository" | "metric" | "targetMs" | "windowDays">, summary: CiMetricsSummary): string {
  const metricLabel = goal.metric === "ci_p50_ms" ? "p50" : "p90";
  const measuredMs = goal.metric === "ci_p50_ms" ? summary.p50Ms : summary.p90Ms;
  const passRate = `${Math.round(summary.passRate * 100)}%`;
  const workflows = summary.slowestWorkflows.length > 0
    ? summary.slowestWorkflows.map(workflow =>
      `- ${workflow.workflowName}: p90 ${formatDurationMs(workflow.p90Ms)}, p50 ${formatDurationMs(workflow.p50Ms)}, ${workflow.count} run(s), pass rate ${Math.round(workflow.passRate * 100)}%`)
      .join("\n")
    : "- No workflow breakdown available.";
  const recent = summary.recentRuns.length > 0
    ? summary.recentRuns.map(run =>
      `- ${run.recordedAt.slice(0, 16).replace("T", " ")} · ${run.workflowName} · ${run.status} · ${formatDurationMs(run.durationMs)}`)
      .join("\n")
    : "- No recent CI runs recorded.";
  return `You are working on a measurable CI performance goal for repository \`${goal.repository}\`.

## Goal
Keep CI ${metricLabel} duration at or below ${formatDurationMs(goal.targetMs)} (${goal.targetMs} ms) over a ${goal.windowDays}-day window.

## Measured CI performance
- Runs analyzed: ${summary.count}
- p50 duration: ${formatDurationMs(summary.p50Ms)}
- p90 duration: ${formatDurationMs(summary.p90Ms)}
- ${metricLabel} measured: ${formatDurationMs(measuredMs)} (target: ${formatDurationMs(goal.targetMs)})
- Pass rate: ${passRate}
- Trend: ${summary.trend}${summary.trendDeltaPct ? ` (${summary.trendDeltaPct > 0 ? "+" : ""}${summary.trendDeltaPct}%)` : ""}

## Slowest workflows
${workflows}

## Recent CI duration breakdown
${recent}

## Instructions
1. Find the main bottlenecks behind the slow workflows and reduce CI time without removing test coverage or disabling checks.
2. Prefer safe caching, parallelization, dependency trimming or targeted test splitting with measurable evidence.
3. Validate the changes and commit with a conventional commit message.
4. Leave the workspace clean. The harness publishes the branch and opens the pull request automatically.
5. Do NOT create a new branch, run git push, or open a pull request yourself.`;
}

export class Goals {
  constructor(
    private readonly db: SQL,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(owner: string): Promise<CiGoal[]> {
    const rows = await this.db<GoalRow[]>`SELECT id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
      last_evaluated_at, last_measured_ms, last_status, created_at, updated_at FROM harness_optimization_goals
      WHERE owner_id = ${owner} ORDER BY created_at DESC`;
    return rows.map(mapGoal);
  }

  async get(id: string, owner: string): Promise<CiGoal | null> {
    const [row] = await this.db<GoalRow[]>`SELECT id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
      last_evaluated_at, last_measured_ms, last_status, created_at, updated_at FROM harness_optimization_goals
      WHERE owner_id = ${owner} AND id = ${id}`;
    return row ? mapGoal(row) : null;
  }

  async create(owner: string, input: GoalCreateInput): Promise<CiGoal> {
    const id = crypto.randomUUID();
    const now = this.now();
    const [row] = await this.db<GoalRow[]>`INSERT INTO harness_optimization_goals
      (id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled, created_at, updated_at)
      VALUES (${id}, ${owner}, ${input.repository}, ${input.metric}, ${input.targetMs}, ${input.windowDays}, ${input.scheduleCron}, ${input.enabled}, ${now}::timestamptz, ${now}::timestamptz)
      RETURNING id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
        last_evaluated_at, last_measured_ms, last_status, created_at, updated_at`;
    return mapGoal(row!);
  }

  async update(id: string, owner: string, patch: GoalPatch): Promise<CiGoal | null> {
    return this.db.begin(async tx => {
      const [existing] = await tx<GoalRow[]>`SELECT id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
        last_evaluated_at, last_measured_ms, last_status, created_at, updated_at FROM harness_optimization_goals
        WHERE owner_id = ${owner} AND id = ${id} FOR UPDATE`;
      if (!existing) return null;
      const current = mapGoal(existing);
      const next = {
        repository: patch.repository ?? current.repository,
        metric: patch.metric ?? current.metric,
        targetMs: patch.targetMs ?? current.targetMs,
        windowDays: patch.windowDays ?? current.windowDays,
        scheduleCron: patch.scheduleCron ?? current.scheduleCron,
        enabled: patch.enabled ?? current.enabled,
      };
      const now = this.now();
      const [row] = await tx<GoalRow[]>`UPDATE harness_optimization_goals SET
        repository = ${next.repository}, metric = ${next.metric}, target_ms = ${next.targetMs},
        window_days = ${next.windowDays}, schedule_cron = ${next.scheduleCron}, enabled = ${next.enabled},
        updated_at = ${now}::timestamptz
        WHERE owner_id = ${owner} AND id = ${id}
        RETURNING id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
          last_evaluated_at, last_measured_ms, last_status, created_at, updated_at`;
      return row ? mapGoal(row) : null;
    });
  }

  async remove(id: string, owner: string): Promise<boolean> {
    const [row] = await this.db<{ id: string }[]>`DELETE FROM harness_optimization_goals
      WHERE owner_id = ${owner} AND id = ${id} RETURNING id`;
    return Boolean(row);
  }

  async listDue(now: Date = this.now()): Promise<CiGoal[]> {
    const rows = await this.db<GoalRow[]>`SELECT id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled,
      last_evaluated_at, last_measured_ms, last_status, created_at, updated_at FROM harness_optimization_goals
      WHERE enabled = true ORDER BY created_at`;
    return rows.map(mapGoal).filter(goal => isGoalDue(goal, now));
  }

  async recordEvaluation(
    id: string,
    evaluation: Pick<GoalEvaluation, "status" | "measuredMs">,
    now: Date = this.now(),
  ): Promise<void> {
    await this.db`UPDATE harness_optimization_goals SET
      last_evaluated_at = ${now.toISOString()}::timestamptz,
      last_measured_ms = ${evaluation.measuredMs},
      last_status = ${evaluation.status},
      updated_at = ${now.toISOString()}::timestamptz
      WHERE id = ${id}`;
  }
}

export function isGoalDue(goal: Pick<CiGoal, "enabled" | "scheduleCron" | "lastEvaluatedAt" | "createdAt">, now: Date): boolean {
  if (!goal.enabled) return false;
  const reference = goal.lastEvaluatedAt ?? goal.createdAt;
  if (!reference) return false;
  const from = new Date(reference);
  if (!Number.isFinite(from.getTime())) return false;
  const next = computeNextRun(goal.scheduleCron, from);
  return next !== null && Date.parse(next) <= now.getTime();
}

export interface GoalRunnerDeps {
  listDue(now: Date): Promise<CiGoal[]>;
  measure(goal: CiGoal, now: Date): Promise<CiMetricsSummary>;
  saveEvaluation(goal: CiGoal, evaluation: GoalEvaluation, now: Date): Promise<unknown>;
  launch(goal: CiGoal, prompt: string): Promise<unknown>;
  now?: () => number;
  onError?: (goal: CiGoal, error: unknown) => void;
}

/** Evaluates due goals and launches a session with a goal-oriented CI optimization prompt when a target is missed. */
export class GoalRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;

  constructor(
    private readonly deps: GoalRunnerDeps,
    private readonly intervalMs = 60_000,
  ) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(nowMs = this.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date(nowMs);
      const due = await this.deps.listDue(now);
      for (const goal of due) {
        try {
          const summary = await this.deps.measure(goal, now);
          const evaluation = evaluateGoal(goal, summary);
          await this.deps.saveEvaluation(goal, evaluation, now);
          if (evaluation.status === "missed") {
            await this.deps.launch(goal, buildGoalPrompt(goal, summary));
          }
        } catch (failure) {
          this.deps.onError?.(goal, failure);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

export { normalizeRepository };
