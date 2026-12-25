import { SQL } from "bun";
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { LaneSyncService } from "../src/server/lanes";
import { Sessions, type Executor } from "../src/server/sessions";
import { laneOfSession } from "../src/shared/lanes";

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

test.skipIf(!testUrl)("an imported issue follows its run to review instead of snapping back to backlog", async () => {
  const db = new SQL(testUrl!);
  const environment = `lanes-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, executor);
  const repo = "https://github.com/o/r.git";
  const issue = { id: "1", number: 7, title: "Corrigir login", body: null, state: "open" as const, labels: ["status:todo"],
    url: "https://github.com/o/r/issues/7", createdAt: "", updatedAt: "" };
  const lanes = new LaneSyncService({
    store: { read: async () => ({ enabled: true, labels: {}, ignored: {} }), save: async () => {}, enabledOwners: async () => [owner] },
    sessions: {
      list: who => sessions.list(who),
      setIssueLane: (id, who, lane) => sessions.setIssueLane(id, who, lane),
      setBoardLane: (id, who, lane, onlyIfStopped) => sessions.setBoardLane(id, who, lane, onlyIfStopped),
      importIssue: (who, input) => sessions.importIssue(who, input),
    },
    issues: {
      repositoryIssueSource: async () => "github",
      listRepositoryIssues: async () => [issue],
      updateRepositoryIssueLabels: async (_o, _r, _n, change) => {
        issue.labels = [...issue.labels.filter(label => !change.remove.includes(label)), ...change.add];
      },
      ensureRepositoryLabels: async () => {},
    },
  });
  try {
    await migrate(db);
    await sessions.initialize(5);
    // Another session in the repository makes it known to the sync, which then imports the labelled issue.
    await sessions.create(crypto.randomUUID(), "Outra", owner, { url: repo, defaultBranch: "main" });
    await lanes.syncOwner(owner);
    const imported = (await sessions.list(owner)).sessions.find(session => session.issue_url === issue.url);
    expect(imported).toMatchObject({ issue_url: issue.url, board_lane: "backlog" });

    await sessions.change(imported!.id, "resume", owner);
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod' WHERE id = ${imported!.id}`;
    await lanes.syncOwner(owner);
    expect(issue.labels).toEqual(["status:in-progress"]);

    // The agent finished and the PR was opened.
    await db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL, github_pr_number = 12,
      github_pr_url = 'https://github.com/o/r/pull/12' WHERE id = ${imported!.id}`;
    await lanes.syncOwner(owner);
    const finished = await sessions.get(imported!.id, owner);
    expect(laneOfSession(finished, "open")).toBe("review");
    expect(issue.labels).toEqual(["status:review"]);

    // A sync that listed the card while stopped must not pull a lane onto it after it started running again.
    await sessions.change(imported!.id, "resume", owner);
    expect(await sessions.setBoardLane(imported!.id, owner, "backlog", true)).toMatchObject({ state: "starting", board_lane: null });
    await db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL WHERE id = ${imported!.id}`;

    // A manual move after the run still sticks.
    await sessions.setBoardLane(imported!.id, owner, "blocked");
    await lanes.syncOwner(owner);
    expect(laneOfSession(await sessions.get(imported!.id, owner), "open")).toBe("blocked");
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 15000);

test.skipIf(!testUrl)("a card whose PR was merged moves the issue to done, as on the board, and stops asking", async () => {
  const db = new SQL(testUrl!);
  const environment = `lanes-pr-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, executor);
  const repo = "https://github.com/o/r.git";
  const issue = { id: "1", number: 7, title: "Corrigir login", body: null, state: "open" as const, labels: ["status:in-progress"],
    url: "https://github.com/o/r/issues/7", createdAt: "", updatedAt: "" };
  let prState: "open" | "closed" | "merged" = "open";
  let lookups = 0;
  const lanes = new LaneSyncService({
    store: { read: async () => ({ enabled: true, labels: {}, ignored: {} }), save: async () => {}, enabledOwners: async () => [owner] },
    sessions: {
      list: who => sessions.list(who),
      setIssueLane: (id, who, lane) => sessions.setIssueLane(id, who, lane),
      setBoardLane: (id, who, lane, onlyIfStopped) => sessions.setBoardLane(id, who, lane, onlyIfStopped),
      importIssue: (who, input) => sessions.importIssue(who, input),
    },
    issues: {
      repositoryIssueSource: async () => "github",
      listRepositoryIssues: async () => [issue],
      updateRepositoryIssueLabels: async (_o, _r, _n, change) => {
        issue.labels = [...issue.labels.filter(label => !change.remove.includes(label)), ...change.add];
      },
      ensureRepositoryLabels: async () => {},
      pullRequestStatus: async () => { lookups++; return { state: prState }; },
    },
  });
  try {
    await migrate(db);
    await sessions.initialize(5);
    const session = await sessions.create(crypto.randomUUID(), "Corrigir login", owner, { url: repo, defaultBranch: "main" });
    // Just after a run that opened a PR: the issue still says in progress.
    await db`UPDATE harness_sessions SET issue_url = ${issue.url}, issue_lane = 'in_progress', state = 'stopped', github_pr_number = 12,
      github_pr_url = 'https://github.com/o/r/pull/12' WHERE id = ${session.id}`;
    await lanes.syncOwner(owner);
    expect(issue.labels).toEqual(["status:review"]);

    // The PR is merged on GitHub: the board shows done, and now the issue does too.
    prState = "merged";
    await lanes.syncOwner(owner); // cached "open" for a few minutes
    (lanes as unknown as { prStates: Map<string, unknown> }).prStates.clear();
    await lanes.syncOwner(owner);
    expect(issue.labels).toEqual(["status:done"]);
    const before = lookups;
    await lanes.syncOwner(owner);
    expect(lookups).toBe(before);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 15000);
