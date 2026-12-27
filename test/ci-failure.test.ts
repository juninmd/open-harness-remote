import { describe, expect, test } from "bun:test";
import { CI_LOG_BUDGET, githubCiFailure, gitlabCiFailure } from "../src/server/ci-failure";
import { excerptLog, readLogTail } from "../src/server/ci-log";
import type { CiRun } from "../src/server/ci-monitor";

const sha = "a".repeat(40);
const run: CiRun = { id: "9", name: "CI", status: "failure", url: "u" };
const api = (routes: Record<string, unknown>) => (async (input: string | URL | Request) => {
  const key = Object.keys(routes).find(part => String(input).includes(part));
  if (!key) return new Response("", { status: 404 });
  const value = routes[key];
  return value instanceof Response ? value : typeof value === "string" ? new Response(value) : Response.json(value);
}) as unknown as typeof fetch;

describe("CI log excerpt", () => {
  test("keeps the error with its context and drops timestamps, colours, noise and post-job cleanup", () => {
    const log = [
      ...Array.from({ length: 500 }, (_, index) => `2026-01-01T00:00:00.0000000Z step ${index}`),
      "2026-01-01T00:00:01.0000000Z \x1b[31merror: expected 2, received 3\x1b[0m",
      "2026-01-01T00:00:01.0000000Z     at total (cart.ts:12)",
      "2026-01-01T00:00:02.0000000Z ##[error]Process completed with exit code 1.",
      "2026-01-01T00:00:03.0000000Z Post job cleanup.",
    ].join("\n");
    const text = excerptLog(log, 500);
    expect(text).toContain("error: expected 2, received 3");
    expect(text).toContain("cart.ts:12");
    expect(text).toContain("step 499");
    expect(text).not.toContain("step 1\n");
    expect(text).not.toMatch(/\x1b|2026-01|cleanup/);
    expect(text.length).toBeLessThanOrEqual(500);
  });

  test("shows the failing step, not its echoed script nor passing tests that mention errors", () => {
    const text = excerptLog([
      "##[group]Run bun install", "bun install", "##[endgroup]", "error: a warning of an earlier step",
      "##[group]Run bun test", 'echo "::error::the suite failed"', "##[endgroup]",
      "(pass) shows an error to the user", "Expected: 2", "Received: 3", "(fail) sums the cart",
      ...Array.from({ length: 200 }, (_, index) => `(pass) case ${index} handles error ${index}`),
      "##[error]Process completed with exit code 1.",
    ].join("\n"), 300);
    expect(text).toContain("Expected: 2\nReceived: 3\n(fail) sums the cart");
    expect(text).toContain("##[error]Process completed");
    expect(text).not.toMatch(/::error::|earlier step|bun install/);
  });

  test("keeps the end of a log without a recognisable error and handles an empty one", () => {
    expect(excerptLog(Array.from({ length: 300 }, (_, index) => `line ${index}`).join("\n"), 100)).toContain("line 299");
    expect(excerptLog("", 100)).toBe("");
  });

  test("redacts credentials and reads only the tail of a huge log", async () => {
    expect(excerptLog(`error: Bearer ${"placeholder".repeat(3)}`, 200)).not.toContain("placeholder");
    expect(await readLogTail(new Response(`${"a".repeat(5000)}END`), 10)).toBe("aaaaaaaEND");
  });
});

describe("why CI failed", () => {
  test("a job that never started because of billing is blocked, not a code problem", async () => {
    const failure = await githubCiFailure("o/r", sha, [run], "tok", api({
      "/actions/runs/9/jobs": { jobs: [{ id: 5, name: "test", conclusion: "failure", steps: [] }] },
      "/check-runs/5/annotations": [{ path: ".github", message: "The job was not started because recent account payments have failed or your spending limit needs to be increased." }],
      "/check-runs?": { check_runs: [{ id: 5, name: "test", conclusion: "failure", app: { slug: "github-actions" }, output: { annotations_count: 1 } }] },
    }));
    expect(failure.kind).toBe("blocked");
    expect(failure.text).toContain("recent account payments have failed");
  });

  test("the same words in a log or in another app's check are still a code problem", async () => {
    const failure = await githubCiFailure("o/r", sha, [run], "tok", api({
      "/actions/runs/9/jobs": { jobs: [{ id: 5, name: "test", conclusion: "failure", steps: [{ name: "unit", conclusion: "failure" }] }] },
      "/actions/jobs/5/logs": "error: spending limit test failed",
      "/check-runs?": { check_runs: [{ id: 6, name: "billing-app", conclusion: "failure", app: { slug: "other" }, output: { summary: "spending limit rule broken" } }] },
    }));
    expect(failure.kind).toBe("code");
    expect(failure.text).toContain("step: unit");
    expect(failure.text).toContain("spending limit rule broken");
  });

  test("falls back to annotations when the token cannot read Actions, and says when there is nothing", async () => {
    const failure = await githubCiFailure("o/r", sha, [], "tok", api({
      "/check-runs?": { check_runs: [{ id: 5, name: "types", conclusion: "failure", output: { annotations_count: 1 } }] },
      "/check-runs/5/annotations": [{ path: "src/a.ts", start_line: 4, message: "Type 'x' is not assignable" }],
    }));
    expect(failure).toEqual({ kind: "code", text: "Job: types\nsrc/a.ts:4 Type 'x' is not assignable" });
    expect(await githubCiFailure("o/r", sha, [], "tok", api({}))).toEqual({ kind: "unreadable", text: "" });
  });

  test("several long logs share the budget, and an outage is an error rather than an empty answer", async () => {
    const jobs = [1, 2, 3, 4].map(id => ({ id, name: `job-${id}`, conclusion: "failure", steps: [{ name: "s", conclusion: "failure" }] }));
    const failure = await githubCiFailure("o/r", sha, [run], "tok", (async (input: string | URL | Request) =>
      String(input).includes("/jobs?") ? Response.json({ jobs })
        : String(input).endsWith("/logs") ? new Response(Array.from({ length: 400 }, (_, index) => `error: failure ${index}`).join("\n"))
          : new Response("", { status: 404 })) as unknown as typeof fetch);
    expect(failure.text.length).toBeLessThanOrEqual(CI_LOG_BUDGET + 100);
    for (const name of ["job-1", "job-2", "job-3", "job-4"]) expect(failure.text).toContain(name);
    expect(githubCiFailure("o/r", sha, [run], "tok", api({ "/jobs?": new Response("", { status: 503 }) }))).rejects.toThrow("503");
  });

  test("GitLab: quota refusal is blocked and a failed job brings its trace", async () => {
    const gitlab = (job: Record<string, unknown>) => gitlabCiFailure("https://gitlab.example.test", "g/p", 5, "tok", api({
      "/merge_requests/5/pipelines": [{ id: 70 }],
      "/pipelines/70/jobs": [{ id: 8, name: "test", ...job }],
      "/jobs/8/trace": "$ bun test\nerror: boom",
    }));
    expect((await gitlab({ failure_reason: "ci_quota_exceeded" })).kind).toBe("blocked");
    const failure = await gitlab({ failure_reason: "script_failure" });
    expect(failure.kind).toBe("code");
    expect(failure.text).toContain("error: boom");
    expect((await gitlab({ allow_failure: true })).kind).toBe("unreadable");
  });
});
