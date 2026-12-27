import type { SQL } from "bun";
import type { Routine } from "./routines";
import type { State } from "./sessions";

export type RoutineRunStatus = "running" | "completed" | "failed" | "cancelled";

export type RoutineRun = {
  id: string;
  routineId: string;
  routineTitle: string;
  sessionId: string | null;
  status: RoutineRunStatus;
  error: string | null;
  tokens: number | null;
  startedAt: string;
  finishedAt: string | null;
};

/** A run in progress, with what decides whether it is over or past its limits. */
export type ActiveRun = {
  id: string;
  ownerId: string;
  routineTitle: string;
  maxMinutes: number | null;
  maxTokens: number | null;
  startedAt: string;
  /** Null when the session was deleted. */
  sessionId: string | null;
  sessionState: State | null;
  sessionError: string | null;
  /** A prompt, a publish job or the agent's own pull request request is still queued. */
  waiting: boolean;
  pullRequestState: "pending" | "failed" | null;
  pullRequestError: string | null;
};

export type RunOutcome = { status: Exclude<RoutineRunStatus, "running">; error?: string; tokens?: number };
export type SettledRun = { ownerId: string; routineId: string; routineTitle: string; status: RoutineRunStatus; pausedReason: string | null };

const KEEP_RUNS = 50;
const iso = (value: string | Date) => value instanceof Date ? value.toISOString() : value;

export function pauseReason(failures: number, error: string): string {
  return `Pausada após ${failures === 1 ? "1 falha" : `${failures} falhas seguidas`}. Último erro: ${error}`;
}

export class RoutineRuns {
  constructor(
    private readonly db: SQL,
    private readonly environment: string,
    /** Consecutive failures that pause a routine. */
    private readonly maxFailures = 3,
  ) {}

  async begin(routine: Pick<Routine, "id">, sessionId: string): Promise<void> {
    await this.db`INSERT INTO harness_routine_runs (id, routine_id, session_id, status)
      VALUES (${crypto.randomUUID()}, ${routine.id}, ${sessionId}, 'running')`;
    await this.prune(routine.id);
  }

  /** Records a run that never got a session. */
  async failToStart(routine: Pick<Routine, "id">, error: string): Promise<SettledRun | undefined> {
    const settled = await this.db.begin(async tx => {
      await tx`INSERT INTO harness_routine_runs (id, routine_id, status, error, finished_at)
        VALUES (${crypto.randomUUID()}, ${routine.id}, 'failed', ${error}, now())`;
      return this.count(tx, routine.id, { status: "failed", error });
    });
    await this.prune(routine.id);
    return settled;
  }

  /** Closes a run once; a second call finds nothing running and changes nothing. */
  async settle(runId: string, outcome: RunOutcome): Promise<SettledRun | undefined> {
    return this.db.begin(async tx => {
      const [run] = await tx<{ routine_id: string }[]>`UPDATE harness_routine_runs
        SET status = ${outcome.status}, error = ${outcome.error ?? null}, tokens = COALESCE(${outcome.tokens ?? null}::bigint, tokens), finished_at = now()
        WHERE id = ${runId} AND status = 'running' RETURNING routine_id`;
      return run ? this.count(tx, run.routine_id, outcome) : undefined;
    });
  }

  /** A success clears the streak, a failure extends it and may pause the routine; a cancelled run says nothing about it. */
  private async count(tx: SQL, routineId: string, outcome: RunOutcome): Promise<SettledRun | undefined> {
    const [routine] = await tx<{ owner_id: string; title: string; enabled: boolean; consecutive_failures: number }[]>`
      SELECT owner_id, title, enabled, consecutive_failures FROM harness_routines
      WHERE id = ${routineId} AND environment_id = ${this.environment} FOR UPDATE`;
    if (!routine) return undefined;
    const failures = outcome.status === "failed" ? routine.consecutive_failures + 1
      : outcome.status === "completed" ? 0 : routine.consecutive_failures;
    const pausedReason = outcome.status === "failed" && routine.enabled && failures >= this.maxFailures
      ? pauseReason(failures, outcome.error ?? "erro desconhecido") : null;
    await tx`UPDATE harness_routines SET consecutive_failures = ${failures},
        enabled = enabled AND ${pausedReason === null}, disabled_reason = COALESCE(${pausedReason}::text, disabled_reason), updated_at = now()
      WHERE id = ${routineId}`;
    return { ownerId: routine.owner_id, routineId, routineTitle: routine.title, status: outcome.status, pausedReason };
  }

  async recordTokens(runId: string, tokens: number): Promise<void> {
    await this.db`UPDATE harness_routine_runs SET tokens = ${tokens} WHERE id = ${runId} AND status = 'running'`;
  }

  /** Every run in progress, or the one of a session. */
  async active(sessionId: string | null = null): Promise<ActiveRun[]> {
    const rows = await this.db<(Omit<ActiveRun, "startedAt"> & { startedAt: string | Date })[]>`
      SELECT run.id, routine.owner_id AS "ownerId", routine.title AS "routineTitle",
        routine.max_minutes AS "maxMinutes", routine.max_tokens::float8 AS "maxTokens", run.started_at AS "startedAt",
        run.session_id AS "sessionId", session.state AS "sessionState", session.last_error AS "sessionError",
        request.state AS "pullRequestState", request.error AS "pullRequestError",
        (COALESCE(request.state = 'pending', false)
          OR EXISTS (SELECT 1 FROM harness_session_prompts prompt WHERE prompt.session_id = run.session_id AND prompt.sent_at IS NULL)
          OR EXISTS (SELECT 1 FROM harness_session_publish_jobs job WHERE job.session_id = run.session_id)) AS waiting
      FROM harness_routine_runs run
      JOIN harness_routines routine ON routine.id = run.routine_id
      LEFT JOIN harness_sessions session ON session.id = run.session_id
      LEFT JOIN harness_pull_request_requests request ON request.session_id = run.session_id
      WHERE run.status = 'running' AND routine.environment_id = ${this.environment}
        AND (${sessionId}::uuid IS NULL OR run.session_id = ${sessionId}::uuid)
      ORDER BY run.started_at LIMIT 200`;
    return rows.map(row => ({ ...row, startedAt: iso(row.startedAt) }));
  }

  async list(owner: string, limit = 20): Promise<RoutineRun[]> {
    const rows = await this.db<(Omit<RoutineRun, "startedAt" | "finishedAt"> & { startedAt: string | Date; finishedAt: string | Date | null })[]>`
      SELECT run.id, run.routine_id AS "routineId", routine.title AS "routineTitle", run.session_id AS "sessionId",
        run.status, run.error, run.tokens::float8 AS tokens, run.started_at AS "startedAt", run.finished_at AS "finishedAt"
      FROM harness_routine_runs run JOIN harness_routines routine ON routine.id = run.routine_id
      WHERE routine.environment_id = ${this.environment} AND routine.owner_id = ${owner}
      ORDER BY run.started_at DESC LIMIT ${limit}`;
    return rows.map(row => ({ ...row, startedAt: iso(row.startedAt), finishedAt: row.finishedAt && iso(row.finishedAt) }));
  }

  private async prune(routineId: string): Promise<void> {
    await this.db`DELETE FROM harness_routine_runs WHERE routine_id = ${routineId} AND status <> 'running' AND id NOT IN (
      SELECT id FROM harness_routine_runs WHERE routine_id = ${routineId} ORDER BY started_at DESC LIMIT ${KEEP_RUNS})`;
  }
}
