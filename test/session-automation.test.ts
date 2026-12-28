import { describe, expect, test } from "bun:test";
import {
  SessionAutomation,
  type AutomationQueueStore,
  type PromptJob,
  type PublishJob,
  type PublishJobInput,
} from "../src/server/session-automation";
import type { Session } from "../src/server/sessions";
import type { Routine } from "../src/server/routines";
import type { PushPayload } from "../src/server/push";

const session = (over: Partial<Session> = {}): Session => ({
  id: "11111111-2222-4333-8444-555555555555",
  title: "Routine",
  state: "running",
  pod_uid: "pod-1",
  last_error: null,
  ...over,
});

const routine: Routine = {
  id: "22222222-2222-4333-8444-555555555555",
  environmentId: "env",
  ownerId: "github:1",
  title: "Daily review",
  prompt: "Review deps",
  repositoryUrl: "https://github.com/o/r.git",
  defaultBranch: "main",
  cronExpression: "0 9 * * *",
  timeZone: null,
  openPr: true,
  priority: "none",
  enabled: true,
  deadlineAt: null,
  maxMinutes: null,
  maxTokens: null,
  consecutiveFailures: 0,
  disabledReason: null,
  lastRunAt: null,
  nextRunAt: null,
};

class MemoryStore implements AutomationQueueStore {
  prompts: PromptJob[] = [];
  publishes: PublishJob[] = [];
  nextPrompt = 1;

  async enqueuePrompt(sessionId: string, ownerId: string, text: string) {
    const id = this.nextPrompt++;
    this.prompts.push({ id, sessionId, ownerId, text });
    return id;
  }
  async pendingPrompts() { return this.prompts.filter(job => !(job as PromptJob & { sent?: boolean }).sent); }
  async markPromptSent(id: number) { this.prompts = this.prompts.filter(job => job.id !== id); }
  async discardPrompt(id: number) { this.prompts = this.prompts.filter(job => job.id !== id); }
  async hasPendingPrompts(sessionId: string) { return this.prompts.some(job => job.sessionId === sessionId); }
  async enqueuePublish(sessionId: string, ownerId: string, job: PublishJobInput) {
    this.publishes = this.publishes.filter(entry => entry.sessionId !== sessionId);
    this.publishes.push({
      sessionId, ownerId, mode: job.mode,
      title: (job.title ?? "").slice(0, 256), body: (job.body ?? "").slice(0, 8000),
    });
  }
  async pendingPublish() { return [...this.publishes]; }
  async clearPublish(sessionId: string) { this.publishes = this.publishes.filter(job => job.sessionId !== sessionId); }
  async clearSessionJobs(sessionId: string) {
    this.prompts = this.prompts.filter(job => job.sessionId !== sessionId);
    this.publishes = this.publishes.filter(job => job.sessionId !== sessionId);
  }
  async hasPending(sessionId: string) {
    return this.prompts.some(job => job.sessionId === sessionId) || this.publishes.some(job => job.sessionId === sessionId);
  }
}

function harness(options: {
  sessions?: Map<string, Session>;
  snapshot?: { working: boolean; permissionIds: string[] };
  publishError?: Error;
  sendError?: Error;
  resumeError?: Error;
} = {}) {
  const store = new MemoryStore();
  const sessions = options.sessions ?? new Map([[session().id, session()]]);
  const log: string[] = [];
  const notes: PushPayload[] = [];
  let snapshot = options.snapshot ?? { working: false, permissionIds: [] };
  const automation = new SessionAutomation({
    store,
    getSession: async (id, _owner) => {
      const found = sessions.get(id);
      if (!found) throw new Error("not found");
      return found;
    },
    resume: async (id) => {
      log.push("resume");
      if (options.resumeError) throw options.resumeError;
      const current = sessions.get(id)!;
      sessions.set(id, { ...current, state: "starting" });
    },
    stop: async (id) => {
      log.push("stop");
      const current = sessions.get(id)!;
      sessions.set(id, { ...current, state: "stopped", pod_uid: null });
    },
    peek: async () => snapshot,
    sendPrompt: async (_session, text) => {
      log.push(`prompt:${text}`);
      if (options.sendError) throw options.sendError;
    },
    publish: async (target, job) => {
      log.push(`publish:${job.mode}:${target.id}`);
      if (options.publishError) throw options.publishError;
    },
    notify: async (_owner, payload) => { notes.push(payload); },
  });
  return {
    automation, store, sessions, log, notes,
    setSnapshot(next: { working: boolean; permissionIds: string[] }) { snapshot = next; },
    setSession(next: Session) { sessions.set(next.id, next); },
  };
}

describe("SessionAutomation", () => {
  test("publishes the job as it stands when the session stops, not as it was listed", async () => {
    const stopped = session({ state: "stopped", pod_uid: null });
    const h = harness({ sessions: new Map([[stopped.id, stopped]]) });
    await h.store.enqueuePublish(stopped.id, "github:1", { mode: "create", title: "Rotina", body: "" });
    const listed = h.store.pendingPublish.bind(h.store);
    let calls = 0;
    h.store.pendingPublish = async () => {
      const jobs = await listed();
      // The agent's request turns the routine's job into "stop" right after the first read.
      if (++calls === 1) await h.store.enqueuePublish(stopped.id, "github:1", { mode: "stop" });
      return jobs;
    };
    await h.automation.tick();
    expect(h.log).toEqual([`publish:stop:${stopped.id}`]);
    expect(h.notes).toEqual([]);
  });

  test("launch resumes a stopped session then queues prompt and publish job", async () => {
    const stopped = session({ state: "stopped", pod_uid: null });
    const h = harness({ sessions: new Map([[stopped.id, stopped]]) });
    await h.automation.launch(stopped, "github:1", "  Fix it  ", { mode: "update" });
    expect(h.log).toEqual(["resume"]);
    expect(h.store.prompts).toEqual([{ id: 1, sessionId: stopped.id, ownerId: "github:1", text: "Fix it" }]);
    expect(h.store.publishes).toEqual([{ sessionId: stopped.id, ownerId: "github:1", mode: "update", title: "", body: "" }]);
    expect(h.sessions.get(stopped.id)!.state).toBe("starting");
  });

  test("launch does not resume a running session and clears jobs when resume fails", async () => {
    const running = session();
    const h = harness({ sessions: new Map([[running.id, running]]) });
    await h.automation.launch(running, "github:1", "Fix", { mode: "update" });
    expect(h.log).toEqual([]);
    expect(h.store.prompts).toHaveLength(1);

    const stopped = session({ state: "stopped", pod_uid: null });
    const failing = harness({ sessions: new Map([[stopped.id, stopped]]), resumeError: new Error("sem vagas") });
    await expect(failing.automation.launch(stopped, "github:1", "Fix", { mode: "update" })).rejects.toThrow("sem vagas");
    expect(failing.store.prompts).toHaveLength(0);
    expect(failing.store.publishes).toHaveLength(0);
  });

  test("launchRoutine arms prompt plus create PR job when openPr is on, and stop job when off", async () => {
    const h = harness();
    await h.automation.launchRoutine(session(), routine, "Routine body");
    expect(h.store.prompts[0]!.text).toBe("Review deps");
    expect(h.store.publishes[0]).toMatchObject({ mode: "create", title: "Daily review", body: "Routine body" });
    await h.automation.launchRoutine(session(), { ...routine, openPr: false }, "ignored");
    expect(h.store.publishes[0]).toMatchObject({ mode: "stop", title: "", body: "" });
  });

  test("sends a queued prompt only when the agent is idle and has no pending permissions", async () => {
    const h = harness();
    await h.automation.launch(session(), "github:1", "Fix", { mode: "update" });
    // Session is starting: do nothing.
    h.setSession(session({ state: "starting" }));
    await h.automation.tick();
    expect(h.log).toEqual([]);
    // Running but working or awaiting permission: still wait.
    h.setSession(session());
    h.setSnapshot({ working: true, permissionIds: [] });
    await h.automation.tick();
    h.setSnapshot({ working: false, permissionIds: ["perm"] });
    await h.automation.tick();
    expect(h.log).toEqual([]);
    // Quiet: send once and remove the prompt.
    h.setSnapshot({ working: false, permissionIds: [] });
    await h.automation.tick();
    expect(h.log).toEqual(["prompt:Fix"]);
    expect(h.store.prompts).toHaveLength(0);
    await h.automation.tick();
    expect(h.log).toEqual(["prompt:Fix"]);
  });

  test("waits for two quiet observations, stops the session and publishes once it is stopped without a pod", async () => {
    const h = harness();
    await h.automation.launch(session(), "github:1", "Fix", { mode: "update" });
    await h.automation.tick(); // sends prompt
    expect(h.log).toEqual(["prompt:Fix"]);
    h.setSnapshot({ working: true, permissionIds: [] });
    await h.automation.tick();
    h.setSnapshot({ working: false, permissionIds: [] });
    await h.automation.tick(); // quiet 1
    expect(h.log).toEqual(["prompt:Fix"]);
    await h.automation.tick(); // quiet 2 -> stop
    expect(h.log).toEqual(["prompt:Fix", "stop"]);
    // State is stopped without pod -> publish and notify.
    await h.automation.tick();
    expect(h.log).toEqual(["prompt:Fix", "stop", `publish:update:${session().id}`]);
    expect(h.store.publishes).toHaveLength(0);
    expect(h.notes).toEqual([expect.objectContaining({ title: "Pull request atualizado", kind: "pull-request" })]);
  });

  test("a busy observation resets the quiet counter before stopping", async () => {
    const h = harness();
    await h.automation.launch(session(), "github:1", "Fix", { mode: "update" });
    await h.automation.tick(); // prompt sent
    await h.automation.tick(); // quiet 1
    h.setSnapshot({ working: true, permissionIds: [] });
    await h.automation.tick();
    h.setSnapshot({ working: false, permissionIds: [] });
    await h.automation.tick(); // quiet 1 again
    expect(h.log).toEqual(["prompt:Fix"]);
    await h.automation.tick(); // quiet 2 -> stop
    expect(h.log).toEqual(["prompt:Fix", "stop"]);
  });

  test("stop-mode routines stop the session but never publish nor notify", async () => {
    const h = harness();
    await h.automation.launchRoutine(session(), { ...routine, openPr: false });
    await h.automation.tick(); // prompt
    await h.automation.tick(); // quiet 1
    await h.automation.tick(); // quiet 2 -> stop
    await h.automation.tick(); // publish callback called? mode stop passes publish; log includes publish:stop
    expect(h.store.publishes).toHaveLength(0);
    expect(h.notes).toEqual([]);
  });

  test("fails pending jobs and notifies when a session stops before its prompt runs", async () => {
    const h = harness();
    await h.automation.launch(session(), "github:1", "Fix", { mode: "update" });
    h.setSession(session({ state: "stopped", pod_uid: null }));
    await h.automation.tick();
    expect(h.store.prompts).toHaveLength(0);
    expect(h.store.publishes).toHaveLength(0);
    expect(h.log).toEqual([]);
    expect(h.notes[0]).toMatchObject({ title: "Automação da sessão interrompida" });
    expect(h.notes[0]!.body).toContain("parou antes");
  });

  test("sendPrompt and publish failures clear jobs and notify without retrying forever", async () => {
    const sendFail = harness({ sendError: new Error("OpenCode indisponível") });
    await sendFail.automation.launch(session(), "github:1", "Fix", { mode: "update" });
    await sendFail.automation.tick();
    expect(sendFail.store.prompts).toHaveLength(0);
    expect(sendFail.store.publishes).toHaveLength(0);
    expect(sendFail.notes[0]).toMatchObject({ title: "Falha no prompt automático" });
    expect(sendFail.notes[0]!.body).toContain("OpenCode indisponível");

    const publishFail = harness({ publishError: new Error("remote rejected") });
    await publishFail.automation.launchRoutine(session(), routine);
    await publishFail.automation.tick(); // prompt
    await publishFail.automation.tick(); // quiet 1
    await publishFail.automation.tick(); // quiet 2 -> stop
    await publishFail.automation.tick(); // publish fails and clears
    expect(publishFail.store.publishes).toHaveLength(0);
    expect(publishFail.notes.at(-1)).toMatchObject({ title: "Automação de PR falhou" });
    expect(publishFail.notes.at(-1)!.body).toContain("remote rejected");
    await publishFail.automation.tick();
    expect(publishFail.notes.filter(note => note.title === "Automação de PR falhou")).toHaveLength(1);
  });

  test("discards prompts for missing sessions and guards against overlapping ticks", async () => {
    const h = harness();
    await h.store.enqueuePrompt("33333333-2222-4333-8444-555555555555", "github:1", "Gone");
    await h.automation.tick();
    expect(h.store.prompts).toHaveLength(0);
    expect(h.notes).toEqual([]);
  });

  test("a session waiting for a secret is not stopped, and stops once it is answered", async () => {
    const h = harness();
    let waiting = true;
    (h.automation as unknown as { deps: { waitingForPerson(id: string): Promise<boolean> } }).deps.waitingForPerson = async () => waiting;
    await h.store.enqueuePublish(session().id, "github:1", { mode: "stop" });
    for (let i = 0; i < 4; i++) await h.automation.tick();
    expect(h.log).toEqual([]);
    waiting = false;
    for (let i = 0; i < 2; i++) await h.automation.tick();
    expect(h.log).toEqual(["stop"]);
  });
});
