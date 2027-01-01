import { parseAgents, type AgentInfo } from "./agents";
import { parseMcpServers, type McpServerStatus } from "./mcp-health";
import { contextTokenBreakdown } from "./context-usage";
import { compactionSettings, filterEvents } from "./conversation-proxy";
import { formAnswer, parseQuestionAnswers, questionsFromForm, type PendingQuestion } from "../shared/questions";
import { SessionError, untitledSessionTitle, type Session } from "./sessions";
import type { DoctorCatalog } from "./opencode-doctor";
import type { AutoPermissionGate, PendingPermission, PermissionDecisionValue } from "./permission-policy";
import { redactJson, redactSecrets } from "./utils/secret-redactor";

type Transport = (id: string, uid: string, path: string, body?: object, method?: "DELETE", signal?: AbortSignal) => Promise<{ status: number; body: string }>;
export type EventTransport = (id: string, uid: string, signal?: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
type MessagePart = { type?: string; text?: string; [key: string]: unknown };
type Message = {
  info?: { id?: string; role?: string; time?: { created?: number; completed?: number }; tokens?: Record<string, unknown>; model?: Record<string, unknown>; outcome?: string; error?: string };
  parts?: MessagePart[];
};

function messagesFrom(payload: unknown): Message[] {
  const envelope = payload && typeof payload === "object" && "data" in payload ? payload.data : undefined;
  const rows = Array.isArray(payload) ? payload
    : Array.isArray(envelope) ? envelope
    : envelope && typeof envelope === "object" && "messages" in envelope && Array.isArray(envelope.messages) ? envelope.messages : [];
  const messages: Message[] = [];
  for (const value of rows) {
    const row = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
    if (row?.type === "idle") {
      // OpenCode closes each turn with this record; its result belongs to the message that ended the turn.
      const last = messages.at(-1);
      const error = row.error && typeof row.error === "object" ? row.error as Record<string, unknown> : undefined;
      if (last && typeof row.outcome === "string") {
        last.info = { ...last.info, outcome: row.outcome, ...(typeof error?.message === "string" ? { error: error.message } : {}) };
      }
      continue;
    }
    if (row) messages.push(...messageFrom(row));
  }
  return messages;
}

function messageFrom(row: Record<string, unknown>): Message[] {
  // OpenCode 1.x message shape; keep support for existing stored session history.
  if (row.info && typeof row.info === "object") return [{ info: row.info as Message["info"], parts: Array.isArray(row.parts) ? row.parts as MessagePart[] : [] }];
  // OpenCode 2.x returns message fields directly and puts assistant content in `content`.
  if (row.type !== "assistant" && row.type !== "user") return [];
  const model = row.model && typeof row.model === "object" ? row.model as Record<string, unknown> : undefined;
  const content = Array.isArray(row.content) ? row.content as MessagePart[]
    : typeof row.text === "string" ? [{ type: "text", text: row.text }] : [];
  return [{
    info: {
      id: typeof row.id === "string" ? row.id : undefined,
      role: row.type,
      time: row.time && typeof row.time === "object" ? row.time as { created?: number; completed?: number } : undefined,
      tokens: row.tokens && typeof row.tokens === "object" ? row.tokens as Record<string, unknown> : undefined,
      model: model ? { providerID: model.providerID, modelID: model.id ?? model.modelID } : undefined,
    },
    parts: content,
  }];
}

function parseUpstream(body: string): unknown {
  try { return JSON.parse(body); } catch { throw new SessionError(502, "O OpenCode devolveu uma resposta ilegível."); }
}

type CatalogModel = { id: string; providerID: string; limit?: { context?: unknown; input?: unknown } };

/** Rows of `/api/model`, the only OpenCode listing that carries each model's context window. */
function modelsFrom(body: string): CatalogModel[] | undefined {
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return undefined; }
  const rows = payload && typeof payload === "object" && "data" in payload ? payload.data : undefined;
  if (!Array.isArray(rows)) return undefined;
  return rows.filter((row): row is CatalogModel => typeof row?.id === "string" && typeof row.providerID === "string");
}

export const conversationId = (id: string) => `ses_harness${id.replaceAll("-", "")}`;

function parsePermissionRows(body: string): PendingPermission[] {
  try {
    const payload: unknown = JSON.parse(body);
    const rows = Array.isArray(payload) ? payload
      : payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
    const pending: PendingPermission[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string") continue;
      // OpenCode 2.x: `{ action: "shell", resources: ["git push"] }`; 1.x used `permission`/`patterns`.
      const value = row as Record<string, unknown>;
      const action = typeof value.action === "string" ? value.action : typeof value.permission === "string" ? value.permission : "ação do agente";
      const list = Array.isArray(value.resources) ? value.resources : Array.isArray(value.patterns) ? value.patterns : [];
      pending.push({
        id: row.id,
        action: action.slice(0, 80),
        // Cut well past the 200-char notification body, which is redacted before its own cut.
        resources: list.filter((item): item is string => typeof item === "string").slice(0, 5).map(item => item.slice(0, 300)),
      });
    }
    return pending;
  } catch { return []; }
}

function withoutPermissionIds(body: string, ids: ReadonlySet<string>): string {
  if (!ids.size) return body;
  try {
    const payload: unknown = JSON.parse(body);
    const keep = (row: unknown) => !(row && typeof row === "object" && "id" in row && typeof row.id === "string" && ids.has(row.id));
    if (Array.isArray(payload)) return JSON.stringify(payload.filter(keep));
    if (payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data)) {
      return JSON.stringify({ ...payload, data: payload.data.filter(keep) });
    }
  } catch { /* Keep the upstream body when it cannot be parsed. */ }
  return body;
}

export class OpenCode {
  private readonly modelLimits = new Map<string, { context: number; input: number }>();
  private readonly heldPermissions = new Set<string>();
  private readonly answeredPermissions = new Set<string>();
  private readonly permissionWork = new Map<string, Promise<PermissionDecisionValue | "skip">>();
  private readonly knownConversations = new Set<string>();
  private readonly ensuringConversation = new Map<string, Promise<void>>();

  constructor(
    private readonly request: Transport,
    private readonly streamEvents?: EventTransport,
    private readonly permissionGate?: Pick<AutoPermissionGate, "decide">,
  ) {}

  private rememberConversation(sessionId: string, uid: string) {
    const key = `${sessionId}:${uid}`;
    if (this.knownConversations.has(key)) return;
    for (const existing of this.knownConversations) {
      if (existing.startsWith(`${sessionId}:`)) this.knownConversations.delete(existing);
    }
    if (this.knownConversations.size >= 512) {
      const oldest = this.knownConversations.values().next().value;
      if (oldest) this.knownConversations.delete(oldest);
    }
    this.knownConversations.add(key);
  }

  private async ensureConversation(session: Session, uid: string, id: string): Promise<void> {
    const key = `${session.id}:${uid}`;
    if (this.knownConversations.has(key)) return;
    let pending = this.ensuringConversation.get(key);
    if (!pending) {
      const root = `/api/session/${id}`;
      pending = (async () => {
        const existing = await this.request(session.id, uid, root);
        if (existing.status === 404) {
          // An unset title asks OpenCode to generate one from the first prompt
          // (same as T3 Code); never seed the placeholder as a real title.
          const created = await this.request(session.id, uid, "/api/session", session.title === untitledSessionTitle ? { id } : { id, title: session.title });
          if (created.status === 409) {
            if ((await this.request(session.id, uid, root)).status !== 200) throw new SessionError(502, "Não foi possível localizar a conversa.");
          } else if (created.status !== 200 || JSON.parse(created.body).data?.id !== id) {
            throw new SessionError(502, "O executor não confirmou o identificador da conversa.");
          }
        } else if (existing.status !== 200) {
          throw new SessionError(502, "Não foi possível acessar a conversa.");
        }
        this.rememberConversation(session.id, uid);
      })().finally(() => {
        if (this.ensuringConversation.get(key) === pending) this.ensuringConversation.delete(key);
      });
      this.ensuringConversation.set(key, pending);
    }
    await pending;
  }

  private async autoResolvePermissions(
    session: Session, uid: string, managedId: string, pending: PendingPermission[],
  ): Promise<{ remaining: PendingPermission[]; resolved: Set<string> }> {
    if (!this.permissionGate) return { remaining: pending, resolved: new Set() };
    const prefix = `${session.id}:`;
    const current = new Set(pending.map(permission => `${prefix}${permission.id}`));
    for (const key of this.heldPermissions) {
      if (key.startsWith(prefix) && !current.has(key)) this.heldPermissions.delete(key);
    }
    for (const key of this.answeredPermissions) {
      if (key.startsWith(prefix) && !current.has(key)) this.answeredPermissions.delete(key);
    }
    const remaining: PendingPermission[] = [];
    const resolved = new Set<string>();
    for (const permission of pending) {
      if (!/^[a-zA-Z0-9_-]{1,120}$/.test(permission.id)) { remaining.push(permission); continue; }
      const key = `${prefix}${permission.id}`;
      if (this.answeredPermissions.has(key)) { resolved.add(permission.id); continue; }
      if (this.heldPermissions.has(key)) { remaining.push(permission); continue; }
      let work = this.permissionWork.get(key);
      if (!work) {
        work = (async (): Promise<PermissionDecisionValue | "skip"> => {
          let decision: PermissionDecisionValue | "skip" = "skip";
          try { decision = (await this.permissionGate!.decide(session, permission))?.decision ?? "skip"; }
          catch { decision = "skip"; }
          if (decision === "ask") { this.heldPermissions.add(key); return decision; }
          if (decision === "allow" || decision === "deny") {
            const reply = decision === "allow" ? "once" : "reject";
            const response = await this.request(session.id, uid, `/api/session/${managedId}/permission/${permission.id}/reply`, { decision: reply })
              .catch(() => ({ status: 502, body: "" }));
            if (response.status >= 200 && response.status < 300) {
              this.answeredPermissions.add(key);
              return decision;
            }
          }
          return "skip";
        })().finally(() => { this.permissionWork.delete(key); });
        this.permissionWork.set(key, work);
      }
      const decision = await work;
      if (decision === "allow" || decision === "deny") resolved.add(permission.id);
      else remaining.push(permission);
    }
    return { remaining, resolved };
  }

  /** Filtered `/api/event` SSE stream for the managed conversation. */
  async events(session: Session, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível.");
    if (!this.streamEvents) throw new SessionError(503, "O stream de eventos não está disponível neste servidor.");
    let stream: ReadableStream<Uint8Array>;
    try { stream = await this.streamEvents(session.id, session.pod_uid, signal); }
    catch (failure) {
      if (failure instanceof SessionError) throw failure;
      throw new SessionError(502, "Não foi possível abrir o stream de eventos da sessão.");
    }
    return filterEvents(stream, conversationId(session.id), session.owner_id);
  }

  /**
   * Read-only snapshot used by the push watcher. Unlike `handle`, it never creates the
   * conversation: a session that has not started one simply reports idle with nothing pending.
   */
  async peek(session: Session, options: { questions?: boolean; signal?: AbortSignal } = {}): Promise<{
    working: boolean;
    permissionIds: string[];
    permissions: { id: string; action: string; resources: string[] }[];
    questions: { id: string; text: string }[];
  }> {
    if (session.state !== "running" || !session.pod_uid) return { working: false, permissionIds: [], permissions: [], questions: [] };
    const id = conversationId(session.id);
    // Each request is a `kubectl exec`; only the push watcher and inbox pay for the forms, and a failed read never hides the rest.
    const [active, permissionResponse, forms] = await Promise.all([
      this.request(session.id, session.pod_uid, "/api/session/active", undefined, undefined, options.signal),
      this.request(session.id, session.pod_uid, `/api/session/${id}/permission`, undefined, undefined, options.signal),
      options.questions
        ? this.request(session.id, session.pod_uid, `/api/session/${id}/form`, undefined, undefined, options.signal).catch(() => ({ status: 0, body: "" }))
        : Promise.resolve({ status: 0, body: "" }),
    ]);
    let working = false;
    if (active.status >= 200 && active.status < 300) {
      try {
        const payload = JSON.parse(active.body) as { data?: Record<string, unknown> };
        const status = payload.data?.[id];
        working = Boolean(status && typeof status === "object" && "type" in status && status.type === "running");
      } catch { /* An unreadable status counts as not working. */ }
    }
    const pending = permissionResponse.status >= 200 && permissionResponse.status < 300
      ? parsePermissionRows(permissionResponse.body) : [];
    const handled = await this.autoResolvePermissions(session, session.pod_uid, id, pending);
    // A pending form blocks the agent while the session still reports "running"; forms the web card
    // cannot render are announced too, because the person can still answer them in the TUI.
    const questions: { id: string; text: string }[] = [];
    if (forms.status >= 200 && forms.status < 300) {
      try {
        const payload: unknown = JSON.parse(forms.body);
        const rows = payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const value = row as Record<string, unknown>;
          if (typeof value.id !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(value.id)) continue;
          if (typeof value.sessionID === "string" && value.sessionID !== id) continue;
          const text = questionsFromForm(value)[0]?.question ?? (typeof value.title === "string" ? value.title : "");
          questions.push({ id: value.id, text: text.slice(0, 500) });
        }
      } catch { /* No readable forms means nothing pending. */ }
    }
    return { working, permissionIds: handled.remaining.map(item => item.id), permissions: redactJson(handled.remaining, session.owner_id), questions: redactJson(questions, session.owner_id) };
  }

  /** Agents the running OpenCode reports (built-ins, config and `.opencode/agents`); never creates a conversation. */
  async agents(session: Session): Promise<AgentInfo[] | undefined> {
    if (session.state !== "running" || !session.pod_uid) return undefined;
    const response = await this.request(session.id, session.pod_uid, "/api/agent");
    return response.status >= 200 && response.status < 300 ? parseAgents(response.body) : undefined;
  }

  /** MCP servers of the running OpenCode, with what each connection came to. */
  async mcpServers(session: Session): Promise<McpServerStatus[] | undefined> {
    if (session.state !== "running" || !session.pod_uid) return undefined;
    const response = await this.request(session.id, session.pod_uid, "/api/mcp");
    return response.status >= 200 && response.status < 300 ? parseMcpServers(response.body) : undefined;
  }

  async connectMcp(session: Session, name: string): Promise<void> {
    if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível.");
    await this.request(session.id, session.pod_uid, `/api/experimental/mcp/${encodeURIComponent(name)}/connect`, {});
  }

  /**
   * Truncates the managed conversation before `messageId` using OpenCode's staged
   * revert. File changes are handled by the workspace checkpoint, never by OpenCode.
   */
  async revert(session: Session, messageId: string): Promise<void> {
    if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível.");
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(messageId)) throw new SessionError(400, "Identificador de mensagem inválido.");
    const root = `/api/session/${conversationId(session.id)}`;
    const stage = await this.request(session.id, session.pod_uid, `${root}/revert/stage`, { messageID: messageId, files: false });
    if (stage.status === 404 || stage.status === 409) {
      throw new SessionError(409, "O turno não está mais disponível na conversa do OpenCode.");
    }
    if (stage.status < 200 || stage.status >= 300) throw new SessionError(502, "Não foi possível preparar a volta do turno no OpenCode.");
    const commit = await this.request(session.id, session.pod_uid, `${root}/revert/commit`, {});
    if (commit.status < 200 || commit.status >= 300) throw new SessionError(502, "Não foi possível concluir a volta do turno no OpenCode.");
  }

  /** Provider/model counts for the diagnostics report; never returns provider options or keys. */
  async catalog(session: Session): Promise<DoctorCatalog | null> {
    if (session.state !== "running" || !session.pod_uid) return null;
    const response = await this.request(session.id, session.pod_uid, "/api/model");
    if (response.status < 200 || response.status >= 300) return null;
    const models = modelsFrom(response.body);
    if (!models) return null;
    const providerIds = [...new Set(models.map(model => model.providerID))].filter(id => id.length <= 120 && /^[A-Za-z0-9._:/-]+$/.test(id));
    return { providers: providerIds.length, models: models.length, providerIds: providerIds.sort() };
  }

  async handle(session: Session, operation: "history" | "permissions" | "questions" | "context" | "status" | "prompt" | "command" | "suggestions" | "files" | "interrupt" | "reply" | "questionReply" | "questionReject" | "model" | "info", input?: unknown) {
    if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível.");
    const uid = session.pod_uid;
    // OpenCode v2 accepts a caller-supplied ID. Deriving it from the database ID allows safe retries across pod replacement.
    const id = conversationId(session.id);
    const root = `/api/session/${id}`;
    const upstream = (path: string, body?: object, method?: "DELETE") => this.request(session.id, uid, path, body, ...(method ? [method] : []));
    const text = typeof input === "object" && input !== null && "text" in input && typeof input.text === "string"
      ? input.text.trim() : "";
    if (operation === "prompt" && (!text || text.length > 3000)) throw new SessionError(400, "Informe uma mensagem de até 3000 caracteres.");
    const fields = typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
    if (operation === "command" && (typeof fields.command !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(fields.command) ||
      typeof fields.arguments !== "string" || fields.arguments.length > 3000)) {
      throw new SessionError(400, "Informe um comando OpenCode válido e argumentos de até 3000 caracteres.");
    }
    if (operation === "files" && (typeof fields.query !== "string" || fields.query.length > 120)) {
      throw new SessionError(400, "A busca de arquivos é inválida.");
    }
    const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
    if (operation === "model" && (typeof fields.providerID !== "string" || !modelIdPattern.test(fields.providerID) || fields.providerID.includes("..") ||
      typeof fields.modelID !== "string" || !modelIdPattern.test(fields.modelID) || fields.modelID.includes(".."))) {
      throw new SessionError(400, "Informe um modelo válido (providerID e modelID).");
    }
    const promptText = typeof fields.text === "string" ? fields.text : "";
    const mention = (value: unknown) => {
      if (!value || typeof value !== "object") return undefined;
      const entry = value as Record<string, unknown>;
      const start = entry.start;
      const end = entry.end;
      const text = entry.text;
      return Number.isInteger(start) && Number.isInteger(end) && typeof text === "string" &&
        (start as number) >= 0 && (end as number) > (start as number) && (end as number) <= promptText.length &&
        promptText.slice(start as number, end as number) === text
        ? { start: start as number, end: end as number, text } : undefined;
    };
    const agents = Array.isArray(fields.agents) && fields.agents.length <= 20 ? fields.agents.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const entry = value as Record<string, unknown>;
      return typeof entry.name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(entry.name) && mention(entry.mention)
        ? [{ name: entry.name, mention: mention(entry.mention) }] : [];
    }) : [];
    const skills = Array.isArray(fields.skills) && fields.skills.length <= 20 ? fields.skills.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const entry = value as Record<string, unknown>;
      return typeof entry.id === "string" && entry.id.length <= 255 && typeof entry.name === "string" &&
        entry.name.length <= 120 && mention(entry.mention)
        ? [{ id: entry.id, mention: mention(entry.mention) }] : [];
    }) : [];
    const files = Array.isArray(fields.files) && fields.files.length <= 20 ? fields.files.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const entry = value as Record<string, unknown>;
      const path = typeof entry.path === "string" ? entry.path.replaceAll("\\", "/") : "";
      const parts = path.split("/");
      const fileMention = mention(entry.mention);
      if (!path || path.length > 1024 || path.startsWith("/") || parts.some(part => !part || part === "." || part === "..") || !fileMention) return [];
      const uri = `file:///session/workspace/${parts.map(encodeURIComponent).join("/")}`;
      return [{ uri, name: parts.at(-1), mention: fileMention }];
    }) : [];
    if (operation === "reply" && (typeof fields.permissionId !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(fields.permissionId) ||
      !["once", "always", "reject"].includes(String(fields.reply)))) {
      throw new SessionError(400, "A resposta da autorização é inválida.");
    }
    const questionIdValid = typeof fields.questionId === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(fields.questionId);
    const questionAnswers = operation === "questionReply" ? parseQuestionAnswers(fields.answers) : undefined;
    if ((operation === "questionReply" || operation === "questionReject") && !questionIdValid) {
      throw new SessionError(400, "A pergunta informada é inválida.");
    }
    if (operation === "questionReply" && !questionAnswers) {
      throw new SessionError(400, "A resposta da pergunta é inválida.");
    }
    const cacheKey = `${session.id}:${uid}`;
    if (operation === "info") {
      let existing = await upstream(root);
      if (existing.status === 404) {
        const created = await upstream("/api/session", session.title === untitledSessionTitle ? { id } : { id, title: session.title });
        if (created.status === 409) {
          existing = await upstream(root);
          if (existing.status !== 200) throw new SessionError(502, "Não foi possível localizar a conversa.");
        } else if (created.status !== 200 || JSON.parse(created.body).data?.id !== id) {
          throw new SessionError(502, "O executor não confirmou o identificador da conversa.");
        } else {
          existing = created;
        }
      } else if (existing.status !== 200) {
        throw new SessionError(502, "Não foi possível acessar a conversa.");
      }
      this.rememberConversation(session.id, uid);
      try {
        const payload = JSON.parse(existing.body) as { data?: { title?: unknown } };
        const title = typeof payload.data?.title === "string" ? payload.data.title : "";
        return Response.json({ data: { title } }, { headers: { "Cache-Control": "no-store" } });
      } catch { return Response.json({ data: { title: "" } }, { headers: { "Cache-Control": "no-store" } }); }
    }
    if (operation === "interrupt") {
      if (!this.knownConversations.has(cacheKey)) {
        const existing = await upstream(root);
        if (existing.status === 404) throw new SessionError(409, "A conversa ainda não começou.");
        if (existing.status !== 200) throw new SessionError(502, "Não foi possível acessar a conversa.");
        this.rememberConversation(session.id, uid);
      }
    } else {
      await this.ensureConversation(session, uid, id);
    }
    if (operation === "suggestions") {
      const [commands, availableAgents, availableSkills] = await Promise.all([
        upstream("/api/command"), upstream("/api/agent"), upstream("/api/skill"),
      ]);
      const values = (response: typeof commands) => {
        if (response.status < 200 || response.status >= 300) return [];
        try {
          const payload: unknown = JSON.parse(response.body);
          return Array.isArray(payload) ? payload : payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
        } catch { return []; }
      };
      const named = (response: typeof commands) => values(response).flatMap(value => {
        if (!value || typeof value !== "object") return [];
        const row = value as Record<string, unknown>;
        const name = typeof row.name === "string" ? row.name : typeof row.id === "string" ? row.id : "";
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name)) return [];
        return [{ name, description: typeof row.description === "string" ? row.description.slice(0, 240) : "" }];
      });
      const skillRows = values(availableSkills).flatMap(value => {
        if (!value || typeof value !== "object") return [];
        const row = value as Record<string, unknown>;
        const id = typeof row.id === "string" ? row.id : "";
        const name = typeof row.name === "string" ? row.name : id;
        if (!id || id.length > 255 || !name || name.length > 120) return [];
        return [{ id, name, description: typeof row.description === "string" ? row.description.slice(0, 240) : "" }];
      });
      const agentRows = (availableAgents.status >= 200 && availableAgents.status < 300 ? parseAgents(availableAgents.body) ?? [] : [])
        .map(({ name, description }) => ({ name, description }));
      return Response.json({
        commands: named(commands), agents: agentRows, skills: skillRows,
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (operation === "files") {
      const query = encodeURIComponent(String(fields.query));
      const result = await upstream(`/api/fs/find?query=${query}&limit=12&type=file`);
      if (result.status < 200 || result.status >= 300) return Response.json({ files: [] }, { headers: { "Cache-Control": "no-store" } });
      let payload: unknown;
      try { payload = JSON.parse(result.body); } catch { payload = []; }
      const paths = Array.isArray(payload) ? payload : payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
      const files = paths.flatMap(entry => {
        const value: unknown = entry && typeof entry === "object" ? (entry as { path?: unknown }).path : entry;
        if (typeof value !== "string") return [];
        let path = value.replaceAll("\\", "/");
        if (path.startsWith("/session/workspace/")) path = path.slice("/session/workspace/".length);
        if (!path || path.length > 1024 || /\s/.test(path) || path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === "..") || /[\x00-\x1f]/.test(path)) return [];
        return [path];
      });
      return Response.json({ files }, { headers: { "Cache-Control": "no-store" } });
    }
    let answer: Record<string, string | string[]> = {};
    if (operation === "questionReply") {
      const form = await upstream(`${root}/form/${fields.questionId}`);
      if (form.status === 404) throw new SessionError(409, "A pergunta não está mais disponível.");
      if (form.status !== 200) throw new SessionError(502, "O OpenCode não concluiu a solicitação.");
      const reply = formAnswer((parseUpstream(form.body) as { data?: unknown } | null)?.data, questionAnswers!);
      if ("problem" in reply) throw new SessionError(400, reply.problem);
      answer = reply.answer;
    }
    const result = operation === "status" ? await upstream("/api/session/active")
      : operation === "history" ? await upstream(`/api/experimental/session/${id}/export`)
      : operation === "context" ? await upstream(`${root}/message?limit=50`)
      : operation === "permissions" ? await upstream(`${root}/permission`)
      : operation === "questions" ? await upstream(`${root}/form`)
      : operation === "prompt" ? await upstream(`${root}/prompt`, {
        text, ...(agents.length ? { agents } : {}), ...(skills.length ? { skills } : {}), ...(files.length ? { files } : {}),
      })
      : operation === "command" ? await upstream(`${root}/command`, { name: fields.command, text: fields.arguments })
      : operation === "reply" ? await upstream(`${root}/permission/${fields.permissionId}/reply`, { decision: fields.reply })
      : operation === "questionReply" ? await upstream(`${root}/form/${fields.questionId}/reply`, { answer })
      : operation === "questionReject" ? await upstream(`${root}/form/${fields.questionId}`, undefined, "DELETE")
      : operation === "model" ? await upstream(`${root}/model`, { model: { id: fields.modelID, providerID: fields.providerID } })
      : await upstream(`${root}/interrupt`, {});
    if (result.status === 404 && operation !== "reply" && operation !== "questionReply" && operation !== "questionReject") {
      this.knownConversations.delete(cacheKey);
      if (operation === "interrupt") throw new SessionError(409, "A conversa ainda não começou.");
    }
    if (result.status === 409) throw new SessionError(409, "O estado da conversa mudou. Consulte o histórico antes de tentar novamente.");
    if (result.status < 200 || result.status >= 300) throw new SessionError(502, "O OpenCode não concluiu a solicitação.");
    if (operation === "reply") this.heldPermissions.delete(`${session.id}:${String(fields.permissionId)}`);
    if (operation === "permissions") {
      const pending = parsePermissionRows(result.body);
      const { resolved } = await this.autoResolvePermissions(session, uid, id, pending);
      const body = resolved.size ? withoutPermissionIds(result.body, resolved) : result.body;
      return new Response(redactSecrets(body, session.owner_id), {
        status: result.status,
        headers: { "Cache-Control": "no-store", "Content-Type": "application/json" },
      });
    }
    if (operation === "questions") {
      let payload: unknown;
      try { payload = JSON.parse(result.body); } catch { payload = undefined; }
      const envelope = payload && typeof payload === "object" && "data" in payload
        ? (payload as { data?: unknown }).data : payload;
      const rows = Array.isArray(envelope) ? envelope : [];
      const pending: PendingQuestion[] = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const value = row as Record<string, unknown>;
        const requestId = typeof value.id === "string" ? value.id : "";
        if (!requestId || !/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)) continue;
        if (typeof value.sessionID === "string" && value.sessionID !== id) continue;
        const questions = questionsFromForm(value);
        if (!questions.length) continue;
        pending.push({ id: requestId, questions });
      }
      return Response.json({ data: pending }, { headers: { "Cache-Control": "no-store" } });
    }
    if (operation === "status") {
      let payload: unknown;
      try { payload = JSON.parse(result.body); } catch { return Response.json({ data: { state: "unknown" } }, { headers: { "Cache-Control": "no-store" } }); }
      const active = payload && typeof payload === "object" && "data" in payload && payload.data && typeof payload.data === "object"
        ? payload.data as Record<string, unknown> : undefined;
      const status = active?.[id];
      const state = status && typeof status === "object" && "type" in status && status.type === "running" ? "working" : active ? "idle" : "unknown";
      return Response.json({ data: { state } }, { headers: { "Cache-Control": "no-store" } });
    }
    if (operation === "context") {
      const messages = messagesFrom(parseUpstream(result.body));
      const latest = [...messages]
        .sort((a, b) => (a?.info?.time?.created ?? 0) - (b?.info?.time?.created ?? 0))
        .reverse()
        .find(message => message?.info?.role === "assistant" && message?.info?.tokens);
      if (!latest) return Response.json({ data: null }, { headers: { "Cache-Control": "no-store" } });
      const info = latest.info as Record<string, unknown>;
      const tokenInfo = info.tokens && typeof info.tokens === "object" ? info.tokens as Record<string, unknown> : {};
      const cache = tokenInfo.cache && typeof tokenInfo.cache === "object" ? tokenInfo.cache as Record<string, unknown> : {};
      const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
      const tokens = {
        input: numeric(tokenInfo.input), output: numeric(tokenInfo.output),
        cacheRead: numeric(cache.read), cacheWrite: numeric(cache.write),
      };
      const used = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
      const model = info.model && typeof info.model === "object" ? info.model as Record<string, unknown> : {};
      const providerID = typeof model.providerID === "string" ? model.providerID : typeof info.providerID === "string" ? info.providerID : "";
      const modelID = typeof model.modelID === "string" ? model.modelID : typeof info.modelID === "string" ? info.modelID : "";
      let limit: number | null = null;
      let inputWindow = 0;
      if (providerID && modelID) {
        const key = `${providerID}/${modelID}`;
        let limits = this.modelLimits.get(key);
        if (!limits) {
          try {
            const catalog = await upstream("/api/model");
            if (catalog.status >= 200 && catalog.status < 300) {
              const entry = modelsFrom(catalog.body)?.find(item => item.id === modelID && item.providerID === providerID);
              const context = numeric(entry?.limit?.context);
              const input = numeric(entry?.limit?.input);
              if (context || input) {
                limits = { context, input };
                this.modelLimits.set(key, limits);
              }
            }
          } catch { /* Context usage remains available when model catalog lookup is offline. */ }
        }
        if (limits) {
          limit = limits.context || null;
          inputWindow = limits.input && limits.context
            ? Math.min(limits.input, limits.context)
            : limits.input || limits.context;
        }
      }
      let compaction: { auto: boolean; remaining: number | null } | null = null;
      try {
        const response = await upstream("/api/config");
        const settings = response.status === 200 ? compactionSettings(JSON.parse(response.body)) : undefined;
        if (settings) {
          const { auto, buffer } = settings;
          const configured = typeof buffer === "string"
            ? Math.round(inputWindow * Number.parseFloat(buffer) / 100)
            : typeof buffer === "number" ? buffer : inputWindow;
          const reserve = configured < inputWindow ? configured
            : Math.max(Math.floor(inputWindow * 0.15), inputWindow >= 32_000 ? 16_000 : 0);
          compaction = { auto, remaining: auto && inputWindow ? Math.max(0, inputWindow - reserve - used) : null };
        }
      } catch { /* Keep context usage available while compaction settings are unavailable. */ }
      const breakdown = contextTokenBreakdown(messages);
      return Response.json({ data: {
        used, limit, remaining: limit === null ? null : Math.max(0, limit - used), tokens,
        compaction, breakdown,
        model: providerID && modelID ? `${providerID}/${modelID}` : null,
      } }, { headers: { "Cache-Control": "no-store" } });
    }
    if (operation === "history") {
      return Response.json({ data: redactJson(messagesFrom(parseUpstream(result.body)), session.owner_id) }, { headers: { "Cache-Control": "no-store" } });
    }
    return new Response(result.status === 204 ? null : redactSecrets(result.body, session.owner_id), {
      status: result.status,
      headers: { "Cache-Control": "no-store", "Content-Type": "application/json" },
    });
  }
}
