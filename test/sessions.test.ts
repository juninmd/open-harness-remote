import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Sessions, untitledSessionTitle, type Executor } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("reserves the last slot once and preserves the volume when replacing the pod", async () => {
  const db = new SQL(testUrl!);
  const environment = `test-${crypto.randomUUID()}`;
  const volumes = new Set<string>();
  const pods = new Map<string, { uid: string; ready: boolean; terminating: boolean }>();
  let failFirstPodCreation = true;
  const executor: Executor = {
    async ensureVolume(id) { volumes.add(id); },
    async getPod(id) { return pods.get(id); },
    async createPod(id) {
      if (pods.has(id)) throw new Error("Duplicate executor");
      if (failFirstPodCreation) {
        failFirstPodCreation = false;
        throw new Error("Pod creation failed after PVC provisioning");
      }
      pods.set(id, { uid: crypto.randomUUID(), ready: true, terminating: false });
    },
    async stopPod(id) { pods.get(id)!.terminating = true; },
    async checkWorkspaceForArchive() { return undefined; },
    async archiveSession(id) { volumes.delete(id); return true; },
  };
  const service = new Sessions(db, environment, executor);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "014_session_failure_code.sql", "020_board_lanes.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await service.initialize(1);
    const keys = [crypto.randomUUID(), crypto.randomUUID()];
    const results = await Promise.allSettled(keys.map((key, index) => service.create(key, `Session ${index}`)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const winnerIndex = results.findIndex(result => result.status === "fulfilled");
    const winner = results[winnerIndex];
    if (winner.status !== "fulfilled") throw new Error("Expected an admitted session");
    const { id } = winner.value;
    const unrelated = await service.list("github:2");
    expect(unrelated.sessions).toEqual([]);
    expect(unrelated.occupied).toBe(1);
    await expect(service.change(id, "stop", "github:2")).rejects.toMatchObject({ status: 404 });
    expect((await service.create(keys[winnerIndex], `Session ${winnerIndex}`)).id).toBe(id);
    await service.reconcile();
    const partial = await service.list();
    expect(partial.occupied).toBe(1);
    expect(partial.sessions[0]).toMatchObject({ state: "starting", pod_uid: null });
    expect(partial.sessions[0].last_error).toBeTruthy();
    expect(partial.sessions[0].failure_code).toBe("provisioning");
    expect(volumes.has(id)).toBe(true);
    expect(pods.size).toBe(0);
    const replacementService = new Sessions(db, environment, executor);
    await replacementService.reconcile();
    await service.reconcile();
    const original = (await service.list()).sessions[0].pod_uid;
    expect(original).toBeTruthy();
    await service.change(id, "stop");
    await service.reconcile();
    expect((await service.list()).occupied).toBe(1);
    await expect(service.change(id, "resume")).rejects.toMatchObject({ status: 409 });
    pods.delete(id);
    await replacementService.reconcile();
    expect((await service.list()).occupied).toBe(0);
    expect(volumes.has(id)).toBe(true);
    await service.change(id, "resume");
    await service.reconcile();
    await service.reconcile();
    expect((await service.list()).sessions[0]).toMatchObject({ id, state: "running" });
    expect((await service.list()).sessions[0].pod_uid).not.toBe(original);
    expect(pods.size).toBe(1);
    expect(volumes.size).toBe(1);
    await expect(service.archive(id)).rejects.toMatchObject({ status: 409 });
    await service.change(id, "stop");
    await service.reconcile();
    pods.delete(id);
    await service.reconcile();
    expect((await service.list()).sessions[0]).toMatchObject({ state: "stopped", pod_uid: null });
    await expect(service.archive(id, "github:2")).rejects.toMatchObject({ status: 404 });
    // Archiving no longer deadlocks on a missing transcript: a session whose
    // executor never became reachable can still be archived.
    expect((await service.archive(id)).state).toBe("archiving");
    await service.saveTranscript(id, "local", [{ info: { role: "user" }, parts: [{ type: "text", text: "preserved" }] }]);
    expect(await service.readTranscript(id, "github:2")).toEqual([]);
    expect((await service.archive(id)).state).toBe("archiving");
    await service.reconcile();
    expect((await service.list()).sessions[0]).toMatchObject({ state: "archived", pod_uid: null });
    expect((await service.list()).occupied).toBe(0);
    expect(volumes.size).toBe(0);
    expect(await service.readTranscript(id, "local")).toEqual([{ info: { role: "user" }, parts: [{ type: "text", text: "preserved" }] }]);
    await expect(service.change(id, "resume")).rejects.toMatchObject({ status: 409 });
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("refreshes activity and archives pull request sessions after a day without use", async () => {
  const db = new SQL(testUrl!);
  const environment = `retention-${crypto.randomUUID()}`;
  let archiveBlock: string | undefined;
  const owner = `github:${crypto.randomUUID()}`;
  const volumes = new Set<string>();
  const pods = new Map<string, { uid: string; ready: boolean; terminating: boolean }>();
  const executor: Executor = {
    async ensureVolume(id) { volumes.add(id); },
    async getPod(id) { return pods.get(id); },
    async createPod(id) { pods.set(id, { uid: crypto.randomUUID(), ready: true, terminating: false }); },
    async stopPod(id) { const pod = pods.get(id); if (pod) pod.terminating = true; },
    async checkWorkspaceForArchive() { return archiveBlock; },
    async archiveSession(id) { volumes.delete(id); return true; },
  };
  const service = new Sessions(db, environment, executor, async () => ({ env: {} }));
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "014_session_failure_code.sql", "020_board_lanes.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await service.initialize(1);
    const requestId = crypto.randomUUID();
    const repository = { url: "https://github.com/example/repo.git", defaultBranch: "release/next" };
    const session = await service.create(requestId, "Retention smoke", owner, repository);
    expect(session.default_branch).toBe("release/next");
    expect((await service.create(requestId, "Retention smoke", owner, repository)).id).toBe(session.id);
    await expect(service.create(requestId, "Retention smoke", owner, { ...repository, defaultBranch: "main" }))
      .rejects.toMatchObject({ status: 409 });
    await service.reconcile();
    await service.reconcile();
    await service.change(session.id, "stop", owner);
    await service.reconcile();
    pods.delete(session.id);
    await service.reconcile();
    const pullRequest = await service.createPullRequest(session.id, owner, async () => ({
      number: 42, url: "https://github.com/example/repo/pull/42",
    }));
    expect(pullRequest).toMatchObject({ github_pr_number: 42, state: "stopped" });
    expect(await service.archiveExpiredPullRequests(new Date(Date.now() + 23 * 60 * 60 * 1000))).toHaveLength(0);

    await service.change(session.id, "resume", owner);
    await service.reconcile();
    await service.reconcile();
    await service.change(session.id, "stop", owner);
    await service.reconcile();
    pods.delete(session.id);
    await service.reconcile();
    expect(await service.archiveExpiredPullRequests(new Date(Date.now() + 48 * 60 * 60 * 1000))).toHaveLength(0);
    await db`UPDATE harness_sessions SET last_resumed_at = NULL WHERE id = ${session.id}`;

    await service.recordActivity(session.id, owner);
    expect(await service.archiveExpiredPullRequests(new Date(Date.now() + 23 * 60 * 60 * 1000))).toHaveLength(0);
    expect(await service.archiveExpiredPullRequests(new Date(Date.now() + 25 * 60 * 60 * 1000))).toHaveLength(0);
    await service.saveTranscript(session.id, owner, [{ info: { role: "assistant" }, parts: [{ type: "text", text: "done" }] }]);
    archiveBlock = "Há alterações locais.";
    expect(await service.archiveExpiredPullRequests(new Date(Date.now() + 25 * 60 * 60 * 1000))).toHaveLength(0);
    await service.reconcile();
    expect(await service.get(session.id, owner)).toMatchObject({
      state: "stopped", last_error: expect.stringContaining("Há alterações locais."),
    });
    expect(volumes.has(session.id)).toBe(true);
    archiveBlock = undefined;
    const expired = await service.archiveExpiredPullRequests(new Date(Date.now() + 25 * 60 * 60 * 1000));
    expect(expired.map(({ id, state }) => ({ id, state }))).toEqual([
      { id: session.id, state: "archiving" },
    ]);
    await service.reconcile();
    expect((await service.get(session.id, owner)).state).toBe("archived");
    expect(volumes.has(session.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("blocks manual archive while repository work is not safely published", async () => {
  const db = new SQL(testUrl!);
  const environment = `archive-safety-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const volumes = new Set<string>();
  const pods = new Map<string, { uid: string; ready: boolean; terminating: boolean }>();
  let unsafeReason: string | undefined = "Local or untracked changes remain in the workspace.";
  const executor: Executor = {
    async ensureVolume(id) { volumes.add(id); },
    async getPod(id) { return pods.get(id); },
    async createPod(id) { pods.set(id, { uid: crypto.randomUUID(), ready: true, terminating: false }); },
    async stopPod(id) { const pod = pods.get(id); if (pod) pod.terminating = true; },
    async checkWorkspaceForArchive() { return unsafeReason; },
    async archiveSession(id) { volumes.delete(id); return true; },
  };
  const service = new Sessions(db, environment, executor, async () => ({ env: { HARNESS_GITHUB_TOKEN: "test-only" } }));
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "014_session_failure_code.sql", "020_board_lanes.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await service.initialize(1);
    const session = await service.create(crypto.randomUUID(), "Workspace safety", owner, {
      url: "https://github.com/example/repo.git", defaultBranch: "main",
    });
    await service.reconcile();
    await service.reconcile();
    await service.change(session.id, "stop", owner);
    await service.reconcile();
    pods.delete(session.id);
    await service.reconcile();
    await service.saveTranscript(session.id, owner, [{ info: { role: "assistant" }, parts: [{ type: "text", text: "saved" }] }]);

    await expect(service.archive(session.id, owner)).rejects.toMatchObject({
      status: 409, message: expect.stringContaining("Local or untracked changes"),
    });
    expect((await service.get(session.id, owner)).state).toBe("stopped");
    expect(volumes.has(session.id)).toBe(true);

    unsafeReason = "The workspace contains commits not published to the remote branch.";
    await expect(service.archive(session.id, owner)).rejects.toMatchObject({
      status: 409, message: expect.stringContaining("not published to the remote branch"),
    });
    expect((await service.get(session.id, owner)).state).toBe("stopped");
    expect(volumes.has(session.id)).toBe(true);

    unsafeReason = undefined;
    expect((await service.archive(session.id, owner)).state).toBe("archiving");
    await service.reconcile();
    expect((await service.get(session.id, owner)).state).toBe("archived");
    expect(volumes.has(session.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("captures the transcript on stop and fails a start that never becomes ready", async () => {
  const db = new SQL(testUrl!);
  const environment = `capture-${crypto.randomUUID()}`;
  const owner = "local";
  const pods = new Map<string, { uid: string; ready: boolean; terminating: boolean; createdAt?: string; notReadySince?: string; restartCount?: number; waitingReason?: string }>();
  const captured: string[] = [];
  const executor: Executor = {
    async ensureVolume() {},
    async getPod(id) { return pods.get(id); },
    async createPod(id) { pods.set(id, { uid: crypto.randomUUID(), ready: true, terminating: false }); },
    async stopPod(id) { const pod = pods.get(id); if (pod) pod.terminating = true; },
    async checkWorkspaceForArchive() { return undefined; },
    async archiveSession() { return true; },
  };
  const service = new Sessions(db, environment, executor, undefined, async session => {
    captured.push(session.id);
    return [{ info: { role: "user" }, parts: [{ type: "text", text: "captured-on-stop" }, { type: "text", text: "token ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789" }] }];
  });
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "014_session_failure_code.sql", "020_board_lanes.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await service.initialize(2);
    const first = await service.create(crypto.randomUUID(), "Capture", owner);
    await service.reconcile();
    await service.reconcile();
    expect((await service.get(first.id, owner)).state).toBe("running");
    await service.change(first.id, "stop", owner);
    await service.reconcile();
    expect(captured).toEqual([first.id]);
    expect(await service.readTranscript(first.id, owner)).toEqual([
      { info: { role: "user" }, parts: [{ type: "text", text: "captured-on-stop" }, { type: "text", text: "token [REDACTED]" }] },
    ]);
    pods.delete(first.id);
    await service.reconcile();
    expect((await service.archive(first.id, owner)).state).toBe("archiving");

    // A pod that never becomes ready times out back to stopped with an error.
    // Creating without a title is allowed: the placeholder is adopted later.
    const second = await service.create(crypto.randomUUID(), "", owner);
    expect(second.title).toBe(untitledSessionTitle);
    await service.reconcile();
    const pod = pods.get(second.id)!;
    pod.ready = false;
    pod.createdAt = new Date(Date.now() - 11 * 60_000).toISOString();
    await service.reconcile();
    const timedOut = await service.get(second.id, owner);
    expect(timedOut.state).toBe("stopped");
    expect(timedOut.last_error).toContain("10 minutos");
    expect(timedOut.failure_code).toBe("timeout");

    // A pod running for hours whose container restarts is not a slow start: it waits to be Ready again.
    const third = await service.create(crypto.randomUUID(), "Long work", owner);
    await service.reconcile();
    const longPod = pods.get(third.id)!;
    longPod.createdAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    await service.reconcile();
    expect((await service.get(third.id, owner)).state).toBe("running");
    Object.assign(longPod, { ready: false, notReadySince: new Date(Date.now() - 20_000).toISOString() });
    await service.reconcile();
    expect((await service.get(third.id, owner)).state).toBe("starting");
    expect(longPod.terminating).toBe(false);
    // …but still stops once it has been unavailable past the timeout.
    longPod.notReadySince = new Date(Date.now() - 11 * 60_000).toISOString();
    await service.reconcile();
    const lost = await service.get(third.id, owner);
    expect(lost.failure_code).toBe("timeout");
    expect(lost.last_error).toContain("indisponível por 10 minutos");

    // A container that crashes again after every probe pass keeps resetting the clock: stop it by restarts.
    const fourth = await service.create(crypto.randomUUID(), "Crash loop", owner);
    await service.reconcile();
    const flapping = pods.get(fourth.id)!;
    Object.assign(flapping, { ready: false, notReadySince: new Date(Date.now() - 5_000).toISOString(), restartCount: 4, waitingReason: "CrashLoopBackOff" });
    await service.reconcile();
    expect((await service.get(fourth.id, owner)).state).toBe("starting");
    flapping.restartCount = 5;
    await service.reconcile();
    const crashed = await service.get(fourth.id, owner);
    expect(crashed.state).toBe("stopped");
    expect(crashed.failure_code).toBe("provisioning");
    expect(crashed.last_error).toContain("CrashLoopBackOff");
    await service.renameGeneratedTitle(second.id, owner, "Fix the checkout flow");
    expect((await service.get(second.id, owner)).title).toBe("Fix the checkout flow");
    await service.renameGeneratedTitle(second.id, owner, "Something else");
    expect((await service.get(second.id, owner)).title).toBe("Fix the checkout flow");
    // …and can be archived without any transcript ever being captured.
    expect((await service.archive(second.id, owner)).state).toBe("archiving");
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db.close();
  }
}, 15000);
