import { expect, test } from "bun:test";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";

test("uses one OpenCode ID for an owned executor and rejects invalid operations before forwarding", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
    state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const root = `/api/session/${managedId}`;
  let created = false;
  const calls: { uid: string; path: string; body?: object }[] = [];
  const openCode = new OpenCode(async (id, uid, path, body) => {
    expect(id).toBe(session.id);
    calls.push({ uid, path, body });
    if (path === root) return { status: created ? 200 : 404, body: "{}" };
    if (path === "/api/session") {
      expect(body).toMatchObject({ id: managedId, title: session.title });
      created = true;
      return { status: 200, body: JSON.stringify({ data: { id: managedId } }) };
    }
    return { status: path.endsWith("/interrupt") ? 204 : 200, body: '{"data":[]}' };
  });
  expect(await (await openCode.handle(session, "history")).json()).toEqual({ data: [] });
  expect(created).toBe(true);
  await expect(openCode.handle(session, "prompt", { text: " " })).rejects.toMatchObject({ status: 400 });
  await expect(openCode.handle({ ...session, state: "stopped" }, "history")).rejects.toMatchObject({ status: 409 });
  expect(calls.slice(0, 3).map(call => call.path)).toEqual([root, "/api/session", `/api/experimental/session/${managedId}/export`]);
  await openCode.handle(session, "prompt", { text: "hello", sessionID: "other" });
  expect(calls.at(-1)).toEqual({ uid: "pod-a", path: `${root}/prompt`, body: { text: "hello" } });
  await openCode.handle({ ...session, pod_uid: "pod-b" }, "history");
  expect(calls.at(-1)).toMatchObject({ uid: "pod-b", path: `/api/experimental/session/${managedId}/export` });
  expect((await openCode.handle(session, "interrupt")).status).toBe(204);
});

test("streams only events of the managed conversation over the event transport", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const frames = [
    `data: ${JSON.stringify({ type: "session.idle", properties: { sessionID: managedId } })}\n\n`,
    `data: ${JSON.stringify({ type: "message.part.updated", properties: { sessionID: managedId, part: { id: "p1", type: "text", text: "oi" } } })}\n\n`,
    `data: ${JSON.stringify({ type: "session.idle", properties: { sessionID: "ses_other" } })}\n\n`,
  ].join("");
  const received: { id: string; uid: string }[] = [];
  const openCode = new OpenCode(async () => ({ status: 200, body: "{}" }), async (id, uid) => {
    received.push({ id, uid });
    return new Response(frames).body!;
  });
  const stream = await openCode.events(session);
  const text = await new Response(stream).text();
  expect(received).toEqual([{ id: session.id, uid: "pod-a" }]);
  expect(text).toContain(managedId);
  expect(text).toContain('"id":"p1"');
  expect(text).not.toContain("ses_other");
  await expect(openCode.events({ ...session, state: "stopped" })).rejects.toMatchObject({ status: 409 });
  await expect(new OpenCode(async () => ({ status: 200, body: "{}" })).events(session)).rejects.toMatchObject({ status: 503 });
});

test("creates an untitled session without a title so OpenCode generates one, and reports info titles", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Nova sessão", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  let created = false;
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path === `/api/session/${managedId}`) {
      return created
        ? { status: 200, body: JSON.stringify({ data: { id: managedId, title: "Fix the checkout flow" } }) }
        : { status: 404, body: "{}" };
    }
    if (path === "/api/session") { created = true; return { status: 200, body: JSON.stringify({ data: { id: managedId } }) }; }
    return { status: 200, body: '{"data":[]}' };
  });
  await openCode.handle(session, "history");
  expect(calls.find(call => call.path === "/api/session")?.body).toEqual({ id: managedId });
  const info = await (await openCode.handle(session, "info")).json();
  expect(info).toEqual({ data: { title: "Fix the checkout flow" } });
});

test("switches the conversation model and validates provider/model IDs", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    return { status: 200, body: '{"data":[]}' };
  });
  await openCode.handle(session, "model", { providerID: "litellm", modelID: "openai/gpt-4o-mini" });
  expect(calls.at(-1)).toEqual({
    path: `/api/session/${managedId}/model`,
    body: { model: { id: "openai/gpt-4o-mini", providerID: "litellm" } },
  });
  await expect(openCode.handle(session, "model", { providerID: "../evil", modelID: "x" })).rejects.toMatchObject({ status: 400 });
  await expect(openCode.handle(session, "model", { providerID: "litellm", modelID: "a/../b" })).rejects.toMatchObject({ status: 400 });
  await expect(openCode.handle(session, "model", { providerID: "litellm" })).rejects.toMatchObject({ status: 400 });
});

test("loads pending approvals and replies only to a valid approval ID", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    return { status: 200, body: JSON.stringify({ data: [{ id: "perm_123", permission: "bash" }] }) };
  });
  expect((await (await openCode.handle(session, "permissions")).json()).data[0].permission).toBe("bash");
  await expect(openCode.handle(session, "reply", { permissionId: "bad/id", reply: "once" })).rejects.toMatchObject({ status: 400 });
  await openCode.handle(session, "reply", { permissionId: "perm_123", reply: "once" });
  expect(calls.at(-1)).toEqual({ path: `/api/session/${managedId}/permission/perm_123/reply`, body: { decision: "once" } });
});

test("reports agent activity from OpenCode's active-session endpoint", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  let active = true;
  const calls: string[] = [];
  const openCode = new OpenCode(async (_id, _uid, path) => {
    calls.push(path);
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    if (path === "/api/session/active") return { status: 200, body: JSON.stringify({ data: active ? { [managedId]: { type: "running" } } : {} }) };
    return { status: 200, body: "{}" };
  });
  expect(await (await openCode.handle(session, "status")).json()).toEqual({ data: { state: "working" } });
  active = false;
  expect(await (await openCode.handle(session, "status")).json()).toEqual({ data: { state: "idle" } });
  expect(calls.filter(path => path === "/api/session/active")).toHaveLength(2);
});

test("dispatches slash commands through the OpenCode command API", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    return { status: 204, body: "" };
  });
  expect((await openCode.handle(session, "command", { command: "review", arguments: "src/" })).status).toBe(204);
  expect(calls.at(-1)).toEqual({ path: `/api/session/${managedId}/command`, body: { name: "review", text: "src/" } });
  await expect(openCode.handle(session, "command", { command: "../escape", arguments: "" })).rejects.toMatchObject({ status: 400 });
});

test("exposes only safe command, agent, skill, and workspace file suggestions and attaches mentions", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    if (path === "/api/command") return { status: 200, body: JSON.stringify([{ name: "review", description: "Review changes", template: "PRIVATE TEMPLATE" }]) };
    if (path === "/api/agent") return { status: 200, body: JSON.stringify([{ name: "explore", description: "Explore code", prompt: "PRIVATE PROMPT" }, { name: "title", mode: "primary" }]) };
    if (path === "/api/skill") return { status: 200, body: JSON.stringify([{ id: "skill-tests", name: "tests", description: "Run tests", content: "PRIVATE SKILL" }]) };
    if (path.startsWith("/api/fs/find?")) return { status: 200, body: JSON.stringify({
      location: { directory: "/session/workspace" },
      data: ["src/server/index.ts", "/etc/passwd", "../secret", "src/has space.ts"].map(path => ({ path, type: "file" })),
    }) };
    return { status: 200, body: "{}" };
  });
  expect(await (await openCode.handle(session, "suggestions")).json()).toEqual({
    commands: [{ name: "review", description: "Review changes" }],
    agents: [{ name: "explore", description: "Explore code" }],
    skills: [{ id: "skill-tests", name: "tests", description: "Run tests" }],
  });
  expect(await (await openCode.handle(session, "files", { query: "index" })).json()).toEqual({ files: ["src/server/index.ts"] });
  const text = "Review @explore with @tests and @src/server/index.ts";
  await openCode.handle(session, "prompt", { text, agents: [
    { name: "explore", mention: { start: 7, end: 15, text: "@explore" } },
  ], skills: [{ id: "skill-tests", name: "tests", mention: { start: 21, end: 27, text: "@tests" } }], files: [
    { path: "src/server/index.ts", mention: { start: 32, end: 52, text: "@src/server/index.ts" } },
    { path: "../secret", mention: { start: 0, end: 9, text: "@../secret" } },
  ] });
  expect(calls.at(-1)).toEqual({ path: `/api/session/${managedId}/prompt`, body: {
    text,
    agents: [{ name: "explore", mention: { start: 7, end: 15, text: "@explore" } }],
    skills: [{ id: "skill-tests", mention: { start: 21, end: 27, text: "@tests" } }],
    files: [{ uri: "file:///session/workspace/src/server/index.ts", name: "index.ts", mention: { start: 32, end: 52, text: "@src/server/index.ts" } }],
  } });
});

test("reports the latest OpenCode context usage and caches the model window", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: string[] = [];
  const openCode = new OpenCode(async (_id, _uid, path) => {
    calls.push(path);
    if (path === "/api/config") return { status: 200, body: JSON.stringify([{ type: "document", info: { compaction: { auto: true, buffer: "20%" } } }]) };
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    if (path === `/api/session/${managedId}/message?limit=50`) return { status: 200, body: JSON.stringify({ data: [
      { info: { role: "assistant", model: { providerID: "opencode-go", modelID: "kimi-k2.5" }, tokens: { input: 120, output: 30, cache: { read: 20, write: 10 } } } },
    ] }) };
    if (path === "/api/model") return { status: 200, body: JSON.stringify({ data: [
      { id: "kimi-k2.5", providerID: "other", limit: { context: 1 } },
      { id: "kimi-k2.5", providerID: "opencode-go", limit: { context: 262144 } },
    ] }) };
    return { status: 404, body: "{}" };
  });
  const first = await openCode.handle(session, "context");
  expect(await first.json()).toEqual({ data: {
    used: 180, limit: 262144, remaining: 261964, compaction: { auto: true, remaining: 209535 },
    tokens: { input: 120, output: 30, cacheRead: 20, cacheWrite: 10 },
    breakdown: { input: 120, output: 30, reasoning: 0, cacheRead: 20, cacheWrite: 10, total: 180, turns: 1 },
    model: "opencode-go/kimi-k2.5",
  } });
  await openCode.handle(session, "context");
  expect(calls.filter(path => path === "/api/model")).toHaveLength(1);
});

test("normalizes OpenCode 2 messages for chat rendering and context usage", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const rows = [
    { id: "idle", type: "idle", outcome: "succeeded", time: { created: 1 } },
    { id: "user", type: "user", text: "Hello", time: { created: 2 } },
    { id: "assistant", type: "assistant", model: { id: "glm-5.3", providerID: "opencode-go" },
      time: { created: 3, completed: 4 }, tokens: { input: 120, output: 30, cache: { read: 20, write: 10 } },
      content: [{ type: "text", text: "OK" }] },
    { id: "idle", type: "idle", time: { created: 5 }, outcome: "failed", error: { type: "provider.quota", message: "Insufficient balance" } },
  ];
  const openCode = new OpenCode(async (_id, _uid, path) => {
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    if (path === `/api/experimental/session/${managedId}/export`) return { status: 200, body: JSON.stringify({ data: { info: {}, messages: rows } }) };
    if (path === `/api/session/${managedId}/message?limit=50`) return { status: 200, body: JSON.stringify({ data: rows }) };
    if (path === "/api/model") return { status: 200, body: JSON.stringify({ data: [
      { id: "glm-5.3", providerID: "opencode-go", limit: { context: 262144 } },
    ] }) };
    return { status: 404, body: "{}" };
  });
  const history = await openCode.handle(session, "history");
  expect(await history.json()).toEqual({ data: [
    { info: { id: "user", role: "user", time: { created: 2 } }, parts: [{ type: "text", text: "Hello" }] },
    { info: { id: "assistant", role: "assistant", time: { created: 3, completed: 4 }, model: { providerID: "opencode-go", modelID: "glm-5.3" }, tokens: { input: 120, output: 30, cache: { read: 20, write: 10 } }, outcome: "failed", error: "Insufficient balance" }, parts: [{ type: "text", text: "OK" }] },
  ] });
  const context = await openCode.handle(session, "context");
  expect(await context.json()).toMatchObject({ data: {
    used: 180, limit: 262144, remaining: 261964, model: "opencode-go/glm-5.3",
  } });
});

test("answers 502 instead of throwing when OpenCode returns an unreadable history or context body", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const root = "/api/session/ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const openCode = new OpenCode(async (_id, _uid, path) =>
    path === root ? { status: 200, body: "{}" } : { status: 200, body: "<html>proxy error</html>" });
  await expect(openCode.handle(session, "history")).rejects.toMatchObject({ status: 502 });
  await expect(openCode.handle(session, "context")).rejects.toMatchObject({ status: 502 });
});

test("truncates a conversation through OpenCode's staged revert without touching workspace files", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
    state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const calls: { path: string; body?: object }[] = [];
  let stageStatus = 200;
  let commitStatus = 204;
  const openCode = new OpenCode(async (_id, _uid, path, body) => {
    calls.push({ path, body });
    if (path.endsWith("/revert/stage")) return { status: stageStatus, body: JSON.stringify({ data: { messageID: "msg_123" } }) };
    if (path.endsWith("/revert/commit")) return { status: commitStatus, body: "" };
    return { status: 200, body: "{}" };
  });
  await openCode.revert(session, "msg_123");
  expect(calls).toEqual([
    { path: `/api/session/${managedId}/revert/stage`, body: { messageID: "msg_123", files: false } },
    { path: `/api/session/${managedId}/revert/commit`, body: {} },
  ]);
  await expect(openCode.revert(session, "../bad")).rejects.toMatchObject({ status: 400 });
  stageStatus = 409;
  await expect(openCode.revert(session, "msg_123")).rejects.toMatchObject({ status: 409 });
  stageStatus = 200;
  commitStatus = 500;
  await expect(openCode.revert(session, "msg_123")).rejects.toMatchObject({ status: 502 });
});

test("peek reports pending agent questions, including forms only the TUI can render", async () => {
  const session: Session = { id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "T", pod_uid: "pod-a", last_error: null };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  // Shapes recorded from OpenCode 2.4.5 while a question waited for an answer.
  const openCode = new OpenCode(async (_id, _uid, path) => {
    if (path === "/api/session/active") return { status: 200, body: JSON.stringify({ data: { [managedId]: { type: "running" } } }) };
    if (path.endsWith("/permission")) return { status: 200, body: '{"data":[]}' };
    if (path.endsWith("/form")) return { status: 200, body: JSON.stringify({ data: [
      { id: "frm_1", sessionID: managedId, title: "Questions", fields: [{ key: "q0", title: "Banco", description: "Qual banco o serviço deve usar?", type: "string", options: [{ value: "PostgreSQL", label: "PostgreSQL" }], custom: true }] },
      { id: "frm_2", sessionID: managedId, title: "Configurar porta", fields: [{ key: "port", title: "Porta", type: "number" }] },
      { id: "frm_3", sessionID: "ses_other", title: "Outra conversa", fields: [] },
      { id: "../x", sessionID: managedId, title: "Inválido", fields: [] },
    ] }) };
    return { status: 404, body: "{}" };
  });
  expect(await openCode.peek(session, { questions: true })).toEqual({
    working: true,
    permissionIds: [],
    permissions: [],
    questions: [{ id: "frm_1", text: "Qual banco o serviço deve usar?" }, { id: "frm_2", text: "Configurar porta" }],
  });
  // Other callers skip the extra `kubectl exec`.
  expect((await openCode.peek(session)).questions).toEqual([]);
  expect(await openCode.peek({ ...session, state: "stopped" })).toEqual({ working: false, permissionIds: [], permissions: [], questions: [] });
});

test("peek forwards the abort signal to every pod request", async () => {
  const session: Session = { id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "T", pod_uid: "pod-a", last_error: null };
  const controller = new AbortController();
  const signals: Array<AbortSignal | undefined> = [];
  const openCode = new OpenCode(async (_id, _uid, path, _body, _method, signal) => {
    signals.push(signal);
    return { status: 200, body: path.endsWith("/form") || path.endsWith("/permission") ? '{"data":[]}' : '{"data":{}}' };
  });
  await openCode.peek(session, { questions: true, signal: controller.signal });
  expect(signals).toHaveLength(3);
  expect(signals.every(signal => signal === controller.signal)).toBe(true);
});

test("peek describes pending approvals so a notification can show them", async () => {
  const session: Session = { id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "T", pod_uid: "pod-a", last_error: null };
  // Row recorded from OpenCode 2.4.5 with the "ask" permission mode.
  const openCode = new OpenCode(async (_id, _uid, path) => path.endsWith("/permission")
    ? { status: 200, body: JSON.stringify({ data: [
      { id: "per_1", action: "shell", resources: ["echo harness-tool-ok"], save: ["echo *"], source: { type: "tool" } },
      { id: "per_2", permission: "edit", patterns: ["src/a.ts", 42] },
    ] }) }
    : { status: 200, body: '{"data":{}}' });
  expect((await openCode.peek(session)).permissions).toEqual([
    { id: "per_1", action: "shell", resources: ["echo harness-tool-ok"] },
    { id: "per_2", action: "edit", resources: ["src/a.ts"] },
  ]);
});
