import { expect, test } from "bun:test";
import type { LaneStore, StoredLaneSettings } from "../src/server/lane-store";
import { LaneSyncService, type LaneSession } from "../src/server/lanes";

function session(over: Partial<LaneSession>): LaneSession {
  return {
    id: crypto.randomUUID(),
    title: "Session",
    state: "stopped",
    repository_url: "https://github.com/o/r.git",
    default_branch: "main",
    issue_url: null,
    issue_lane: null,
    board_lane: null,
    last_error: null,
    github_pr_number: null,
    github_pr_url: null,
    ...over,
  };
}

test("syncs every repository of an owner with one settings read and clears stale failures on disable", async () => {
  const owner = "github:1";
  let stored: StoredLaneSettings = { enabled: true, labels: {}, ignored: {} };
  let reads = 0;
  let failing = true;
  const store: LaneStore = {
    async read() { reads++; return structuredClone(stored); },
    async save(_owner, next) { stored = structuredClone(next); },
    async enabledOwners() { return stored.enabled ? [owner] : []; },
  };
  const sessions = [
    session({ repository_url: "https://github.com/o/a.git", issue_url: "https://github.com/o/a/issues/1" }),
    session({ repository_url: "https://github.com/o/b.git", issue_url: "https://github.com/o/b/issues/2" }),
  ];
  const lanes = new LaneSyncService({
    store,
    issues: {
      repositoryIssueSource: async () => "github",
      listRepositoryIssues: async () => {
        if (failing) throw new Error("GitHub API error: 403");
        return [];
      },
      updateRepositoryIssueLabels: async () => {},
      ensureRepositoryLabels: async () => {},
    },
    sessions: {
      list: async () => ({ sessions }),
      setIssueLane: async () => {},
      setBoardLane: async () => { throw new Error("unused"); },
      importIssue: async () => { throw new Error("unused"); },
    },
    errorCooldownMs: 60_000,
  });

  const first = await lanes.syncOwner(owner);
  expect(first.repos).toHaveLength(2);
  expect(first.repos.every(repo => !repo.ok)).toBe(true);
  expect(reads).toBe(1);

  await lanes.update(owner, { enabled: false });
  expect((await lanes.getSettings(owner)).status.repos).toEqual([]);
  expect((await lanes.getSettings(owner)).status.lastSyncAt).toBeNull();
});

test("a failed repository does not strand the account behind a stale queue entry", async () => {
  const owner = "github:1";
  let stored: StoredLaneSettings = { enabled: true, labels: {}, ignored: {} };
  const store: LaneStore = {
    async read() { return structuredClone(stored); },
    async save(_owner, next) { stored = structuredClone(next); },
    async enabledOwners() { return [owner]; },
  };
  let calls = 0;
  const lanes = new LaneSyncService({
    store,
    pollMs: 5,
    issues: {
      repositoryIssueSource: async () => "github",
      listRepositoryIssues: async () => {
        calls++;
        await Bun.sleep(30);
        return [];
      },
      updateRepositoryIssueLabels: async () => {},
      ensureRepositoryLabels: async () => {},
    },
    sessions: {
      list: async () => ({ sessions: [session({ repository_url: "https://github.com/o/a.git" })] }),
      setIssueLane: async () => {},
      setBoardLane: async () => { throw new Error("unused"); },
      importIssue: async () => { throw new Error("unused"); },
    },
  });
  lanes.start();
  try {
    await Bun.sleep(70);
    expect(calls).toBeLessThanOrEqual(3);
  } finally {
    lanes.stop();
  }
});
