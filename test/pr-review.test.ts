import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BLOCKED_PATHS,
  evaluateApprovalPolicy,
  PrReviewEngine,
  PrReviewService,
  reviewDiff,
  matchesPathPattern,
  parseUnifiedDiff,
  postGitHubPullRequestReview,
  postGitLabMergeRequestReview,
  type PrReviewPublisher,
  type ReviewFinding,
} from "../src/server/pr-review";
import { createPrReviewPublisher } from "../src/server/pr-automation-service";
import { PrAutomation, type AutomationSession, type PullRequestSnapshot } from "../src/server/pr-automation";

const target = {
  id: "11111111-2222-4333-8444-555555555555",
  owner: "github:1",
  title: "Fix checkout",
  prUrl: "https://github.com/o/r/pull/7",
  prNumber: 7,
  branchName: "harness/1234abcd",
  repositoryUrl: "https://github.com/o/r.git",
};

const cleanDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,2 +1,3 @@
 export const app = 1;
+export const fixed = 2;
 export default app;
`;

describe("unified diff review parsing", () => {
  test("parses files, added line numbers, counts and structured findings", () => {
    const diff = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,4 @@
 const a = 1;
+const b = 2;
+console.log("debug");
-const old = 0;
+const anyValue: any = 3;
`;
    const parsed = parseUnifiedDiff(diff);
    expect(parsed.changedFiles).toEqual(["src/a.ts"]);
    expect(parsed.addedLines).toBe(3);
    expect(parsed.deletedLines).toBe(1);
    expect(parsed.totalLines).toBe(4);
    expect(parsed.files[0]!.added).toEqual([
      { line: 2, text: "const b = 2;" },
      { line: 3, text: 'console.log("debug");' },
      { line: 4, text: "const anyValue: any = 3;" },
    ]);

    const review = reviewDiff("a".repeat(40), diff);
    expect(review.changedFiles).toEqual(["src/a.ts"]);
    expect(review.diffLines).toBe(4);
    expect(review.verdict).toBe("comment");
    expect(review.findings).toEqual([
      { severity: "suggestion", path: "src/a.ts", line: 3, message: expect.stringContaining("debug logging") },
      { severity: "warning", path: "src/a.ts", line: 4, message: expect.stringContaining("`any`") },
    ]);
  });

  test("flags conflict markers and committed secrets as blockers with request_changes", () => {
    const conflict = reviewDiff("a".repeat(40), `diff --git a/x.ts b/x.ts
--- a/x.ts
+++ b/x.ts
@@ -1 +1,2 @@
+<<<<<<< HEAD
`);
    expect(conflict.findings[0]).toMatchObject({ severity: "blocker", path: "x.ts", line: 1 });
    expect(conflict.verdict).toBe("request_changes");

    const secret = reviewDiff("a".repeat(40), `diff --git a/cfg.ts b/cfg.ts
--- a/cfg.ts
+++ b/cfg.ts
@@ -1 +1,2 @@
+const apiKey = "super-secret-token-12345";
`);
    expect(secret.findings[0]).toMatchObject({ severity: "blocker", path: "cfg.ts", line: 1 });
    expect(secret.findings[0]!.message).toContain("secret");
    expect(secret.verdict).toBe("request_changes");
  });

  test("clean diffs approve without findings and skill/example patterns stay scoped", () => {
    const review = reviewDiff("b".repeat(40), cleanDiff);
    expect(review.findings).toEqual([]);
    expect(review.verdict).toBe("approve");
    expect(review.summary).toBe("No findings.");
    expect(matchesPathPattern("src/a.ts", "src/**")).toBe(true);
    expect(matchesPathPattern("src/nested/a.ts", "src/**")).toBe(true);
    expect(matchesPathPattern("Dockerfile", "**/Dockerfile")).toBe(true);
    expect(matchesPathPattern("foo/Dockerfile", "**/Dockerfile")).toBe(true);
    expect(matchesPathPattern("src/a.ts", "docs/**")).toBe(false);
  });
});

describe("headSha review deduplication", () => {
  test("same headSha is reviewed once; a new headSha triggers a fresh review", () => {
    const engine = new PrReviewEngine();
    const first = engine.review({ key: "session-1", headSha: "a".repeat(40), diff: cleanDiff });
    expect(first.duplicate).toBe(false);
    expect(first.result?.verdict).toBe("approve");

    const duplicate = engine.review({ key: "session-1", headSha: "a".repeat(40), diff: cleanDiff });
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.result).toEqual(first.result);

    const next = engine.review({ key: "session-1", headSha: "b".repeat(40), diff: cleanDiff });
    expect(next.duplicate).toBe(false);
    expect(next.headSha).toBe("b".repeat(40));
  });
});

describe("evaluateApprovalPolicy", () => {
  const base = {
    autoApprove: true,
    validationStatus: "passed" as const,
    findings: [] as ReviewFinding[],
    changedFiles: ["src/app.ts"],
    allowedPaths: ["src/**"],
    diffLines: 20,
    maxLines: 100,
  };

  test("approves only when every explicit gate passes", () => {
    expect(evaluateApprovalPolicy(base)).toEqual({
      decision: "approve",
      approved: true,
      reasons: ["All approval policy gates passed."],
    });
    expect(evaluateApprovalPolicy({ ...base, findings: [{ severity: "warning", path: "src/app.ts", line: 1, message: "warn" }] }).approved).toBe(true);
  });

  test("defaults to opt-in off and refuses with a clear reason", () => {
    const decision = evaluateApprovalPolicy({ ...base, autoApprove: undefined });
    expect(decision.approved).toBe(false);
    expect(decision.decision).toBe("comment");
    expect(decision.reasons.join(" ")).toContain("opt-in");
    const explicitOff = evaluateApprovalPolicy({ ...base, autoApprove: false });
    expect(explicitOff.approved).toBe(false);
  });

  test("refuses when validation is not passed", () => {
    const pending = evaluateApprovalPolicy({ ...base, validationStatus: "pending" });
    expect(pending.approved).toBe(false);
    expect(pending.decision).toBe("comment");
    expect(pending.reasons.join(" ")).toContain("validation");

    const failed = evaluateApprovalPolicy({ ...base, validationStatus: "failed" });
    expect(failed.approved).toBe(false);
    expect(failed.decision).toBe("request_changes");
  });

  test("refuses with request_changes when blockers exist even if all other gates pass", () => {
    const decision = evaluateApprovalPolicy({
      ...base,
      findings: [{ severity: "blocker", path: "src/app.ts", line: 2, message: "secret" }],
    });
    expect(decision).toEqual({
      decision: "request_changes",
      approved: false,
      reasons: ["1 blocker must be resolved before approval."],
    });
  });

  test("refuses sensitive paths unless explicitly listed in allowedPaths", () => {
    expect(DEFAULT_BLOCKED_PATHS).toEqual(expect.arrayContaining([".github/workflows/**", "migrations/**", "Dockerfile", "deploy/**"]));
    for (const file of [".github/workflows/ci.yml", "migrations/002.sql", "Dockerfile", "deploy/k8s.yaml"]) {
      const decision = evaluateApprovalPolicy({ ...base, changedFiles: [file], allowedPaths: undefined });
      expect(decision.approved).toBe(false);
      expect(decision.decision).toBe("comment");
      expect(decision.reasons.join(" ")).toContain("Sensitive paths");
    }
    const explicit = evaluateApprovalPolicy({ ...base, changedFiles: ["migrations/002.sql"], allowedPaths: ["migrations/**"] });
    expect(explicit.approved).toBe(true);
    const universal = evaluateApprovalPolicy({ ...base, changedFiles: [".github/workflows/ci.yml"], allowedPaths: ["**"] });
    expect(universal.approved).toBe(false);
  });

  test("refuses files outside allowedPaths and oversized diffs", () => {
    const outside = evaluateApprovalPolicy({ ...base, changedFiles: ["src/app.ts", "docs/readme.md"] });
    expect(outside.approved).toBe(false);
    expect(outside.reasons.join(" ")).toContain("docs/readme.md");

    const big = evaluateApprovalPolicy({ ...base, diffLines: 101 });
    expect(big.approved).toBe(false);
    expect(big.decision).toBe("comment");
    expect(big.reasons.join(" ")).toContain("exceeds maxLines 100");
  });
});

describe("PrReviewService publication and audit trail", () => {
  function harness() {
    const records: { owner: string; action: string; target?: string; detail?: Record<string, unknown> }[] = [];
    const publications: Parameters<PrReviewPublisher["post"]>[0][] = [];
    const publisher: PrReviewPublisher = {
      async post(publication) {
        publications.push(publication);
        return { id: "review-1", url: "https://github.com/o/r/pull/7#pullrequestreview-1" };
      },
    };
    const service = new PrReviewService({
      publisher,
      audit: { record: async (owner, action, auditTarget, detail) => { records.push({ owner, action, target: auditTarget, detail }); } },
      defaults: { autoApprove: true, allowedPaths: ["src/**"], maxLines: 100 },
    });
    return { service, records, publications };
  }

  test("publishes once per headSha and audits both review and approval decisions", async () => {
    const h = harness();
    const outcome = await h.service.review({
      target,
      headSha: "a".repeat(40),
      diff: cleanDiff,
      validationStatus: "passed",
    });
    expect(outcome.duplicate).toBe(false);
    expect(outcome.policy).toEqual({ decision: "approve", approved: true, reasons: ["All approval policy gates passed."] });
    expect(outcome.published).toBe(true);
    expect(h.publications).toHaveLength(1);
    expect(h.publications[0]).toMatchObject({ verdict: "approve", headSha: "a".repeat(40), target: { prNumber: 7 } });
    expect(h.publications[0]!.body).toContain("**Verdict:** approve");
    expect(h.records.map(record => record.action)).toEqual(["pr.review", "pr.approval"]);
    expect(h.records[0]).toMatchObject({ owner: "github:1", action: "pr.review", target: target.prUrl });
    expect(h.records[0]!.detail).toMatchObject({ headSha: "a".repeat(40), verdict: "approve", blockers: 0, diffLines: 1 });
    expect(h.records[1]!.detail).toMatchObject({ decision: "approve", approved: true, autoApprove: true, validationStatus: "passed" });

    const duplicate = await h.service.review({
      target,
      headSha: "a".repeat(40),
      diff: cleanDiff,
      validationStatus: "passed",
    });
    expect(duplicate.duplicate).toBe(true);
    expect(h.publications).toHaveLength(1);
    expect(h.records).toHaveLength(2);
  });

  test("publishes a refusal as a comment and audits the policy reasons", async () => {
    const h = harness();
    const outcome = await h.service.review({
      target,
      headSha: "c".repeat(40),
      diff: cleanDiff,
      validationStatus: "passed",
      policy: { autoApprove: false },
    });
    expect(outcome.policy?.approved).toBe(false);
    expect(outcome.policy?.decision).toBe("comment");
    expect(h.publications[0]!.verdict).toBe("comment");
    expect(h.publications[0]!.body).toContain("Auto-approval is not enabled");
    expect(h.records[1]!.detail).toMatchObject({ decision: "comment", approved: false, autoApprove: false });
  });
});

describe("GitHub/GitLab review adapters", () => {
  test("posts structured GitHub review with inline comments and mapped event", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return Response.json({ id: 99, html_url: "https://github.com/o/r/pull/7#pullrequestreview-99" });
    }) as unknown as typeof fetch;
    const result = await postGitHubPullRequestReview({
      repo: "o/r",
      prNumber: 7,
      token: "tok",
      headSha: "a".repeat(40),
      verdict: "request_changes",
      body: "review body",
      findings: [{ severity: "blocker", path: "src/a.ts", line: 4, message: "bad" }],
      request: fake,
    });
    expect(result).toEqual({ id: "99", url: "https://github.com/o/r/pull/7#pullrequestreview-99" });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/o/r/pulls/7/reviews");
    expect(calls[0]!.init?.method).toBe("POST");
    const payload = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({ commit_id: "a".repeat(40), event: "REQUEST_CHANGES", body: "review body" });
    expect(payload.comments).toEqual([{ path: "src/a.ts", line: 4, side: "RIGHT", body: "**blocker** bad" }]);
  });

  test("posts GitLab note and approval on approve verdict; publisher factory routes providers", async () => {
    const urls: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      return Response.json({ id: 12 });
    }) as unknown as typeof fetch;
    const result = await postGitLabMergeRequestReview({
      baseUrl: "https://gitlab.example.test",
      projectPath: "group/project",
      mrNumber: 5,
      token: "glpat",
      verdict: "approve",
      body: "looks good",
      request: fake,
    });
    expect(result).toEqual({ id: "12" });
    expect(urls).toEqual([
      "https://gitlab.example.test/api/v4/projects/group%2Fproject/merge_requests/5/notes",
      "https://gitlab.example.test/api/v4/projects/group%2Fproject/merge_requests/5/approve",
    ]);

    const routed: string[] = [];
    const routeFetch = (async (input: string | URL | Request) => {
      routed.push(String(input));
      return Response.json({ id: 7, html_url: "u" });
    }) as unknown as typeof fetch;
    const provider = {
      readFresh: async () => ({ githubToken: "gh", gitlabToken: "gl", gitlabBaseUrl: "https://gitlab.example.test" }),
    };
    const publisher = createPrReviewPublisher(provider as never, routeFetch);
    const publication = {
      target,
      headSha: "a".repeat(40),
      verdict: "comment" as const,
      body: "b",
      findings: [],
    };
    expect(await publisher.post(publication)).toEqual({ id: "7", url: "u" });
    expect(routed[0]).toContain("api.github.com/repos/o/r/pulls/7/reviews");

    const gitlabTarget = { ...target, repositoryUrl: "https://gitlab.example.test/group/project.git", prNumber: 5, prUrl: "https://gitlab.example.test/group/project/-/merge_requests/5" };
    expect(await publisher.post({ ...publication, target: gitlabTarget })).toEqual({ id: "7" });
    expect(routed[1]).toContain("/projects/group%2Fproject/merge_requests/5/notes");
  });
});

describe("PrAutomation integration", () => {
  test("runs automated review once per head without disturbing existing flows", async () => {
    const reviews: string[] = [];
    const session: AutomationSession = {
      id: target.id,
      owner: target.owner,
      title: "Fix checkout",
      prUrl: target.prUrl,
      prNumber: 7,
      branchName: target.branchName,
      repositoryUrl: target.repositoryUrl,
      description: "",
      state: "stopped",
    };
    let headSha = "a".repeat(40);
    const snapshots: PullRequestSnapshot[] = [];
    for (let index = 0; index < 3; index++) {
      snapshots.push({
        headSha,
        ci: { status: "success", id: "run", logs: "" },
        review: null,
      });
    }
    snapshots.push({ ...snapshots[0]!, headSha: "b".repeat(40) });
    const launches: string[] = [];
    const automation = new PrAutomation({
      listSessions: async () => [session],
      gateway: {
        async snapshot() { return snapshots.length > 1 ? snapshots.shift()! : snapshots[0] ?? null; },
        async diff() { return cleanDiff; },
      },
      isBusy: () => false,
      relaunch: async (_session, prompt) => { launches.push(prompt); },
      notify: async () => {},
      reviewer: { review: async input => { reviews.push(input.headSha); return { duplicate: false, headSha: input.headSha }; } },
      reviewConfig: () => ({ policy: { autoApprove: true, allowedPaths: ["src/**"] } }),
    });
    await automation.tick();
    await automation.tick();
    await automation.tick();
    await automation.tick();
    expect(reviews).toEqual(["a".repeat(40), "b".repeat(40)]);
    expect(launches).toHaveLength(0);
    headSha = "c".repeat(40);
  });

  test("review errors are contained and do not break CI recovery", async () => {
    const session: AutomationSession = {
      id: target.id,
      owner: target.owner,
      title: "Fix checkout",
      prUrl: target.prUrl,
      prNumber: 7,
      branchName: target.branchName,
      repositoryUrl: target.repositoryUrl,
      description: "",
      state: "stopped",
    };
    const launches: string[] = [];
    const automation = new PrAutomation({
      listSessions: async () => [session],
      gateway: {
        async snapshot() {
          return {
            headSha: "a".repeat(40),
            ci: { status: "failure" as const, id: "run-1", logs: "failed step" },
            review: null,
          };
        },
        async diff() { return cleanDiff; },
      },
      isBusy: () => false,
      relaunch: async (_session, prompt) => { launches.push(prompt); },
      notify: async () => {},
      reviewer: { review: async () => { throw new Error("review outage"); } },
    });
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      await automation.tick();
    } finally {
      console.warn = originalWarn;
    }
    expect(launches).toHaveLength(1);
    expect(launches[0]).toContain("failed step");
  });
});
