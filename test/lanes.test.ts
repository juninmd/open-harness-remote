import { describe, expect, test } from "bun:test";
import {
  defaultLaneLabels,
  issueNumberFromUrl,
  labelChange,
  laneFromIssue,
  laneFromLabels,
  laneOfSession,
  laneOfStatus,
  resolveLaneLabels,
  validateLaneLabels,
} from "../src/shared/lanes";
import type { LaneStore, StoredLaneSettings } from "../src/server/lane-store";
import {
  decideLaneSync,
  LaneConfigError,
  type LaneFacts,
  type LaneSession,
  type LaneSyncService as LaneSyncServiceType,
  validateLaneSettingsUpdate,
} from "../src/server/lanes";
import { LaneSyncService } from "../src/server/lanes";
import type { RepositoryIssue } from "../src/server/issues";

const github = defaultLaneLabels("github");

describe("lane labels", () => {
  test("uses plain labels on GitHub and exclusive scoped labels on GitLab", () => {
    expect(github).toEqual({
      backlog: "status:todo",
      in_progress: "status:in-progress",
      blocked: "status:blocked",
      review: "status:review",
      done: "status:done",
    });
    expect(defaultLaneLabels("gitlab").review).toBe("status::review");
  });

  test("lets the operator rename single lanes and ignores blank overrides", () => {
    const map = resolveLaneLabels("github", { review: " In QA ", done: "  " });
    expect(map.review).toBe("In QA");
    expect(map.done).toBe("status:done");
    expect(map.backlog).toBe("status:todo");
  });

  test("maps statuses to lanes, reads labels case-insensitively and picks the furthest lane", () => {
    expect(laneOfStatus("in_progress")).toBe("in_progress");
    expect(laneOfStatus("failed")).toBe("blocked");
    expect(laneOfStatus("scheduled")).toBeNull();
    expect(laneFromLabels(["bug", "Status:Review"], github)).toBe("review");
    expect(laneFromLabels(["bug"], github)).toBeNull();
    expect(laneFromLabels(["status:todo", "status:in-progress"], github)).toBe("in_progress");
    expect(laneFromLabels(["status:done", "status:todo"], github)).toBe("done");
  });

  test("counts a closed issue without a lane label as done", () => {
    expect(laneFromIssue({ labels: [], state: "closed" }, github)).toBe("done");
    expect(laneFromIssue({ labels: [], state: "open" }, github)).toBeNull();
    expect(laneFromIssue({ labels: ["status:review"], state: "closed" }, github)).toBe("review");
  });

  test("changes only lane labels when moving an issue", () => {
    expect(labelChange(["bug", "status:todo"], github, "review")).toEqual({
      add: ["status:review"],
      remove: ["status:todo"],
    });
    expect(labelChange(["bug", "status:review"], github, "review")).toEqual({ add: [], remove: [] });
    expect(labelChange([], github, "done")).toEqual({ add: ["status:done"], remove: [] });
  });

  test("rejects labels that cannot work as lanes", () => {
    expect(validateLaneLabels({ review: "a", done: "A" }, "github")).toContain("mesmo label");
    expect(validateLaneLabels({ review: "a,b" }, "github")).toContain("vírgula");
    expect(validateLaneLabels({ review: "x".repeat(51) }, "github")).toContain("excede");
    expect(validateLaneLabels({ review: "QA", done: "Shipped" }, "github")).toBeNull();
    expect(validateLaneLabels({ review: "status:todo" }, "github")).toContain("mesmo label");
    expect(validateLaneLabels({ review: "status:todo" }, "gitlab")).toBeNull();
  });

  test("finds the issue number in GitHub and GitLab URLs", () => {
    expect(issueNumberFromUrl("https://github.com/o/r/issues/12")).toBe(12);
    expect(issueNumberFromUrl("https://gitlab.com/g/sub/p/-/issues/7#note_1")).toBe(7);
    expect(issueNumberFromUrl("https://github.com/o/r/pull/12")).toBeNull();
    expect(issueNumberFromUrl(null)).toBeNull();
  });

  test("derives a session's lane from lifecycle, PR and stored overrides", () => {
    expect(laneOfSession({ state: "running", board_lane: "done" })).toBe("in_progress");
    expect(laneOfSession({ state: "stopped", board_lane: "review", last_error: "x" })).toBe("review");
    expect(laneOfSession({ state: "stopped", github_pr_number: 3 })).toBe("review");
    expect(laneOfSession({ state: "stopped" }, "merged")).toBe("done");
    expect(laneOfSession({ state: "stopped" }, "closed")).toBe("blocked");
    expect(laneOfSession({ state: "stopped", last_error: "falhou" })).toBe("blocked");
    expect(laneOfSession({ state: "archived" })).toBeNull();
  });

  test("validates PUT /api/lanes bodies strictly", () => {
    expect(validateLaneSettingsUpdate({ enabled: true, labels: { review: " QA " } })).toEqual({
      enabled: true,
      labels: { review: " QA " },
    });
    expect(() => validateLaneSettingsUpdate({ enabled: "yes" })).toThrow(LaneConfigError);
    expect(() => validateLaneSettingsUpdate({ labels: { unknown: "x" } })).toThrow(LaneConfigError);
    expect(() => validateLaneSettingsUpdate({ extra: true })).toThrow(LaneConfigError);
  });
});

const facts = (over: Partial<LaneFacts>): LaneFacts => ({
  local: "backlog",
  synced: "backlog",
  remote: "backlog",
  busy: false,
  preferLocal: false,
  ...over,
});

describe("decideLaneSync", () => {
  test("does nothing when everything agrees or the card is outside the lanes", () => {
    expect(decideLaneSync(facts({}))).toEqual({ kind: "none" });
    expect(decideLaneSync(facts({ local: null, remote: "done" }))).toEqual({ kind: "none" });
  });

  test("pushes a card moved by the operator and pulls an issue relabelled remotely", () => {
    expect(decideLaneSync(facts({ local: "review" }))).toEqual({ kind: "push", lane: "review" });
    expect(decideLaneSync(facts({ remote: "in_progress" }))).toEqual({ kind: "pull", lane: "in_progress" });
  });

  test("lets the issue win unless the card was just moved or a session is busy", () => {
    expect(decideLaneSync(facts({ local: "review", remote: "done" }))).toEqual({ kind: "pull", lane: "done" });
    expect(decideLaneSync(facts({ local: "review", remote: "done", preferLocal: true }))).toEqual({ kind: "push", lane: "review" });
    expect(decideLaneSync(facts({ local: "in_progress", remote: "done", busy: true }))).toEqual({ kind: "push", lane: "in_progress" });
    expect(decideLaneSync(facts({ local: "backlog", remote: "done", busy: true }))).toEqual({ kind: "none" });
  });

  test("settles agreement and restores a stripped label", () => {
    expect(decideLaneSync(facts({ local: "review", remote: "review" }))).toEqual({ kind: "settle", lane: "review" });
    expect(decideLaneSync(facts({ remote: null }))).toEqual({ kind: "push", lane: "backlog" });
  });

  test("first contact adopts the issue's lane, or labels an unlabelled issue, without disturbing busy work", () => {
    expect(decideLaneSync(facts({ synced: null, local: "backlog", remote: "review" }))).toEqual({ kind: "pull", lane: "review" });
    expect(decideLaneSync(facts({ synced: null, local: "review", remote: null }))).toEqual({ kind: "push", lane: "review" });
    expect(decideLaneSync(facts({ synced: null, local: "in_progress", remote: "backlog", busy: true }))).toEqual({ kind: "push", lane: "in_progress" });
    expect(decideLaneSync(facts({ synced: null, local: "done", remote: "done" }))).toEqual({ kind: "settle", lane: "done" });
  });
});

function issue(number: number, labels: string[], over: Partial<RepositoryIssue> = {}): RepositoryIssue {
  return {
    id: String(number),
    number,
    title: `Issue ${number}`,
    body: `Body ${number}`,
    state: "open",
    labels,
    url: `https://github.com/o/r/issues/${number}`,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function setup(initial: RepositoryIssue[] = []) {
  const owner = "github:1";
  let stored: StoredLaneSettings = { enabled: false, labels: {}, ignored: {} };
  const store: LaneStore = {
    async read() { return structuredClone(stored); },
    async save(_owner, next) { stored = structuredClone(next); },
    async enabledOwners() { return stored.enabled ? [owner] : []; },
  };
  const issues = initial;
  const sessions: LaneSession[] = [];
  const calls = {
    labels: [] as { number: number; add: string[]; remove: string[] }[],
    ensured: [] as string[][],
    listed: 0,
  };
  const states = new Set<string>();
  const provider = {
    repositoryIssueSource: async () => "github" as const,
    listRepositoryIssues: async () => {
      calls.listed++;
      return structuredClone(issues);
    },
    updateRepositoryIssueLabels: async (_owner: string, _repo: string, number: number, change: { add: string[]; remove: string[] }) => {
      calls.labels.push({ number, ...change });
      const target = issues.find((entry) => entry.number === number);
      if (target) target.labels = [...target.labels.filter((label) => !change.remove.includes(label)), ...change.add];
    },
    ensureRepositoryLabels: async (_owner: string, _repo: string, labels: { name: string }[]) => {
      calls.ensured.push(labels.map((label) => label.name));
    },
  };
  const link = (number: number, over: Partial<LaneSession> = {}): LaneSession => {
    const session: LaneSession = {
      id: crypto.randomUUID(),
      title: `Session ${number}`,
      state: "stopped",
      repository_url: "https://github.com/o/r.git",
      default_branch: "main",
      issue_url: `https://github.com/o/r/issues/${number}`,
      issue_lane: null,
      board_lane: null,
      last_error: null,
      github_pr_number: null,
      github_pr_url: null,
      ...over,
    };
    sessions.push(session);
    return session;
  };
  const lanes = new LaneSyncService({
    store,
    issues: provider,
    sessions: {
      async list() { return { sessions: structuredClone(sessions) }; },
      async setIssueLane(id, _owner, lane) {
        const found = sessions.find((entry) => entry.id === id);
        if (found) found.issue_lane = lane;
      },
      async setBoardLane(id, _owner, lane, onlyIfStopped) {
        const found = sessions.find((entry) => entry.id === id);
        if (!found) throw new Error("missing");
        if (onlyIfStopped && found.state !== "stopped") return found;
        found.board_lane = lane;
        return found;
      },
      async importIssue(_owner, input) {
        const existing = sessions.find((entry) => entry.issue_url === input.issueUrl && entry.state !== "archived");
        if (existing) return { session: existing, created: false };
        const id = crypto.randomUUID();
        const session: LaneSession = {
          id,
          title: input.title,
          state: "stopped",
          repository_url: input.repositoryUrl,
          default_branch: input.defaultBranch,
          issue_url: input.issueUrl,
          issue_lane: input.lane,
          board_lane: input.lane,
          last_error: null,
          github_pr_number: null,
          github_pr_url: null,
        };
        sessions.push(session);
        return { session, created: true };
      },
    },
    debounceMs: 5,
    pollMs: 1_000_000,
  });
  return {
    owner, lanes, store, get stored() { return stored; }, set stored(next) { stored = next; },
    issues, sessions, calls, link, states,
  };
}

describe("LaneSyncService", () => {
  test("never calls the provider while disabled", async () => {
    const env = setup([issue(1, [])]);
    env.link(1);
    await env.lanes.syncOwner(env.owner);
    expect(env.calls.listed).toBe(0);
  });

  test("labels linked issues, creates the lane labels and remembers agreement", async () => {
    const env = setup([issue(1, ["bug"])]);
    const session = env.link(1, { board_lane: "review" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    const status = await env.lanes.syncOwner(env.owner);
    expect(status.repos[0]).toMatchObject({ ok: true, linked: 1, pushed: 1, pulled: 0 });
    expect(env.calls.labels).toEqual([{ number: 1, add: ["status:review"], remove: [] }]);
    expect(env.calls.ensured[0]).toEqual(["status:todo", "status:in-progress", "status:blocked", "status:review", "status:done"]);
    expect(session.issue_lane).toBe("review");
  });

  test("moves the card when somebody relabels the issue", async () => {
    const env = setup([issue(1, ["status:todo"])]);
    const session = env.link(1, { board_lane: "backlog" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    await env.lanes.syncOwner(env.owner);
    expect(session.issue_lane).toBe("backlog");

    env.issues[0]!.labels = ["status:in-progress"];
    const status = await env.lanes.syncOwner(env.owner);
    expect(session.board_lane).toBe("in_progress");
    expect(session.issue_lane).toBe("in_progress");
    expect(status.repos[0]?.pulled).toBe(1);
  });

  test("relabels the issue when the card is moved, replacing the old lane", async () => {
    const env = setup([issue(1, ["status:todo", "bug"])]);
    const session = env.link(1, { board_lane: "backlog" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    await env.lanes.syncOwner(env.owner);
    env.calls.labels.length = 0;
    session.board_lane = "review";
    await env.lanes.syncOwner(env.owner);
    expect(env.calls.labels).toEqual([{ number: 1, add: ["status:review"], remove: ["status:todo"] }]);
    expect(env.issues[0]!.labels.sort()).toEqual(["bug", "status:review"]);
  });

  test("does not move a card while the session is busy, then applies the remote change after it stops", async () => {
    const env = setup([issue(1, ["status:in-progress"])]);
    const session = env.link(1, { state: "running", board_lane: "in_progress", issue_lane: "in_progress" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    await env.lanes.syncOwner(env.owner);
    env.issues[0]!.labels = ["status:done"];
    await env.lanes.syncOwner(env.owner);
    expect(session.board_lane).toBe("in_progress");

    session.state = "stopped";
    await env.lanes.syncOwner(env.owner);
    expect(session.board_lane).toBe("done");
  });

  test("imports open issues that carry a lane label as dormant sessions, once, never archived ones", async () => {
    const env = setup([
      issue(5, ["status:review", "bug"]),
      issue(6, ["bug"]),
      issue(7, ["status:done"], { state: "closed" }),
    ]);
    env.stored = { enabled: true, labels: {}, ignored: {} };
    // A repository appears on the sync once the account has a session in it.
    env.link(1, { issue_url: null });
    const status = await env.lanes.syncOwner(env.owner);
    expect(status.repos[0]?.imported).toBe(1);
    const imported = env.sessions.filter((entry) => entry.issue_url);
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      title: "Issue 5",
      state: "stopped",
      board_lane: "review",
      issue_lane: "review",
    });
    await env.lanes.syncOwner(env.owner);
    expect(env.sessions.filter((entry) => entry.issue_url)).toHaveLength(1);
  });

  test("forgets an archived linked session: remembers the issue and strips lane labels", async () => {
    const env = setup([issue(1, ["status:review"])]);
    const session = env.link(1, { board_lane: "review", issue_lane: "review" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    await env.lanes.syncOwner(env.owner);
    env.calls.labels.length = 0;
    session.state = "archived";
    await env.lanes.forget(env.owner, session);
    expect(env.calls.labels[0]).toEqual({ number: 1, add: [], remove: ["status:todo", "status:in-progress", "status:blocked", "status:review", "status:done"] });
    expect(env.stored.ignored["https://github.com/o/r.git"]).toEqual([1]);
  });

  test("uses custom label names, validates them and reports missing tokens", async () => {
    const env = setup([issue(1, ["QA"])]);
    const session = env.link(1);
    const saved = await env.lanes.update(env.owner, { enabled: true, labels: { review: "QA" } });
    expect(saved.overrides).toEqual({ review: "QA" });
    await env.lanes.syncOwner(env.owner);
    expect(session.board_lane).toBe("review");
    expect(env.issues[0]!.labels).toEqual(["QA"]);
    await expect(env.lanes.update(env.owner, { labels: { review: "x", done: "X" } })).rejects.toBeInstanceOf(LaneConfigError);

    const denied = setup();
    await denied.lanes.update(denied.owner, { enabled: true });
    denied.link(1);
    const failed = {
      ...denied,
      lanes: new LaneSyncService({
        store: denied.store,
        issues: {
          repositoryIssueSource: async () => "github" as const,
          listRepositoryIssues: async () => { throw new Error("Configure um token GitHub para sincronizar issues."); },
          updateRepositoryIssueLabels: async () => {},
          ensureRepositoryLabels: async () => {},
        },
        sessions: {
          list: async () => ({ sessions: [] }),
          setIssueLane: async () => {},
          setBoardLane: async () => { throw new Error("unused"); },
          importIssue: async () => { throw new Error("unused"); },
        },
        errorCooldownMs: 60_000,
      }),
    };
    const status = await failed.lanes.syncOwner(denied.owner);
    expect(status.repos).toEqual([]);
  });

  test("pauses a failing repository instead of hammering the provider", async () => {
    const env = setup([issue(1, [])]);
    env.link(1);
    env.stored = { enabled: true, labels: {}, ignored: {} };
    let calls = 0;
    const lanes = new LaneSyncService({
      store: env.store,
      issues: {
        repositoryIssueSource: async () => "github",
        listRepositoryIssues: async () => {
          calls++;
          throw new Error("GitHub API error: 403");
        },
        updateRepositoryIssueLabels: async () => {},
        ensureRepositoryLabels: async () => {},
      },
      sessions: {
        list: async () => ({ sessions: env.sessions }),
        setIssueLane: async () => {},
        setBoardLane: async () => { throw new Error("unused"); },
        importIssue: async () => { throw new Error("unused"); },
      },
      errorCooldownMs: 60_000,
    });
    const first = await lanes.syncOwner(env.owner);
    expect(first.repos[0]).toMatchObject({ ok: false, error: "GitHub API error: 403" });
    const second = await lanes.syncOwner(env.owner);
    expect(calls).toBe(1);
    expect(second.repos[0]?.error).toContain("Pausado");
  });

  test("nudges a moved card and syncs shortly after", async () => {
    const env = setup([issue(1, ["status:todo"])]);
    const session = env.link(1, { board_lane: "backlog" });
    env.stored = { enabled: true, labels: {}, ignored: {} };
    await env.lanes.syncOwner(env.owner);
    env.calls.labels.length = 0;
    session.board_lane = "done";
    await env.lanes.nudge(env.owner, session);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(env.calls.labels.map((entry) => entry.add)).toEqual([["status:done"]]);
    expect(session.issue_lane).toBe("done");
  });
});

// Keep the type import referenced when checking this file in isolation.
export type _LaneSyncServiceType = LaneSyncServiceType;
