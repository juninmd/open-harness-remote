import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { applyMigrations } from "../src/server/migrations";
import { NO_COMMITS_MESSAGE } from "../src/server/kubernetes";
import { PullRequestProcessor, PullRequestRequests } from "../src/server/pr-requests";
import type { PushPayload } from "../src/server/push";
import { RoutineRuns } from "../src/server/routine-runs";
import { RoutineSupervisor, turnOutcome } from "../src/server/routine-supervisor";
import { Routines, parseRoutineCreate, parseRoutinePatch, type Routine } from "../src/server/routines";
import { AutomationStore, SessionAutomation } from "../src/server/session-automation";
import { SessionError, Sessions, type Executor } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const user = (over = {}) => ({ info: { role: "user", ...over } });
const assistant = (over = {}) => ({ info: { role: "assistant", tokens: { input: 900, output: 100 }, ...over } });

describe("turnOutcome", () => {
  test("follows the record OpenCode closes the last turn with", () => {
    expect(turnOutcome([user(), assistant({ outcome: "succeeded" })])).toEqual({ status: "completed", tokens: 1000 });
    expect(turnOutcome([user(), assistant({ outcome: "failed", error: "Insufficient balance" })]))
      .toEqual({ status: "failed", error: "Insufficient balance", tokens: 1000 });
    // A model that does not exist fails before any assistant message.
    expect(turnOutcome([user({ outcome: "failed", error: "Model unavailable" })])).toMatchObject({ status: "failed", error: "Model unavailable" });
    expect(turnOutcome([user(), assistant({ outcome: "interrupted" })])).toMatchObject({ status: "cancelled" });
  });

  test("only the last turn counts, and one that never closed was stopped by someone", () => {
    expect(turnOutcome([user(), assistant({ outcome: "failed" }), user(), assistant({ outcome: "succeeded" })])).toMatchObject({ status: "completed" });
    expect(turnOutcome([user(), assistant({ outcome: "succeeded" }), user(), assistant()])).toMatchObject({ status: "cancelled" });
    expect(turnOutcome([])).toMatchObject({ status: "completed" });
  });
});

/** The real stores, queue and pull request processor on PostgreSQL; only the executor, the agent and the Git host are fake. */
async function world(maxFailures = 3) {
  const db = new SQL(testUrl!);
  const environment = `runs-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const pods = new Map<string, string>();
  const notes: PushPayload[] = [];
  const fake = {
    now: Date.now(),
    publishError: undefined as string | undefined,
    createError: undefined as Error | undefined,
    messages: [user(), assistant({ outcome: "succeeded" })] as unknown[],
  };
  const executor: Executor = {
    async ensureVolume() {},
    async getPod(id) { const uid = pods.get(id); return uid ? { uid, ready: true, terminating: false } : undefined; },
    async createPod(id) { pods.set(id, crypto.randomUUID()); },
    async stopPod(id) { pods.delete(id); },
    async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
  };
  await applyMigrations(db);
  const sessions = new Sessions(db, environment, executor, undefined, async () => fake.messages);
  await sessions.initialize(5);
  const routines = new Routines(db, environment);
  const runs = new RoutineRuns(db, environment, maxFailures);
  const store = new AutomationStore(db, environment);
  const requests = new PullRequestRequests(db, environment);
  const notify = async (_owner: string, payload: PushPayload) => { notes.push(payload); };
  const supervisor: RoutineSupervisor = new RoutineSupervisor({
    runs,
    createSession: async routine => {
      if (fake.createError) throw fake.createError;
      return sessions.create(crypto.randomUUID(), routine.title, routine.ownerId, { url: routine.repositoryUrl, defaultBranch: routine.defaultBranch });
    },
    arm: async (session, routine) => {
      await store.linkRoutine(session.id, routine.ownerId, routine.id);
      await automation.launchRoutine(session, routine);
    },
    stopSession: (id, by) => sessions.change(id, "stop", by),
    clearJobs: async id => { await store.clearSessionJobs(id); await requests.clear(id); },
    liveMessages: async () => fake.messages,
    transcript: (id, by) => sessions.readTranscript(id, by),
    notify,
    now: () => fake.now,
  });
  // Other tests share the database, and the queue is global.
  const mine = async <T extends { ownerId: string }>(jobs: Promise<T[]>) => (await jobs).filter(job => job.ownerId === owner);
  const automation: SessionAutomation = new SessionAutomation({
    store: Object.assign(Object.create(store), {
      pendingPrompts: () => mine(store.pendingPrompts()), pendingPublish: () => mine(store.pendingPublish()),
    }) as AutomationStore,
    getSession: (id, by) => sessions.get(id, by),
    resume: (id, by) => sessions.change(id, "resume", by),
    stop: (id, by) => sessions.change(id, "stop", by),
    peek: async () => ({ working: false, permissionIds: [] }),
    sendPrompt: async () => {},
    publish: async (_session, job) => { if (job.mode !== "stop" && fake.publishError) throw new Error(fake.publishError); },
    notify,
    finished: (id, end) => supervisor.finish(id, end),
  });
  const processor = new PullRequestProcessor({
    requests,
    stop: (id, by) => sessions.change(id, "stop", by),
    peek: async () => ({ working: false, permissionIds: [], questions: [] }) as never,
    open: async (id, by) => { if (fake.publishError) throw new Error(fake.publishError); return sessions.get(id, by); },
    notify,
    finished: (id, end) => supervisor.finish(id, end),
  });
  const create = (over: Record<string, unknown> = {}) => routines.create(owner, parseRoutineCreate({
    title: "Higiene", prompt: "Revise", repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main", cronExpression: "0 9 * * *", ...over,
  }));
  return {
    db, environment, owner, sessions, routines, runs, requests, notes, fake, automation, processor, supervisor, create,
    settle: async (rounds = 6) => { for (let i = 0; i < rounds; i++) { await sessions.reconcile(); await automation.tick(); } },
    fresh: async (routine: Routine) => (await routines.get(routine.id, owner))!,
    close: async () => {
      await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
      await db`DELETE FROM harness_routines WHERE environment_id = ${environment}`;
      await db.close();
    },
  };
}

async function inWorld(work: (w: Awaited<ReturnType<typeof world>>) => Promise<void>, maxFailures?: number) {
  const w = await world(maxFailures);
  try { await work(w); } finally { await w.close(); }
}

describe.skipIf(!testUrl)("routine runs", () => {
  test("a routine that cannot create its session says why, and pauses instead of failing forever", () => inWorld(async w => {
    const routine = await w.create();
    w.fake.createError = new SessionError(400, "Repositório indisponível.");
    for (let i = 0; i < 2; i++) await expect(w.supervisor.launch(await w.fresh(routine))).rejects.toThrow("Repositório indisponível.");
    expect(await w.fresh(routine)).toMatchObject({ enabled: true, consecutiveFailures: 2, disabledReason: null });
    await expect(w.supervisor.launch(await w.fresh(routine))).rejects.toThrow();

    const paused = await w.fresh(routine);
    expect(paused).toMatchObject({ enabled: false, consecutiveFailures: 3, disabledReason: "Pausada após 3 falhas seguidas. Último erro: Repositório indisponível." });
    expect(w.notes.map(note => note.title)).toEqual(["Rotina falhou: Higiene", "Rotina falhou: Higiene", "Rotina pausada: Higiene"]);
    expect(await w.runs.list(w.owner)).toHaveLength(3);
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", sessionId: null, error: "Repositório indisponível." });
    expect(await w.runs.list("github:outra")).toEqual([]);

    // Turning it on again starts from zero, so one more failure does not pause it at once.
    await w.routines.update(routine.id, w.owner, { enabled: true });
    expect(await w.fresh(routine)).toMatchObject({ enabled: true, consecutiveFailures: 0, disabledReason: null });
  }));

  test("waiting for a free slot is neither a run nor a failure", () => inWorld(async w => {
    const routine = await w.create();
    w.fake.createError = new SessionError(409, "Todas as vagas estão ocupadas.", true);
    await expect(w.supervisor.launch(routine)).rejects.toThrow();
    expect(await w.runs.list(w.owner)).toEqual([]);
    expect(await w.fresh(routine)).toMatchObject({ consecutiveFailures: 0 });
  }));

  test("a finished run records its tokens and clears the streak", () => inWorld(async w => {
    const routine = await w.create({ openPr: false });
    await w.runs.failToStart(routine, "antes");
    const session = await w.supervisor.launch(routine);
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "running", sessionId: session.id, finishedAt: null });
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "completed", tokens: 1000, error: null });
    expect(await w.fresh(routine)).toMatchObject({ consecutiveFailures: 0 });
    expect(w.notes).toEqual([]);
  }));

  test("an agent that ended in error is a failure even though the session stopped normally", () => inWorld(async w => {
    w.fake.messages = [user(), assistant({ outcome: "failed", error: "Insufficient balance" })];
    await w.supervisor.launch(await w.create({ openPr: false }));
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", error: "Insufficient balance" });
    expect(w.notes.map(note => note.title)).toEqual(["Rotina falhou: Higiene"]);
  }));

  test("finding nothing to change is a good run, but a push that fails is not", () => inWorld(async w => {
    w.fake.publishError = `push pod: ${NO_COMMITS_MESSAGE}`;
    const routine = await w.create({ openPr: true });
    await w.supervisor.launch(routine);
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "completed", error: null });
    expect(w.notes).toEqual([]);

    w.fake.publishError = "remote rejected";
    await w.supervisor.launch(routine);
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", error: "remote rejected" });
    // The queue already announced it; the person is not told twice.
    expect(w.notes.map(note => note.title)).toEqual(["Automação de PR falhou"]);
  }));

  test("stopping the agent halfway is not a failure, even when what it left cannot be published", () => inWorld(async w => {
    w.fake.messages = [user(), assistant()];
    w.fake.publishError = "Commit or remove local and untracked changes before opening a pull request.";
    const routine = await w.create({ openPr: true });
    await w.supervisor.launch(routine);
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "cancelled", error: null });
    expect(await w.fresh(routine)).toMatchObject({ consecutiveFailures: 0, enabled: true });
  }));

  test("a pull request the agent asked for decides how the run ends", () => inWorld(async w => {
    const routine = await w.create({ openPr: true });
    const session = await w.supervisor.launch(routine);
    await w.sessions.reconcile(); await w.sessions.reconcile();
    await w.requests.request(session.id, { title: "PR", body: "" });
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "running" });
    w.fake.publishError = "remote rejected";
    await w.processor.tick();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", error: "remote rejected" });
  }));

  test("stops at the time limit without publishing what was left unfinished", () => inWorld(async w => {
    const session = await w.supervisor.launch(await w.create({ openPr: true, maxMinutes: 30 }));
    await w.sessions.reconcile(); await w.sessions.reconcile();
    w.fake.now = Date.now() + 29 * 60_000;
    await w.supervisor.tick();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "running" });
    w.fake.now = Date.now() + 31 * 60_000;
    await w.supervisor.tick();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", error: "Tempo máximo de 30 min atingido." });
    expect(await w.sessions.get(session.id, w.owner)).toMatchObject({ state: "stopping" });
    await w.settle();
    expect(w.notes.map(note => note.title)).toEqual(["Rotina falhou: Higiene"]);
  }));

  test("stops at the token limit and pauses a routine allowed a single failure", () => inWorld(async w => {
    const routine = await w.create({ maxTokens: 1000 });
    await w.supervisor.launch(routine);
    await w.sessions.reconcile(); await w.sessions.reconcile();
    w.fake.messages = [user(), assistant({ tokens: { input: 500 } })];
    await w.supervisor.tick();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "running", tokens: 500 });
    w.fake.messages = [user(), assistant()];
    await w.supervisor.tick();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "failed", error: "Limite de 1.000 tokens atingido (1.000 usados)." });
    expect(await w.fresh(routine)).toMatchObject({ enabled: false, disabledReason: expect.stringContaining("Pausada após 1 falha. ") });
  }, 1));

  test("a session stopped by a person is cancelled and leaves the streak alone", () => inWorld(async w => {
    const routine = await w.create({ openPr: false });
    await w.runs.failToStart(routine, "antes");
    const session = await w.supervisor.launch(routine);
    await w.sessions.reconcile();
    await w.sessions.change(session.id, "stop", w.owner);
    await w.settle();
    expect((await w.runs.list(w.owner))[0]).toMatchObject({ status: "cancelled" });
    expect(await w.fresh(routine)).toMatchObject({ consecutiveFailures: 1 });
  }));

  test("closes runs that a restart or a deletion left open", () => inWorld(async w => {
    const routine = await w.create({ openPr: false });
    const lost = await w.supervisor.launch(routine);
    await w.db`DELETE FROM harness_session_prompts WHERE session_id = ${lost.id}`;
    await w.db`DELETE FROM harness_session_publish_jobs WHERE session_id = ${lost.id}`;
    await w.db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL WHERE id = ${lost.id}`;
    const deleted = await w.supervisor.launch(routine);
    await w.db`DELETE FROM harness_sessions WHERE id = ${deleted.id}`;
    await w.supervisor.tick();
    const list = await w.runs.list(w.owner);
    expect(list.find(run => run.sessionId === lost.id)).toMatchObject({ status: "completed" });
    expect(list.find(run => run.sessionId === null)).toMatchObject({ status: "cancelled" });
  }));

  test("limits are validated, kept when omitted and removed with null", () => inWorld(async w => {
    const routine = await w.create({ maxMinutes: 60, maxTokens: 2_000_000 });
    expect(await w.routines.update(routine.id, w.owner, parseRoutinePatch({ title: "Nova" }))).toMatchObject({ maxMinutes: 60, maxTokens: 2_000_000 });
    expect(await w.routines.update(routine.id, w.owner, parseRoutinePatch({ maxMinutes: null }))).toMatchObject({ maxMinutes: null, maxTokens: 2_000_000 });
    for (const bad of [{ maxMinutes: 4 }, { maxMinutes: 1441 }, { maxMinutes: "60" }, { maxTokens: 999 }, { maxTokens: 1000.5 }]) {
      expect(() => parseRoutinePatch(bad)).toThrow(SessionError);
    }
    await w.routines.update(routine.id, w.owner, { deadlineAt: "2020-01-01T00:00:00.000Z" });
    await w.routines.disableExpired();
    expect(await w.fresh(routine)).toMatchObject({ enabled: false, disabledReason: "Prazo encerrado." });
  }));
});
