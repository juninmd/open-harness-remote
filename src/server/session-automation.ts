import type { SQL } from "bun";
import { fitSessionPrompt } from "./automation-prompt";
import type { PushPayload } from "./push";
import type { AutomationEnd } from "./routine-supervisor";
import type { Routine } from "./routines";
import { SessionError, type Session } from "./sessions";

export type PublishMode = "create" | "update" | "conflict" | "stop";

export type PromptJob = {
  id: number;
  sessionId: string;
  ownerId: string;
  text: string;
};

export type PublishJob = {
  sessionId: string;
  ownerId: string;
  mode: PublishMode;
  title: string;
  body: string;
};

export type PublishJobInput = {
  mode: PublishMode;
  title?: string;
  body?: string;
};

export type AutomationSessionRow = {
  id: string;
  owner: string;
  title: string;
  state: Session["state"];
  podUid: string | null;
  repositoryUrl: string | null;
  defaultBranch: string | null;
  branchName: string | null;
  prNumber: number | null;
  prUrl: string | null;
  description: string | null;
};

export interface AutomationQueueStore {
  enqueuePrompt(sessionId: string, ownerId: string, text: string): Promise<number>;
  pendingPrompts(): Promise<PromptJob[]>;
  markPromptSent(id: number): Promise<void>;
  discardPrompt(id: number): Promise<void>;
  hasPendingPrompts(sessionId: string): Promise<boolean>;
  enqueuePublish(sessionId: string, ownerId: string, job: PublishJobInput): Promise<unknown>;
  pendingPublish(): Promise<PublishJob[]>;
  clearPublish(sessionId: string): Promise<void>;
  clearSessionJobs(sessionId: string): Promise<void>;
  hasPending(sessionId: string): Promise<boolean>;
}

export class AutomationStore implements AutomationQueueStore {
  constructor(private readonly db: SQL, private readonly environment = "") {}

  async setAcceptanceCriteria(sessionId: string, owner: string, criteria: string | null): Promise<void> {
    const [row] = await this.db`
      INSERT INTO harness_session_automation (session_id, owner_id, acceptance_criteria)
      SELECT id, owner_id, ${criteria}::text FROM harness_sessions WHERE id = ${sessionId} AND owner_id = ${owner}
        AND (${this.environment}::text = '' OR environment_id = ${this.environment})
      ON CONFLICT (session_id) DO UPDATE SET acceptance_criteria = EXCLUDED.acceptance_criteria, updated_at = now()
      RETURNING session_id`;
    if (!row) throw new SessionError(404, "Sessão não encontrada.");
  }

  async getAcceptanceCriteria(sessionId: string, owner: string): Promise<string | null> {
    const [row] = await this.db<{ acceptance_criteria: string | null }[]>`
      SELECT acceptance_criteria FROM harness_session_automation
      WHERE session_id = ${sessionId} AND owner_id = ${owner}`;
    return row?.acceptance_criteria ?? null;
  }

  async linkRoutine(sessionId: string, owner: string, routineId: string, criteria: string | null = null): Promise<void> {
    const [row] = await this.db`
      INSERT INTO harness_session_automation (session_id, owner_id, acceptance_criteria, routine_id)
      SELECT id, owner_id, ${criteria}::text, ${routineId}::uuid FROM harness_sessions WHERE id = ${sessionId} AND owner_id = ${owner}
        AND (${this.environment}::text = '' OR environment_id = ${this.environment})
      ON CONFLICT (session_id) DO UPDATE SET
        acceptance_criteria = COALESCE(EXCLUDED.acceptance_criteria, harness_session_automation.acceptance_criteria),
        routine_id = EXCLUDED.routine_id, updated_at = now()
      RETURNING session_id`;
    if (!row) throw new SessionError(404, "Sessão não encontrada.");
  }

  async listPullRequestSessions(): Promise<AutomationSessionRow[]> {
    const rows = await this.db<{
      id: string; owner: string; title: string; state: Session["state"]; pod_uid: string | null;
      repository_url: string | null; default_branch: string | null; work_branch: string | null;
      github_pr_number: number | null; github_pr_url: string | null; acceptance_criteria: string | null;
    }[]>`SELECT session.id, session.owner_id AS owner, session.title, session.state, session.pod_uid,
        session.repository_url, session.default_branch, session.work_branch,
        session.github_pr_number, session.github_pr_url, automation.acceptance_criteria
      FROM harness_sessions session
      LEFT JOIN harness_session_automation automation ON automation.session_id = session.id
      WHERE session.environment_id = ${this.environment}
        AND session.github_pr_url IS NOT NULL AND session.github_pr_number IS NOT NULL
        AND session.state NOT IN ('archiving', 'archived')
      ORDER BY session.created_at`;
    return rows.map(row => ({
      id: row.id,
      owner: row.owner,
      title: row.title,
      state: row.state,
      podUid: row.pod_uid,
      repositoryUrl: row.repository_url,
      defaultBranch: row.default_branch,
      branchName: row.work_branch,
      prNumber: row.github_pr_number,
      prUrl: row.github_pr_url,
      description: row.acceptance_criteria,
    }));
  }

  async enqueuePrompt(sessionId: string, ownerId: string, text: string): Promise<number> {
    const bounded = fitSessionPrompt(text);
    if (!bounded) throw new SessionError(400, "O prompt automático está vazio.");
    const [row] = await this.db<{ id: number }[]>`
      INSERT INTO harness_session_prompts (session_id, owner_id, text)
      VALUES (${sessionId}, ${ownerId}, ${bounded}) RETURNING id`;
    return Number(row!.id);
  }

  async pendingPrompts(): Promise<PromptJob[]> {
    const rows = await this.db<{ id: number; session_id: string; owner_id: string; text: string }[]>`
      SELECT id, session_id, owner_id, text FROM harness_session_prompts
      WHERE sent_at IS NULL ORDER BY created_at, id LIMIT 100`;
    return rows.map(row => ({
      id: Number(row.id),
      sessionId: row.session_id,
      ownerId: row.owner_id,
      text: row.text,
    }));
  }

  async markPromptSent(id: number): Promise<void> {
    await this.db`UPDATE harness_session_prompts SET sent_at = now() WHERE id = ${id}`;
  }

  async discardPrompt(id: number): Promise<void> {
    await this.db`DELETE FROM harness_session_prompts WHERE id = ${id}`;
  }

  async hasPendingPrompts(sessionId: string): Promise<boolean> {
    const [row] = await this.db<{ pending: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM harness_session_prompts WHERE session_id = ${sessionId} AND sent_at IS NULL) AS pending`;
    return Boolean(row?.pending);
  }

  async enqueuePublish(sessionId: string, ownerId: string, job: PublishJobInput): Promise<void> {
    const title = (job.title ?? "").trim().slice(0, 256);
    const body = (job.body ?? "").slice(0, 8000);
    await this.db`INSERT INTO harness_session_publish_jobs (session_id, owner_id, mode, title, body)
      VALUES (${sessionId}, ${ownerId}, ${job.mode}, ${title}, ${body})
      ON CONFLICT (session_id) DO UPDATE SET owner_id = EXCLUDED.owner_id, mode = EXCLUDED.mode,
        title = EXCLUDED.title, body = EXCLUDED.body, created_at = now()`;
  }

  async pendingPublish(): Promise<PublishJob[]> {
    const rows = await this.db<{
      session_id: string; owner_id: string; mode: PublishMode; title: string; body: string;
    }[]>`SELECT session_id, owner_id, mode, title, body FROM harness_session_publish_jobs ORDER BY created_at LIMIT 100`;
    return rows.map(row => ({
      sessionId: row.session_id,
      ownerId: row.owner_id,
      mode: row.mode,
      title: row.title,
      body: row.body,
    }));
  }

  async clearPublish(sessionId: string): Promise<void> {
    await this.db`DELETE FROM harness_session_publish_jobs WHERE session_id = ${sessionId}`;
  }

  async clearSessionJobs(sessionId: string): Promise<void> {
    await this.db`DELETE FROM harness_session_prompts WHERE session_id = ${sessionId} AND sent_at IS NULL`;
    await this.db`DELETE FROM harness_session_publish_jobs WHERE session_id = ${sessionId}`;
  }

  async hasPending(sessionId: string): Promise<boolean> {
    const [row] = await this.db<{ pending: boolean }[]>`
      SELECT (
        EXISTS (SELECT 1 FROM harness_session_prompts WHERE session_id = ${sessionId} AND sent_at IS NULL)
        OR EXISTS (SELECT 1 FROM harness_session_publish_jobs WHERE session_id = ${sessionId})
      ) AS pending`;
    return Boolean(row?.pending);
  }
}

export interface SessionAutomationDeps {
  store: AutomationQueueStore;
  getSession(id: string, owner: string): Promise<Session>;
  resume(id: string, owner: string): Promise<unknown>;
  stop(id: string, owner: string): Promise<unknown>;
  peek(session: Session): Promise<{ working: boolean; permissionIds: string[] }>;
  sendPrompt(session: Session, text: string): Promise<unknown>;
  publish(session: Session, job: PublishJob): Promise<void>;
  notify(owner: string, payload: PushPayload): Promise<unknown>;
  /** True while the agent waits for something only a person can give; the session is not stopped meanwhile. */
  waitingForPerson?(sessionId: string): Promise<boolean>;
  /** Told how the automation ended, before its jobs are cleared. Returns true when a reported error needs no warning. */
  finished?(sessionId: string, end: AutomationEnd): Promise<boolean>;
}

/**
 * Server-side queue for automation prompts and publish jobs. It sends queued
 * prompts only when the agent is idle, waits for the turn to finish (two quiet
 * observations), stops the session and then publishes the branch. This keeps
 * the agent pod free of Git credentials, matching the manual PR flow.
 */
export class SessionAutomation {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private readonly quiet = new Map<string, number>();

  constructor(
    private readonly deps: SessionAutomationDeps,
    private readonly intervalMs = 5_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.quiet.clear();
  }

  private async load(sessionId: string, ownerId: string): Promise<Session | undefined> {
    try { return await this.deps.getSession(sessionId, ownerId); } catch { return undefined; }
  }

  private async notifyFailure(session: Session, ownerId: string, title: string, message: string) {
    const url = `/session?id=${encodeURIComponent(session.id)}`;
    await this.deps.notify(ownerId, {
      kind: "pull-request",
      title,
      body: message.slice(0, 140),
      tag: `automation-${session.id}`,
      url,
    }).catch(() => {});
  }

  /** A broken listener must not leave the queue stuck on this session. */
  private async finished(sessionId: string, end: AutomationEnd): Promise<boolean> {
    try { return await this.deps.finished?.(sessionId, end) ?? false; }
    catch (failure) {
      console.warn(`Automation [${sessionId}]: end not recorded: ${failure instanceof Error ? failure.message : "failed"}`);
      return false;
    }
  }

  private async failSession(session: Session, ownerId: string, message: string, end: AutomationEnd = { error: message }) {
    this.quiet.delete(session.id);
    await this.finished(session.id, end);
    await this.deps.store.clearSessionJobs(session.id).catch(() => {});
    await this.notifyFailure(session, ownerId, "Automação da sessão interrompida", message);
  }

  /** Resumes a stopped session when needed, then queues the prompt and publish job. */
  async launch(session: Session, owner: string, prompt: string, job: PublishJobInput): Promise<void> {
    if (await this.deps.store.hasPending(session.id)) return;
    if (session.state === "stopped") await this.deps.resume(session.id, owner);
    try {
      await this.deps.store.enqueuePrompt(session.id, owner, fitSessionPrompt(prompt));
      await this.deps.store.enqueuePublish(session.id, owner, job);
    } catch (failure) {
      await this.deps.store.clearSessionJobs(session.id).catch(() => {});
      throw failure;
    }
  }

  /** Arms a freshly created routine session: prompt + auto-publish (PR or stop). */
  async launchRoutine(session: Session, routine: Routine, prBody?: string): Promise<void> {
    const mode: PublishMode = routine.openPr ? "create" : "stop";
    await this.deps.store.enqueuePrompt(session.id, routine.ownerId, fitSessionPrompt(routine.prompt));
    await this.deps.store.enqueuePublish(session.id, routine.ownerId, {
      mode,
      title: routine.openPr ? routine.title : "",
      body: routine.openPr ? (prBody ?? routine.prompt) : "",
    });
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const prompts = await this.deps.store.pendingPrompts();
      const touched = new Set<string>();
      for (const job of prompts) {
        if (touched.has(job.sessionId)) continue;
        const session = await this.load(job.sessionId, job.ownerId);
        if (!session) {
          await this.deps.store.discardPrompt(job.id).catch(() => {});
          continue;
        }
        if (session.state === "stopped") {
          await this.failSession(session, job.ownerId, "A sessão parou antes de executar o prompt automático.",
            session.last_error ? { error: session.last_error } : { interrupted: true });
          continue;
        }
        if (session.state !== "running" || !session.pod_uid) continue;
        let snapshot: { working: boolean; permissionIds: string[] } | undefined;
        try { snapshot = await this.deps.peek(session); } catch { snapshot = undefined; }
        if (!snapshot || snapshot.working || snapshot.permissionIds.length > 0) continue;
        try {
          await this.deps.sendPrompt(session, job.text);
          await this.deps.store.markPromptSent(job.id);
          touched.add(job.sessionId);
          this.quiet.delete(job.sessionId);
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : "erro desconhecido";
          await this.finished(job.sessionId, { error: message });
          await this.deps.store.discardPrompt(job.id).catch(() => {});
          await this.deps.store.clearPublish(job.sessionId).catch(() => {});
          await this.notifyFailure(session, job.ownerId, "Falha no prompt automático", message);
        }
      }

      const jobs = await this.deps.store.pendingPublish();
      const live = new Set(jobs.map(job => job.sessionId));
      for (const id of [...this.quiet.keys()]) if (!live.has(id)) this.quiet.delete(id);
      for (let job of jobs) {
        const session = await this.load(job.sessionId, job.ownerId);
        if (!session) {
          await this.deps.store.clearPublish(job.sessionId).catch(() => {});
          continue;
        }
        if (await this.deps.store.hasPendingPrompts(job.sessionId)) continue;
        if (session.state === "stopped" && !session.pod_uid) {
          this.quiet.delete(job.sessionId);
          // The list above was read before the session stopped; the job may have changed since (for instance, the
          // agent's own PR request turned a routine's "create" into "stop"). Publish what is queued now.
          const current = (await this.deps.store.pendingPublish()).find(entry => entry.sessionId === job.sessionId);
          if (!current) continue;
          job = current;
          try {
            await this.deps.publish(session, job);
            await this.finished(job.sessionId, {});
            await this.deps.store.clearPublish(job.sessionId);
            if (job.mode !== "stop") {
              const url = `/session?id=${encodeURIComponent(session.id)}`;
              await this.deps.notify(job.ownerId, {
                kind: "pull-request",
                title: job.mode === "create" ? "Pull request aberto" : "Pull request atualizado",
                body: (job.title || session.title).slice(0, 140),
                tag: `automation-${session.id}`,
                url,
              }).catch(() => {});
            }
          } catch (failure) {
            const message = failure instanceof Error ? failure.message : "erro desconhecido";
            const expected = await this.finished(job.sessionId, { error: message });
            await this.deps.store.clearPublish(job.sessionId).catch(() => {});
            if (!expected) await this.notifyFailure(session, job.ownerId, "Automação de PR falhou", message);
          }
          continue;
        }
        if (session.state === "running" && session.pod_uid) {
          if (touched.has(job.sessionId)) continue;
          let snapshot: { working: boolean; permissionIds: string[] } | undefined;
          try { snapshot = await this.deps.peek(session); } catch { snapshot = undefined; }
          if (!snapshot) { this.quiet.delete(job.sessionId); continue; }
          const isQuiet = !snapshot.working && snapshot.permissionIds.length === 0 && !await this.deps.waitingForPerson?.(job.sessionId);
          const count = isQuiet ? (this.quiet.get(job.sessionId) ?? 0) + 1 : 0;
          if (count >= 2) {
            this.quiet.delete(job.sessionId);
            try { await this.deps.stop(session.id, job.ownerId); }
            catch (failure) {
              await this.failSession(session, job.ownerId, failure instanceof Error ? failure.message : "Não foi possível parar a sessão.");
            }
          } else if (count > 0) {
            this.quiet.set(job.sessionId, count);
          } else {
            this.quiet.delete(job.sessionId);
          }
        } else {
          this.quiet.delete(job.sessionId);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
