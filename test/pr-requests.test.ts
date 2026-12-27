import { SQL } from "bun";
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { callbackToken, verifyCallbackToken } from "../src/server/internal-callback";
import { PullRequestProcessor, PullRequestRequests, type Pending, handleInternalPullRequest } from "../src/server/pr-requests";
import { parsePullRequestInput } from "../src/server/pull-request-flow";
import { Sessions, type Executor, type Session } from "../src/server/sessions";

const SECRET = "s".repeat(40);
const ID = "11111111-2222-4333-8444-555555555555";
const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

describe("callback token", () => {
  test("binds a token to its session and to the manager secret", () => {
    const token = callbackToken(SECRET, ID);
    expect(verifyCallbackToken(SECRET, ID, token)).toBe(true);
    expect(verifyCallbackToken(SECRET, "11111111-2222-4333-8444-555555555556", token)).toBe(false);
    expect(verifyCallbackToken("x".repeat(40), ID, token)).toBe(false);
    expect(verifyCallbackToken(SECRET, ID, undefined)).toBe(false);
    expect(verifyCallbackToken(SECRET, ID, `${token}x`)).toBe(false);
  });
});

describe("parsePullRequestInput", () => {
  test("trims the title, keeps the body and enforces the limits for the route and the tool alike", () => {
    expect(parsePullRequestInput({ title: "  Fix  ", body: "b" })).toEqual({ title: "Fix", body: "b" });
    expect(parsePullRequestInput({ title: "Fix" })).toEqual({ title: "Fix", body: "" });
    for (const bad of [null, {}, { title: "  " }, { title: "x".repeat(257) }, { title: "x", body: "y".repeat(8001) }]) {
      expect(() => parsePullRequestInput(bad)).toThrow();
    }
  });
});

describe("internal pull request endpoint", () => {
  const post = (path: string, token: string | undefined, body: unknown = { title: "T" }, method = "POST") =>
    new Request(`http://manager.internal${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined });

  test("is off without a 32-byte secret and rejects missing or foreign credentials", async () => {
    const queued: unknown[] = [];
    const store = { async request(id: string, input: unknown) { queued.push([id, input]); } };
    expect((await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, callbackToken("short", ID)), "short", store)).status).toBe(404);
    expect((await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, undefined), SECRET, store)).status).toBe(401);
    expect((await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, callbackToken(SECRET, "11111111-2222-4333-8444-555555555556")), SECRET, store)).status).toBe(401);
    expect((await handleInternalPullRequest(post("/internal/sessions/not-a-uuid/pull-request", "x"), SECRET, store)).status).toBe(401);
    expect((await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, callbackToken(SECRET, ID), {}, "GET"), SECRET, store)).status).toBe(405);
    expect(queued).toEqual([]);
  });

  test("queues a valid request and maps validation and session errors to their status", async () => {
    const queued: unknown[] = [];
    const token = callbackToken(SECRET, ID);
    const store = { async request(id: string, input: unknown) { queued.push([id, input]); } };
    const ok = await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, token, { title: "Add docs", body: "Why" }), SECRET, store);
    expect(ok.status).toBe(202);
    expect(queued).toEqual([[ID, { title: "Add docs", body: "Why" }]]);
    expect((await handleInternalPullRequest(post(`/internal/sessions/${ID}/pull-request`, token, { title: "" }), SECRET, store)).status).toBe(400);
  });
});

describe("PullRequestProcessor", () => {
  const item = (over: Partial<Pending> = {}): Pending => ({ session_id: ID, owner_id: "github:1", title: "Add docs", body: "b", session_state: "running", pod_uid: "pod", github_pr_url: null, ...over });
  function harness(initial: Pending, snapshots: { working: boolean; permissionIds: string[] }[]) {
    const log: string[] = [];
    let current = initial;
    const processor = new PullRequestProcessor({
      requests: { async pending() { return [current]; }, async fail(_id: string, error: string) { log.push(`fail:${error}`); }, async clear() { log.push("clear"); } },
      stop: async () => { log.push("stop"); },
      peek: async () => snapshots.shift() ?? { working: false, permissionIds: [] },
      open: async () => { log.push("open"); return { github_pr_url: "https://github.com/o/r/pull/7" } as Session; },
      notify: async (_owner, payload) => { log.push(`notify:${payload.title}`); },
    });
    return { log, processor, set: (next: Partial<Pending>) => { current = { ...current, ...next }; } };
  }

  test("waits for two quiet observations before stopping, and a busy turn resets the count", async () => {
    const { log, processor } = harness(item(), [{ working: false, permissionIds: [] }, { working: true, permissionIds: [] }, { working: false, permissionIds: [] }, { working: false, permissionIds: ["p1"] }, { working: false, permissionIds: [] }, { working: false, permissionIds: [] }]);
    for (let round = 0; round < 5; round += 1) await processor.tick();
    expect(log).toEqual([]);
    await processor.tick();
    expect(log).toEqual(["stop"]);
  });

  test("opens the PR only once the session is stopped without a pod, then notifies and clears", async () => {
    const { log, processor, set } = harness(item({ session_state: "stopping" }), []);
    await processor.tick();
    expect(log).toEqual([]);
    set({ session_state: "stopped", pod_uid: null });
    await processor.tick();
    expect(log).toEqual(["open", "clear", "notify:Pull request aberto"]);
  });

  test("a failure marks the request failed with the reason and notifies instead of retrying forever", async () => {
    const log: string[] = [];
    const processor = new PullRequestProcessor({
      requests: { async pending() { return [item({ session_state: "stopped", pod_uid: null })]; }, async fail(_id: string, error: string) { log.push(`fail:${error}`); }, async clear() { log.push("clear"); } },
      stop: async () => {}, peek: async () => ({ working: false, permissionIds: [] }),
      open: async () => { throw new Error("Commit the session changes before opening a pull request."); },
      notify: async (_owner, payload) => { log.push(`notify:${payload.title}`); },
    });
    await processor.tick();
    expect(log).toEqual(["fail:Commit the session changes before opening a pull request.", "notify:Não foi possível abrir o PR"]);
  });

  test("drops a request whose session already has a PR", async () => {
    const { log, processor } = harness(item({ github_pr_url: "https://github.com/o/r/pull/1" }), []);
    await processor.tick();
    expect(log).toEqual(["clear"]);
  });
});

test.skipIf(!testUrl)("stores one request per session, re-arms it, hides it from other owners and only accepts running sessions", async () => {
  const db = new SQL(testUrl!);
  const environment = `test-${crypto.randomUUID()}`;
  const executor: Executor = {
    async ensureVolume() {}, async getPod() { return undefined; }, async createPod() {}, async stopPod() {},
    async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
  };
  const sessions = new Sessions(db, environment, executor);
  const requests = new PullRequestRequests(db, environment);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await sessions.initialize(2);
    const created = await sessions.create(crypto.randomUUID(), "Work", "github:1", { url: "https://github.com/o/r.git", defaultBranch: "main" });
    await expect(requests.request(created.id, { title: "T", body: "" })).rejects.toMatchObject({ status: 409 });
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod' WHERE id = ${created.id}`;
    await requests.request(created.id, { title: "First", body: "a" });
    await requests.request(created.id, { title: "Second", body: "b" });
    expect((await requests.pending()).map(row => [row.title, row.owner_id])).toEqual([["Second", "github:1"]]);
    expect(await requests.view(created.id, "github:2")).toBeNull();
    expect(await requests.view(created.id, "github:1")).toMatchObject({ state: "pending", title: "Second", error: null });
    await requests.fail(created.id, "boom");
    expect(await requests.view(created.id, "github:1")).toMatchObject({ state: "failed", error: "boom" });
    expect([...await requests.pending()]).toEqual([]);
    await requests.request(created.id, { title: "Third", body: "" });
    expect(await requests.view(created.id, "github:1")).toMatchObject({ state: "pending", error: null });
    await requests.clear(created.id);
    expect(await requests.view(created.id, "github:1")).toBeNull();
    await expect(requests.request("99999999-2222-4333-8444-555555555555", { title: "T", body: "" })).rejects.toMatchObject({ status: 404 });
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
});
