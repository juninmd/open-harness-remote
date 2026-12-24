import { SQL } from "bun";
import { describe, expect, test } from "bun:test";
import { api, detailOf, state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;

async function apiTokenCookie(): Promise<string> {
  const base = state().baseUrl;
  const login = await fetch(`${base}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ token: state().tokens.apiToken }),
  });
  expect(login.status).toBe(200);
  const cookie = /harness_session=([^;]+)/.exec(login.headers.get("set-cookie") ?? "")?.[1];
  expect(cookie).toBeTruthy();
  return `harness_session=${cookie}`;
}

describeReal("real-stack API: validation, routines, metrics, memories, repos, audit and assets", () => {
  test("validation gate: POST runs the sanitized verify.md pod and stores approved baseline + validation", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/validation`, { method: "POST", owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.json.validation).toMatchObject({ passed: true });
    expect(String(response.json.validation.source)).toContain("verify.md");
    expect(String(response.json.validation.summary)).toContain("verify.md");
    expect(response.json.baseline).toMatchObject({ passed: true });
  });

  test("validation gate: GET returns the latest result and bob gets 404", async () => {
    const latest = await api(`/api/sessions/${state().ids.aliceRunning}/validation`, { owner: "alice" });
    expect(latest.status).toBe(200);
    expect(latest.json.validation?.passed).toBe(true);
    expect(latest.json.baseline?.passed).toBe(true);
    const bob = await api(`/api/sessions/${state().ids.aliceRunning}/validation`, { owner: "bob" });
    expect(bob.status).toBe(404);
  });

  test("routines: exposes 5 built-in maintenance recipes", async () => {
    const response = await api("/api/routines/templates", { owner: "alice" });
    expect(response.status).toBe(200);
    const templates = response.json.templates as Array<{ slug: string }>;
    expect(templates).toHaveLength(5);
    expect(templates.some(template => template.slug === "dead-code-cleanup")).toBe(true);
    expect(templates.some(template => template.slug === "flaky-test-triage")).toBe(true);
  });

  test("routines: lists are owner-scoped", async () => {
    const alice = await api("/api/routines", { owner: "alice" });
    expect(alice.status).toBe(200);
    expect(Array.isArray(alice.json)).toBe(true);
    expect(alice.json).toHaveLength(2);
    const bob = await api("/api/routines", { owner: "bob" });
    expect(bob.status).toBe(200);
    expect(bob.json).toHaveLength(1);
    expect(bob.json[0].ownerId).toBe("bob");
  });

  test("routines: owner toggles, bob cannot update or delete, run-now returns 202, invalid cron is 400", async () => {
    const routineId = state().ids.aliceRoutineEnabled;
    const toggle = await api(`/api/routines/${routineId}`, { method: "PUT", owner: "alice", body: { enabled: false } });
    expect(toggle.status).toBe(200);
    expect(toggle.json.enabled).toBe(false);
    const bobToggle = await api(`/api/routines/${routineId}`, { method: "PUT", owner: "bob", body: { enabled: true } });
    expect([403, 404]).toContain(bobToggle.status);
    const bobDelete = await api(`/api/routines/${routineId}`, { method: "DELETE", owner: "bob" });
    expect([403, 404]).toContain(bobDelete.status);
    const runNow = await api(`/api/routines/${routineId}/run-now`, { method: "POST", owner: "alice" });
    expect(runNow.status).toBe(202);
    // run-now creates a session; remove it so the seeded session-count assertion stays order-independent across test files.
    const db = new SQL(state().dbUrl);
    try {
      await db`DELETE FROM harness_sessions WHERE owner_id = 'alice' AND title = 'Higiene de dependências e segurança'`;
    } finally {
      await db.close();
    }
    const restore = await api(`/api/routines/${routineId}`, { method: "PUT", owner: "alice", body: { enabled: true } });
    expect(restore.status).toBe(200);
    const invalidCron = await api("/api/routines", {
      method: "POST",
      owner: "alice",
      body: { repository: "acme/site", title: "x", prompt: "y", cronExpression: "bad" },
    });
    expect([400, 503]).toContain(invalidCron.status);
  });

  test("ci-metrics: 7-day summary for acme/site has count, p50, p90 and slowest workflows", async () => {
    const response = await api("/api/metrics/ci?windowDays=7&repository=acme/site", { owner: "alice" });
    expect(response.status).toBe(200);
    expect(response.json.count).toBe(20);
    expect(response.json.p50Ms).toBeGreaterThan(0);
    expect(response.json.p90Ms).toBeGreaterThanOrEqual(response.json.p50Ms);
    expect(response.json.slowestWorkflows?.length).toBeGreaterThan(0);
  });

  test("ci-metrics: 30-day window aggregates repositories and invalid window is rejected", async () => {
    const month = await api("/api/metrics/ci?windowDays=30", { owner: "alice" });
    expect(month.status).toBe(200);
    expect(month.json.windowDays).toBe(30);
    expect(month.json.count).toBeGreaterThanOrEqual(28);
    const invalid = await api("/api/metrics/ci?windowDays=0", { owner: "alice" });
    expect(invalid.status).toBe(400);
  });

  test("goals: lists are owner-scoped (alice 2, bob 1)", async () => {
    const alice = await api("/api/goals", { owner: "alice" });
    expect(alice.status).toBe(200);
    expect(alice.json).toHaveLength(2);
    const bob = await api("/api/goals", { owner: "bob" });
    expect(bob.status).toBe(200);
    expect(bob.json).toHaveLength(1);
  });

  test("goals: create, patch, owner isolation, delete and invalid input", async () => {
    const created = await api("/api/goals", {
      method: "POST",
      owner: "alice",
      body: { repository: "acme/web", metric: "ci_p90_ms", targetMs: 300000, windowDays: 7 },
    });
    expect(created.status).toBe(201);
    expect(created.json.repository).toBe("acme/web");
    const goalId = created.json.id as string;
    const bobPatch = await api(`/api/goals/${goalId}`, { method: "PATCH", owner: "bob", body: { enabled: false } });
    expect([403, 404]).toContain(bobPatch.status);
    const patch = await api(`/api/goals/${goalId}`, { method: "PATCH", owner: "alice", body: { enabled: false } });
    expect(patch.status).toBe(200);
    expect(patch.json.enabled).toBe(false);
    const removed = await api(`/api/goals/${goalId}`, { method: "DELETE", owner: "alice" });
    expect(removed.status).toBe(200);
    const invalid = await api("/api/goals", { method: "POST", owner: "alice", body: { repository: "acme/x", targetMs: -1 } });
    expect(invalid.status).toBe(400);
  });

  test("memories: lists alice's 4 memories and search finds the repository memory", async () => {
    const list = await api("/api/memories", { owner: "alice" });
    expect(list.status).toBe(200);
    expect(list.json.memories).toHaveLength(4);
    const search = await api("/api/memories?q=bun", { owner: "alice" });
    expect(search.status).toBe(200);
    expect(search.json.memories.some((memory: { title: string }) => memory.title.includes("Bun"))).toBe(true);
  });

  test("memories: owner CRUD, bob isolation and repository scope validation", async () => {
    const created = await api("/api/memories", {
      method: "POST",
      owner: "alice",
      body: { scope: "global", title: "QA memória", content: "Conteúdo de QA" },
    });
    expect(created.status).toBe(201);
    expect(created.json.memory.title).toBe("QA memória");
    const memoryId = created.json.memory.id as string;
    const bobPatch = await api(`/api/memories/${memoryId}`, { method: "PATCH", owner: "bob", body: { title: "hack" } });
    expect([403, 404]).toContain(bobPatch.status);
    const bobDelete = await api(`/api/memories/${memoryId}`, { method: "DELETE", owner: "bob" });
    expect([403, 404]).toContain(bobDelete.status);
    const patch = await api(`/api/memories/${memoryId}`, { method: "PATCH", owner: "alice", body: { content: "Atualizado" } });
    expect(patch.status).toBe(200);
    expect(patch.json.memory.content).toBe("Atualizado");
    const removed = await api(`/api/memories/${memoryId}`, { method: "DELETE", owner: "alice" });
    expect(removed.status).toBe(200);
    const invalid = await api("/api/memories", {
      method: "POST",
      owner: "alice",
      body: { scope: "repository", title: "sem repo", content: "x" },
    });
    expect(invalid.status).toBe(400);
  });

  test("repositories: defaults read/save empty model and reject malformed repositories", async () => {
    const defaults = await api("/api/repository/defaults", { owner: "alice" });
    expect(defaults.status).toBe(200);
    expect(typeof defaults.json.defaults).toBe("object");
    const selected = await api("/api/repository/default?repository=https://github.com/acme/site.git", { owner: "alice" });
    expect(selected.status).toBe(200);
    expect(selected.json.repositoryUrl).toBe("https://github.com/acme/site.git");
    expect(selected.json.defaultModel).toBe("");
    const cleared = await api("/api/repository/default", {
      method: "PUT",
      owner: "alice",
      body: { repository: "https://github.com/acme/site.git", defaultModel: "" },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.defaultModel).toBe("");
    const invalid = await api("/api/repository/default", {
      method: "PUT",
      owner: "alice",
      body: { repository: "http://insecure.example/repo.git", defaultModel: "mock/mock-echo" },
    });
    expect(invalid.status).toBe(400);
    const branches = await api("/api/repository/branches?repository=https://github.com/acme/site.git", { owner: "alice" });
    expect([400, 503]).toContain(branches.status);
  });

  test("audit: non-admins get 403 on /api/admin/audit", async () => {
    expect((await api("/api/admin/audit", { owner: "bob" })).status).toBe(403);
    expect((await api("/api/admin/audit", { owner: "alice" })).status).toBe(403);
  });

  test("audit: admin sees permission.auto allow/deny/ask with fail-closed and pr rows", async () => {
    const cookie = await apiTokenCookie();
    const audit = await api("/api/admin/audit?limit=200", { rawCookie: cookie });
    expect(audit.status).toBe(200);
    const entries = audit.json.entries as Array<{ owner_id: string; action: string; detail?: unknown }>;
    const autoRows = entries
      .filter(entry => entry.action === "permission.auto" && entry.owner_id === "alice")
      .map(entry => ({ action: entry.action, detail: detailOf(entry.detail) }));
    const decisions = new Set(autoRows.map(row => row.detail?.decision));
    expect(decisions.has("allow")).toBe(true);
    expect(decisions.has("deny")).toBe(true);
    expect(decisions.has("ask")).toBe(true);
    expect(autoRows.some(row => row.detail?.decision === "ask" && row.detail?.source === "fail-closed")).toBe(true);
    expect(entries.some(entry => entry.action === "pr.review" && entry.owner_id === "alice")).toBe(true);
    expect(entries.some(entry => entry.action === "pr.approval" && entry.owner_id === "alice")).toBe(true);
  });

  test("security: index sends CSP default-src self and brand/PWA assets are served", async () => {
    const root = await api("/");
    expect(root.headers.get("content-security-policy") ?? "").toContain("default-src 'self'");
    for (const path of ["/icon.svg", "/favicon-32.png", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/apple-touch-icon.png"]) {
      expect((await api(path)).status, path).toBe(200);
    }
    const manifest = await api("/manifest.webmanifest");
    expect(manifest.text).toContain("icon-192.png");
    expect(manifest.text).toContain("icon-512.png");
  });

  test("typography: self-hosted fonts are served as woff2", async () => {
    const font = await api("/fonts/instrument-sans-latin-wght-normal.woff2");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type") ?? "").toContain("font/woff2");
  });
});
