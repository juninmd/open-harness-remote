import type { SQL } from "bun";
import type { SessionFailureCode } from "../shared/failure-codes";
import { delegationConcurrencyLimit, type DelegationStatus } from "../shared/delegation";
import { EnvironmentSettingsUnreadableError } from "./environment-settings";
import { classifyFailure, podFailureHint } from "./failure-code";
import { fitTranscript } from "./transcript-fit";
import { redactJson, redactSecrets } from "./utils/secret-redactor";
import { issueNumberFromUrl } from "../shared/lanes";
import type { ValidationRunResult } from "./validation";

export type State = "starting" | "running" | "stopping" | "stopped" | "archiving" | "archived";
export type Session = {
  id: string;
  title: string;
  state: State;
  pod_uid: string | null;
  last_error: string | null;
  /** Present on the internal lookup so background services can apply owner preferences. */
  owner_id?: string;
  failure_code?: SessionFailureCode | null;
  repository_url?: string | null;
  default_branch?: string | null;
  work_branch?: string | null;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
  last_activity_at?: string;
  pull_request_created_at?: string | null;
  last_resumed_at?: string | null;
  issue_url?: string | null;
  issue_lane?: string | null;
  board_lane?: string | null;
  parent_session_id?: string | null;
  delegation_depth?: number;
  delegation_status?: DelegationStatus | null;
  delegation_task?: string | null;
  delegation_result?: string | null;
  delegation_error?: string | null;
  delegation_requested_at?: string | null;
  delegation_completed_at?: string | null;
  delegation_result_delivered_at?: string | null;
};
export type SessionList = { capacity: number; occupied: number; sessions: Session[] };

/** Placeholder for sessions created without a user title. The OpenCode
 * executor generates the real title after the first prompt (same split as
 * T3 Code: an empty title at session.create asks OpenCode to title it);
 * the generated title is then synced back over this placeholder. */
export const untitledSessionTitle = "Nova sessão";

export type Executor = {
  ensureVolume(id: string): Promise<void>;
  getPod(id: string): Promise<{
    uid: string; ready: boolean; terminating: boolean; createdAt?: string; deletionTimestamp?: string; notReadySince?: string; restartCount?: number;
    phase?: string; waitingReason?: string; waitingMessage?: string; schedulingReason?: string; schedulingMessage?: string;
  } | undefined>;
  createPod(id: string, provider?: { env: Record<string, string> }): Promise<void>;
  stopPod(id: string): Promise<void>;
  forceStopPod?(id: string): Promise<void>;
  checkWorkspaceForArchive(id: string, provider: { env: Record<string, string> }): Promise<string | undefined>;
  archiveSession(id: string): Promise<boolean>;
  validateWorkspace?(id: string): Promise<{ validation: ValidationRunResult; baseline?: ValidationRunResult }>;
  readBaseline?(id: string, uid: string): Promise<ValidationRunResult | undefined>;
};

export const EXECUTOR_START_TIMEOUT_MS = 10 * 60_000;

/**
 * How long the executor has been unavailable: since the pod last stopped being Ready, or since it was
 * created if it never was. Timing from creation alone stopped hours-old sessions on a container restart.
 */
export const POD_DELETE_TIMEOUT_MS = 5 * 60_000;
/** A container that keeps crashing after passing its probe never stays not-Ready for 10 minutes in a row. */
export const EXECUTOR_CRASH_RESTARTS = 5;

/**
 * How long the executor has been unavailable: since the pod last stopped being Ready, or since it was
 * created if it never was. Timing from creation alone stopped hours-old sessions on a container restart.
 */
export function notReadyForMs(pod: { createdAt?: string; notReadySince?: string }, now = Date.now()): number {
  // The kubelet's clock stamps Ready; a node clock ahead of the manager must not push the start into the future.
  const since = Math.min(now, Math.max(Date.parse(pod.createdAt ?? "") || 0, Date.parse(pod.notReadySince ?? "") || 0));
  return since ? now - since : 0;
}

/** Was Ready before and lost it, as opposed to a pod still starting. */
export function lostReadiness(pod: { createdAt?: string; notReadySince?: string; restartCount?: number }): boolean {
  const created = Date.parse(pod.createdAt ?? "");
  const lost = Date.parse(pod.notReadySince ?? "");
  return (pod.restartCount ?? 0) > 0 || (Number.isFinite(created) && Number.isFinite(lost) && lost - created > 60_000);
}

export class SessionError extends Error {
  constructor(readonly status: number, message: string, readonly capacityExceeded = false) {
    super(message);
  }
}

/**
 * Resolves the child depth from the parent row plus its ancestor chain, rejecting cycles,
 * self-parenting and delegation beyond the configured limit.
 */
export function resolveDelegationDepth(
  chain: Array<{ id: string; parent_session_id: string | null; delegation_depth: number }>,
  parentId: string,
  maxDepth: number,
): number {
  if (!chain.length) throw new SessionError(404, "Sessão não encontrada.");
  const byId = new Map(chain.map(row => [row.id, row]));
  if (!byId.has(parentId)) throw new SessionError(409, "Ciclo de delegação detectado.");
  const seen = new Set<string>();
  let current: string | null = parentId;
  while (current) {
    if (seen.has(current)) throw new SessionError(409, "Ciclo de delegação detectado.");
    seen.add(current);
    const node = byId.get(current);
    if (!node) throw new SessionError(409, "Ciclo de delegação detectado.");
    if (node.parent_session_id === node.id) throw new SessionError(409, "Ciclo de delegação detectado.");
    current = node.parent_session_id;
  }
  const parent = byId.get(parentId)!;
  if (parent.delegation_depth >= maxDepth) throw new SessionError(409, "Profundidade máxima de delegação atingida.");
  return parent.delegation_depth + 1;
}

export class Sessions {
  /** Active sessions one account may hold at once (0 = only the environment capacity applies). */
  maxPerAccount = 0;

  constructor(
    private readonly db: SQL,
    private readonly environment: string,
    private readonly executor: Executor,
    private readonly providerForOwner?: (owner: string, repositoryUrl?: string, defaultBranch?: string, workBranch?: string, context?: { prompt?: string }) => Promise<{ env: Record<string, string> } | undefined>,
    private readonly captureTranscript?: (session: Session) => Promise<unknown[] | undefined>,
  ) {}

  private async assertAccountQuota(tx: SQL, owner: string) {
    if (!this.maxPerAccount) return;
    const [usage] = await tx<{ occupied: number }[]>`SELECT count(*)::int AS occupied FROM harness_sessions
      WHERE environment_id = ${this.environment} AND owner_id = ${owner} AND state NOT IN ('stopped', 'archived')`;
    if (usage.occupied >= this.maxPerAccount) {
      throw new SessionError(409, `Você atingiu o limite de sessões ativas por conta (${this.maxPerAccount}). Pare uma sessão para abrir outra.`, true);
    }
  }

  async initialize(capacity: number) {
    await this.db`INSERT INTO harness_environments (id, capacity) VALUES (${this.environment}, ${capacity})
      ON CONFLICT (id) DO UPDATE SET capacity = EXCLUDED.capacity`;
    // Migration 014 adds this column; keeping the idempotent guard here lets older test fixtures run too.
    await this.db`ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS failure_code text`;
  }

  async list(owner = "local"): Promise<SessionList> {
    const [environment] = await this.db<{ capacity: number }[]>`
      SELECT capacity FROM harness_environments WHERE id = ${this.environment}`;
    const sessions = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
      FROM harness_sessions WHERE environment_id = ${this.environment} AND owner_id = ${owner}
      ORDER BY created_at DESC`;
    const [usage] = await this.db<{ occupied: number }[]>`SELECT count(*)::int AS occupied
      FROM harness_sessions WHERE environment_id = ${this.environment} AND state NOT IN ('stopped', 'archived')`;
    return {
      capacity: environment.capacity,
      occupied: usage.occupied,
      sessions,
    };
  }

  /** Running sessions across all owners, for background watchers (push notifications). */
  async listRunning() {
    return this.db<(Session & { owner_id: string })[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id
      FROM harness_sessions WHERE environment_id = ${this.environment} AND state = 'running' AND pod_uid IS NOT NULL`;
  }

  async get(id: string, owner: string) {
    const [session] = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
      FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${id}
        AND owner_id = ${owner}`;
    if (!session) throw new SessionError(404, "Sessão não encontrada.");
    return session;
  }

  async create(requestId: string, title: string, owner = "local", repository?: { url: string; defaultBranch: string }, delegation?: { parentSessionId: string; task: string; maxDepth: number }) {
    const effectiveTitle = title.trim() || untitledSessionTitle;
    return this.db.begin(async tx => {
      const [environment] = await tx<{ capacity: number }[]>`
        SELECT capacity FROM harness_environments WHERE id = ${this.environment} FOR UPDATE`;
      const [existing] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
        FROM harness_sessions WHERE environment_id = ${this.environment}
          AND request_id = ${requestId} AND owner_id = ${owner}`;
      if (existing) {
        if (existing.title !== effectiveTitle || (existing.repository_url ?? null) !== (repository?.url ?? null)
          || (existing.default_branch ?? null) !== (repository?.defaultBranch ?? null)
          || (delegation && existing.parent_session_id !== delegation.parentSessionId)) {
          throw new SessionError(409, "A chave de solicitação já foi usada com outra configuração.");
        }
        return existing;
      }
      let delegationDepth = 0;
      if (delegation) {
        const [parent] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
          FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${delegation.parentSessionId} FOR UPDATE`;
        if (!parent || parent.owner_id !== owner) throw new SessionError(404, "Sessão não encontrada.");
        if (parent.state !== "running") throw new SessionError(409, "A sessão precisa estar em execução para delegar.");
        const chain = await tx<{ id: string; parent_session_id: string | null; delegation_depth: number }[]>`
          WITH RECURSIVE chain AS (
            SELECT id, parent_session_id, delegation_depth FROM harness_sessions
              WHERE environment_id = ${this.environment} AND id = ${parent.id}
            UNION
            SELECT ancestor.id, ancestor.parent_session_id, ancestor.delegation_depth FROM harness_sessions ancestor
              JOIN chain ON ancestor.id = chain.parent_session_id
              WHERE ancestor.environment_id = ${this.environment}
          )
          SELECT id, parent_session_id, delegation_depth FROM chain`;
        delegationDepth = resolveDelegationDepth(chain, parent.id, delegation.maxDepth);
        const maxConcurrentChildren = delegationConcurrencyLimit(environment.capacity);
        const [children] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_sessions
          WHERE environment_id = ${this.environment} AND parent_session_id = ${parent.id}
            AND delegation_status IN ('pending', 'running') AND state NOT IN ('archived', 'archiving')`;
        if (children.count >= maxConcurrentChildren) throw new SessionError(409, "Todas as vagas estão ocupadas.", true);
      }
      const [usage] = await tx<{ occupied: number }[]>`SELECT count(*)::int AS occupied
        FROM harness_sessions WHERE environment_id = ${this.environment} AND state NOT IN ('stopped', 'archived')`;
      if (usage.occupied >= environment.capacity) throw new SessionError(409, "Todas as vagas estão ocupadas.", true);
      await this.assertAccountQuota(tx, owner);
      const id = crypto.randomUUID();
      const workBranch = `harness/${id.slice(0, 8)}`;
      const [session] = await tx<Session[]>`INSERT INTO harness_sessions
        (id, environment_id, owner_id, request_id, title, state, repository_url, default_branch, work_branch,
          parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_requested_at, last_activity_at)
        VALUES (${id}, ${this.environment}, ${owner}, ${requestId}, ${effectiveTitle}, 'starting', ${repository?.url ?? null}, ${repository?.defaultBranch ?? null}, ${workBranch},
          ${delegation?.parentSessionId ?? null}, ${delegationDepth}, ${delegation ? "pending" : null}, ${delegation?.task ?? null}, now(), now())
        RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
      return session;
    });
  }

  /** `automatic`: PR automation, not a person, is resuming. It must not mark the session as kept by its owner. */
  async change(id: string, action: "stop" | "resume", owner = "local", automatic = false) {
    return this.db.begin(async tx => {
      const [environment] = await tx<{ capacity: number }[]>`
        SELECT capacity FROM harness_environments WHERE id = ${this.environment} FOR UPDATE`;
      const [session] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
        FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${id}
          AND owner_id = ${owner} FOR UPDATE`;
      if (!session) throw new SessionError(404, "Sessão não encontrada.");
      if (session.state === "archiving" || session.state === "archived") {
        throw new SessionError(409, "Sessões em arquivamento ou arquivadas não podem ser alteradas.");
      }
      if (action === "resume") {
        // A stored board lane (an imported issue's, a manual move, a pull from labels) describes the card before
        // this run. Clearing it lets the card follow the run's outcome afterwards: review with a PR, blocked on
        // error, backlog otherwise. Otherwise it snapped back to the old lane once the session stopped.
        if (session.state === "stopping") throw new SessionError(409, "A sessão ainda está parando.");
        if (session.state !== "stopped") return session;
        const [usage] = await tx<{ occupied: number }[]>`SELECT count(*)::int AS occupied
          FROM harness_sessions WHERE environment_id = ${this.environment} AND state NOT IN ('stopped', 'archived')`;
        if (usage.occupied >= environment.capacity) throw new SessionError(409, "Todas as vagas estão ocupadas.", true);
        await this.assertAccountQuota(tx, owner);
      } else if (session.state === "stopped" || session.state === "stopping") {
        return session;
      }
      const state = action === "stop" ? "stopping" : "starting";
      const [updated] = action === "resume"
        ? await tx<Session[]>`UPDATE harness_sessions SET state = ${state}, last_error = NULL, failure_code = NULL, last_activity_at = now(),
            last_resumed_at = CASE WHEN ${automatic} THEN last_resumed_at ELSE now() END, board_lane = NULL
            WHERE id = ${id} RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`
        : await tx<Session[]>`UPDATE harness_sessions SET state = ${state}, last_error = NULL, failure_code = NULL, last_activity_at = now()
        WHERE id = ${id} RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
      return updated;
    });
  }

  async archive(id: string, owner = "local", expiredAt?: Date) {
    return this.db.begin(async tx => {
      const [session] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
        FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${id}
          AND owner_id = ${owner} FOR UPDATE`;
      if (!session) throw new SessionError(404, "Sessão não encontrada.");
      if (expiredAt) {
        const [eligible] = await tx`SELECT id FROM harness_sessions WHERE id = ${id}
          AND state = 'stopped' AND pod_uid IS NULL
          AND github_pr_number IS NOT NULL AND pull_request_created_at IS NOT NULL
          AND (last_resumed_at IS NULL OR last_resumed_at < pull_request_created_at)
          AND GREATEST(last_activity_at, pull_request_created_at, last_resumed_at) <= ${expiredAt}::timestamptz - interval '1 day'`;
        if (!eligible) throw new SessionError(409, "A sessão não atende mais aos critérios de arquivamento automático.");
      }
      if (session.state === "archived" || session.state === "archiving") return session;
      if (session.state === "running") {
        throw new SessionError(409, "Pare a sessão antes de arquivar. A transcrição é capturada automaticamente ao parar.");
      }
      // A thread is durable; the provider session is disposable (same split
      // as T3 Code). Archiving must never deadlock on a missing transcript:
      // capture-on-stop normally writes one, and if the executor was never
      // reachable we record an empty transcript and proceed. Repository
      // safety below still blocks archiving unpublished work.
      const [transcript] = await tx<{ session_id: string }[]>`SELECT session_id FROM harness_session_transcripts
        WHERE session_id = ${id} AND owner_id = ${owner}`;
      if (!transcript) {
        await tx`INSERT INTO harness_session_transcripts (session_id, owner_id, transcript)
          SELECT id, owner_id, ${tx.json([])} FROM harness_sessions WHERE id = ${id} AND owner_id = ${owner}
          ON CONFLICT (session_id) DO NOTHING`;
      }
      if (session.repository_url) {
        const provider = await this.providerForOwner?.(owner, session.repository_url, session.default_branch ?? undefined, session.work_branch ?? undefined)
          .catch(() => undefined);
        if (!provider) throw new SessionError(409, "Não foi possível verificar a branch remota. Configure o token GitHub/GitLab e tente arquivar novamente.");
        let reason: string | undefined;
        try { reason = await this.executor.checkWorkspaceForArchive(id, provider); }
        catch { throw new SessionError(409, "Não foi possível verificar o workspace com segurança. Os arquivos foram mantidos; tente novamente."); }
        if (reason) throw new SessionError(409, reason);
      }
      const [updated] = await tx<Session[]>`UPDATE harness_sessions SET state = 'archiving', last_error = NULL, failure_code = NULL,
          delegation_status = CASE WHEN delegation_status IN ('pending', 'running') THEN 'cancelled' ELSE delegation_status END,
          delegation_error = CASE WHEN delegation_status IN ('pending', 'running') THEN 'Sessão arquivada.' ELSE delegation_error END,
          delegation_completed_at = CASE WHEN delegation_status IN ('pending', 'running') THEN now() ELSE delegation_completed_at END
        WHERE id = ${id} RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
      return updated;
    });
  }

  async saveTranscript(id: string, owner: string, transcript: unknown[]) {
    // Past the limit, cut long outputs and then the oldest messages. Never drop the copy already saved: it is
    // all an archived session has left.
    const fitted = fitTranscript(redactJson(transcript, owner));
    if (!fitted) throw new SessionError(413, "A transcrição excede o limite de armazenamento de 8 MiB.");
    const clean = fitted.transcript;
    await this.db`INSERT INTO harness_session_transcripts (session_id, owner_id, transcript)
      SELECT id, owner_id, ${this.db.json(clean)} FROM harness_sessions
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
      ON CONFLICT (session_id) DO UPDATE SET transcript = EXCLUDED.transcript, captured_at = now()
        WHERE harness_session_transcripts.owner_id = EXCLUDED.owner_id
          AND harness_session_transcripts.transcript IS DISTINCT FROM EXCLUDED.transcript`;
  }

  /** Adopts the title OpenCode generated for a still-untitled session. */
  async renameGeneratedTitle(id: string, owner: string, generated: string) {
    const title = generated.trim();
    if (!title || title.length > 100 || title === untitledSessionTitle) return;
    await this.db`UPDATE harness_sessions SET title = ${title}
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
        AND title = ${untitledSessionTitle}`;
  }

  /** Renames a session owned by `owner`; the title is trimmed and bounded like session creation. */
  async rename(id: string, owner: string, title: string) {
    const clean = title.trim();
    if (!clean || clean.includes("\0") || clean.length > 100) {
      throw new SessionError(400, "Informe um título de 1 a 100 caracteres.");
    }
    const [updated] = await this.db<Session[]>`UPDATE harness_sessions SET title = ${clean}, last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
      RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
    if (!updated) throw new SessionError(404, "Sessão não encontrada.");
    return updated;
  }

  async readTranscript(id: string, owner: string) {
    const [row] = await this.db<{ transcript: unknown }[]>`SELECT transcript FROM harness_session_transcripts
      WHERE session_id = ${id} AND owner_id = ${owner}`;
    return Array.isArray(row?.transcript) ? redactJson(row.transcript, owner) : [];
  }

  async createPullRequest(id: string, owner: string, create: (session: Session) => Promise<{ number: number; url: string }>) {
    return this.db.begin(async tx => {
      const [session] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
        FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner} FOR UPDATE`;
      if (!session) throw new SessionError(404, "Sessão não encontrada.");
      if (!session.repository_url || !session.default_branch || !session.work_branch) {
        throw new SessionError(409, "Esta sessão não está vinculada a um repositório GitHub ou GitLab.");
      }
      if (session.github_pr_number && session.github_pr_url) return session;
      if (session.state !== "stopped" || session.pod_uid) {
        throw new SessionError(409, "Pare a sessão antes de abrir um pull request.");
      }
      const pullRequest = await create(session);
      const [updated] = await tx<Session[]>`UPDATE harness_sessions SET github_pr_number = ${pullRequest.number}, github_pr_url = ${pullRequest.url}, pull_request_created_at = now(), last_activity_at = now()
        WHERE id = ${id} RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
      return updated;
    });
  }

  async recordActivity(id: string, owner = "local") {
    await this.db`UPDATE harness_sessions SET last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
        AND state IN ('starting', 'running', 'stopped')`;
  }

  /** Manual board move or lane pull: remembers the card's column without touching lifecycle state. */
  /**
   * Stores the card's column. `onlyIfStopped` is for the issue sync: its session list can be older than a resume,
   * and a lane pulled from labels must not land on a card that started running meanwhile; the session is then
   * returned unchanged (still running), so the caller can tell nothing moved.
   */
  async setBoardLane(id: string, owner: string, lane: string | null, onlyIfStopped = false) {
    const [session] = await this.db<Session[]>`UPDATE harness_sessions SET board_lane = ${lane}, last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
        AND state NOT IN ('archiving', 'archived') AND (NOT ${onlyIfStopped}::boolean OR state = 'stopped')
      RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
    if (!session && onlyIfStopped) return this.get(id, owner);
    if (!session) throw new SessionError(404, "Sessão não encontrada.");
    return session;
  }

  async setIssueLane(id: string, owner: string, lane: string | null) {
    await this.db`UPDATE harness_sessions SET issue_lane = ${lane}
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}`;
  }

  async setIssueLink(id: string, owner: string, issueUrl: string | null) {
    const [session] = await this.db<Session[]>`UPDATE harness_sessions SET issue_url = ${issueUrl}, issue_lane = NULL
      WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner}
        AND state NOT IN ('archiving', 'archived')
      RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
    if (!session) throw new SessionError(404, "Sessão não encontrada.");
    return session;
  }

  /** Creates a dormant session for an issue carrying a lane label (never starts a pod). */
  async importIssue(owner: string, input: {
    repositoryUrl: string;
    defaultBranch: string;
    issueUrl: string;
    title: string;
    lane: string;
  }): Promise<{ session: Session; created: boolean }> {
    return this.db.begin(async tx => {
      const [existing] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at
        FROM harness_sessions WHERE environment_id = ${this.environment} AND owner_id = ${owner}
          AND issue_url = ${input.issueUrl} AND state NOT IN ('archived', 'archiving') FOR UPDATE`;
      if (existing) return { session: existing, created: false };
      const id = crypto.randomUUID();
      const workBranch = `harness/${id.slice(0, 8)}`;
      const title = input.title.trim().slice(0, 100) || `Issue ${issueNumberFromUrl(input.issueUrl) ?? ""}`.trim();
      const [session] = await tx<Session[]>`INSERT INTO harness_sessions
        (id, environment_id, owner_id, request_id, title, state, repository_url, default_branch, work_branch,
         issue_url, issue_lane, board_lane, last_activity_at)
        VALUES (${id}, ${this.environment}, ${owner}, ${crypto.randomUUID()}, ${title}, 'stopped',
          ${input.repositoryUrl}, ${input.defaultBranch}, ${workBranch}, ${input.issueUrl}, ${input.lane}, ${input.lane}, now())
        RETURNING id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane, parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error, delegation_requested_at, delegation_completed_at, delegation_result_delivered_at`;
      return { session, created: true };
    });
  }

  async archiveExpiredPullRequests(now = new Date()) {
    const candidates = await this.db<{ id: string; owner_id: string }[]>`SELECT id, owner_id FROM harness_sessions
      WHERE environment_id = ${this.environment}
        AND state = 'stopped' AND pod_uid IS NULL
        AND github_pr_number IS NOT NULL AND pull_request_created_at IS NOT NULL
        AND (last_resumed_at IS NULL OR last_resumed_at < pull_request_created_at)
        AND EXISTS (SELECT 1 FROM harness_session_transcripts transcript
          WHERE transcript.session_id = harness_sessions.id AND transcript.owner_id = harness_sessions.owner_id)
        AND GREATEST(last_activity_at, pull_request_created_at, last_resumed_at) <= ${now}::timestamptz - interval '1 day'`;
    const archived: { id: string; state: State }[] = [];
    for (const { id, owner_id } of candidates) {
      try {
        const session = await this.archive(id, owner_id, now);
        archived.push({ id, state: session.state });
      } catch (error) {
        if (!(error instanceof SessionError) || ![404, 409].includes(error.status)) throw error;
        if (error.status === 409) {
          const message = redactSecrets(`Arquivamento automático adiado. ${error.message}`, owner_id);
          await this.db`UPDATE harness_sessions SET last_error = ${message}, failure_code = 'workspace'
            WHERE environment_id = ${this.environment} AND id = ${id} AND owner_id = ${owner_id}
              AND state = 'stopped' AND pod_uid IS NULL
              AND (last_resumed_at IS NULL OR last_resumed_at < pull_request_created_at)
              AND GREATEST(last_activity_at, pull_request_created_at, last_resumed_at) <= ${now}::timestamptz - interval '1 day'
              AND (last_error IS DISTINCT FROM ${message} OR failure_code IS DISTINCT FROM 'workspace')`;
        }
      }
    }
    return archived;
  }

  private async captureTranscriptBestEffort(session: Session, owner: string, tx: SQL) {
    if (!this.captureTranscript) return;
    try {
      const captured = await this.captureTranscript({ ...session, owner_id: owner });
      const transcript = Array.isArray(captured) ? fitTranscript(redactJson(captured, owner))?.transcript : undefined;
      if (!transcript) return;
      // Written through the reconcile transaction itself: a separate
      // connection would deadlock on the session row lock (FOR UPDATE).
      await tx`INSERT INTO harness_session_transcripts (session_id, owner_id, transcript)
        SELECT id, owner_id, ${tx.json(transcript)} FROM harness_sessions
        WHERE environment_id = ${this.environment} AND id = ${session.id} AND owner_id = ${owner}
        ON CONFLICT (session_id) DO UPDATE SET transcript = EXCLUDED.transcript, captured_at = now()
          WHERE harness_session_transcripts.owner_id = EXCLUDED.owner_id
            AND harness_session_transcripts.transcript IS DISTINCT FROM EXCLUDED.transcript`;
    } catch { /* Stopping/archiving must proceed even if capture fails. */ }
  }

  async reconcile(): Promise<{ transitioning: boolean }> {
    const candidates = await this.db<{ id: string; owner_id: string; repository_url: string | null; default_branch: string | null; work_branch: string | null }[]>`SELECT id, owner_id, repository_url, default_branch, work_branch FROM harness_sessions
      WHERE environment_id = ${this.environment} AND state NOT IN ('stopped', 'archived') ORDER BY created_at`;
    let transitioning = false;
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const next = candidates[cursor++];
        if (!next) return;
        const { id, owner_id } = next;
        await this.db.begin(async tx => {
          const [session] = await tx<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, repository_url, default_branch, work_branch, github_pr_number, github_pr_url
            FROM harness_sessions WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
          if (!session || session.state === "stopped" || session.state === "archived") return;
          let state: State = session.state;
          let uid = session.pod_uid;
          let error: string | null = null;
          let failureCode: SessionFailureCode | null = null;
          try {
            const pod = await this.executor.getPod(id);
            if (session.state === "stopping") {
              if (pod) {
                if (!pod.terminating) {
                  await this.captureTranscriptBestEffort(session, owner_id, tx);
                  await this.executor.stopPod(id);
                } else if (pod.deletionTimestamp && Date.now() - Date.parse(pod.deletionTimestamp) > POD_DELETE_TIMEOUT_MS) {
                  // Deletion is stuck (e.g. kubelet still pulling the image).
                  // Force-remove the pod object so the session can settle.
                  await this.executor.forceStopPod?.(id);
                }
              } else {
                state = "stopped";
                uid = null;
              }
            } else if (session.state === "archiving") {
              if (pod && pod.ready && !pod.terminating) await this.captureTranscriptBestEffort(session, owner_id, tx);
              state = await this.executor.archiveSession(id) ? "archived" : "archiving";
              uid = null;
            } else if (!pod) {
              // Titles are generated from the first prompt, so a non-placeholder title is the prompt context available at pod creation.
              const prompt = session.title && session.title !== untitledSessionTitle ? session.title : undefined;
              const [volumeResult, providerResult] = await Promise.allSettled([
                this.executor.ensureVolume(id),
                this.providerForOwner
                  ? this.providerForOwner(owner_id, session.repository_url ?? undefined, session.default_branch ?? undefined, session.work_branch ?? undefined, prompt ? { prompt } : undefined)
                  : Promise.resolve(undefined),
              ]);
              if (providerResult.status === "rejected" && providerResult.reason instanceof EnvironmentSettingsUnreadableError) {
                throw providerResult.reason;
              }
              if (volumeResult.status === "rejected") throw volumeResult.reason;
              if (providerResult.status === "rejected") throw providerResult.reason;
              await this.executor.createPod(id, providerResult.value);
              state = "starting";
              uid = null;
            } else if (!pod.ready && !pod.terminating && pod.phase === "Failed") {
              const hint = podFailureHint(pod);
              await this.executor.stopPod(id).catch(() => {});
              state = "stopped";
              uid = null;
              error = hint?.message ?? "O pod do executor falhou ao iniciar.";
              failureCode = hint?.code ?? "provisioning";
            } else if (!pod.ready && !pod.terminating && pod.waitingReason === "CrashLoopBackOff" && (pod.restartCount ?? 0) >= EXECUTOR_CRASH_RESTARTS) {
              // Crashing after each restart keeps resetting the Ready clock, so the timeout alone would never fire.
              await this.executor.stopPod(id);
              state = "stopped";
              uid = null;
              error = `O executor reiniciou ${pod.restartCount} vezes seguidas (CrashLoopBackOff). A sessão foi parada com o workspace preservado; veja os logs do pod e tente iniciar novamente.`;
              failureCode = "provisioning";
            } else if (!pod.ready && !pod.terminating && notReadyForMs(pod) > EXECUTOR_START_TIMEOUT_MS) {
              // The executor never became ready (slow image pull, probe never
              // passes). Fail the start explicitly instead of spinning in
              // "starting" forever; the PVC/workspace is preserved.
              await this.executor.stopPod(id);
              state = "stopped";
              uid = null;
              error = lostReadiness(pod)
                ? "O executor ficou indisponível por 10 minutos. A sessão foi parada com o workspace preservado; tente iniciar novamente."
                : "O executor não ficou pronto em 10 minutos (primeira inicialização baixa a imagem do runner). A sessão foi parada com o workspace preservado; tente iniciar novamente.";
              failureCode = "timeout";
            } else {
              state = pod.ready && !pod.terminating ? "running" : "starting";
              uid = pod.uid;
              if (!pod.ready && !pod.terminating) {
                const hint = podFailureHint(pod);
                if (hint) {
                  error = hint.message;
                  failureCode = hint.code;
                }
              }
            }
          } catch (failure) {
            if (failure instanceof EnvironmentSettingsUnreadableError) {
              // Retrying cannot decrypt them; the person has to act before this session can start.
              state = "stopped";
              uid = null;
              error = failure.message;
              failureCode = "credential";
            } else {
              error = "Falha ao consultar ou provisionar o executor. Nova tentativa automática.";
              failureCode = classifyFailure({ message: failure instanceof Error ? failure.message : String(failure) });
            }
          }
          if (state === "starting" || state === "stopping" || state === "archiving") transitioning = true;
          if (error) error = redactSecrets(error, owner_id);
          await tx`UPDATE harness_sessions SET state = ${state}, pod_uid = ${uid}, last_error = ${error}, failure_code = ${failureCode}
            WHERE id = ${id}`;
        });
      }
    };
    const concurrency = Math.min(candidates.length, 8);
    if (concurrency > 0) await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return { transitioning };
  }
}
