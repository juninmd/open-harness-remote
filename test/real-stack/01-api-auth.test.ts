import { describe, expect, test } from "bun:test";
import { api, callbackTokenFor, state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;

describeReal("real-stack API: auth, sessions, conversation and auto mode", () => {
  test("auth: /api/sessions rejects anonymous requests", async () => {
    const response = await api("/api/sessions");
    expect(response.status).toBe(401);
  });

  test("auth: token login rejects a wrong token", async () => {
    const base = state().baseUrl;
    const response = await fetch(`${base}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ token: "errado" }),
    });
    expect(response.status).toBe(401);
  });

  test("auth: mutating requests with a foreign Origin are refused", async () => {
    const response = await api("/api/memories", {
      method: "POST",
      owner: "alice",
      origin: "https://evil.example",
      body: { scope: "global", title: "x", content: "y" },
    });
    expect(response.status).toBe(403);
  });

  test("auth: token login sets an HttpOnly session cookie and reports the api-token admin", async () => {
    const base = state().baseUrl;
    const login = await fetch(`${base}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ token: state().tokens.apiToken }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("harness_session=");
    expect(setCookie).toContain("HttpOnly");
    const cookie = /harness_session=([^;]+)/.exec(setCookie)?.[1];
    expect(cookie).toBeTruthy();
    const me = await fetch(`${base}/api/auth`, { headers: { Cookie: `harness_session=${cookie}` } }).then(response => response.json()) as {
      signedIn: boolean; account: string; admin: boolean;
    };
    expect(me).toMatchObject({ signedIn: true, account: "api-token", admin: true });
  });

  test("sessions: alice sees exactly her 3 seeded sessions and the running pod is reconciled", async () => {
    const { ids } = state();
    const response = await api("/api/sessions", { owner: "alice" });
    expect(response.status).toBe(200);
    const sessions = response.json.sessions as Array<{ id: string; state: string; pod_uid: string | null }>;
    expect(sessions).toHaveLength(3);
    expect(sessions.map(session => session.id).sort()).toEqual([ids.aliceRunning, ids.aliceStopped, ids.aliceArchived].sort());
    const running = sessions.find(session => session.id === ids.aliceRunning);
    expect(running).toMatchObject({ state: "running", pod_uid: `uid-session-${ids.aliceRunning}` });
  });

  test("sessions: bob sees only his own session", async () => {
    const response = await api("/api/sessions", { owner: "bob" });
    expect(response.status).toBe(200);
    expect(response.json.sessions).toHaveLength(1);
    expect(response.json.sessions[0].id).toBe(state().ids.bobRunning);
  });

  test("conversation: history returns seeded messages and the publish_artifact tool", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/history`, { owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.text).toContain("Qual é o erro?");
    expect(response.text).toContain("publish_artifact");
  });

  test("conversation: context returns usage, window, model and token breakdown", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/context`, { owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.json.data).toMatchObject({
      used: 16900,
      limit: 128000,
      model: "mock/mock-echo",
      breakdown: { input: 12000, output: 900, cacheRead: 4000, cacheWrite: 0, total: 16900, turns: 1 },
    });
  });

  test("conversation: suggestions returns commands, agents and skills from the mock OpenCode", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/suggestions`, { owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.json.commands?.[0]?.name).toBe("init");
    expect(response.json.skills?.[0]?.name).toBe("frontend-design");
    expect(response.json.agents?.length).toBeGreaterThan(0);
  });

  test("auto-mode: opt-in permissionMode=auto is persisted through the settings API", async () => {
    const response = await api("/api/settings/providers", { method: "POST", owner: "alice", body: { permissionMode: "auto" } });
    expect(response.status).toBe(200);
    expect(response.json.permissionMode).toBe("auto");
  });

  test("auto-mode: safe command is auto-allowed, destructive denied and uncertain kept as ask", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/permissions`, { owner: "alice" });
    expect(response.status).toBe(200);
    const remaining = response.json.data as Array<{ id: string; action: string; resources: string[] }>;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ id: "perm-ask", action: "shell" });
    expect(remaining[0]!.resources[0]).toContain("git push");
  });

  test("questions: pending form is parsed into the card shape", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/questions`, { owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.json.data?.[0]?.id).toBe("form-db");
    expect(response.json.data[0].questions[0].question).toContain("Qual banco");
  });

  test("inbox: pending question and secret request surface to the owner without exposing secret values", async () => {
    const { ids, baseUrl } = state();
    const ask = await fetch(`${baseUrl}/internal/sessions/${ids.aliceRunning}/secret-request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${callbackTokenFor(ids.aliceRunning)}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "STRIPE_TEST_KEY", reason: "Consultar cobranças de teste" }),
    });
    expect(ask.status).toBe(202);
    const response = await api("/api/inbox", { owner: "alice" });
    expect(response.status).toBe(200);
    const items = response.json as Array<{
      type: string; severity: string; title: string; description: string; sessionId: string; actionLabel: string;
      question?: { id: string; text: string };
      secretRequest?: { id: string; name: string; reason: string };
    }>;
    const question = items.find(item => item.type === "question");
    expect(question).toMatchObject({
      severity: "critical",
      title: "O agente tem uma pergunta",
      sessionId: ids.aliceRunning,
      actionLabel: "Responder",
      question: { id: "form-db" },
    });
    expect(question?.description).toContain("Qual banco devo usar no teste?");
    const secret = items.find(item => item.type === "secret_request");
    expect(secret).toMatchObject({
      severity: "critical",
      title: "Segredo solicitado · STRIPE_TEST_KEY",
      sessionId: ids.aliceRunning,
      actionLabel: "Responder segredo",
      secretRequest: { name: "STRIPE_TEST_KEY", reason: "Consultar cobranças de teste" },
    });
    const bob = await api("/api/inbox", { owner: "bob" });
    expect((bob.json as Array<{ type: string }>).some(item => item.type === "question" || item.type === "secret_request")).toBe(false);
    const dismissed = await api(`/api/sessions/${ids.aliceRunning}/secret-requests/${secret!.secretRequest!.id}`, {
      method: "POST",
      owner: "alice",
      body: { dismiss: true },
    });
    expect(dismissed.status).toBe(200);
  });

  test("questions: foreign option is rejected and an offered option answers the form", async () => {
    const invalid = await api(`/api/sessions/${state().ids.aliceRunning}/questions/form-db/reply`, {
      method: "POST",
      owner: "alice",
      body: { answers: [["Oracle"]] },
    });
    expect([400, 404]).toContain(invalid.status);
    const valid = await api(`/api/sessions/${state().ids.aliceRunning}/questions/form-db/reply`, {
      method: "POST",
      owner: "alice",
      body: { answers: [["Postgres"]] },
    });
    expect(valid.status).toBe(200);
  });

  test("permissions: reject reply succeeds, invalid replies are refused and the inbox lists then drops it", async () => {
    const before = await api("/api/inbox", { owner: "alice" });
    expect(before.status).toBe(200);
    const inboxBefore = before.json as Array<{ type: string; severity: string; sessionId: string; permission?: { id: string; action: string; resources: string[] } }>;
    expect(inboxBefore[0]).toMatchObject({
      type: "permission",
      severity: "critical",
      sessionId: state().ids.aliceRunning,
      permission: { id: "perm-ask", action: "shell" },
    });
    expect(inboxBefore[0]!.permission!.resources[0]).toContain("git push");
    const bob = await api("/api/inbox", { owner: "bob" });
    expect((bob.json as Array<{ type: string }>).some(item => item.type === "permission")).toBe(false);
    const invalid = await api(`/api/sessions/${state().ids.aliceRunning}/permissions/perm-ask`, {
      method: "POST",
      owner: "alice",
      body: { reply: "maybe" },
    });
    expect([400, 404]).toContain(invalid.status);
    const reply = await api(`/api/sessions/${state().ids.aliceRunning}/permissions/perm-ask`, {
      method: "POST",
      owner: "alice",
      body: { reply: "reject" },
    });
    expect(reply.status).toBe(200);
    const after = await api("/api/inbox", { owner: "alice" });
    expect((after.json as Array<{ type: string }>).some(item => item.type === "permission")).toBe(false);
  });

  test("conversation: prompt reaches mock OpenCode and persists the new turn in history", async () => {
    const sessionId = state().ids.aliceRunning;
    const prompt = await api(`/api/sessions/${sessionId}/prompt`, {
      method: "POST",
      owner: "alice",
      body: { text: "Teste de prompt real" },
    });
    expect([200, 201]).toContain(prompt.status);
    let history = "";
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      history = (await api(`/api/sessions/${sessionId}/history`, { owner: "alice" })).text;
      if (history.includes("Teste de prompt real") && history.includes("Recebi seu pedido")) break;
      await Bun.sleep(100);
    }
    expect(history).toContain("Teste de prompt real");
    expect(history).toContain("Recebi seu pedido");
  });

  test("conversation: SSE events endpoint answers with text/event-stream", async () => {
    const events = await fetch(`${state().baseUrl}/api/sessions/${state().ids.aliceRunning}/events`, {
      headers: { Cookie: `harness_session=${state().tokens.alice}` },
    });
    expect(events.status).toBe(200);
    expect(events.headers.get("content-type") ?? "").toContain("text/event-stream");
    await events.body?.cancel().catch(() => undefined);
  });

  test("tenant isolation: bob cannot read or mutate alice's session resources", async () => {
    const { aliceRunning, aliceStopped } = state().ids;
    const cases: Array<[string, string, unknown?]> = [
      ["GET", `/api/sessions/${aliceRunning}/history`],
      ["GET", `/api/sessions/${aliceRunning}/permissions`],
      ["GET", `/api/sessions/${aliceRunning}/questions`],
      ["GET", `/api/sessions/${aliceRunning}/context`],
      ["GET", `/api/sessions/${aliceRunning}/artifacts`],
      ["GET", `/api/sessions/${aliceRunning}/artifacts/dashboard-login`],
      ["GET", `/api/sessions/${aliceRunning}/validation`],
      ["GET", `/api/sessions/${aliceRunning}/turns`],
      ["POST", `/api/sessions/${aliceRunning}/stop`, {}],
      ["PATCH", `/api/sessions/${aliceRunning}`, { title: "Invadida" }],
      ["POST", `/api/sessions/${aliceStopped}/archive`, {}],
    ];
    for (const [method, path, body] of cases) {
      const response = await api(path, { method, owner: "bob", body });
      expect([403, 404], `${method} ${path}`).toContain(response.status);
    }
  });

  test("tenant isolation: alice cannot read or prompt bob's session", async () => {
    const { bobRunning } = state().ids;
    for (const [method, path, body] of [
      ["GET", `/api/sessions/${bobRunning}/history`],
      ["POST", `/api/sessions/${bobRunning}/prompt`, { text: "x" }],
    ] as Array<[string, string, unknown?]>) {
      const response = await api(path, { method, owner: "alice", body });
      expect([403, 404], `${method} ${path}`).toContain(response.status);
    }
  });

  test("artifact HMAC token is bound to the session id", async () => {
    const { aliceRunning, bobRunning } = state().ids;
    const response = await fetch(`${state().baseUrl}/internal/sessions/${bobRunning}/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${callbackTokenFor(aliceRunning)}` },
      body: JSON.stringify({ slug: "x", kind: "html", content: "<p>x</p>" }),
    });
    expect(response.status).toBe(401);
  });
});
