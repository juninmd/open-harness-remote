import type { SQL } from "bun";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PushPayload, SessionSnapshot } from "./push";
import { parsePullRequestInput, type PullRequestInput } from "./pull-request-flow";
import { SessionError, type Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The pod proves which session it is with an HMAC only the manager can derive; it unlocks nothing but this one request. */
export function callbackToken(secret: string, sessionId: string) {
  return createHmac("sha256", secret).update(`harness-remote/pr-callback/v1:${sessionId}`).digest("base64url");
}

export function verifyCallbackToken(secret: string, sessionId: string, token: string | undefined) {
  if (!token) return false;
  const expected = Buffer.from(callbackToken(secret, sessionId));
  const received = Buffer.from(token);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export type PullRequestRequestView = { state: "pending" | "failed"; title: string; error: string | null; requested_at: string };
export type Pending = { session_id: string; owner_id: string; title: string; body: string; session_state: Session["state"]; pod_uid: string | null; github_pr_url: string | null };

export class PullRequestRequests {
  constructor(private readonly db: SQL, private readonly environment: string) {}

  /** Records (or re-arms) the agent's request. The owner comes from the session row, never from the caller. */
  async request(id: string, input: PullRequestInput) {
    const [session] = await this.db<(Pick<Session, "state" | "repository_url" | "work_branch" | "github_pr_url"> & { owner_id: string })[]>`
      SELECT state, repository_url, work_branch, github_pr_url, owner_id FROM harness_sessions
      WHERE environment_id = ${this.environment} AND id = ${id}`;
    if (!session) throw new SessionError(404, "Sessão não encontrada.");
    if (!session.repository_url || !session.work_branch) throw new SessionError(409, "Esta sessão não está vinculada a um repositório GitHub ou GitLab.");
    if (session.github_pr_url) throw new SessionError(409, "Esta sessão já tem um pull request.");
    const [routine] = await this.db<{ open_pr: boolean }[]>`SELECT routine.open_pr
      FROM harness_session_automation automation JOIN harness_routines routine ON routine.id = automation.routine_id
      WHERE automation.session_id = ${id} AND automation.owner_id = ${session.owner_id}`;
    if (routine && !routine.open_pr) throw new SessionError(409, "Esta rotina está configurada sem abrir PR ao final.");
    if (session.state !== "running") throw new SessionError(409, "A sessão precisa estar em execução para solicitar um pull request.");
    // A routine with open_pr already queued its own publish job. Left alone, both flows would push the branch
    // and race to open the PR. The agent's explicit request wins (it carries the agent's title, description and
    // validation evidence); the routine's job only stops the session, as it does when open_pr is off.
    await this.db.begin(async tx => {
      await tx`UPDATE harness_session_publish_jobs SET mode = 'stop', title = '', body = ''
        WHERE session_id = ${id} AND owner_id = ${session.owner_id} AND mode = 'create'`;
      await tx`INSERT INTO harness_pull_request_requests (session_id, owner_id, title, body)
        VALUES (${id}, ${session.owner_id}, ${input.title}, ${input.body})
        ON CONFLICT (session_id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, state = 'pending', error = NULL, requested_at = now()`;
    });
  }

  async view(id: string, owner: string): Promise<PullRequestRequestView | null> {
    const [row] = await this.db<PullRequestRequestView[]>`SELECT request.state, request.title, request.error, request.requested_at
      FROM harness_pull_request_requests request JOIN harness_sessions session ON session.id = request.session_id
      WHERE session.environment_id = ${this.environment} AND request.session_id = ${id} AND request.owner_id = ${owner}`;
    return row ?? null;
  }

  async pending() {
    return this.db<Pending[]>`SELECT request.session_id, request.owner_id, request.title, request.body,
        session.state AS session_state, session.pod_uid, session.github_pr_url
      FROM harness_pull_request_requests request JOIN harness_sessions session ON session.id = request.session_id
      WHERE session.environment_id = ${this.environment} AND request.state = 'pending' ORDER BY request.requested_at`;
  }

  async fail(id: string, error: string) {
    await this.db`UPDATE harness_pull_request_requests SET state = 'failed', error = ${redactSecrets(error).slice(0, 500)} WHERE session_id = ${id}`;
  }

  async clear(id: string) {
    await this.db`DELETE FROM harness_pull_request_requests WHERE session_id = ${id}`;
  }
}

/** Endpoint the in-pod MCP tool calls. Disabled (404) when no 32-byte secret exists to sign tokens with. */
export async function handleInternalPullRequest(request: Request, secret: string, requests: Pick<PullRequestRequests, "request">): Promise<Response> {
  const match = /^\/internal\/sessions\/([^/]+)\/pull-request$/.exec(new URL(request.url).pathname);
  if (Buffer.byteLength(secret) < 32 || !match) return new Response("Not found", { status: 404 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const id = match[1]!;
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!uuid.test(id) || !verifyCallbackToken(secret, id, token)) return Response.json({ error: "Credencial inválida." }, { status: 401 });
  try {
    await requests.request(id, parsePullRequestInput(await request.json().catch(() => null)));
    return Response.json({ status: "queued" }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (failure) {
    if (failure instanceof SessionError) return Response.json({ error: failure.message }, { status: failure.status });
    throw failure;
  }
}

type ProcessorDeps = {
  requests: { pending(): Promise<readonly Pending[]>; fail(id: string, error: string): Promise<unknown>; clear(id: string): Promise<unknown> };
  stop: (id: string, owner: string) => Promise<unknown>;
  peek: (id: string, owner: string) => Promise<SessionSnapshot>;
  open: (id: string, owner: string, input: PullRequestInput) => Promise<Session>;
  notify: (owner: string, payload: PushPayload) => Promise<unknown>;
  /** Told once the request is over, when a routine run may be waiting for it. */
  finished?: (sessionId: string, end: { error?: string }) => Promise<unknown>;
};

/**
 * Finishes what the agent asked for. Wait for two idle observations (the turn really ended and nothing awaits
 * approval), stop the session, then push and open the PR once the pod is gone.
 */
export class PullRequestProcessor {
  private readonly idle = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  constructor(private readonly deps: ProcessorDeps, private readonly intervalMs = 5_000) {}

  start() { if (!this.timer) this.timer = setInterval(() => { void this.tick(); }, this.intervalMs); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const queue = await this.deps.requests.pending();
      const live = new Set(queue.map(item => item.session_id));
      for (const id of this.idle.keys()) if (!live.has(id)) this.idle.delete(id);
      for (const item of queue) await this.advance(item);
    } finally { this.busy = false; }
  }

  private async finished(id: string, end: { error?: string }) {
    try { await this.deps.finished?.(id, end); }
    catch (failure) { console.warn(`Pull request [${id}]: end not recorded: ${failure instanceof Error ? failure.message : "failed"}`); }
  }

  private async advance(item: Pending) {
    const id = item.session_id;
    const url = `/session?id=${encodeURIComponent(id)}`;
    try {
      if (item.github_pr_url) { await this.deps.requests.clear(id); await this.finished(id, {}); return; }
      if (item.session_state === "running" && item.pod_uid) {
        const snapshot = await this.deps.peek(id, item.owner_id).catch(() => undefined);
        const quiet = snapshot ? !snapshot.working && snapshot.permissionIds.length === 0 : false;
        const count = quiet ? (this.idle.get(id) ?? 0) + 1 : 0;
        this.idle.set(id, count);
        if (count >= 2) await this.deps.stop(id, item.owner_id);
        return;
      }
      if (item.session_state === "stopped" && !item.pod_uid) {
        const session = await this.deps.open(id, item.owner_id, { title: item.title, body: item.body });
        await this.deps.requests.clear(id);
        await this.finished(id, {});
        await this.deps.notify(item.owner_id, { kind: "pull-request", title: "Pull request aberto", body: item.title, tag: `pr-${id}`, url: session.github_pr_url ?? url }).catch(() => {});
      }
    } catch (failure) {
      const message = redactSecrets(failure instanceof Error ? failure.message : "Falha desconhecida ao abrir o pull request.");
      await this.deps.requests.fail(id, message);
      await this.finished(id, { error: message });
      await this.deps.notify(item.owner_id, { kind: "pull-request", title: "Não foi possível abrir o PR", body: message.slice(0, 140), tag: `pr-${id}`, url }).catch(() => {});
    }
  }
}
