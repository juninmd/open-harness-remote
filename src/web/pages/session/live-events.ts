import type { Message } from "./types";

export type LivePart = {
  partId: string;
  kind: "text" | "reasoning";
  /** The whole part so far: snapshots self-heal if a frame is lost. */
  text: string;
  done: boolean;
};

export type LiveState = {
  parts: ReadonlyMap<string, LivePart>;
  streams: ReadonlyMap<string, string>;
  kinds: ReadonlyMap<string, "text" | "reasoning">;
  roles: ReadonlyMap<string, "user" | "assistant">;
};

export type SessionEvent = {
  type?: unknown;
  data?: Record<string, unknown>;
  properties?: Record<string, unknown>;
};

export type LiveUpdate = {
  state: LiveState;
  changed: boolean;
  refresh: boolean;
  status?: "working" | "idle";
};

const MAX_PARTS = 24;
const MAX_TEXT = 64_000;

export const createLiveState = (): LiveState => ({
  parts: new Map(),
  streams: new Map(),
  kinds: new Map(),
  roles: new Map(),
});

const objectValue = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** OpenCode's SSE frames put the payload under `properties` (or `data` in older servers). */
export function eventPayload(event: SessionEvent): Record<string, unknown> {
  return objectValue(event.data) ?? objectValue(event.properties) ?? {};
}

function nestedSessionId(payload: Record<string, unknown> | undefined): string | undefined {
  if (!payload) return undefined;
  if (typeof payload.sessionID === "string") return payload.sessionID;
  if (typeof payload.sessionId === "string") return payload.sessionId;
  for (const key of ["info", "part", "message"]) {
    const id = nestedSessionId(objectValue(payload[key]));
    if (id) return id;
  }
  return undefined;
}

export function eventSessionId(event: SessionEvent): string | undefined {
  return nestedSessionId(eventPayload(event));
}

export function conversationIdForSession(sessionId: string): string {
  return `ses_harness${sessionId.replaceAll("-", "")}`;
}

/** Drops events belonging to another conversation; the server already filters, this guards stale/replayed frames. */
export function eventMatchesSession(event: SessionEvent, expected: string): boolean {
  if (typeof event.type === "string" && event.type.startsWith("server.")) return true;
  const id = eventSessionId(event);
  return !id || id === expected;
}

export function parseSessionEvent(raw: string): SessionEvent | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const event = value as SessionEvent;
    return typeof event.type === "string" ? event : undefined;
  } catch {
    return undefined;
  }
}

const unchanged = (state: LiveState): LiveUpdate => ({ state, changed: false, refresh: false });

export function applyLiveEvent(state: LiveState, event: SessionEvent, expectedSessionId?: string): LiveUpdate {
  if (expectedSessionId && !eventMatchesSession(event, expectedSessionId)) return unchanged(state);
  const type = event.type;
  if (typeof type !== "string") return unchanged(state);
  const payload = eventPayload(event);

  if (type === "message.updated") {
    const info = objectValue(payload.info);
    if (!info || typeof info.id !== "string" || (info.role !== "user" && info.role !== "assistant")) return unchanged(state);
    if (state.roles.get(info.id) === info.role) return unchanged(state);
    const roles = new Map(state.roles);
    roles.set(info.id, info.role);
    return { state: { ...state, roles }, changed: false, refresh: false };
  }

  if (type === "message.part.updated") {
    const part = objectValue(payload.part);
    if (!part) return unchanged(state);
    if (part.type === "text" || part.type === "reasoning") {
      if (part.synthetic || part.ignored) return unchanged(state);
      const partId = typeof part.id === "string" ? part.id : "";
      if (!partId) return unchanged(state);
      const role = typeof part.messageID === "string" ? state.roles.get(part.messageID) : undefined;
      if (role === "user") return unchanged(state);
      const time = objectValue(part.time);
      if (!time) return unchanged(state);
      const kind = part.type === "reasoning" ? "reasoning" : "text";
      const full = typeof part.text === "string" ? part.text : undefined;
      const delta = typeof payload.delta === "string" ? payload.delta : undefined;
      const known = state.streams.get(partId) ?? state.parts.get(partId)?.text ?? "";
      const text = (full ?? known + (delta ?? "")).slice(0, MAX_TEXT);
      const done = Boolean(time.end);
      const existing = state.parts.get(partId);
      if (existing && existing.text === text && existing.done === done && existing.kind === kind) return unchanged(state);
      if (!done && full === undefined && !delta) return unchanged(state);
      const parts = new Map(state.parts);
      parts.delete(partId);
      parts.set(partId, { partId, kind, text, done });
      while (parts.size > MAX_PARTS) {
        const oldest = parts.keys().next().value;
        if (oldest === undefined) break;
        parts.delete(oldest);
      }
      const streams = new Map(state.streams);
      const kinds = new Map(state.kinds);
      if (done) { streams.delete(partId); kinds.delete(partId); }
      else { streams.set(partId, text); kinds.set(partId, kind); }
      return {
        state: { ...state, parts, streams, kinds },
        changed: true,
        refresh: done && kind === "text",
      };
    }
    if (part.type === "tool" || part.type === "step-finish") {
      return { state, changed: false, refresh: true };
    }
    return unchanged(state);
  }

  if (type === "message.part.delta") {
    if (payload.field !== "text") return unchanged(state);
    const delta = typeof payload.delta === "string" ? payload.delta : "";
    const partId = typeof payload.partID === "string" ? payload.partID : typeof payload.partId === "string" ? payload.partId : "";
    if (!delta || !partId) return unchanged(state);
    const kind = state.kinds.get(partId) ?? state.parts.get(partId)?.kind;
    if (!kind) return unchanged(state);
    const known = state.streams.get(partId) ?? state.parts.get(partId)?.text ?? "";
    const text = (known + delta).slice(0, MAX_TEXT);
    const parts = new Map(state.parts);
    parts.delete(partId);
    parts.set(partId, { partId, kind, text, done: false });
    const streams = new Map(state.streams);
    streams.set(partId, text);
    return { state: { ...state, parts, streams }, changed: true, refresh: false };
  }

  if (type === "session.status") {
    const status = objectValue(payload.status);
    const next = status?.type === "running" ? "working" : status?.type === "idle" ? "idle" : undefined;
    return { state, changed: false, refresh: true, ...(next ? { status: next } : {}) };
  }
  if (type === "session.idle") return { state, changed: false, refresh: true, status: "idle" };
  if (type === "session.created" || type === "session.updated" || type === "session.error" || type === "session.compacted") {
    return { state, changed: false, refresh: true };
  }
  if (/^(permission|question|form)\./.test(type)) return { state, changed: false, refresh: true };
  return unchanged(state);
}

const norm = (text: string) => text.replace(/\s+/g, " ").trim();

function messageText(message: Message): string {
  return (message.parts ?? [])
    .filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text!.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Appends live assistant text/reasoning after the persisted rows, letting the saved reply replace it once fetched. */
export function withLiveParts(rows: Message[], parts: ReadonlyMap<string, LivePart>, working: boolean): Message[] {
  if (parts.size === 0) return rows;
  const roles = rows.map(message => message.info?.role === "user" ? "user" : "assistant");
  const lastUser = roles.lastIndexOf("user");
  const saved = rows
    .slice(lastUser + 1)
    .filter(message => message.info?.role !== "user")
    .map(message => norm(messageText(message)));
  const live: Message[] = [];
  for (const part of parts.values()) {
    const text = norm(part.text);
    if (!text) continue;
    // Reasoning is never persisted, so it disappears once done or once the turn stops.
    if (part.kind === "reasoning" && (part.done || !working)) continue;
    // Idle: an unfinished part belongs to an aborted turn; a finished one waits for history.
    if (!working && !part.done) continue;
    // A partial cannot be in history yet, and a short one would match any earlier reply.
    if (part.kind === "text" && part.done && saved.some(entry => entry.includes(text))) continue;
    live.push({
      info: { id: `live-${part.partId}`, role: "assistant" },
      parts: [{ type: part.kind, text: part.text }],
    });
  }
  return live.length ? [...rows, ...live] : rows;
}
