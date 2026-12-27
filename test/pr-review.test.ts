import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BLOCKED_PATHS,
  evaluateApprovalPolicy,
  PrReviewService,
  matchesPathPattern,
  parseUnifiedDiff,
  postGitHubPullRequestReview,
  postGitLabMergeRequestReview,
  type PrReviewPublisher,
  type ReviewFinding,
  type ReviewPolicyOptions,
} from "../src/server/pr-review";
import { createPrReviewPublisher } from "../src/server/pr-automation-service";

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
  });

  test("numbers every hunk of a file on its own", () => {
    const parsed = parseUnifiedDiff(`diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,3 @@
 one
+two
 three
@@ -40,2 +41,3 @@ function later() {
 forty
--- removed sql comment
+forty-two
`);
    expect(parsed.files[0]!.added).toEqual([{ line: 2, text: "two" }, { line: 42, text: "forty-two" }]);
    expect(parsed.files[0]!.path).toBe("a.ts");
    expect(parsed.deletedLines).toBe(1);
  });

  test("decodes quoted paths, so an accent cannot hide a protected directory", () => {
    const parsed = parseUnifiedDiff('diff --git "a/migrations/caf\\303\\251.sql" "b/migrations/caf\\303\\251.sql"\n--- "a/migrations/caf\\303\\251.sql"\n+++ "b/migrations/caf\\303\\251.sql"\n@@ -0,0 +1 @@\n+DROP TABLE a;\n');
    expect(parsed.changedFiles).toEqual(["migrations/café.sql"]);
  });

  test("matches path patterns", () => {
    expect(matchesPathPattern("src/a.ts", "src/**")).toBe(true);
    expect(matchesPathPattern("src/nested/a.ts", "src/**")).toBe(true);
    expect(matchesPathPattern("Dockerfile", "**/Dockerfile")).toBe(true);
    expect(matchesPathPattern("foo/Dockerfile", "**/Dockerfile")).toBe(true);
    expect(matchesPathPattern("src/a.ts", "docs/**")).toBe(false);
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

    const unread = evaluateApprovalPolicy({ ...base, unreviewedFiles: ["src/logo.png"] });
    expect(unread.approved).toBe(false);
    expect(unread.reasons.join(" ")).toContain("src/logo.png");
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
      llmFor: async () => async () => '{"summary":"Adds a constant.","findings":[]}',
      publisher,
      audit: { record: async (owner, action, auditTarget, detail) => { records.push({ owner, action, target: auditTarget, detail }); } },
      defaults: { autoApprove: true, allowedPaths: ["src/**"], maxLines: 100 },
    });
    const run = async (policy?: ReviewPolicyOptions) => {
      const review = await service.analyze({ target, headSha: "a".repeat(40), diff: async () => cleanDiff });
      const input = { target, review: review!, validationStatus: "passed", policy };
      const decision = service.decide(input);
      return { decision, published: await service.publish({ ...input, decision }) };
    };
    return { run, records, publications };
  }

  test("publishes the approval and audits both review and decision", async () => {
    const h = harness();
    const outcome = await h.run();
    expect(outcome.decision).toEqual({ decision: "approve", approved: true, reasons: ["All approval policy gates passed."] });
    expect(outcome.published).toBe(true);
    expect(h.publications).toHaveLength(1);
    expect(h.publications[0]).toMatchObject({ verdict: "approve", headSha: "a".repeat(40), target: { prNumber: 7 } });
    expect(h.publications[0]!.body).toContain("**Verdict:** approve");
    expect(h.publications[0]!.body).toContain("Adds a constant.");
    expect(h.records.map(record => record.action)).toEqual(["pr.review", "pr.approval"]);
    expect(h.records[0]).toMatchObject({ owner: "github:1", action: "pr.review", target: target.prUrl });
    expect(h.records[0]!.detail).toMatchObject({ headSha: "a".repeat(40), blockers: 0, diffLines: 1 });
    expect(h.records[1]!.detail).toMatchObject({ decision: "approve", approved: true, autoApprove: true, validationStatus: "passed", published: true });
  });

  test("publishes a refusal as a comment and audits the policy reasons", async () => {
    const h = harness();
    const outcome = await h.run({ autoApprove: false });
    expect(outcome.decision).toMatchObject({ decision: "comment", approved: false });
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

  test("falls back to a comment when GitHub refuses a verdict on the author's own pull request", async () => {
    const sent: { event: string; body: string; comments?: unknown[] }[] = [];
    const strict = (allowComments: boolean) => (async (_input: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      sent.push(payload);
      return payload.event !== "COMMENT" || (payload.comments && !allowComments)
        ? new Response("", { status: 422 }) : Response.json({ id: 1 });
    }) as unknown as typeof fetch;
    const input = {
      repo: "o/r", prNumber: 7, token: "tok", headSha: "a".repeat(40), verdict: "request_changes" as const, body: "review",
      findings: [{ severity: "blocker" as const, path: "a.ts", line: 4, message: "bad" }],
    };
    expect(await postGitHubPullRequestReview({ ...input, request: strict(true) })).toEqual({ id: "1" });
    expect(sent.map(item => item.event)).toEqual(["REQUEST_CHANGES", "COMMENT"]);
    expect(sent[1]!.comments).toHaveLength(1);
    expect(await postGitHubPullRequestReview({ ...input, request: strict(false) })).toEqual({ id: "1" });
    expect(sent.at(-1)!.comments).toBeUndefined();
  });
});
