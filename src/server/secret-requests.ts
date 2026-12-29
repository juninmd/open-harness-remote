import type { SQL } from "bun";
import { EnvironmentSettingsInputError, parseEnvName, type EnvironmentSettings } from "./environment-settings";
import { callbackSession } from "./internal-callback";
import type { PushPayload } from "./push";
import { SessionError, type Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";

const MAX_PENDING = 5;
const MAX_REASON = 500;

export type SecretRequestInput = { name: string; reason: string };
export type SecretRequestView = { id: string; name: string; reason: string; requestedAt: string; /** The account already has a variable with this name. */ replaces: boolean };
export type SecretAnswer = { dismiss: true } | { value: string };
export type SecretResult = { name: string; state: "saved" | "dismissed"; delivered: boolean };
type Row = { id: string; name: string; reason: string; requested_at: string | Date };

export function parseSecretRequest(body: unknown): SecretRequestInput {
  const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  let name: string;
  try { name = parseEnvName(fields.name); }
  catch (failure) {
    if (failure instanceof EnvironmentSettingsInputError) throw new SessionError(400, failure.message);
    throw failure;
  }
  const reason = typeof fields.reason === "string" ? fields.reason.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim() : "";
  if (!reason || reason.length > MAX_REASON) throw new SessionError(400, `Explique em até ${MAX_REASON} caracteres para que serve o segredo.`);
  return { name, reason };
}

export function parseSecretAnswer(body: unknown): SecretAnswer {
  const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (fields.dismiss === true) return { dismiss: true };
  if (typeof fields.value !== "string" || !fields.value.trim()) throw new SessionError(400, "Informe o valor do segredo.");
  return { value: fields.value };
}

/** Requests by session. The value never passes through here. */
export class SecretRequestStore {
  constructor(private readonly db: SQL, private readonly environment: string) {}

  /** The owner comes from the session row, never from the caller. */
  async add(sessionId: string, input: SecretRequestInput): Promise<{ owner: string; created: boolean }> {
    return this.db.begin(async tx => {
      const [session] = await tx<{ owner_id: string; state: Session["state"]; pod_uid: string | null }[]>`SELECT owner_id, state, pod_uid FROM harness_sessions
        WHERE environment_id = ${this.environment} AND id = ${sessionId} FOR UPDATE`;
      if (!session) throw new SessionError(404, "Sessão não encontrada.");
      if (session.state !== "running") throw new SessionError(409, "A sessão precisa estar em execução para pedir um segredo.");
      const pending = await tx<{ name: string; asked_pod_uid: string | null }[]>`SELECT name, asked_pod_uid FROM harness_secret_requests WHERE session_id = ${sessionId} AND state = 'pending'`;
      const known = pending.find(item => item.name === input.name);
      if (!known && pending.length >= MAX_PENDING) throw new SessionError(409, `Já há ${MAX_PENDING} pedidos de segredo sem resposta nesta sessão.`);
      await tx`INSERT INTO harness_secret_requests (id, session_id, owner_id, name, reason, asked_pod_uid)
        VALUES (${crypto.randomUUID()}, ${sessionId}, ${session.owner_id}, ${input.name}, ${redactSecrets(input.reason, session.owner_id)}, ${session.pod_uid})
        ON CONFLICT (session_id, name) WHERE state = 'pending' DO UPDATE SET reason = EXCLUDED.reason, asked_pod_uid = EXCLUDED.asked_pod_uid`;
      return { owner: session.owner_id, created: known?.asked_pod_uid !== session.pod_uid || !known };
    });
  }

  async pending(sessionId: string, owner: string): Promise<Row[]> {
    return this.db<Row[]>`SELECT id, name, reason, requested_at FROM harness_secret_requests
      WHERE session_id = ${sessionId} AND owner_id = ${owner} AND state = 'pending' ORDER BY requested_at`;
  }

  /** Pending requests from the current executor of the owner's sessions; never carries a value. */
  async pendingForOwner(owner: string): Promise<Array<{ sessionId: string; id: string; name: string; reason: string }>> {
    const rows = await this.db<{ session_id: string; id: string; name: string; reason: string }[]>`SELECT request.session_id, request.id, request.name, request.reason
      FROM harness_secret_requests request JOIN harness_sessions session ON session.id = request.session_id
      WHERE request.owner_id = ${owner} AND request.state = 'pending' AND request.asked_pod_uid = session.pod_uid
        AND session.environment_id = ${this.environment}
      ORDER BY request.requested_at`;
    return rows.map(row => ({ sessionId: row.session_id, id: row.id, name: row.name, reason: row.reason }));
  }

  /** Whether the agent of the current executor waits for an answer. */
  async hasPending(sessionId: string): Promise<boolean> {
    const [row] = await this.db<{ pending: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM harness_secret_requests request JOIN harness_sessions session ON session.id = request.session_id
        WHERE request.session_id = ${sessionId} AND request.state = 'pending' AND request.asked_pod_uid = session.pod_uid) AS pending`;
    return Boolean(row?.pending);
  }

  /** Returns false when someone else answered first. */
  async close(id: string, state: "saved" | "dismissed", podUid: string | null = null): Promise<boolean> {
    const rows = await this.db`UPDATE harness_secret_requests SET state = ${state}, pod_uid = ${podUid}, answered_at = now()
      WHERE id = ${id} AND state = 'pending' RETURNING id`;
    return rows.length > 0;
  }

  /** Names already delivered to an executor. Each delivery replaces the whole environment, so they go again. */
  async delivered(sessionId: string, podUid: string): Promise<string[]> {
    const rows = await this.db<{ name: string }[]>`SELECT DISTINCT name FROM harness_secret_requests
      WHERE session_id = ${sessionId} AND pod_uid = ${podUid} AND state = 'saved'`;
    return rows.map(row => row.name);
  }
}

export type SecretRequestsDeps = {
  store: Pick<SecretRequestStore, "add" | "pending" | "close" | "delivered">;
  settings: Pick<EnvironmentSettings, "setSecret" | "runtimeEnv" | "publicView">;
  getSession(id: string, owner: string): Promise<Session>;
  /** Gives variables to the shell commands of a running conversation, without restarting it. */
  deliver(session: Session, variables: Record<string, string>): Promise<unknown>;
  /** Queues a message to the agent, sent when it is idle. */
  prompt(sessionId: string, owner: string, text: string): Promise<unknown>;
  notify(owner: string, payload: PushPayload): Promise<unknown>;
};

/** The agent asks for a secret by name; the person types it in a form and it never enters the conversation. */
export class SecretRequests {
  private readonly answering = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: SecretRequestsDeps) {}

  async ask(sessionId: string, input: SecretRequestInput): Promise<void> {
    const { owner, created } = await this.deps.store.add(sessionId, input);
    if (!created) return;
    await this.deps.notify(owner, {
      kind: "question",
      title: "O agente precisa de um segredo",
      body: `${input.name}: ${input.reason}`.slice(0, 240),
      plainBody: `Variável ${input.name}. Abra a sessão para responder.`,
      tag: `secret-${sessionId}`,
      url: `/session?id=${encodeURIComponent(sessionId)}`,
    }).catch(() => {});
  }

  async list(sessionId: string, owner: string): Promise<SecretRequestView[]> {
    const rows = await this.deps.store.pending(sessionId, owner);
    if (!rows.length) return [];
    const configured = new Set((await this.deps.settings.publicView(owner)).envVars.map(item => item.name));
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      reason: row.reason,
      requestedAt: row.requested_at instanceof Date ? row.requested_at.toISOString() : row.requested_at,
      replaces: configured.has(row.name),
    }));
  }

  /** `delivered` is false when the value was saved but only reaches the agent once the session is resumed. */
  answer(sessionId: string, owner: string, requestId: string, answer: SecretAnswer): Promise<SecretResult> {
    // One at a time by session: each delivery replaces the whole environment, so it must know the previous one.
    const work = () => this.settle(sessionId, owner, requestId, answer);
    const run = (this.answering.get(sessionId) ?? Promise.resolve()).then(work, work);
    const settled = run.then(() => {}, () => {});
    this.answering.set(sessionId, settled);
    void settled.then(() => { if (this.answering.get(sessionId) === settled) this.answering.delete(sessionId); });
    return run;
  }

  private async settle(sessionId: string, owner: string, requestId: string, answer: SecretAnswer): Promise<SecretResult> {
    const session = await this.deps.getSession(sessionId, owner);
    const request = (await this.deps.store.pending(sessionId, owner)).find(item => item.id === requestId);
    if (!request) throw new SessionError(404, "Este pedido já foi respondido.");
    const { name } = request;
    const running = session.state === "running" && session.pod_uid ? session.pod_uid : null;
    if ("dismiss" in answer) {
      await this.deps.store.close(requestId, "dismissed");
      if (running) await this.deps.prompt(sessionId, owner, `O pedido da variável ${name} foi recusado. Continue sem ela ou diga o que fica pendente.`);
      return { name, state: "dismissed", delivered: false };
    }
    await this.deps.settings.setSecret(owner, name, answer.value);
    const delivered = running ? await this.deliver(session, running, name) : false;
    await this.deps.store.close(requestId, "saved", delivered ? running : null);
    if (running) {
      await this.deps.prompt(sessionId, owner, delivered
        ? `A variável ${name} foi salva e já está disponível nos seus comandos de shell como $${name}. Continue a tarefa sem imprimir o valor.`
        : `A variável ${name} foi salva, mas só chega a este executor quando a sessão for retomada. Siga com o que não depende dela.`);
    }
    return { name, state: "saved", delivered };
  }

  private async deliver(session: Session, podUid: string, name: string): Promise<boolean> {
    try {
      const stored = await this.deps.settings.runtimeEnv(session.owner_id!);
      const names = new Set([...await this.deps.store.delivered(session.id, podUid), name]);
      await this.deps.deliver(session, Object.fromEntries(Object.entries(stored).filter(([key]) => names.has(key))));
      return true;
    } catch (failure) {
      console.warn(`Secret request [${session.id}]: not delivered to the executor: ${redactSecrets(failure instanceof Error ? failure.message : "failed", session.owner_id)}`);
      return false;
    }
  }
}

/** Endpoint the in-pod MCP tool calls. */
export async function handleInternalSecretRequest(request: Request, secret: string, requests: Pick<SecretRequests, "ask">): Promise<Response> {
  const id = callbackSession(request, secret, "secret-request");
  if (id instanceof Response) return id;
  try {
    await requests.ask(id, parseSecretRequest(await request.json().catch(() => null)));
    return Response.json({ status: "pending" }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (failure) {
    if (failure instanceof SessionError) return Response.json({ error: failure.message }, { status: failure.status });
    throw failure;
  }
}
