import { SQL } from "bun";
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { AutomationStore, SessionAutomation } from "../src/server/session-automation";
import { PullRequestProcessor, PullRequestRequests } from "../src/server/pr-requests";
import { RoutineRunner } from "../src/server/routine-runner";
import { Routines, parseRoutineCreate, parseRoutinePatch } from "../src/server/routines";
import { Sessions, type Executor } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

const executor: Executor = {
  async ensureVolume() {}, async getPod() { return undefined; }, async createPod() {}, async stopPod() {},
  async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
};

async function migrate(db: SQL) {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const migration of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
      await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
    }
  });
}

test.skipIf(!testUrl)("routines persist cron/openPr, preserve openPr on schedule edits, respect deadline and due windows", async () => {
  const db = new SQL(testUrl!);
  const environment = `routines-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const other = `github:${crypto.randomUUID()}`;
  const fixedNow = new Date("2026-12-17T08:00:00.000Z");
  const routines = new Routines(db, environment, () => fixedNow);
  try {
    await migrate(db);
    const created = await routines.create(owner, parseRoutineCreate({
      title: "Daily",
      prompt: "Review deps",
      repositoryUrl: "https://github.com/o/r.git",
      defaultBranch: "main",
      cronExpression: "0 9 * * 1-5",
      openPr: true,
      priority: "high",
    }));
    expect(created).toMatchObject({
      ownerId: owner, title: "Daily", cronExpression: "0 9 * * 1-5", openPr: true,
      priority: "high", enabled: true, nextRunAt: "2026-12-17T09:00:00.000Z",
    });
    expect(await routines.get(created.id, other)).toBeNull();
    expect(await routines.list(other)).toEqual([]);

    // Editing the cron without openPr preserves the stored toggle.
    const kept = await routines.update(created.id, owner, parseRoutinePatch({ cronExpression: "0 10 * * *" }));
    expect(kept).toMatchObject({ cronExpression: "0 10 * * *", openPr: true, nextRunAt: "2026-12-17T10:00:00.000Z" });
    const disabled = await routines.update(created.id, owner, parseRoutinePatch({ openPr: false }));
    expect(disabled).toMatchObject({ openPr: false, cronExpression: "0 10 * * *" });

    expect(await routines.listDue(new Date("2026-12-17T08:30:00.000Z"))).toEqual([]);
    expect((await routines.listDue(new Date("2026-12-17T10:00:00.000Z"))).map(item => item.id)).toEqual([created.id]);
    await routines.updateAfterRun(created.id, "2026-12-18T10:00:00.000Z", fixedNow);
    expect((await routines.get(created.id, owner))!.lastRunAt).toBe(fixedNow.toISOString());
    expect(await routines.listDue(new Date("2026-12-17T10:00:00.000Z"))).toEqual([]);

    await routines.update(created.id, owner, { deadlineAt: "2026-12-17T09:00:00.000Z" });
    await routines.disableExpired(new Date("2026-12-17T09:00:01.000Z"));
    expect(await routines.get(created.id, owner)).toMatchObject({ enabled: false });
    expect(await routines.remove(created.id, other)).toBe(false);
    expect(await routines.remove(created.id, owner)).toBe(true);
    expect(await routines.get(created.id, owner)).toBeNull();
  } finally {
    await db`DELETE FROM harness_routines WHERE environment_id = ${environment}`;
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("a routine runs at 9h of its owner's zone, and older ones change only when told to", async () => {
  const db = new SQL(testUrl!);
  const environment = `automation-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const now = new Date("2026-12-28T03:00:00.000Z");
  const routines = new Routines(db, environment, () => now);
  const base = { title: "Diária", prompt: "Trabalhe", repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main", cronExpression: "0 9 * * *" };
  try {
    await migrate(db);
    const zoned = await routines.create(owner, parseRoutineCreate({ ...base, timeZone: "America/Sao_Paulo" }));
    expect(zoned).toMatchObject({ timeZone: "America/Sao_Paulo", nextRunAt: "2026-12-28T12:00:00.000Z" });
    const runner = new RoutineRunner({
      listDue: at => routines.listDue(at), disableExpired: async () => {}, trigger: async () => ({}),
      updateAfterRun: (id, next, at) => routines.updateAfterRun(id, next, at),
    });
    await runner.tick(Date.parse("2026-12-28T09:00:00.000Z"));
    expect(await routines.get(zoned.id, owner)).toMatchObject({ lastRunAt: null });
    await runner.tick(Date.parse("2026-12-28T12:00:00.000Z"));
    expect(await routines.get(zoned.id, owner)).toMatchObject({ lastRunAt: "2026-12-28T12:00:00.000Z", nextRunAt: "2026-12-29T12:00:00.000Z" });

    // Created before the column existed: server clock (UTC here) until somebody sets the zone.
    const old = await routines.create(owner, parseRoutineCreate(base));
    expect(old).toMatchObject({ timeZone: null, nextRunAt: "2026-12-28T09:00:00.000Z" });
    expect(await routines.update(old.id, owner, parseRoutinePatch({ title: "Outra" }))).toMatchObject({ timeZone: null, nextRunAt: "2026-12-28T09:00:00.000Z" });
    expect(await routines.update(old.id, owner, parseRoutinePatch({ timeZone: "America/Sao_Paulo" })))
      .toMatchObject({ cronExpression: "0 9 * * *", timeZone: "America/Sao_Paulo", nextRunAt: "2026-12-28T12:00:00.000Z" });
  } finally {
    await db`DELETE FROM harness_routines WHERE environment_id = ${environment}`;
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("automation store keeps criteria, prompts, publish jobs and routine links scoped to the owner", async () => {
  const db = new SQL(testUrl!);
  const environment = `automation-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const other = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, executor);
  const store = new AutomationStore(db, environment);
  const routines = new Routines(db, environment);
  const requests = new PullRequestRequests(db, environment);
  try {
    await migrate(db);
    await sessions.initialize(5);
    const routine = await routines.create(owner, parseRoutineCreate({
      title: "No PR routine", prompt: "Work", repositoryUrl: "https://github.com/o/r.git",
      defaultBranch: "main", cronExpression: "0 9 * * *", openPr: false,
    }));
    const session = await sessions.create(crypto.randomUUID(), "Work", owner, {
      url: "https://github.com/o/r.git", defaultBranch: "main",
    });
    await store.linkRoutine(session.id, owner, routine.id, "- [ ] done");
    expect(await store.getAcceptanceCriteria(session.id, owner)).toBe("- [ ] done");
    expect(await store.getAcceptanceCriteria(session.id, other)).toBeNull();
    await store.setAcceptanceCriteria(session.id, owner, "- [ ] changed");
    expect(await store.getAcceptanceCriteria(session.id, owner)).toBe("- [ ] changed");
    await expect(store.setAcceptanceCriteria(session.id, other, "x")).rejects.toMatchObject({ status: 404 });
    // A routine with openPr off blocks the agent tool from opening a PR.
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod' WHERE id = ${session.id}`;
    await expect(requests.request(session.id, { title: "PR", body: "" })).rejects.toMatchObject({
      status: 409, message: expect.stringContaining("sem abrir PR"),
    });
    await routines.update(routine.id, owner, { openPr: true });
    await requests.request(session.id, { title: "PR", body: "" });
    expect(await requests.view(session.id, owner)).toMatchObject({ state: "pending", title: "PR" });

    const promptId = await store.enqueuePrompt(session.id, owner, "x".repeat(5000));
    expect(promptId).toBeGreaterThan(0);
    expect((await store.pendingPrompts())[0]).toMatchObject({ sessionId: session.id, ownerId: owner });
    expect((await store.pendingPrompts())[0]!.text.length).toBeLessThanOrEqual(3000);
    await store.markPromptSent(promptId);
    expect(await store.hasPendingPrompts(session.id)).toBe(false);

    await store.enqueuePublish(session.id, owner, { mode: "create", title: "T".repeat(300), body: "b".repeat(9000) });
    expect(await store.hasPending(session.id)).toBe(true);
    expect((await store.pendingPublish())[0]).toMatchObject({ sessionId: session.id, ownerId: owner, mode: "create" });
    expect((await store.pendingPublish())[0]!.title.length).toBe(256);
    expect((await store.pendingPublish())[0]!.body.length).toBe(8000);
    await store.enqueuePublish(session.id, owner, { mode: "update", title: "U", body: "" });
    expect((await store.pendingPublish())[0]).toMatchObject({ mode: "update", title: "U" });

    await db`UPDATE harness_sessions SET github_pr_number = 7, github_pr_url = 'https://github.com/o/r/pull/7' WHERE id = ${session.id}`;
    expect(await store.listPullRequestSessions()).toEqual([
      expect.objectContaining({
        id: session.id, owner, title: "Work", state: "running", prNumber: 7,
        prUrl: "https://github.com/o/r/pull/7", branchName: session.work_branch,
        repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main", description: "- [ ] changed",
      }),
    ]);
    await store.clearSessionJobs(session.id);
    expect(await store.hasPending(session.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_routines WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("a routine with open_pr and an agent that also asks for a PR publish the branch once", async () => {
  const db = new SQL(testUrl!);
  const environment = `single-pr-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, executor);
  const store = new AutomationStore(db, environment);
  const routines = new Routines(db, environment);
  const requests = new PullRequestRequests(db, environment);
  try {
    await migrate(db);
    await sessions.initialize(5);
    const routine = await routines.create(owner, parseRoutineCreate({
      title: "Rotina diária", prompt: "Atualize as dependências", repositoryUrl: "https://github.com/o/r.git",
      defaultBranch: "main", cronExpression: "0 9 * * *", openPr: true,
    }));
    const session = await sessions.create(crypto.randomUUID(), "Rotina diária", owner, { url: "https://github.com/o/r.git", defaultBranch: "main" });
    await store.linkRoutine(session.id, owner, routine.id);
    await store.markPromptSent(await store.enqueuePrompt(session.id, owner, routine.prompt));
    await store.enqueuePublish(session.id, owner, { mode: "create", title: routine.title, body: "Rotina agendada automaticamente." });
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod' WHERE id = ${session.id}`;

    // The agent finishes and calls create_pull_request as well.
    await requests.request(session.id, { title: "Atualiza dependências", body: "Sobe o bun para 1.3 e corrige o lockfile." });
    expect(await requests.view(session.id, owner)).toMatchObject({ state: "pending", title: "Atualiza dependências" });
    expect((await store.pendingPublish()).find(job => job.sessionId === session.id)).toMatchObject({ mode: "stop", title: "", body: "" });

    const pushes: string[] = [];
    const stop = async (id: string) => { await db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL WHERE id = ${id}`; };
    const quiet = async () => ({ working: false, permissionIds: [] as string[] });
    const markOpened = async (id: string) => {
      await db`UPDATE harness_sessions SET github_pr_number = 1, github_pr_url = 'https://github.com/o/r/pull/1' WHERE id = ${id}`;
      return sessions.get(id, owner);
    };
    const processor = new PullRequestProcessor({
      requests: { pending: () => requests.pending(), fail: (id, error) => requests.fail(id, error), clear: id => requests.clear(id) },
      stop, peek: quiet, notify: async () => {},
      open: async id => { pushes.push("agent"); await Bun.sleep(10); return markOpened(id); },
    });
    const automation = new SessionAutomation({
      store, getSession: (id, who) => sessions.get(id, who), resume: async () => {}, stop, peek: quiet,
      sendPrompt: async () => {}, notify: async () => {},
      publish: async (current, job) => {
        if (job.mode === "stop") return;
        pushes.push("routine"); await Bun.sleep(10); await markOpened(current.id);
      },
    });
    for (let round = 0; round < 4; round++) await Promise.all([processor.tick(), automation.tick()]);
    expect(pushes).toEqual(["agent"]);
    expect(await store.hasPending(session.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_routines WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 15000);
