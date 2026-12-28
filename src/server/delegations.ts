import type { SQL } from "bun";
import {
  DELEGATION_RESULT_MAX,
  DELEGATION_TASK_MAX,
  DELEGATION_TITLE_MAX,
  delegationConcurrencyLimit,
  isActiveDelegation,
  type DelegationStatus,
} from "../shared/delegation";
import { callbackSession } from "./internal-callback";
import { SessionError, type Session } from "./sessions";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DelegationInput = { task: string; title: string; inheritRepository: boolean };

export type DelegationView = {
  capacity: number;
  maxDepth: number;
  maxConcurrentChildren: number;
  activeCount: number;
  children: Session[];
};

export const DEFAULT_DELEGATION_MAX_DEPTH = 2;

/** Configurable depth limit: parent (0) -> child (1) -> grandchild (2). */
export function parseDelegationMaxDepth(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DELEGATION_MAX_DEPTH;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 10) {
    throw new Error("HARNESS_DELEGATION_MAX_DEPTH must be an integer between 0 and 10.");
  }
  return value;
}

export function parseDelegationInput(input: unknown): DelegationInput {
  const fields = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const task = typeof fields.task === "string" ? fields.task.trim() : "";
  if (!task || task.length > DELEGATION_TASK_MAX || task.includes("\u0000")) {
    throw new SessionError(400, `Descreva a subtarefa em até ${DELEGATION_TASK_MAX} caracteres.`);
  }
  const requestedTitle = typeof fields.title === "string" ? fields.title.trim() : "";
  if (requestedTitle.length > DELEGATION_TITLE_MAX || requestedTitle.includes("\u0000")) {
    throw new SessionError(400, `Informe um título de até ${DELEGATION_TITLE_MAX} caracteres.`);
  }
  if (fields.inheritRepository !== undefined && typeof fields.inheritRepository !== "boolean") {
    throw new SessionError(400, "O parâmetro inheritRepository precisa ser booleano.");
  }
  const compact = task.replace(/\s+/g, " ");
  const title = requestedTitle || `Delegado: ${compact.slice(0, 80)}`.slice(0, DELEGATION_TITLE_MAX);
  return { task, title, inheritRepository: fields.inheritRepository !== false };
}

export function parseDelegationResultInput(input: unknown): { summary: string } {
  const fields = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const summary = typeof fields.summary === "string" ? fields.summary.trim() : "";
  if (!summary || summary.length > DELEGATION_RESULT_MAX || summary.includes("\u0000")) {
    throw new SessionError(400, `Informe um resumo de até ${DELEGATION_RESULT_MAX} caracteres.`);
  }
  return { summary };
}

/** Last assistant text in the OpenCode history export, trimmed to the prompt limit. */
export function lastAssistantSummary(history: unknown): string {
  const rows = Array.isArray(history)
    ? history
    : history && typeof history === "object" && Array.isArray((history as { data?: unknown }).data)
      ? (history as { data: unknown[] }).data
      : [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const message = rows[index];
    if (!message || typeof message !== "object") continue;
    const info = (message as { info?: { role?: unknown } }).info;
    if (info?.role !== "assistant") continue;
    const parts = (message as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) continue;
    const text = parts
      .filter((part): part is { type: string; text: string } => Boolean(part) && typeof part === "object"
        && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string")
      .map(part => part.text.trim())
      .filter(Boolean)
      .join("\n")
      .trim();
    if (text) return text.slice(0, DELEGATION_RESULT_MAX);
  }
  return "Subtarefa concluída.";
}

/** Prompt sent back to the parent when a child finishes or fails; bounded by the 3000-char prompt limit. */
export function delegationMessage(child: Pick<Session, "id" | "title" | "delegation_status" | "delegation_result" | "delegation_error">): string {
  const suffix = `\nAbrir: /session?id=${child.id}`;
  const body = child.delegation_status === "failed"
    ? `A sessão delegada "${child.title}" falhou: ${child.delegation_error?.trim() || "erro desconhecido."}`
    : `Resultado da sessão delegada "${child.title}":\n${child.delegation_result?.trim() || "Subtarefa concluída."}`;
  const limit = 3000 - suffix.length;
  return `${body.length > limit ? `${body.slice(0, limit - 1)}…` : body}${suffix}`;
}

type AuditSink = { record(owner: string, action: string, target?: string, detail?: Record<string, unknown>): Promise<unknown> };

export class Delegations {
  constructor(
    private readonly db: SQL,
    private readonly environment: string,
    private readonly sessions: {
      get(id: string, owner: string): Promise<Session>;
      create(requestId: string, title: string, owner: string, repository: { url: string; defaultBranch: string } | undefined, delegation: { parentSessionId: string; task: string; maxDepth: number }): Promise<Session>;
      change(id: string, action: "stop" | "resume", owner: string): Promise<Session>;
    },
    private readonly audit?: AuditSink,
    readonly maxDepth = parseDelegationMaxDepth(process.env.HARNESS_DELEGATION_MAX_DEPTH),
  ) {}

  async limits(): Promise<{ capacity: number; maxDepth: number; maxConcurrentChildren: number }> {
    const [environment] = await this.db<{ capacity: number }[]>`
      SELECT capacity FROM harness_environments WHERE id = ${this.environment}`;
    const capacity = environment?.capacity ?? 1;
    return { capacity, maxDepth: this.maxDepth, maxConcurrentChildren: delegationConcurrencyLimit(capacity) };
  }

  /** Owner comes from the session row (used by the HMAC-authenticated pod tool). */
  async ownerOf(sessionId: string): Promise<string> {
    const [row] = await this.db<{ owner_id: string }[]>`
      SELECT owner_id FROM harness_sessions WHERE environment_id = ${this.environment} AND id = ${sessionId}`;
    if (!row) throw new SessionError(404, "Sessão não encontrada.");
    return row.owner_id;
  }

  async delegate(parentId: string, owner: string, input: unknown, requestId: string = crypto.randomUUID()): Promise<Session> {
    if (!uuid.test(requestId)) throw new SessionError(400, "Chave de solicitação UUID inválida.");
    const parsed = parseDelegationInput(input);
    const parent = await this.sessions.get(parentId, owner);
    if (parent.state !== "running") throw new SessionError(409, "A sessão precisa estar em execução para delegar.");
    if ((parent.delegation_depth ?? 0) >= this.maxDepth) {
      throw new SessionError(409, "Profundidade máxima de delegação atingida.");
    }
    const repository = parsed.inheritRepository && parent.repository_url && parent.default_branch
      ? { url: parent.repository_url, defaultBranch: parent.default_branch }
      : undefined;
    const child = await this.sessions.create(requestId, parsed.title, owner, repository, {
      parentSessionId: parent.id,
      task: parsed.task,
      maxDepth: this.maxDepth,
    });
    if (child.parent_session_id !== parent.id) {
      throw new SessionError(409, "A chave de solicitação já foi usada com outra configuração.");
    }
    await this.audit?.record(owner, "session.delegate", child.id, { parent: parent.id, depth: child.delegation_depth ?? 0 }).catch(() => {});
    return child;
  }

  async list(parentId: string, owner: string): Promise<DelegationView> {
    const parent = await this.sessions.get(parentId, owner);
    const children = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
      github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
      parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
      delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
      WHERE environment_id = ${this.environment} AND parent_session_id = ${parent.id} AND owner_id = ${owner}
      ORDER BY created_at DESC`;
    const limits = await this.limits();
    const activeCount = children.filter(child => isActiveDelegation(child.delegation_status)).length;
    return { ...limits, activeCount, children };
  }

  async cancel(parentId: string, childId: string, owner: string): Promise<Session> {
    const parent = await this.sessions.get(parentId, owner);
    const child = await this.childOf(parent.id, childId, owner);
    if (!child) throw new SessionError(404, "Subtarefa não encontrada.");
    if (!isActiveDelegation(child.delegation_status)) return child;
    await this.db`UPDATE harness_sessions SET delegation_status = 'cancelled', delegation_error = ${"Cancelada pelo usuário."},
        delegation_completed_at = now(), last_activity_at = now()
      WHERE id = ${child.id} AND delegation_status IN ('pending', 'running')`;
    await this.sessions.change(child.id, "stop", owner).catch(() => undefined);
    await this.audit?.record(owner, "session.delegate_cancel", child.id, { parent: parent.id }).catch(() => {});
    return this.sessions.get(child.id, owner);
  }

  /** Child reports its own summary through the HMAC endpoint; still bounded by the same result contract. */
  async reportResult(childId: string, owner: string, input: unknown): Promise<Session> {
    const { summary } = parseDelegationResultInput(input);
    const [child] = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
      github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
      parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
      delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
      WHERE environment_id = ${this.environment} AND id = ${childId} AND owner_id = ${owner}`;
    if (!child) throw new SessionError(404, "Sessão não encontrada.");
    if (!child.parent_session_id) throw new SessionError(409, "Esta sessão não é uma subtarefa delegada.");
    if (child.delegation_status === "completed") return child;
    if (!isActiveDelegation(child.delegation_status)) {
      throw new SessionError(409, "A subtarefa já foi encerrada.");
    }
    await this.completeChild(child.id, summary);
    return this.sessions.get(child.id, owner);
  }

  private async childOf(parentId: string, childId: string, owner: string): Promise<Session | undefined> {
    const [child] = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
      github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
      parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
      delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
      WHERE environment_id = ${this.environment} AND id = ${childId} AND parent_session_id = ${parentId} AND owner_id = ${owner}`;
    return child;
  }

  async pendingChildren(): Promise<Session[]> {
    return this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
      github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
      parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
      delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
      WHERE environment_id = ${this.environment} AND parent_session_id IS NOT NULL
        AND delegation_status IN ('pending', 'running') AND state NOT IN ('archived', 'archiving')
      ORDER BY created_at LIMIT 100`;
  }

  async pendingDeliveries(): Promise<Session[]> {
    return this.db<Session[]>`SELECT child.id, child.title, child.state, child.pod_uid, child.last_error, child.failure_code, child.owner_id,
        child.repository_url, child.default_branch, child.work_branch, child.github_pr_number, child.github_pr_url,
        child.last_activity_at, child.pull_request_created_at, child.last_resumed_at, child.issue_url, child.issue_lane, child.board_lane,
        child.parent_session_id, child.delegation_depth, child.delegation_status, child.delegation_task, child.delegation_result,
        child.delegation_error, child.delegation_requested_at, child.delegation_completed_at, child.delegation_result_delivered_at
      FROM harness_sessions child
      JOIN harness_sessions parent ON parent.environment_id = child.environment_id AND parent.id = child.parent_session_id
      WHERE child.environment_id = ${this.environment} AND child.parent_session_id IS NOT NULL
        AND child.delegation_status IN ('completed', 'failed') AND child.delegation_result_delivered_at IS NULL
        AND parent.state = 'running' AND parent.pod_uid IS NOT NULL
      ORDER BY child.delegation_completed_at LIMIT 100`;
  }

  async markChildRunning(childId: string): Promise<void> {
    await this.db`UPDATE harness_sessions SET delegation_status = 'running', last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${childId} AND delegation_status = 'pending'`;
  }

  async completeChild(childId: string, result: string): Promise<void> {
    await this.db`UPDATE harness_sessions SET delegation_status = 'completed', delegation_result = ${result.slice(0, DELEGATION_RESULT_MAX)},
        delegation_error = NULL, delegation_completed_at = now(), last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${childId} AND delegation_status IN ('pending', 'running')`;
  }

  async failChild(childId: string, error: string): Promise<void> {
    await this.db`UPDATE harness_sessions SET delegation_status = 'failed', delegation_error = ${error.slice(0, 1000)},
        delegation_completed_at = now(), last_activity_at = now()
      WHERE environment_id = ${this.environment} AND id = ${childId} AND delegation_status IN ('pending', 'running')`;
  }

  private readonly inFlightDeliveries = new Set<string>();

  /** Sends the result to the parent without holding DB row locks across network I/O; waits when the parent is not running. */
  async deliverResult(childId: string, send: (parent: Session, text: string) => Promise<unknown>): Promise<"delivered" | "already" | "deferred" | "missing"> {
    if (this.inFlightDeliveries.has(childId)) return "deferred";
    this.inFlightDeliveries.add(childId);
    try {
      const [child] = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
        github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
        parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
        delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
        WHERE environment_id = ${this.environment} AND id = ${childId}`;
      if (!child || !child.parent_session_id) return "missing";
      if (child.delegation_result_delivered_at) return "already";
      if (child.delegation_status !== "completed" && child.delegation_status !== "failed") return "missing";
      const [parent] = await this.db<Session[]>`SELECT id, title, state, pod_uid, last_error, failure_code, owner_id, repository_url, default_branch, work_branch,
        github_pr_number, github_pr_url, last_activity_at, pull_request_created_at, last_resumed_at, issue_url, issue_lane, board_lane,
        parent_session_id, delegation_depth, delegation_status, delegation_task, delegation_result, delegation_error,
        delegation_requested_at, delegation_completed_at, delegation_result_delivered_at FROM harness_sessions
        WHERE environment_id = ${this.environment} AND id = ${child.parent_session_id}`;
      if (!parent || parent.state !== "running" || !parent.pod_uid) return "deferred";
      await send(parent, delegationMessage(child));
      await this.db`UPDATE harness_sessions SET delegation_result_delivered_at = now()
        WHERE environment_id = ${this.environment} AND id = ${child.id} AND delegation_result_delivered_at IS NULL`;
      return "delivered";
    } finally {
      this.inFlightDeliveries.delete(childId);
    }
  }
}

export async function handleInternalDelegation(
  request: Request,
  secret: string,
  delegations: Pick<Delegations, "ownerOf" | "delegate">,
): Promise<Response> {
  const id = callbackSession(request, secret, "delegate");
  if (id instanceof Response) return id;
  try {
    const owner = await delegations.ownerOf(id);
    const requestId = request.headers.get("idempotency-key")?.trim() || crypto.randomUUID();
    const child = await delegations.delegate(id, owner, await request.json().catch(() => null), requestId);
    return Response.json({ id: child.id, title: child.title, status: (child.delegation_status ?? "pending") satisfies DelegationStatus }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (failure) {
    if (failure instanceof SessionError) return Response.json({ error: failure.message }, { status: failure.status, headers: { "Cache-Control": "no-store" } });
    throw failure;
  }
}

export async function handleInternalDelegationResult(
  request: Request,
  secret: string,
  delegations: Pick<Delegations, "ownerOf" | "reportResult">,
): Promise<Response> {
  const id = callbackSession(request, secret, "delegation-result");
  if (id instanceof Response) return id;
  try {
    const owner = await delegations.ownerOf(id);
    const child = await delegations.reportResult(id, owner, await request.json().catch(() => null));
    return Response.json({ status: child.delegation_status ?? "completed" }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (failure) {
    if (failure instanceof SessionError) return Response.json({ error: failure.message }, { status: failure.status, headers: { "Cache-Control": "no-store" } });
    throw failure;
  }
}
