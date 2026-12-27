import type { SQL } from "bun";
import { createHash, timingSafeEqual } from "node:crypto";
import { computeCiMetrics, type CiRunSample } from "./ci-metrics";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function metricsAuthorized(request: Request, token: string) {
  const header = request.headers.get("authorization")?.trim() ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  return Boolean(token) && Boolean(bearer) && bearer.length <= 4096 && timingSafeEqual(digest(bearer), digest(token));
}

/** Prometheus text format; gauges come from PostgreSQL so every manager replica reports the same view. */
export async function renderMetrics(db: SQL, environment: string) {
  const states = await db<{ state: string; count: number }[]>`SELECT state, count(*)::int AS count FROM harness_sessions
    WHERE environment_id = ${environment} GROUP BY state`;
  const [row] = await db<{ capacity: number }[]>`SELECT capacity FROM harness_environments WHERE id = ${environment}`;
  const known = ["starting", "running", "stopping", "stopped", "archiving", "archived"];
  const counts = new Map(states.map(item => [item.state, item.count]));
  const occupied = states.filter(item => item.state !== "stopped" && item.state !== "archived").reduce((sum, item) => sum + item.count, 0);

  const [ciTable] = await db<{ reg: string | null }[]>`SELECT to_regclass('harness_ci_runs')::text AS reg`;
  let ciLines: string[] = [];
  if (ciTable?.reg) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rows = await db<{
      repository: string; workflow_name: string; run_id: string; status: "success" | "failure";
      duration_ms: number; recorded_at: string | Date;
    }[]>`SELECT repository, workflow_name, run_id, status, duration_ms, recorded_at FROM harness_ci_runs
      WHERE recorded_at >= ${since}::timestamptz ORDER BY recorded_at LIMIT 5000`;
    const samples: CiRunSample[] = rows.map(item => ({
      repository: item.repository,
      workflowName: item.workflow_name,
      runId: item.run_id,
      status: item.status,
      durationMs: Number(item.duration_ms),
      recordedAt: item.recorded_at instanceof Date ? item.recorded_at.toISOString() : item.recorded_at,
    }));
    const summary = computeCiMetrics(samples, { windowDays: 7 });
    ciLines = [
      "# HELP harness_ci_runs_total Completed CI workflow runs in the last 7 days.",
      "# TYPE harness_ci_runs_total gauge",
      `harness_ci_runs_total ${summary.count}`,
      "# HELP harness_ci_duration_ms CI workflow run duration percentiles over the last 7 days.",
      "# TYPE harness_ci_duration_ms gauge",
      `harness_ci_duration_ms{quantile="0.5"} ${summary.p50Ms}`,
      `harness_ci_duration_ms{quantile="0.9"} ${summary.p90Ms}`,
      "# HELP harness_ci_pass_rate CI workflow pass rate over the last 7 days.",
      "# TYPE harness_ci_pass_rate gauge",
      `harness_ci_pass_rate ${summary.passRate}`,
    ];
  }

  const [goalsTable] = await db<{ reg: string | null }[]>`SELECT to_regclass('harness_optimization_goals')::text AS reg`;
  let goalLines: string[] = [];
  if (goalsTable?.reg) {
    const goalRows = await db<{ status: string; count: number }[]>`SELECT COALESCE(last_status, 'pending') AS status, count(*)::int AS count
      FROM harness_optimization_goals WHERE enabled = true GROUP BY COALESCE(last_status, 'pending')`;
    const goalCounts = new Map(goalRows.map(item => [item.status, item.count]));
    goalLines = [
      "# HELP harness_optimization_goals Enabled optimization goals by last status.",
      "# TYPE harness_optimization_goals gauge",
      ...["met", "missed", "insufficient_data", "pending"].map(status =>
        `harness_optimization_goals{status="${status}"} ${goalCounts.get(status) ?? 0}`),
    ];
  }

  const [runs] = await db<{ paused: number; running: number; failed: number }[]>`SELECT
      (SELECT count(*)::int FROM harness_routines WHERE environment_id = ${environment} AND NOT enabled AND consecutive_failures > 0) AS paused,
      (SELECT count(*)::int FROM harness_routine_runs run JOIN harness_routines routine ON routine.id = run.routine_id
        WHERE routine.environment_id = ${environment} AND run.status = 'running') AS running,
      (SELECT count(*)::int FROM harness_routine_runs run JOIN harness_routines routine ON routine.id = run.routine_id
        WHERE routine.environment_id = ${environment} AND run.status = 'failed' AND run.finished_at > now() - interval '24 hours') AS failed`;

  return [
    "# HELP harness_routines_paused Routines paused after repeated failures.",
    "# TYPE harness_routines_paused gauge",
    `harness_routines_paused ${runs!.paused}`,
    "# HELP harness_routine_runs Routine runs in progress, and those that failed in the last 24 hours.",
    "# TYPE harness_routine_runs gauge",
    `harness_routine_runs{status="running"} ${runs!.running}`,
    `harness_routine_runs{status="failed"} ${runs!.failed}`,
    "# HELP harness_sessions Sessions by state.",
    "# TYPE harness_sessions gauge",
    ...known.map(state => `harness_sessions{state="${state}"} ${counts.get(state) ?? 0}`),
    "# HELP harness_capacity_slots Concurrent sessions the environment admits.",
    "# TYPE harness_capacity_slots gauge",
    `harness_capacity_slots ${row?.capacity ?? 0}`,
    "# HELP harness_occupied_slots Sessions holding a slot (not stopped or archived).",
    "# TYPE harness_occupied_slots gauge",
    `harness_occupied_slots ${occupied}`,
    "# HELP harness_process_uptime_seconds Seconds since this manager started.",
    "# TYPE harness_process_uptime_seconds gauge",
    `harness_process_uptime_seconds ${Math.round(process.uptime())}`,
    ...ciLines,
    ...goalLines,
    "",
  ].join("\n");
}
