import type { SQL } from "bun";
import { SessionError } from "./sessions";

export type CiRunStatus = "success" | "failure";
export type CiTrend = "improving" | "worsening" | "stable" | "unknown";

export interface CiRunSample {
  repository: string;
  workflowName: string;
  runId: string;
  status: CiRunStatus;
  durationMs: number;
  recordedAt: string;
}

export interface CiWorkflowSummary {
  workflowName: string;
  count: number;
  p50Ms: number;
  p90Ms: number;
  passRate: number;
}

export interface CiMetricsSummary {
  repository?: string;
  windowDays: number;
  count: number;
  p50Ms: number;
  p90Ms: number;
  passRate: number;
  trend: CiTrend;
  trendDeltaPct: number;
  previousP90Ms: number | null;
  workflows: CiWorkflowSummary[];
  slowestWorkflows: CiWorkflowSummary[];
  recentRuns: Array<{
    runId: string;
    workflowName: string;
    status: CiRunStatus;
    durationMs: number;
    recordedAt: string;
  }>;
}

export interface CiMetricsQuery {
  repository?: string;
  windowDays?: number;
  now?: Date;
}

const MAX_WINDOW_DAYS = 90;
const MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Canonical repository key: GitHub URLs/slugs become lowercase owner/repo; other URLs lose trailing slashes. */
export function normalizeRepository(value: string): string {
  const trimmed = value.trim();
  const github = trimmed.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#]|$)/i)
    ?? trimmed.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (github) return (github[1] as string).toLowerCase();
  return trimmed.replace(/\/+$/, "");
}

export function parseRepositoryField(value: unknown): string {
  if (typeof value !== "string") throw new SessionError(400, "Informe um repositório válido (owner/repo ou URL HTTPS).");
  const normalized = normalizeRepository(value);
  const valid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized) || /^https:\/\/[^\s]{1,300}$/.test(normalized);
  if (!valid || normalized.length > 300) throw new SessionError(400, "Informe um repositório válido (owner/repo ou URL HTTPS).");
  return normalized;
}

/** Linear-interpolated percentile; p is a fraction from 0 to 1. Empty input yields 0. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const fraction = Math.min(1, Math.max(0, Number.isFinite(p) ? p : 0));
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return Math.round(sorted[lower]!);
  const weight = index - lower;
  return Math.round(sorted[lower]! + (sorted[upper]! - sorted[lower]!) * weight);
}

export const p50 = (values: number[]) => percentile(values, 0.5);
export const p90 = (values: number[]) => percentile(values, 0.9);

export function computeCiMetrics(samples: CiRunSample[], options: CiMetricsQuery = {}): CiMetricsSummary {
  const windowDays = options.windowDays ?? 7;
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > MAX_WINDOW_DAYS) {
    throw new SessionError(400, "Informe uma janela de 1 a 90 dias.");
  }
  const now = options.now ?? new Date();
  const cutoff = now.getTime() - windowDays * DAY_MS;
  const repository = options.repository ? normalizeRepository(options.repository) : undefined;
  const inWindow = samples
    .map(sample => ({ ...sample, repository: normalizeRepository(sample.repository) }))
    .filter(sample => {
      const recorded = Date.parse(sample.recordedAt);
      return Number.isFinite(recorded) && recorded >= cutoff && recorded <= now.getTime()
        && (!repository || sample.repository === repository);
    })
    .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.runId.localeCompare(b.runId));

  const durations = inWindow.map(sample => sample.durationMs);
  const count = inWindow.length;
  const p50Ms = p50(durations);
  const p90Ms = p90(durations);
  const passRate = count === 0 ? 0 : inWindow.filter(sample => sample.status === "success").length / count;

  let trend: CiTrend = "unknown";
  let trendDeltaPct = 0;
  let previousP90Ms: number | null = null;
  if (count >= 2) {
    const middle = Math.floor(count / 2);
    const older = inWindow.slice(0, middle).map(sample => sample.durationMs);
    const recent = inWindow.slice(middle).map(sample => sample.durationMs);
    previousP90Ms = p90(older);
    const recentP90 = p90(recent);
    if (previousP90Ms > 0) {
      trendDeltaPct = Number((((recentP90 - previousP90Ms) / previousP90Ms) * 100).toFixed(1));
      trend = Math.abs(trendDeltaPct) < 5 ? "stable" : trendDeltaPct < 0 ? "improving" : "worsening";
    }
  }

  const byWorkflow = new Map<string, CiRunSample[]>();
  for (const sample of inWindow) {
    const key = sample.workflowName || "workflow";
    const list = byWorkflow.get(key) ?? [];
    list.push(sample);
    byWorkflow.set(key, list);
  }
  const workflows = [...byWorkflow.entries()].map(([workflowName, list]) => {
    const listDurations = list.map(sample => sample.durationMs);
    return {
      workflowName,
      count: list.length,
      p50Ms: p50(listDurations),
      p90Ms: p90(listDurations),
      passRate: list.filter(sample => sample.status === "success").length / list.length,
    };
  }).sort((a, b) => b.p90Ms - a.p90Ms || b.p50Ms - a.p50Ms);

  return {
    ...(repository ? { repository } : {}),
    windowDays,
    count,
    p50Ms,
    p90Ms,
    passRate,
    trend,
    trendDeltaPct,
    previousP90Ms,
    workflows,
    slowestWorkflows: workflows.slice(0, 5),
    recentRuns: inWindow.slice(-10).reverse().map(sample => ({
      runId: sample.runId,
      workflowName: sample.workflowName,
      status: sample.status,
      durationMs: sample.durationMs,
      recordedAt: sample.recordedAt,
    })),
  };
}

export const aggregateCiRuns = computeCiMetrics;
export const summarizeCiRuns = computeCiMetrics;

type CiRunRow = {
  repository: string;
  workflow_name: string;
  run_id: string;
  status: CiRunStatus;
  duration_ms: number;
  recorded_at: string | Date;
};

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

function mapSample(row: CiRunRow): CiRunSample {
  return {
    repository: row.repository,
    workflowName: row.workflow_name,
    runId: row.run_id,
    status: row.status,
    durationMs: Number(row.duration_ms),
    recordedAt: iso(row.recorded_at),
  };
}

export class CiMetrics {
  constructor(
    private readonly db: SQL,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(input: CiRunSample): Promise<CiRunSample> {
    const repository = parseRepositoryField(input.repository);
    const workflowName = typeof input.workflowName === "string" ? input.workflowName.trim() : "";
    if (!workflowName || workflowName.length > 200) throw new SessionError(400, "Informe o nome do workflow (até 200 caracteres).");
    const runId = typeof input.runId === "string" ? input.runId.trim() : String(input.runId ?? "").trim();
    if (!runId || runId.length > 200) throw new SessionError(400, "Informe um identificador de execução válido.");
    if (input.status !== "success" && input.status !== "failure") throw new SessionError(400, "Informe um status de CI válido.");
    if (!Number.isFinite(input.durationMs) || input.durationMs < 0 || input.durationMs > MAX_DURATION_MS) {
      throw new SessionError(400, "Informe uma duração de CI válida em milissegundos.");
    }
    const recorded = Date.parse(input.recordedAt);
    const recordedAt = Number.isFinite(recorded) ? new Date(recorded).toISOString() : this.now().toISOString();
    const durationMs = Math.round(input.durationMs);
    await this.db`INSERT INTO harness_ci_runs (repository, workflow_name, run_id, status, duration_ms, recorded_at)
      VALUES (${repository}, ${workflowName}, ${runId}, ${input.status}, ${durationMs}, ${recordedAt}::timestamptz)
      ON CONFLICT (repository, workflow_name, run_id) DO UPDATE SET
        status = EXCLUDED.status, duration_ms = EXCLUDED.duration_ms, recorded_at = EXCLUDED.recorded_at`;
    return { repository, workflowName, runId, status: input.status, durationMs, recordedAt };
  }

  async recordRun(input: CiRunSample): Promise<CiRunSample> {
    return this.record(input);
  }

  async list(options: Omit<CiMetricsQuery, "now"> & { now?: Date } = {}): Promise<CiRunSample[]> {
    const windowDays = options.windowDays ?? 7;
    if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > MAX_WINDOW_DAYS) {
      throw new SessionError(400, "Informe uma janela de 1 a 90 dias.");
    }
    const now = options.now ?? this.now();
    const cutoff = new Date(now.getTime() - windowDays * DAY_MS).toISOString();
    const rows = options.repository
      ? await this.db<CiRunRow[]>`SELECT repository, workflow_name, run_id, status, duration_ms, recorded_at
          FROM harness_ci_runs WHERE repository = ${parseRepositoryField(options.repository)}
            AND recorded_at >= ${cutoff}::timestamptz AND recorded_at <= ${now.toISOString()}::timestamptz
          ORDER BY recorded_at, id LIMIT 5000`
      : await this.db<CiRunRow[]>`SELECT repository, workflow_name, run_id, status, duration_ms, recorded_at
          FROM harness_ci_runs WHERE recorded_at >= ${cutoff}::timestamptz AND recorded_at <= ${now.toISOString()}::timestamptz
          ORDER BY recorded_at, id LIMIT 5000`;
    return rows.map(mapSample);
  }

  async summary(options: CiMetricsQuery = {}): Promise<CiMetricsSummary> {
    const now = options.now ?? this.now();
    const windowDays = options.windowDays ?? 7;
    const samples = await this.list({
      ...(options.repository ? { repository: options.repository } : {}),
      windowDays,
      now,
    });
    return computeCiMetrics(samples, {
      ...(options.repository ? { repository: options.repository } : {}),
      windowDays,
      now,
    });
  }
}

export { CiMetrics as CiMetricsStore };
