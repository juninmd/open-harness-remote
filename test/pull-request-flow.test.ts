import { describe, expect, test } from "bun:test";
import { pullRequestOpener } from "../src/server/pull-request-flow";
import type { Session } from "../src/server/sessions";
import type { ValidationRunResult } from "../src/server/validation";

const session = {
  id: "11111111-2222-4333-8444-555555555555",
  title: "Fix",
  state: "stopped",
  pod_uid: null,
  last_error: null,
  repository_url: "https://github.com/acme/repo.git",
  default_branch: "main",
  work_branch: "harness/11111111",
} as Session;

const validation: ValidationRunResult = {
  passed: true,
  skipped: false,
  summary: "lint=passed, test=passed",
  commands: ["bun run lint", "bun run test"],
  results: [
    { name: "lint", command: "bun run lint", source: "package_json", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 10 },
    { name: "test", command: "bun run test", source: "package_json", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 20 },
  ],
  durationMs: 30,
  ranAt: new Date().toISOString(),
};
const baseline = { ...validation, summary: "typecheck=passed", commands: ["bun run typecheck"], results: [] };

function harness(validate: () => Promise<{ validation: ValidationRunResult; baseline?: ValidationRunResult }>) {
  const recorded: { owner: string; phase: string; summary: string }[] = [];
  let pushed = false;
  let createdBody = "";
  let createdTitle = "";
  const open = pullRequestOpener({
    sessions: {
      async createPullRequest(_id, _owner, create) {
        await create(session);
        return { ...session, github_pr_url: "https://github.com/acme/repo/pull/1" };
      },
    },
    providers: {
      async runnerEnvironment() { return { env: { HARNESS_GITHUB_TOKEN: "t" } }; },
      async createPullRequest(_owner, _url, _head, _base, title, body) {
        pushed = true;
        createdTitle = title;
        createdBody = body;
        return { number: 1, url: "https://github.com/acme/repo/pull/1" };
      },
    },
    executor: {
      async pushBranch() { expect(createdBody).toBe(""); },
      validateWorkspace: validate,
    },
    validations: {
      async record(_sessionId, owner, phase, result) {
        recorded.push({ owner, phase, summary: result.summary });
      },
    },
  });
  return { open, recorded, isPushed: () => pushed, body: () => createdBody, title: () => createdTitle };
}

describe("pull request validation gate", () => {
  test("runs validation first, records structured results and appends real evidence to the PR body", async () => {
    const h = harness(async () => ({ validation, baseline }));
    await h.open(session.id, "github:1", { title: "Fix login", body: "Resumo do agente." });
    expect(h.recorded).toEqual([
      { owner: "github:1", phase: "baseline", summary: "typecheck=passed" },
      { owner: "github:1", phase: "validation", summary: "lint=passed, test=passed" },
    ]);
    expect(h.isPushed()).toBe(true);
    expect(h.title()).toBe("Fix login");
    expect(h.body()).toContain("Resumo do agente.");
    expect(h.body()).toContain("## Evidências de validação");
    expect(h.body()).toContain("✓ **test** `bun run test`");
    expect(h.body().length).toBeLessThanOrEqual(8000);
  });

  test("validation infrastructure failure is recorded as evidence instead of pretending it passed", async () => {
    const h = harness(async () => { throw new Error("PVC unavailable"); });
    await h.open(session.id, "github:1", { title: "Fix", body: "Body." });
    expect(h.recorded).toEqual([{ owner: "github:1", phase: "validation", summary: "Validation could not run: PVC unavailable" }]);
    expect(h.isPushed()).toBe(true);
    expect(h.body()).toContain("Validation could not run: PVC unavailable");
  });
});
