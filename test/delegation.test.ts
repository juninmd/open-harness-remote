import { describe, expect, test } from "bun:test";
import { DelegationProcessor } from "../src/server/delegation-processor";
import {
  delegationMessage,
  handleInternalDelegation,
  handleInternalDelegationResult,
  lastAssistantSummary,
  parseDelegationInput,
  parseDelegationMaxDepth,
  parseDelegationResultInput,
} from "../src/server/delegations";
import { callbackToken } from "../src/server/internal-callback";
import { buildInbox } from "../src/server/inbox";
import { SessionError, resolveDelegationDepth, type Session } from "../src/server/sessions";
import { boardCard, type BoardSession } from "../src/shared/board";
import { delegationConcurrencyLimit, delegationStatusLabel, isActiveDelegation } from "../src/shared/delegation";
import { delegateTask, handle } from "../deploy/harness-mcp";

const SECRET = "s".repeat(40);
const PARENT_ID = "11111111-2222-4333-8444-555555555555";
const CHILD_ID = "22222222-2222-4333-8444-555555555555";

const child = (over: Partial<Session> = {}): Session => ({
  id: CHILD_ID,
  title: "Revisar login",
  state: "running",
  pod_uid: "pod-child",
  last_error: null,
  owner_id: "github:1",
  parent_session_id: PARENT_ID,
  delegation_depth: 1,
  delegation_status: "running",
  delegation_task: "Revise o login",
  delegation_result: null,
  delegation_error: null,
  ...over,
});

const parent = (over: Partial<Session> = {}): Session => ({
  id: PARENT_ID,
  title: "Sessão pai",
  state: "running",
  pod_uid: "pod-parent",
  last_error: null,
  owner_id: "github:1",
  delegation_depth: 0,
  delegation_status: null,
  ...over,
});

describe("delegation input and limits", () => {
  test("trims and bounds the task, defaulting the title from the task preview", () => {
    expect(parseDelegationInput({ task: "  Revise o login  " })).toEqual({ task: "Revise o login", title: "Delegado: Revise o login", inheritRepository: true });
    expect(parseDelegationInput({ task: "x".repeat(500), title: "  Filha  ", inheritRepository: false })).toEqual({
      task: "x".repeat(500), title: "Filha", inheritRepository: false,
    });
    for (const bad of [null, {}, { task: "   " }, { task: "x".repeat(3001) }, { task: "ok", title: "t".repeat(101) }, { task: "ok", inheritRepository: "yes" }]) {
      expect(() => parseDelegationInput(bad)).toThrow(SessionError);
    }
  });

  test("reads a configurable depth limit with default 2", () => {
    expect(parseDelegationMaxDepth(undefined)).toBe(2);
    expect(parseDelegationMaxDepth("0")).toBe(0);
    expect(parseDelegationMaxDepth("4")).toBe(4);
    for (const bad of ["-1", "11", "abc", "1.5"]) expect(() => parseDelegationMaxDepth(bad)).toThrow();
  });

  test("derives the concurrent child limit from capacity so the parent slot stays protected", () => {
    expect(delegationConcurrencyLimit(1)).toBe(1);
    expect(delegationConcurrencyLimit(2)).toBe(1);
    expect(delegationConcurrencyLimit(3)).toBe(2);
    expect(delegationConcurrencyLimit(6)).toBe(5);
  });

  test("validates the explicit child result payload", () => {
    expect(parseDelegationResultInput({ summary: "  Pronto  " })).toEqual({ summary: "Pronto" });
    for (const bad of [null, {}, { summary: "  " }, { summary: "x".repeat(3001) }]) {
      expect(() => parseDelegationResultInput(bad)).toThrow(SessionError);
    }
  });
});

describe("depth and cycle prevention", () => {
  const node = (id: string, parentId: string | null, depth: number) => ({ id, parent_session_id: parentId, delegation_depth: depth });

  test("increments depth up to the configured maximum", () => {
    expect(resolveDelegationDepth([node("p", null, 0)], "p", 2)).toBe(1);
    expect(resolveDelegationDepth([node("c", "p", 1), node("p", null, 0)], "c", 2)).toBe(2);
    expect(() => resolveDelegationDepth([node("g", "c", 2), node("c", "p", 1), node("p", null, 0)], "g", 2))
      .toThrow("Profundidade máxima de delegação atingida.");
    expect(() => resolveDelegationDepth([node("p", null, 0)], "p", 0)).toThrow("Profundidade máxima de delegação atingida.");
  });

  test("rejects self-delegation and cycles in the parent chain", () => {
    expect(() => resolveDelegationDepth([node("p", "p", 0)], "p", 2)).toThrow("Ciclo de delegação detectado.");
    expect(() => resolveDelegationDepth([node("p", "c", 0), node("c", "p", 1)], "p", 2)).toThrow("Ciclo de delegação detectado.");
    expect(() => resolveDelegationDepth([], "p", 2)).toThrow(SessionError);
  });
});

describe("result summary and message", () => {
  test("reads the last assistant text from history and falls back when absent", () => {
    const history = { data: [
      { info: { role: "user" }, parts: [{ type: "text", text: "faça" }] },
      { info: { role: "assistant" }, parts: [{ type: "text", text: "primeira" }] },
      { info: { role: "assistant" }, parts: [{ type: "text", text: "  resultado final  " }, { type: "tool", name: "bash" }] },
    ] };
    expect(lastAssistantSummary(history)).toBe("resultado final");
    expect(lastAssistantSummary([])).toBe("Subtarefa concluída.");
    expect(lastAssistantSummary(undefined)).toBe("Subtarefa concluída.");
  });

  test("builds a bounded prompt with the child link and keeps failure details", () => {
    const completed = delegationMessage(child({ delegation_status: "completed", delegation_result: "Tudo certo." }));
    expect(completed).toContain('Resultado da sessão delegada "Revisar login"');
    expect(completed).toContain("Tudo certo.");
    expect(completed).toContain(`/session?id=${CHILD_ID}`);
    expect(delegationMessage(child({ delegation_status: "failed", delegation_error: "Pod caiu." }))).toContain("falhou: Pod caiu.");
    const huge = delegationMessage(child({ delegation_status: "completed", delegation_result: "x".repeat(5000) }));
    expect(huge.length).toBeLessThanOrEqual(3000);
    expect(huge.endsWith(`/session?id=${CHILD_ID}`)).toBe(true);
  });
});

function processorHarness(initial: Session) {
  const log: string[] = [];
  const current = [initial];
  const pendingDeliveries = () => current.filter(item => (item.delegation_status === "completed" || item.delegation_status === "failed") && !item.delegation_result_delivered_at);
  const store = {
    async pendingChildren() { return current.filter(item => item.delegation_status === "pending" || item.delegation_status === "running"); },
    async pendingDeliveries() { return pendingDeliveries(); },
    async markChildRunning(id: string) { const item = current.find(childItem => childItem.id === id); if (item?.delegation_status === "pending") item.delegation_status = "running"; log.push("running"); },
    async completeChild(id: string, result: string) { const item = current.find(childItem => childItem.id === id); if (item) { item.delegation_status = "completed"; item.delegation_result = result; } log.push(`complete:${result}`); },
    async failChild(id: string, error: string) { const item = current.find(childItem => childItem.id === id); if (item) { item.delegation_status = "failed"; item.delegation_error = error; } log.push(`fail:${error}`); },
    async deliverResult(id: string, send: (parentSession: Session, text: string) => Promise<unknown>) {
      const item = current.find(childItem => childItem.id === id);
      if (!item || item.delegation_result_delivered_at) return "already" as const;
      await send(parent(), delegationMessage(item));
      item.delegation_result_delivered_at = new Date().toISOString();
      return "delivered" as const;
    },
  };
  return { log, current, store };
}

describe("DelegationProcessor", () => {
  test("starts a pending child once with the task prompt", async () => {
    const h = processorHarness(child({ delegation_status: "pending", delegation_task: "Revise o login" }));
    const processor = new DelegationProcessor({
      delegations: h.store,
      prompt: async (_child, text) => { h.log.push(`prompt:${text}`); },
      peek: async () => ({ working: true, permissionIds: [] }),
      history: async () => [],
      deliverPrompt: async () => {},
    });
    await processor.tick();
    await processor.tick();
    expect(h.log).toEqual(["prompt:Revise o login", "running"]);
  });

  test("waits for two quiet observations, completes, stops the child and delivers once", async () => {
    const h = processorHarness(child());
    const snapshots = [
      { working: true, permissionIds: [] as string[] },
      { working: false, permissionIds: [] },
      { working: false, permissionIds: [] },
    ];
    const processor = new DelegationProcessor({
      delegations: h.store,
      prompt: async () => {},
      peek: async () => snapshots.shift() ?? { working: false, permissionIds: [] },
      history: async () => ({ data: [{ info: { role: "assistant" }, parts: [{ type: "text", text: "Correção aplicada." }] }] }),
      deliverPrompt: async (_parent, text) => { h.log.push(`deliver:${text.split("\n")[0]}`); },
      stop: async () => { h.log.push("stop"); },
    });
    await processor.tick();
    await processor.tick();
    expect(h.log).toEqual([]);
    await processor.tick();
    expect(h.log).toContain("complete:Correção aplicada.");
    expect(h.log).toContain("stop");
    expect(h.log.filter(entry => entry.startsWith("deliver:"))).toHaveLength(1);
    expect(h.log.find(entry => entry.startsWith("deliver:"))).toContain("Resultado da sessão delegada");
    await processor.tick();
    expect(h.log.filter(entry => entry.startsWith("deliver:"))).toHaveLength(1);
    expect(await h.store.deliverResult(CHILD_ID, async () => { throw new Error("must not resend"); })).toBe("already");
  });

  test("a pending approval resets the quiet counter and a stopped child fails with its error", async () => {
    const h = processorHarness(child());
    const snapshots = [
      { working: false, permissionIds: [] },
      { working: false, permissionIds: ["perm-1"] },
      { working: false, permissionIds: [] },
    ];
    const processor = new DelegationProcessor({
      delegations: h.store,
      prompt: async () => {},
      peek: async () => snapshots.shift() ?? { working: true, permissionIds: [] },
      history: async () => [],
      deliverPrompt: async () => {},
    });
    await processor.tick();
    await processor.tick();
    await processor.tick();
    expect(h.log).not.toContain("stop");
    const stopped = processorHarness(child({ delegation_status: "pending", state: "stopped", pod_uid: null, last_error: "Pod falhou" }));
    const failing = new DelegationProcessor({
      delegations: stopped.store,
      prompt: async () => {},
      peek: async () => ({ working: false, permissionIds: [] }),
      history: async () => [],
      deliverPrompt: async () => {},
    });
    await failing.tick();
    expect(stopped.log).toContain("fail:Pod falhou");
  });
});

describe("internal delegation endpoints", () => {
  const post = (path: string, token: string | undefined, body: unknown = { task: "Tarefa" }, method = "POST") =>
    new Request(`http://manager.internal${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });

  test("requires a valid HMAC token bound to the parent session", async () => {
    const calls: unknown[] = [];
    const delegations = {
      async ownerOf() { return "github:1"; },
      async delegate(parentId: string, owner: string, input: unknown, requestId: string) {
        calls.push({ parentId, owner, input, requestId });
        return child({ delegation_status: "pending", title: "Filha" });
      },
    };
    expect((await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, callbackToken("short", PARENT_ID)), "short", delegations)).status).toBe(404);
    expect((await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, undefined), SECRET, delegations)).status).toBe(401);
    expect((await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, callbackToken(SECRET, CHILD_ID)), SECRET, delegations)).status).toBe(401);
    expect((await handleInternalDelegation(post("/internal/sessions/not-a-uuid/delegate", "x"), SECRET, delegations)).status).toBe(401);
    expect((await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, callbackToken(SECRET, PARENT_ID), {}, "GET"), SECRET, delegations)).status).toBe(405);
    expect(calls).toEqual([]);
    const ok = await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, callbackToken(SECRET, PARENT_ID), { task: "Tarefa" }), SECRET, delegations);
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ id: CHILD_ID, title: "Filha", status: "pending" });
    expect(calls[0]).toMatchObject({ parentId: PARENT_ID, owner: "github:1" });
  });

  test("maps validation errors and accepts an explicit delegation result", async () => {
    const failing = {
      async ownerOf() { return "github:1"; },
      async delegate() { throw new SessionError(409, "Profundidade máxima de delegação atingida."); },
    };
    const rejected = await handleInternalDelegation(post(`/internal/sessions/${PARENT_ID}/delegate`, callbackToken(SECRET, PARENT_ID)), SECRET, failing);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "Profundidade máxima de delegação atingida." });
    const reported: unknown[] = [];
    const resultStore = {
      async ownerOf() { return "github:1"; },
      async reportResult(id: string, owner: string, input: unknown) { reported.push([id, owner, input]); return child({ delegation_status: "completed" }); },
    };
    const ok = await handleInternalDelegationResult(post(`/internal/sessions/${CHILD_ID}/delegation-result`, callbackToken(SECRET, CHILD_ID), { summary: "Feito" }), SECRET, resultStore);
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ status: "completed" });
    expect(reported).toEqual([[CHILD_ID, "github:1", { summary: "Feito" }]]);
  });
});

describe("board and inbox surfacing", () => {
  const base = child({ last_activity_at: "2026-12-17T12:00:00Z" });
  const boardChild = (over: Partial<BoardSession> = {}): BoardSession => ({
    id: CHILD_ID,
    title: "Revisar login",
    state: "running",
    last_activity_at: "2026-12-17T12:00:00Z",
    parent_session_id: PARENT_ID,
    delegation_depth: 1,
    ...over,
  });

  test("maps delegated child states to board cards and labels", () => {
    expect(boardCard(boardChild({ state: "running", delegation_status: "running" }))).toMatchObject({ column: "in_progress", activity: { text: "Subtarefa em execução", tone: "live" } });
    expect(boardCard(boardChild({ state: "starting", delegation_status: "pending" }))).toMatchObject({ column: "in_progress", activity: { text: "Aguardando vaga", tone: "pending" } });
    expect(boardCard(boardChild({ state: "stopped", delegation_status: "completed", delegation_result: "ok" }))).toMatchObject({ column: "done", activity: { text: "Resultado pronto", tone: "ok" } });
    expect(boardCard(boardChild({ state: "stopped", delegation_status: "failed", delegation_error: "erro" }))).toMatchObject({ column: "blocked", activity: { text: "Subtarefa falhou", tone: "alert" } });
    expect(boardCard(boardChild({ state: "stopped", delegation_status: "cancelled" }))).toMatchObject({ column: "backlog", activity: { text: "Subtarefa cancelada", tone: "muted" } });
    expect(delegationStatusLabel("completed")).toBe("Concluída");
    expect(delegationStatusLabel("failed")).toBe("Falhou");
    expect(isActiveDelegation("running")).toBe(true);
    expect(isActiveDelegation("completed")).toBe(false);
  });

  test("surfaces delegated results and failures in the inbox with the parent title", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const items = buildInbox([
      { id: PARENT_ID, title: "Sessão pai", state: "running", repository_url: "https://github.com/acme/site.git", last_activity_at: "2026-12-17T11:00:00Z" },
      { ...base, id: CHILD_ID, title: "Filha concluída", state: "stopped", delegation_status: "completed", delegation_result: "Cookie corrigido.", parent_session_id: PARENT_ID },
      { ...base, id: "33333333-2222-4333-8444-555555555555", title: "Filha falhou", state: "stopped", delegation_status: "failed", delegation_error: "Teste quebrou.", parent_session_id: PARENT_ID },
      { ...base, id: "44444444-2222-4333-8444-555555555555", title: "Filha cancelada", state: "stopped", delegation_status: "cancelled", parent_session_id: PARENT_ID },
    ], { now });
    const result = items.find(item => item.type === "delegation_result");
    expect(result).toMatchObject({ id: `delegation_result:${CHILD_ID}`, severity: "success", sessionId: CHILD_ID, actionLabel: "Ver resultado" });
    expect(result?.description).toContain('Subtarefa de "Sessão pai" concluída');
    expect(result?.description).toContain("Cookie corrigido.");
    const failed = items.find(item => item.type === "delegation_failed");
    expect(failed).toMatchObject({ severity: "warning", actionLabel: "Abrir subtarefa" });
    expect(failed?.description).toContain('Subtarefa de "Sessão pai" falhou');
    expect(items.some(item => item.sessionId === "44444444-2222-4333-8444-555555555555")).toBe(false);
  });
});

describe("delegate_task MCP tool", () => {
  const env = { HARNESS_SESSION_ID: PARENT_ID, HARNESS_CALLBACK_URL: "http://manager.test/", HARNESS_CALLBACK_TOKEN: "tok" };
  const manager = (status: number, payload: unknown = {}, seen: { request?: Request } = {}) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => { seen.request = new Request(input, init); return Response.json(payload, { status }); }) as typeof fetch;

  test("posts the task to the internal endpoint with the per-session bearer token", async () => {
    const seen: { request?: Request } = {};
    const result = await delegateTask({ title: " Filha ", task: " Revise o login ", inheritRepository: false }, env, manager(202, { id: CHILD_ID, title: "Filha", status: "pending" }, seen));
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("Delegated");
    expect(result.content[0]!.text).toContain(CHILD_ID);
    expect(seen.request!.url).toBe(`http://manager.test/internal/sessions/${PARENT_ID}/delegate`);
    expect(seen.request!.headers.get("authorization")).toBe("Bearer tok");
    expect(await seen.request!.json()).toEqual({ task: "Revise o login", title: "Filha", inheritRepository: false });
  });

  test("validates input, reports unavailable environments and surfaces manager errors", async () => {
    let calls = 0;
    const counting = (async () => { calls += 1; return Response.json({}, { status: 202 }); }) as unknown as typeof fetch;
    expect((await delegateTask({ task: " " }, env, counting)).isError).toBe(true);
    expect((await delegateTask({ task: "x".repeat(3001) }, env, counting)).isError).toBe(true);
    expect((await delegateTask({ task: "ok", title: "x".repeat(101) }, env, counting)).isError).toBe(true);
    expect((await delegateTask({ task: "ok", inheritRepository: "no" }, env, counting)).isError).toBe(true);
    expect(calls).toBe(0);
    expect((await delegateTask({ task: "ok" }, { ...env, HARNESS_CALLBACK_TOKEN: undefined }, counting)).content[0]!.text).toContain("not available");
    const rejected = await delegateTask({ task: "ok" }, env, manager(409, { error: "Profundidade máxima de delegação atingida." }));
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]!.text).toContain("Profundidade máxima");
  });

  test("routes tools/call for delegate_task through the MCP handler", async () => {
    const reply = await handle(
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "delegate_task", arguments: { task: "Revise" } } },
      env,
      async () => ({ code: 0, out: "" }),
      manager(202, { id: CHILD_ID, title: "Delegado: Revise" }),
    ) as { result: { content: { text: string }[] } };
    expect(reply.result.content[0]!.text).toContain("Delegated");
  });
});
