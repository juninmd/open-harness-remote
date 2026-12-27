import { contextTokenBreakdown } from "./context-usage";
import { NO_COMMITS_MESSAGE } from "./kubernetes";
import type { PushPayload } from "./push";
import { isCapacityError } from "./routine-runner";
import type { ActiveRun, RoutineRuns, RunOutcome, SettledRun } from "./routine-runs";
import type { Routine } from "./routines";
import type { Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";

/** What ended the automation of a session; `interrupted` means a person stopped it before the agent worked. */
export type AutomationEnd = { error?: string; interrupted?: boolean };

export type RoutineSupervisorDeps = {
  runs: Pick<RoutineRuns, "begin" | "failToStart" | "settle" | "recordTokens" | "active">;
  createSession(routine: Routine): Promise<Session>;
  /** Queues the prompt and what happens when the agent finishes. */
  arm(session: Session, routine: Routine): Promise<unknown>;
  stopSession(id: string, owner: string): Promise<unknown>;
  /** Drops queued prompts, publish jobs and pull request requests. */
  clearJobs(id: string): Promise<unknown>;
  /** Messages of a running session, read from its executor. */
  liveMessages(id: string, owner: string): Promise<unknown[]>;
  /** Messages saved when the session stopped. */
  transcript(id: string, owner: string): Promise<unknown[]>;
  notify(owner: string, payload: PushPayload): Promise<unknown>;
  now?: () => number;
};

const clean = (text: string, owner?: string) => redactSecrets(text, owner).trim().slice(0, 500) || "Erro desconhecido.";
const messageOf = (failure: unknown, owner?: string) => clean(failure instanceof Error ? failure.message : String(failure), owner);
const tokensOf = (messages: readonly unknown[]) => contextTokenBreakdown(messages as Parameters<typeof contextTokenBreakdown>[0])?.total;

/** How the last turn ended, as OpenCode recorded it. No messages at all is not evidence of a failure. */
export function turnOutcome(messages: readonly unknown[]): RunOutcome {
  const tokens = tokensOf(messages);
  const infos = (messages as { info?: { role?: unknown; outcome?: unknown; error?: unknown } }[]).map(message => message?.info);
  const lastPrompt = infos.findLastIndex(info => info?.role === "user");
  if (lastPrompt < 0) return { status: "completed", tokens };
  const ended = infos.slice(lastPrompt).findLast(info => info?.outcome);
  if (ended?.outcome === "failed") return { status: "failed", error: clean(typeof ended.error === "string" ? ended.error : "O agente terminou com erro."), tokens };
  // Interrupted, or stopped by a person before the turn closed.
  if (ended?.outcome !== "succeeded") return { status: "cancelled", tokens };
  return { status: "completed", tokens };
}

/**
 * Follows each routine run from the trigger to its end: records why it could not start, stops it at its time or
 * token limit, and settles it so that repeated failures pause the routine instead of repeating forever.
 */
export class RoutineSupervisor {
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  constructor(private readonly deps: RoutineSupervisorDeps, private readonly intervalMs = 30_000) {}

  start(): void {
    this.timer ??= setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async launch(routine: Routine): Promise<Session> {
    let session: Session | undefined;
    try {
      session = await this.deps.createSession(routine);
      await this.deps.runs.begin(routine, session.id);
      await this.deps.arm(session, routine);
      return session;
    } catch (failure) {
      if (session) await this.deps.stopSession(session.id, routine.ownerId).catch(() => {});
      // Without a free slot the occurrence stays queued; it did not run, so it did not fail either.
      if (!isCapacityError(failure)) await this.recordStartFailure(routine, session, messageOf(failure, routine.ownerId));
      throw failure;
    }
  }

  private async recordStartFailure(routine: Routine, session: Session | undefined, error: string): Promise<void> {
    try {
      const [run] = session ? await this.deps.runs.active(session.id) : [];
      const settled = run
        ? await this.deps.runs.settle(run.id, { status: "failed", error })
        : await this.deps.runs.failToStart(routine, error);
      await this.announce(settled, error, session?.id ?? null);
    } catch (failure) {
      console.warn(`Routine ${routine.id}: start failure not recorded: ${messageOf(failure)}`);
    }
  }

  /**
   * Called when the automation of a session ends, before its jobs are cleared. Returns true when the session is a
   * routine run that did not fail, so the caller has nothing to warn about.
   */
  async finish(sessionId: string, end: AutomationEnd = {}): Promise<boolean> {
    const [run] = await this.deps.runs.active(sessionId);
    if (!run) return false;
    // The agent asked for the pull request itself: the run ends when that request does.
    if (run.pullRequestState === "pending" && !end.error) return false;
    const outcome = await this.outcome(run, end);
    const settled = await this.deps.runs.settle(run.id, outcome);
    // The caller already warns about the errors it reports; only the pause is news.
    if (settled && (settled.pausedReason || !end.error)) await this.announce(settled, outcome.error ?? "", sessionId);
    return outcome.status !== "failed";
  }

  private async outcome(run: ActiveRun, end: AutomationEnd): Promise<RunOutcome> {
    const error = end.error ?? (run.pullRequestState === "failed" ? run.pullRequestError : null) ?? undefined;
    // A maintenance routine that found nothing to change has nothing to publish.
    const nothingToPublish = error?.includes(NO_COMMITS_MESSAGE);
    if (run.sessionError) return { status: "failed", error: clean(run.sessionError, run.ownerId) };
    if (end.interrupted) return { status: "cancelled" };
    const turn = turnOutcome(await this.deps.transcript(run.sessionId!, run.ownerId));
    // Publishing what a person interrupted halfway fails too, but it is the interruption that ended the run.
    if (!error || nothingToPublish || turn.status !== "completed") return turn;
    return { ...turn, status: "failed", error: clean(error, run.ownerId) };
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const run of await this.deps.runs.active()) {
        try { await this.supervise(run); }
        catch (failure) { console.warn(`Routine run ${run.id}: ${messageOf(failure)}`); }
      }
    } catch (failure) {
      console.warn(`Routine runs: ${messageOf(failure)}`);
    } finally {
      this.busy = false;
    }
  }

  private async supervise(run: ActiveRun): Promise<void> {
    if (!run.sessionId || !run.sessionState || run.sessionState === "archiving" || run.sessionState === "archived") {
      await this.deps.runs.settle(run.id, { status: "cancelled" });
      return;
    }
    if (run.sessionState === "stopped") {
      // Normally settled by the queue; this covers a manager that restarted in between.
      if (!run.waiting) await this.finish(run.sessionId);
      return;
    }
    if (run.sessionState === "stopping") return;
    const elapsed = (this.deps.now?.() ?? Date.now()) - Date.parse(run.startedAt);
    if (run.maxMinutes !== null && elapsed >= run.maxMinutes * 60_000) {
      await this.interrupt(run, `Tempo máximo de ${run.maxMinutes} min atingido.`);
      return;
    }
    if (run.maxTokens === null || run.sessionState !== "running") return;
    const used = tokensOf(await this.deps.liveMessages(run.sessionId, run.ownerId));
    if (!used) return;
    await this.deps.runs.recordTokens(run.id, used);
    if (used >= run.maxTokens) {
      await this.interrupt(run, `Limite de ${run.maxTokens.toLocaleString("pt-BR")} tokens atingido (${used.toLocaleString("pt-BR")} usados).`);
    }
  }

  private async interrupt(run: ActiveRun, error: string): Promise<void> {
    // Jobs go first: a stopped session with a publish job would still push what the agent left unfinished.
    await this.deps.clearJobs(run.sessionId!);
    await this.deps.stopSession(run.sessionId!, run.ownerId);
    await this.announce(await this.deps.runs.settle(run.id, { status: "failed", error }), error, run.sessionId);
  }

  private async announce(settled: SettledRun | undefined, error: string, sessionId: string | null): Promise<void> {
    if (settled?.status !== "failed") return;
    console.warn(`Routine ${settled.routineId} ${settled.pausedReason ? "paused after repeated failures" : "failed"}: ${error}`);
    await this.deps.notify(settled.ownerId, {
      kind: "completed",
      title: `${settled.pausedReason ? "Rotina pausada" : "Rotina falhou"}: ${settled.routineTitle}`.slice(0, 120),
      body: (settled.pausedReason ?? error).slice(0, 240),
      tag: `routine-${settled.routineId}`,
      url: sessionId && !settled.pausedReason ? `/session?id=${encodeURIComponent(sessionId)}` : "/settings#routines-settings",
    }).catch(() => {});
  }
}
