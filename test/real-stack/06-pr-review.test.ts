import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Audit } from "../../src/server/audit";
import type { ReviewPolicyOptions } from "../../src/server/pr-review-core";
import { PrReviewService } from "../../src/server/pr-review-service";
import { postGitHubPullRequestReview, postGitLabMergeRequestReview } from "../../src/server/pr-review-adapters";
import { detailOf, state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;

const safeDiff = `diff --git a/src/session.ts b/src/session.ts
index 111..222 100644
--- a/src/session.ts
+++ b/src/session.ts
@@ -1,2 +1,3 @@
 const session = load();
+if (!session) return refresh();
 export { session };`;
const riskyDiff = `diff --git a/deploy/kubernetes.yaml b/deploy/kubernetes.yaml
index 111..222 100644
--- a/deploy/kubernetes.yaml
+++ b/deploy/kubernetes.yaml
@@ -1 +1,2 @@
 kind: Deployment
+  replicas: 99`;
const secretDiff = `diff --git a/src/config.ts b/src/config.ts
index 111..222 100644
--- a/src/config.ts
+++ b/src/config.ts
@@ -1 +1,2 @@
 export const x = 1;
+const token = "fixture-placeholder-value";
+eval("console.log(1)");
+debugger;`;
const bigDiff = `diff --git a/src/big.ts b/src/big.ts
index 111..222 100644
--- a/src/big.ts
+++ b/src/big.ts
@@ -1 +1,${600} @@
 const x=1;
${Array.from({ length: 600 }, (_, i) => `+const line${i} = ${i};`).join("\n")}`;

// Stands in for the account's model: it reports what it is told to, quoting the diff.
const secretFindings = JSON.stringify({ summary: "Two problems.", findings: [
  { severity: "blocker", path: "src/config.ts", line: 2, evidence: 'const token = "fixture-placeholder-value";', message: "Credential in the code." },
  { severity: "blocker", path: "src/config.ts", line: 3, evidence: 'eval("console.log(1)");', message: "Runs text as code." },
  { severity: "blocker", path: "src/config.ts", line: 9, evidence: "this code does not exist", message: "Invented." },
] });
const model = async (prompt: string, system?: string) => system?.includes("double-check") ? '{"verdicts":[]}'
  : prompt.includes("fixture-placeholder-value") ? secretFindings : '{"summary":"Clean.","findings":[]}';

const PR_NUMBER = 4242;
const target = {
  id: "11111111-2222-4333-8444-555555555555",
  owner: "alice",
  title: "QA PR",
  prUrl: `https://github.com/acme/site/pull/${PR_NUMBER}`,
  prNumber: PR_NUMBER,
  repositoryUrl: "https://github.com/acme/site.git",
};

describeReal("real-stack PR auto-review: policy gates, GitHub/GitLab adapters and audit", () => {
  let db: SQL;
  let audit: Audit;
  let mock: ReturnType<typeof Bun.serve>;
  let run: (input: { target: typeof target; headSha: string; diff: string; validationStatus: string; policy: ReviewPolicyOptions }) => ReturnType<typeof execute>;
  async function execute(service: PrReviewService, input: Parameters<typeof run>[0]) {
    const review = (await service.analyze({ target: input.target, headSha: input.headSha, diff: async () => input.diff }))!;
    const request = { target: input.target, review, validationStatus: input.validationStatus, policy: input.policy };
    const policy = service.decide(request);
    await service.publish({ ...request, decision: policy });
    return { review, policy };
  }
  let rewrite: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  const received: Array<{ path: string; auth: string; body: any }> = [];

  beforeAll(() => {
    db = new SQL(state().dbUrl);
    audit = new Audit(db, 90);
    mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const text = await request.text();
        received.push({
          path: url.pathname,
          auth: request.headers.get("authorization") ?? request.headers.get("private-token") ?? "",
          body: text ? JSON.parse(text) : null,
        });
        if (url.pathname.includes("/reviews")) {
          return Response.json({ id: 100 + received.length, html_url: `https://github.com/acme/site/pull/${PR_NUMBER}#pullrequestreview-${received.length}` });
        }
        return Response.json({ id: 200 + received.length });
      },
    });
    rewrite = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const body = init?.body ?? (input instanceof Request ? await input.text() : undefined);
      const headers = init?.headers ?? (input instanceof Request ? input.headers : undefined);
      const method = init?.method ?? (input instanceof Request ? input.method : "POST");
      return fetch(`http://127.0.0.1:${mock.port}${url.pathname}`, { method, headers, body: body as BodyInit | undefined });
    };
    const publisher = {
      async post(publication: any) {
        return postGitHubPullRequestReview({
          repo: "acme/site",
          prNumber: PR_NUMBER,
          token: "mock-provider-token",
          headSha: publication.headSha,
          verdict: publication.verdict,
          body: publication.body,
          findings: publication.findings,
          request: rewrite as typeof fetch,
        });
      },
    };
    const service = new PrReviewService({ publisher, audit, llmFor: async () => model });
    run = input => execute(service, input);
  });

  afterAll(async () => {
    await mock?.stop(true);
    await db?.close();
  });

  test("policy: auto-approval is disabled by default and posts a COMMENT review with policy", async () => {
    const out = await run({
      target: { ...target, id: "qa-opt-in" },
      headSha: "1".repeat(40),
      diff: safeDiff,
      validationStatus: "passed",
      policy: { autoApprove: false },
    });
    expect(out.policy.approved).toBe(false);
    expect(out.review.findings).toEqual([]);
    expect(out.policy.reasons.some(reason => reason.includes("not enabled"))).toBe(true);
    expect(received.at(-1)?.body?.event).toBe("COMMENT");
    expect(received.at(-1)?.body?.body).toContain("Approval policy");
    expect(received.at(-1)?.auth).toBe("Bearer mock-provider-token");
  });

  test("policy: autoApprove=true is blocked while validation is pending", async () => {
    const pending = await run({
      target: { ...target, id: "qa-validation-pending" },
      headSha: "2".repeat(40),
      diff: safeDiff,
      validationStatus: "pending",
      policy: { autoApprove: true },
    });
    expect(pending.policy.approved).toBe(false);
    expect(pending.policy.reasons.some(reason => reason.includes("validation"))).toBe(true);
    expect(received.at(-1)?.body?.event).toBe("COMMENT");
  });

  test("policy: failed validation requests changes and blocks approval", async () => {
    const failed = await run({
      target: { ...target, id: "qa-validation-failed" },
      headSha: "2".repeat(40),
      diff: safeDiff,
      validationStatus: "failed",
      policy: { autoApprove: true },
    });
    expect(failed.policy.approved).toBe(false);
    expect(failed.policy.decision).toBe("request_changes");
    expect(received.at(-1)?.body?.event).toBe("REQUEST_CHANGES");
  });

  test("policy: safe diff + passed validation + explicit opt-in approves", async () => {
    const passed = await run({
      target: { ...target, id: "qa-validation-passed" },
      headSha: "3".repeat(40),
      diff: safeDiff,
      validationStatus: "passed",
      policy: { autoApprove: true },
    });
    expect(passed.policy.approved).toBe(true);
    expect(passed.policy.decision).toBe("approve");
    expect(received.at(-1)?.body?.event).toBe("APPROVE");
    expect(received.at(-1)?.body?.body).toContain("All approval policy gates passed.");
  });

  test("policy: deploy/ path blocks auto-approval even with validation passed", async () => {
    const blocked = await run({
      target: { ...target, id: "qa-blocked-path" },
      headSha: "4".repeat(40),
      diff: riskyDiff,
      validationStatus: "passed",
      policy: { autoApprove: true },
    });
    expect(blocked.policy.approved).toBe(false);
    expect(blocked.policy.reasons.some(reason => reason.includes("deploy/kubernetes.yaml"))).toBe(true);
  });

  test("policy: diff above maxLines blocks auto-approval", async () => {
    const big = await run({
      target: { ...target, id: "qa-big-diff" },
      headSha: "5".repeat(40),
      diff: bigDiff,
      validationStatus: "passed",
      policy: { autoApprove: true },
    });
    expect(big.policy.approved).toBe(false);
    expect(big.policy.reasons.some(reason => reason.includes("maxLines"))).toBe(true);
  });

  test("AI review: grounded blockers request changes and post inline comments", async () => {
    const secret = await run({
      target: { ...target, id: "qa-secret" },
      headSha: "6".repeat(40),
      diff: secretDiff,
      validationStatus: "passed",
      policy: { autoApprove: true },
    });
    expect(secret.policy.approved).toBe(false);
    expect(secret.policy.decision).toBe("request_changes");
    expect(secret.review.findings.map(finding => finding.line)).toEqual([2, 3]);
    expect(secret.review.discarded).toBe(1);
    const posted = received.at(-1)?.body;
    expect(Array.isArray(posted?.comments)).toBe(true);
    expect(posted.comments.length).toBeGreaterThanOrEqual(2);
    expect(posted.comments.some((comment: any) => comment.side === "RIGHT" && comment.path === "src/config.ts")).toBe(true);
  });

  test("audit: pr.review + pr.approval rows persist structured verdict/decision/reasons in PostgreSQL", async () => {
    const rows = await db<Array<{ action: string; detail: unknown }>>`
      SELECT action, detail FROM harness_audit_log
      WHERE owner_id = 'alice' AND target = ${target.prUrl}
        AND action IN ('pr.review', 'pr.approval')
      ORDER BY id`;
    const normalized = rows.map(row => ({ action: row.action, detail: detailOf(row.detail) }));
    const approvedRow = normalized.find(row => row.action === "pr.approval" && row.detail?.approved === true);
    const blockedRow = normalized.find(row => row.action === "pr.approval" && row.detail?.decision === "request_changes");
    expect(normalized.some(row => row.action === "pr.review")).toBe(true);
    expect(approvedRow).toBeDefined();
    expect(blockedRow).toBeDefined();
    expect(approvedRow?.detail).toMatchObject({ autoApprove: true, validationStatus: "passed" });
  });

  test("GitLab adapter posts a note and approves only for an approve verdict", async () => {
    const note = await postGitLabMergeRequestReview({
      baseUrl: "https://gitlab.example.test",
      projectPath: "acme/tools",
      mrNumber: 7,
      token: "mock-gitlab-token",
      verdict: "approve",
      body: "## Review",
      request: rewrite as typeof fetch,
    });
    const paths = received.slice(-2).map(item => item.path);
    expect(Boolean(note?.id)).toBe(true);
    expect(paths[0]).toContain("/merge_requests/7/notes");
    expect(paths[1]).toContain("/merge_requests/7/approve");
    expect(received.at(-1)?.auth).toBe("mock-gitlab-token");
  });
});
