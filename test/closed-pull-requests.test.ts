import { expect, test } from "bun:test";
import { ClosedPullRequests, closedPullRequestMessage, pollablePullRequests, publishRefusal } from "../src/server/closed-pull-requests";
import { createPrAutomationGateway } from "../src/server/pr-automation-service";
import type { AutomationSession } from "../src/server/pr-automation";
import type { ProviderSettings } from "../src/server/providers";

test("skips a merged PR for good and a closed one until it is due for a new look", () => {
  let now = 0;
  const closed = new ClosedPullRequests(30 * 60_000, () => now);
  expect(closed.skip("a", 7)).toBe(false);
  closed.record("a", 7, "merged");
  closed.record("b", 8, "closed");
  expect(closed.skip("a", 7)).toBe(true);
  expect(closed.skip("b", 8)).toBe(true);
  now = 31 * 60_000;
  expect(closed.skip("a", 7)).toBe(true);
  expect(closed.skip("b", 8)).toBe(false);
  // Reopened, or the session opened a new PR.
  closed.record("b", 8, "open");
  expect(closed.skip("b", 8)).toBe(false);
  expect(closed.skip("a", 9)).toBe(false);
  closed.retain(["b"]);
  expect(closed.skip("a", 7)).toBe(false);
});

test("explains why automation work is not pushed to a finished PR", () => {
  expect(closedPullRequestMessage("open")).toBeNull();
  expect(closedPullRequestMessage("merged")).toContain("mesclado");
  expect(closedPullRequestMessage("closed")).toContain("fechado");
});

test("the gateway reports each PR state it reads, on GitHub and GitLab", async () => {
  const seen: string[] = [];
  const observe = (session: AutomationSession, state: string) => { seen.push(`${session.prNumber}:${state}`); };
  const base: AutomationSession = { id: "s", owner: "o", title: "T", prUrl: "https://github.com/o/r/pull/7", prNumber: 7, branchName: "b", repositoryUrl: "https://github.com/o/r.git" };
  const providers = (state: string, profile: Record<string, unknown>) => ({
    readFresh: async () => profile,
    pullRequestStatus: async () => ({ state, checks: "success", passed: 1, total: 1, title: "T", url: base.prUrl, headSha: "a".repeat(40) }),
  }) as unknown as ProviderSettings;
  const quiet = (async () => Response.json([])) as unknown as typeof fetch;
  await createPrAutomationGateway(providers("merged", { githubToken: "t" }), quiet, observe).snapshot(base);
  await createPrAutomationGateway(providers("open", { gitlabToken: "g", gitlabBaseUrl: "https://gitlab.example.test" }), quiet, observe)
    .snapshot({ ...base, prNumber: 5, prUrl: "https://gitlab.example.test/g/p/-/merge_requests/5", repositoryUrl: "https://gitlab.example.test/g/p.git" });
  expect(seen).toEqual(["7:merged", "5:open"]);
});

test("the PR loops skip finished PRs and the publish refuses to push onto one", async () => {
  const closed = new ClosedPullRequests();
  const rows = [{ id: "a", prNumber: 7 }, { id: "b", prNumber: 8 }, { id: "c", prNumber: null }];
  expect(pollablePullRequests(rows, closed)).toEqual(rows);
  closed.record("a", 7, "merged");
  expect(pollablePullRequests(rows, closed).map(row => row.id)).toEqual(["b", "c"]);

  const states: Record<number, "open" | "closed" | "merged"> = { 8: "open", 9: "closed" };
  const status = async (n: number) => ({ state: states[n]! });
  expect(await publishRefusal({ mode: "update" }, { id: "b", github_pr_number: 8 }, status, closed)).toBeNull();
  expect(await publishRefusal({ mode: "conflict" }, { id: "d", github_pr_number: 9 }, status, closed)).toContain("fechado");
  expect(closed.skip("d", 9)).toBe(true);
  // Opening a PR, or a status that cannot be read, never blocks the push.
  expect(await publishRefusal({ mode: "create" }, { id: "d", github_pr_number: 9 }, status, closed)).toBeNull();
  expect(await publishRefusal({ mode: "update" }, { id: "e", github_pr_number: 10 }, async () => { throw new Error("offline"); }, closed)).toBeNull();
});
