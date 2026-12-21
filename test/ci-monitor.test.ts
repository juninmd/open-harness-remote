import { describe, expect, test } from "bun:test";
import {
  buildCiRecoveryPrompt,
  extractGitHubCiLogs,
  parseGitHubSlug,
  pollGitHubCi,
  pollGitHubCiForSha,
} from "../src/server/ci-monitor";

const json = (value: unknown, status = 200) => Response.json(value, { status });

describe("GitHub CI monitor", () => {
  test("parses owner/repo from URLs, slugs and PR URLs", () => {
    expect(parseGitHubSlug("https://github.com/acme/widgets.git")).toBe("acme/widgets");
    expect(parseGitHubSlug("https://github.com/acme/widgets")).toBe("acme/widgets");
    expect(parseGitHubSlug("https://github.com/acme/widgets/pull/42")).toBe("acme/widgets");
    expect(parseGitHubSlug("github.com/acme/widgets")).toBe("acme/widgets");
    expect(parseGitHubSlug("acme/widgets")).toBe("acme/widgets");
    expect(parseGitHubSlug("https://gitlab.com/acme/widgets")).toBeNull();
    expect(parseGitHubSlug("not a repo")).toBeNull();
  });

  test("polls the latest Actions run for a branch and maps statuses", async () => {
    const calls: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("branch=feat%2Ffix")) {
        return json({ workflow_runs: [{ id: 9, name: "ci", status: "completed", conclusion: "failure", html_url: "https://github.com/o/r/actions/runs/9" }] });
      }
      if (url.includes("branch=pending")) {
        return json({ workflow_runs: [{ id: 10, name: "ci", status: "in_progress", conclusion: null, html_url: "u" }] });
      }
      if (url.includes("branch=green")) {
        return json({ workflow_runs: [{ id: 11, name: "ci", status: "completed", conclusion: "success", html_url: "u" }] });
      }
      return new Response("", { status: 500 });
    }) as unknown as typeof fetch;
    expect(await pollGitHubCi("o/r", "feat/fix", "tok", fake)).toEqual({
      status: "failure", id: "9", name: "ci", url: "https://github.com/o/r/actions/runs/9",
    });
    expect(await pollGitHubCi("o/r", "pending", "tok", fake)).toMatchObject({ status: "pending", id: "10" });
    expect(await pollGitHubCi("o/r", "green", "tok", fake)).toMatchObject({ status: "success", id: "11" });
    expect(await pollGitHubCi("o/r", "missing", "tok", fake)).toBeNull();
    expect(await pollGitHubCi("o/r", "green", "tok", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBeNull();
    expect(calls[0]).toContain("actions/runs?branch=feat%2Ffix&per_page=1");
  });

  test("polls Actions runs by commit SHA and handles malformed responses", async () => {
    const fake = (async () => json({ workflow_runs: [{ id: 12, name: "tests", status: "completed", conclusion: "timed_out", html_url: "u" }] })) as unknown as typeof fetch;
    expect(await pollGitHubCiForSha("o/r", "a".repeat(40), "tok", fake)).toMatchObject({ status: "failure", id: "12" });
    const empty = (async () => json({ workflow_runs: [] })) as unknown as typeof fetch;
    expect(await pollGitHubCiForSha("o/r", "a".repeat(40), "tok", empty)).toBeNull();
  });

  test("extracts failed jobs and failed steps, and falls back cleanly on API errors", async () => {
    const fake = (async () => json({ jobs: [
      { name: "build", conclusion: "success", html_url: "u0", steps: [] },
      { name: "test", conclusion: "failure", html_url: "https://github.com/o/r/actions/runs/9/job/1", steps: [
        { name: "install", conclusion: "success" },
        { name: "unit tests", conclusion: "failure" },
      ] },
    ] })) as unknown as typeof fetch;
    const logs = await extractGitHubCiLogs("o/r", "9", "tok", fake);
    expect(logs).toContain("Job: test");
    expect(logs).toContain("URL: https://github.com/o/r/actions/runs/9/job/1");
    expect(logs).toContain("  - step: unit tests");
    expect(logs).not.toContain("Job: build");
    expect(await extractGitHubCiLogs("o/r", "9", "tok", (async () => json({ jobs: [{ name: "ok", conclusion: "success" }] })) as unknown as typeof fetch))
      .toBe("CI failed; no failed job details available.");
    expect(await extractGitHubCiLogs("o/r", "9", "tok", (async () => new Response("", { status: 503 })) as unknown as typeof fetch))
      .toContain("Failed to read CI jobs: 503");
    expect(await extractGitHubCiLogs("o/r", "9", "tok", (async () => { throw new Error("offline"); }) as unknown as typeof fetch))
      .toContain("Failed to read CI jobs: offline");
  });

  test("recovery prompt carries failures and asks for commits without pushes or new PRs", () => {
    const prompt = buildCiRecoveryPrompt("Fix checkout", "Job: test\n  - step: unit", "harness/1234abcd");
    expect(prompt).toContain('continuing work on: "Fix checkout"');
    expect(prompt).toContain("Job: test");
    expect(prompt).toContain("harness/1234abcd");
    expect(prompt).toContain("do NOT run git push");
    expect(prompt).toContain("Do NOT create a new branch or a new PR");
  });
});
