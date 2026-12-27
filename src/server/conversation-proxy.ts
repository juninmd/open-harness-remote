import { redactSecrets } from "./utils/secret-redactor";

const metadata = new Set([
  "/api/info", "/api/location", "/api/project", "/api/provider", "/api/model",
  "/api/agent", "/api/command", "/api/reference", "/api/skill",
  "/api/experimental/migration/v1",
]);
const reads = new Set(["", "/message", "/inbox", "/context", "/permission", "/form"]);
const writes = new Set(["/prompt", "/interrupt", "/model", "/agent", "/view", "/compact"]);
const safePart = /^[a-zA-Z0-9_-]{1,120}$/;

export function conversationRoute(method: string, path: string, id: string) {
  const root = `/api/session/${id}`;
  if (method === "GET" && path === "/api/event") return "events";
  if (method === "GET" && path === `${root}/compaction-settings`) return "compaction-settings";
  if (method === "GET" && path === "/api/config") return "config";
  if (method === "GET" && path === "/api/session") return "list";
  if (method === "GET" && metadata.has(path)) return "forward";
  if (method === "POST" && path === `/api/experimental/session/${id}/wait`) return "forward";
  if (path !== root && !path.startsWith(root + "/")) return null;
  const leaf = path.slice(root.length);
  if (method === "GET" && (reads.has(leaf) || (leaf.startsWith("/message/") && safePart.test(leaf.slice(9))))) return "forward";
  if (method === "POST" && writes.has(leaf)) return "forward";
  const permission = /^\/permission\/([^/]+)\/reply$/.exec(leaf);
  if (method === "POST" && permission && safePart.test(permission[1])) return "forward";
  // The agent's questions: read one, answer it or dismiss it.
  const form = /^\/form\/([^/]+)(\/reply)?$/.exec(leaf);
  if (form && safePart.test(form[1]) && (form[2] ? method === "POST" : method === "GET" || method === "DELETE")) return "forward";
  return null;
}

function eventSessionId(payload: Record<string, unknown> | undefined): string | undefined {
  if (!payload) return undefined;
  if (typeof payload.sessionID === "string") return payload.sessionID;
  if (typeof payload.sessionId === "string") return payload.sessionId;
  for (const key of ["info", "part", "message", "form"]) {
    const nested = payload[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const id = eventSessionId(nested as Record<string, unknown>);
      if (id) return id;
    }
  }
  return undefined;
}

export function visibleEvent(frame: string, id: string) {
  const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart());
  if (!data.length) return frame.split(/\r?\n/).every(line => !line || line.startsWith(":"));
  try {
    const event = JSON.parse(data.join("\n")) as { type?: unknown; data?: Record<string, unknown>; properties?: Record<string, unknown> };
    if (event.type === "server.connected" || event.type === "server.heartbeat") return true;
    const type = event.type;
    if (typeof type !== "string" || !/^(session|permission|form|message|todo)\./.test(type)) return false;
    const payload = event.data ?? event.properties;
    return eventSessionId(payload) === id;
  } catch {
    return false;
  }
}

/** The effective compaction settings among the documents of `/api/config`; undefined when the body is unusable. */
export function compactionSettings(entries: unknown): { auto: boolean; buffer: number | string | null } | undefined {
  if (!Array.isArray(entries)) return undefined;
  const settings = entries.findLast(entry =>
    entry?.type === "document" && entry.info?.compaction !== undefined)?.info?.compaction;
  const buffer: unknown = settings?.buffer;
  return { auto: settings?.auto !== false, buffer:
    typeof buffer === "number" && Number.isSafeInteger(buffer) && buffer >= 0
      || typeof buffer === "string" && /^[1-9]\d?(\.\d+)?%$/.test(buffer) ? buffer : null };
}

export function filterEvents(body: ReadableStream<Uint8Array>, id: string, owner?: string | null) {
  let pending = "";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      let end = /\r?\n\r?\n/.exec(pending);
      while (end) {
        const frame = pending.slice(0, end.index);
        pending = pending.slice(end.index + end[0].length);
        if (visibleEvent(frame, id)) controller.enqueue(encoder.encode(redactSecrets(frame, owner) + "\n\n"));
        end = /\r?\n\r?\n/.exec(pending);
      }
      if (pending.length > 262144) controller.error(new Error("OpenCode event exceeded the buffer"));
    },
    flush(controller) {
      pending += decoder.decode();
      // SSE permits the final event to end at EOF without a blank-line delimiter.
      // Keep the same session filter for this last partial frame.
      if (pending && visibleEvent(pending, id)) controller.enqueue(encoder.encode(redactSecrets(pending, owner)));
    },
  }));
}

/**
 * The part of the OpenCode config the TUI needs: the default model. Without it the TUI preselects
 * the first model of the catalog, which may be a public one. Provider credentials stay behind.
 */
export function publicConfig(value: unknown): { type: "document"; info: { model: unknown } }[] {
  if (!Array.isArray(value)) return [];
  const document = (model: unknown) => [{ type: "document" as const, info: { model } }];
  return value.flatMap(entry => {
    const model: unknown = entry?.type === "document" ? entry.info?.model : undefined;
    if (typeof model === "string") return document(model);
    if (typeof model !== "object" || model === null) return [];
    const fields = Object.entries(model).filter(([key, field]) => ["providerID", "model", "variant"].includes(key) && typeof field === "string");
    return document(Object.fromEntries(fields));
  });
}

export function conversationProxy(upstream: URL, id: string, upstreamAuthorization: string, requestUpstream: typeof fetch = fetch) {
  if (!safePart.test(id)) throw new Error("Invalid OpenCode session ID");
  return async (request: Request) => {
    const url = new URL(request.url);
    const route = conversationRoute(request.method, url.pathname, id);
    if (!route) return Response.json({ error: "Operação fora da conversa autorizada." }, { status: 403 });
    // Query parameters can select a different worktree on upstream routes. Only pagination is forwarded.
    const path = route === "list" ? `/api/session/${id}`
      : route === "compaction-settings" ? "/api/config" : url.pathname;
    const target = new URL(path, upstream);
    if (path.endsWith("/message")) {
      for (const key of ["limit", "cursor"]) {
        const value = url.searchParams.get(key);
        if (value) target.searchParams.set(key, value);
      }
    }
    const headers = new Headers({ Authorization: upstreamAuthorization, Accept: route === "events" ? "text/event-stream" : "application/json" });
    let body: string | undefined;
    if (request.method === "POST" && !path.endsWith("/wait")) {
      const input: unknown = await request.json().catch(() => null);
      if (typeof input !== "object" || input === null || Array.isArray(input)) return new Response(null, { status: 400 });
      const fields = input as Record<string, unknown>;
      if (path.endsWith("/prompt")) {
        if (typeof fields.text !== "string" || !fields.text.trim() || fields.text.length > 12000) return new Response(null, { status: 400 });
        body = JSON.stringify({ text: fields.text });
      } else if (path.endsWith("/model")) {
        const model = fields.model;
        if (typeof model !== "object" || model === null || !("id" in model) || typeof model.id !== "string") {
          return new Response(null, { status: 400 });
        }
        const providerID = "providerID" in model && typeof model.providerID === "string" ? model.providerID : undefined;
        const variant = "variant" in model && typeof model.variant === "string" ? model.variant : undefined;
        body = JSON.stringify({ model: { id: model.id, providerID, variant } });
      } else if (path.endsWith("/agent")) {
        if (typeof fields.agent !== "string") return new Response(null, { status: 400 });
        body = JSON.stringify({ agent: fields.agent });
      } else if (path.endsWith("/view")) {
        if (typeof fields.idle !== "number" || !Number.isFinite(fields.idle) || fields.idle < 0) {
          return new Response(null, { status: 400 });
        }
        body = JSON.stringify({ idle: fields.idle });
      } else if (/\/form\/[^/]+\/reply$/.test(path)) {
        const answer = fields.answer;
        if (typeof answer !== "object" || answer === null || Array.isArray(answer) || JSON.stringify(answer).length > 32000) {
          return new Response(null, { status: 400 });
        }
        body = JSON.stringify({ answer });
      } else if (path.endsWith("/reply")) {
        if (!["once", "always", "reject"].includes(String(fields.decision))) return new Response(null, { status: 400 });
        body = JSON.stringify({ decision: fields.decision, ...(typeof fields.message === "string" ? { message: fields.message.slice(0, 2000) } : {}) });
      } else {
        body = "{}";
      }
      headers.set("Content-Type", "application/json");
    }
    const response = await requestUpstream(target, {
      method: request.method, headers, body, redirect: "error", signal: request.signal,
    }).catch(() => null);
    if (!response) return new Response(null, { status: 502 });
    const output = { "Cache-Control": "no-store" };
    if (route === "compaction-settings") {
      const settings = compactionSettings(response.ok ? await response.json().catch(() => null) : null);
      return settings ? Response.json(settings, { headers: output }) : new Response(null, { status: 502, headers: output });
    }
    if (route === "config") {
      if (!response.ok) return new Response(null, { status: 502, headers: output });
      return Response.json(publicConfig(await response.json().catch(() => null)), { headers: output });
    }
    if (route === "list") {
      if (response.status === 404) return Response.json({ data: [] }, { headers: output });
      if (!response.ok) return new Response(null, { status: 502, headers: output });
      const source = await response.json().catch(() => null) as { data?: { id?: string } } | null;
      if (source?.data?.id !== id) return new Response(null, { status: 502, headers: output });
      return Response.json({ data: [source.data] }, { headers: output });
    }
    if (route === "events" && response.ok && response.body) {
      return new Response(filterEvents(response.body, id), { headers: { ...output, "Content-Type": "text/event-stream" } });
    }
    if (response.status === 204 || !response.body) {
      return new Response(null, { status: response.status, headers: { ...output, "Content-Type": "application/json" } });
    }
    const text = await response.text().catch(() => "");
    return new Response(redactSecrets(text), { status: response.status, headers: { ...output, "Content-Type": "application/json" } });
  };
}
