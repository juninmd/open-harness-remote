import { describe, expect, test } from "bun:test";
import {
  boardCard,
  elapsed,
  filterBoard,
  firstColumnWithCards,
  groupBoard,
  noFilters,
  prNumber,
  type BoardSession,
} from "../src/shared/board";
import { buildInbox } from "../src/server/inbox";

const session = (over: Partial<BoardSession> = {}): BoardSession => ({
  id: crypto.randomUUID(),
  title: "Sessão",
  state: "stopped",
  last_activity_at: "2026-12-17T00:00:00Z",
  ...over,
});

const pr = (over: Partial<{ state: "open" | "closed" | "merged"; checks: "success" | "failure" | "pending" | "none" | "unavailable"; passed: number; total: number }> = {}) => ({
  state: "open" as const,
  checks: "success" as const,
  passed: 3,
  total: 3,
  ...over,
});

describe("boardCard", () => {
  test("puts active lifecycle in execution regardless of a stored lane", () => {
    expect(boardCard(session({ state: "running", board_lane: "done" }))).toMatchObject({
      column: "in_progress",
      activity: { text: "Agente em execução", tone: "live" },
    });
    expect(boardCard(session({ state: "starting" }))?.column).toBe("in_progress");
    expect(boardCard(session({ state: "stopping" }))?.column).toBe("in_progress");
  });

  test("sends failures and closed PRs to Aguardando você, and open PRs to Em revisão", () => {
    expect(boardCard(session({ last_error: "falhou" }))).toMatchObject({
      column: "blocked",
      activity: { text: "Falha na sessão", tone: "alert" },
    });
    expect(boardCard(session({ github_pr_number: 4 }), pr({ state: "closed" }))).toMatchObject({
      column: "blocked",
      activity: { text: "PR fechado" },
    });
    expect(boardCard(session({ github_pr_number: 4 }), pr({ checks: "failure", passed: 1, total: 3 }))).toMatchObject({
      column: "review",
      activity: { text: "CI falhando", tone: "alert" },
    });
    expect(boardCard(session({ github_pr_number: 4 }), pr({ checks: "pending", passed: 1, total: 3 }))?.activity)
      .toEqual({ text: "1/3 checks rodando", tone: "pending" });
    expect(boardCard(session({ github_pr_number: 4 }), pr())?.activity)
      .toEqual({ text: "3/3 checks aprovados", tone: "ok" });
    expect(boardCard(session({ github_pr_number: 4 }), pr({ state: "merged" }))).toMatchObject({
      column: "done",
      activity: { text: "PR integrado" },
    });
  });

  test("falls back to a stored lane and drops archived sessions", () => {
    expect(boardCard(session({ board_lane: "review" }))?.column).toBe("review");
    expect(boardCard(session({ board_lane: "done" }))?.column).toBe("done");
    expect(boardCard(session({}))?.column).toBe("backlog");
    expect(boardCard(session({ state: "archived" }))).toBeNull();
  });
});

describe("board grouping and filters", () => {
  test("groups cards by column ordered by recent activity", () => {
    const old = session({ id: "old", last_error: "x", last_activity_at: "2026-12-16T00:00:00Z" });
    const recent = session({ id: "new", last_error: "y", last_activity_at: "2026-12-17T00:00:00Z" });
    const grouped = groupBoard([old, recent]);
    expect(grouped.blocked.map((card) => card.session.id)).toEqual(["new", "old"]);
    expect(grouped.backlog).toEqual([]);
  });

  test("points phones at the first column that has cards", () => {
    const empty = groupBoard([]);
    expect(firstColumnWithCards(empty)).toBeNull();
    const onlyRunning = groupBoard([session({ id: "run", state: "running" })]);
    expect(onlyRunning.backlog).toEqual([]);
    expect(firstColumnWithCards(onlyRunning)).toBe("in_progress");
    const laterOnly = groupBoard([session({ id: "rev", board_lane: "review" })]);
    expect(firstColumnWithCards(laterOnly)).toBe("review");
  });

  test("filters by search across title/repo/branch/issue and ORs PR filters", () => {
    const none = session({ id: "none", title: "Alfa", repository_url: "https://github.com/o/r.git", issue_url: "https://github.com/o/r/issues/7" });
    const open = session({ id: "open", title: "Beta", github_pr_number: 2, github_pr_url: "https://github.com/o/r/pull/2" });
    const merged = session({ id: "merged", title: "Gama", github_pr_number: 3, github_pr_url: "https://github.com/o/r/pull/3" });
    const columns = groupBoard([none, open, merged], { [open.id]: pr(), [merged.id]: pr({ state: "merged" }) });
    expect(filterBoard(columns, noFilters())).toBe(columns);
    const filtered = filterBoard(columns, { query: "alfa issues/7", pr: new Set() });
    expect(filtered.backlog).toEqual([]);
    expect(filterBoard(columns, { query: "issues/7", pr: new Set() }).backlog.map((card) => card.session.id)).toEqual(["none"]);
    expect(filterBoard(columns, { query: "alfa", pr: new Set() }).backlog.map((card) => card.session.id)).toEqual(["none"]);
    expect(filtered.review).toEqual([]);
    const byPr = filterBoard(columns, { query: "", pr: new Set(["merged", "none"]) });
    expect(byPr.review).toHaveLength(0);
    expect(byPr.done.map((card) => card.session.id)).toEqual(["merged"]);
  });
});

test("elapsed and prNumber helpers", () => {
  const now = Date.parse("2026-12-17T02:00:00Z");
  expect(elapsed("2026-12-17T01:46:00Z", now)).toBe("14 min");
  expect(elapsed("2026-12-16T23:00:00Z", now)).toBe("3 h");
  expect(elapsed("2026-12-14T02:00:00Z", now)).toBe("3 d");
  expect(elapsed("nope", now)).toBe("");
  expect(prNumber("https://github.com/a/b/pull/324")).toBe(324);
  expect(prNumber("https://gitlab.com/a/b/-/merge_requests/9")).toBe(9);
  expect(prNumber(null)).toBeNull();
});

describe("buildInbox", () => {
  test("orders failures first, then waiting sessions, PRs and active runs", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const items = buildInbox([
      { id: "run", title: "Rodando", state: "running", repository_url: "https://github.com/o/r.git", last_activity_at: "2026-12-17T10:00:00Z" },
      { id: "pr", title: "PR", state: "stopped", repository_url: "https://github.com/o/r.git", github_pr_number: 9, github_pr_url: "https://github.com/o/r/pull/9", last_activity_at: "2026-12-17T09:00:00Z" },
      { id: "wait", title: "Parada", state: "stopped", repository_url: "https://github.com/o/r.git", last_activity_at: "2026-12-17T08:00:00Z" },
      { id: "fail", title: "Falha", state: "stopped", last_error: "Pod não subiu", repository_url: "https://github.com/o/r.git", last_activity_at: "2026-12-17T07:00:00Z" },
      { id: "arch", title: "Arquivada", state: "archived" },
    ], { now });
    expect(items.map((item) => item.type)).toEqual(["session_error", "session_waiting", "pr_review", "session_running"]);
    expect(items[0]!.description).toContain("Pod não subiu");
    expect(items[2]!.description).toContain("PR #9");
  });

  test("places pending approvals before failures and other attention items", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const items = buildInbox([
      { id: "run", title: "Rodando", state: "running", pod_uid: "pod-1", repository_url: "https://github.com/o/r.git", last_activity_at: "2026-12-17T10:00:00Z" },
      { id: "fail", title: "Falha", state: "stopped", last_error: "Pod não subiu", repository_url: "https://github.com/o/r.git", last_activity_at: "2026-12-17T11:00:00Z" },
    ], {
      now,
      permissionsBySession: new Map([
        ["run", [{ id: "perm-1", action: "shell", resources: ["git push"] }]],
      ]),
    });
    expect(items[0]).toMatchObject({
      type: "permission",
      severity: "critical",
      sessionId: "run",
      permission: { id: "perm-1", action: "shell", resources: ["git push"] },
    });
    expect(items.map(item => item.type)).toEqual(["permission", "session_error"]);
  });

  test("adds failing lane sync repositories as warnings", () => {
    const items = buildInbox([], {
      laneStatus: {
        running: false,
        lastSyncAt: "2026-12-17T00:00:00Z",
        repos: [{ repository: "https://github.com/o/r.git", name: "o/r", ok: false, error: "403", linked: 0, pulled: 0, pushed: 0, imported: 0 }],
      },
    });
    expect(items[0]).toMatchObject({ type: "lane_sync", severity: "warning", repository: "https://github.com/o/r.git" });
    expect(items[0]!.description).toBe("403");
  });
});
