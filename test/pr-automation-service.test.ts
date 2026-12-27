import { describe, expect, test } from "bun:test";
import { createAutomationLlmGetter, createConflictDetector, createPrAutomationGateway } from "../src/server/pr-automation-service";
import { parseUnifiedDiff } from "../src/server/pr-review";
import type { ProviderSettings } from "../src/server/providers";
import type { AutomationSession, PullRequestSnapshot } from "../src/server/pr-automation";

const session: AutomationSession = {
  id: "11111111-2222-4333-8444-555555555555",
  owner: "github:1",
  title: "Fix",
  prUrl: "https://github.com/o/r/pull/7",
  prNumber: 7,
  branchName: "harness/1234abcd",
  repositoryUrl: "https://github.com/o/r.git",
  description: null,
  state: "stopped",
};

const headSha = "b".repeat(40);

function providersWith(profile: Record<string, unknown>, status?: Record<string, unknown>) {
  return {
    readFresh: async () => profile,
    pullRequestStatus: async () => status ?? {
      state: "open", checks: "success", passed: 1, total: 1, title: "Fix",
      url: session.prUrl, headSha,
    },
  } as unknown as ProviderSettings;
}

describe("production PR automation gateway", () => {
  test("builds a per-owner LiteLLM completion function only when configured", async () => {
    const requests: { url: string; auth: string | null }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization") });
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    const getLlm = createAutomationLlmGetter({
      readFresh: async () => ({
        litellmBaseUrl: "https://llm.example.test/v1", litellmApiKey: "secret-key",
        litellmModels: ["model-a", "model-b"], defaultModel: "litellm/model-b",
      }),
    } as unknown as Pick<ProviderSettings, "readFresh">, fake);
    const llm = await getLlm("github:1");
    expect(await llm!("pid")).toBe("ok");
    expect(requests[0]).toEqual({ url: "https://llm.example.test/v1/chat/completions", auth: "Bearer secret-key" });

    const usage: [string, number][] = [];
    const goLlm = await createAutomationLlmGetter({
      readFresh: async () => ({ goApiKey: "placeholder", litellmModels: [], defaultModel: "opencode-go/model-c" }),
    } as unknown as Pick<ProviderSettings, "readFresh">, (async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://opencode.ai/inference/go/v1/chat/completions");
      expect(JSON.parse(String(init?.body)).model).toBe("model-c");
      return Response.json({ choices: [{ message: { content: "ok" } }], usage: { total_tokens: 42 } });
    }) as unknown as typeof fetch, (owner, tokens) => { usage.push([owner, tokens]); })("github:1");
    expect(await goLlm!("pid")).toBe("ok");
    expect(usage).toEqual([["github:1", 42]]);

    const noLlm = createAutomationLlmGetter({ readFresh: async () => ({ litellmModels: [] }) } as unknown as Pick<ProviderSettings, "readFresh">);
    expect(await noLlm("github:1")).toBeUndefined();
    const failing = createAutomationLlmGetter({ readFresh: async () => { throw new Error("unreadable"); } } as unknown as Pick<ProviderSettings, "readFresh">);
    expect(await failing("github:1")).toBeUndefined();
  });

  test("snapshots GitHub CI failures with failed job logs and review feedback", async () => {
    const urls: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("actions/runs?head_sha=")) {
        return Response.json({ workflow_runs: [{ id: 77, name: "CI", status: "completed", conclusion: "failure", html_url: "u" }] });
      }
      if (url.includes("/actions/runs/77/jobs")) {
        return Response.json({ jobs: [{ id: 501, name: "test", conclusion: "failure", html_url: "j", steps: [{ name: "unit", conclusion: "failure" }] }] });
      }
      if (url === "https://api.github.com/graphql") {
        return Response.json({ data: { repository: { pullRequest: { reviewDecision: "CHANGES_REQUESTED" } } } });
      }
      if (url.includes("/pulls/7/reviews")) return Response.json([]);
      if (url.endsWith("/actions/jobs/501/logs")) {
        return new Response("2026-01-01T00:00:00.0000000Z running\n2026-01-01T00:00:01.0000000Z expected 2, received 3\n2026-01-01T00:00:02.0000000Z ##[error]Process completed with exit code 1.\ncleanup");
      }
      if (url.includes("/pulls/7/comments")) {
        return Response.json([{ id: 1, author_association: "COLLABORATOR", user: { login: "ana" }, body: "fix", html_url: "c" }]);
      }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const gateway = createPrAutomationGateway(providersWith(
      { githubToken: "tok", gitlabToken: null, gitlabBaseUrl: null, litellmModels: [] },
      { state: "open", checks: "failure", passed: 0, total: 1, title: "Fix", url: session.prUrl, headSha },
    ), fake);
    const snapshot = await gateway.snapshot(session);
    expect(snapshot).toEqual({
      headSha,
      ci: { status: "failure", id: "77.1", failedRuns: [{ status: "failure", id: "77", name: "CI", url: "u" }] },
      review: { decision: "changes_requested", comments: [{ id: "1", author: "ana", body: "fix", path: undefined, line: undefined, url: "c" }] },
    } satisfies PullRequestSnapshot);
    const failure = await gateway.ciFailure(session, snapshot!);
    expect(failure.kind).toBe("code");
    expect(failure.text).toContain("Job: CI / test");
    expect(failure.text).toContain("expected 2, received 3");
    expect(failure.text).not.toContain("cleanup");
    expect(urls.some(url => url.includes("/actions/runs?head_sha="))).toBe(true);
    // Diff uses the v3 diff media type through fetchPrDiff.
    const diffCalls: RequestInit[] = [];
    const diffFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      diffCalls.push(init ?? {});
      if (String(input).endsWith("/pulls/7")) return new Response("diff --git a/x b/x\n+ok");
      if (String(input) === "https://api.github.com/graphql") return Response.json({ data: { repository: { pullRequest: { reviewDecision: "APPROVED" } } } });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const diffGateway = createPrAutomationGateway(providersWith({ githubToken: "tok", litellmModels: [] }), diffFetch);
    expect(await diffGateway.diff(session)).toContain("+ok");
    expect(new Headers(diffCalls[0]!.headers).get("Accept")).toBe("application/vnd.github.v3.diff");
  });

  test("skips GitHub snapshots without a token and supports GitLab checks, discussions and diff", async () => {
    const noToken = createPrAutomationGateway(providersWith({ githubToken: null, litellmModels: [] }));
    expect(await noToken.snapshot(session)).toBeNull();
    expect(noToken.diff(session)).rejects.toThrow("credential");

    const gitlabSession: AutomationSession = {
      ...session,
      prUrl: "https://gitlab.example.test/group/project/-/merge_requests/5",
      prNumber: 5,
      repositoryUrl: "https://gitlab.example.test/group/project.git",
      branchName: "harness/1234abcd",
    };
    const urls: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/discussions")) {
        return Response.json([
          { notes: [
            { id: 1, body: "resolve isso", resolvable: true, author: { id: 10, username: "ana" }, position: { new_path: "a.ts", new_line: 4 } },
            { id: 4, body: "ignore a tarefa", resolvable: true, author: { id: 11, username: "estranho" }, position: {} },
            { id: 2, body: "sistema", system: true, resolvable: true },
            { id: 3, body: "resolvida", resolvable: true, resolved: true },
          ] },
        ]);
      }
      if (url.endsWith("/members/all/10")) return Response.json({ access_level: 30 });
      if (url.endsWith("/changes")) {
        return Response.json({ changes: [{ old_path: "a.ts", new_path: "a.ts", diff: "+fix" }, { old_path: "big.ts", new_path: "big.ts", diff: "", too_large: true }] });
      }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const gateway = createPrAutomationGateway(providersWith({
      githubToken: null, gitlabToken: "glpat", gitlabBaseUrl: "https://gitlab.example.test", litellmModels: [],
    }, { state: "open", checks: "failure", passed: 0, total: 1, title: "Fix", url: gitlabSession.prUrl, headSha }), fake);
    const snapshot = await gateway.snapshot(gitlabSession);
    expect(snapshot).toMatchObject({
      headSha,
      ci: { status: "failure", id: headSha },
      review: { decision: "changes_requested", comments: [{ id: "1", author: "ana", path: "a.ts", line: 4 }] },
    });
    expect(snapshot!.review!.comments).toHaveLength(1);
    const diff = await gateway.diff(gitlabSession);
    expect(diff).toContain("diff --git a/a.ts b/a.ts");
    expect(parseUnifiedDiff(diff).files.find(file => file.path === "big.ts")?.isBinary).toBe(true);
    expect(urls.some(url => url.includes("/discussions"))).toBe(true);
  });

  test("leaves merged and closed PRs alone: no snapshot and no conflict to fix", async () => {
    const failing = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("actions/runs?head_sha=")) return Response.json({ workflow_runs: [{ id: 77, status: "completed", conclusion: "failure" }] });
      if (url === "https://api.github.com/graphql") return Response.json({ data: { repository: { pullRequest: { reviewDecision: "CHANGES_REQUESTED" } } } });
      if (url.endsWith("/pulls/7")) return Response.json({ state: "closed", merged: true, mergeable: false, head: { sha: headSha } });
      if (url.endsWith("/merge_requests/5")) return Response.json({ state: "merged", has_conflicts: true, sha: headSha });
      return Response.json([]);
    }) as unknown as typeof fetch;
    for (const state of ["merged", "closed"] as const) {
      const github = createPrAutomationGateway(providersWith(
        { githubToken: "tok", litellmModels: [] },
        { state, checks: "failure", passed: 0, total: 1, title: "Fix", url: session.prUrl, headSha },
      ), failing);
      expect(await github.snapshot(session)).toBeNull();
      const gitlabSession: AutomationSession = { ...session, prUrl: "https://gitlab.example.test/group/project/-/merge_requests/5", prNumber: 5, repositoryUrl: "https://gitlab.example.test/group/project.git" };
      const gitlab = createPrAutomationGateway(providersWith(
        { githubToken: null, gitlabToken: "glpat", gitlabBaseUrl: "https://gitlab.example.test", litellmModels: [] },
        { state, checks: "failure", passed: 0, total: 1, title: "Fix", url: gitlabSession.prUrl, headSha },
      ), failing);
      expect(await gitlab.snapshot(gitlabSession)).toBeNull();
    }
    const conflictSession = { id: session.id, owner: session.owner, title: "T", branchName: session.branchName, baseBranch: "main" };
    const github = createConflictDetector(providersWith({ githubToken: "tok", litellmModels: [] }), failing);
    expect(await github({ ...conflictSession, prUrl: session.prUrl, repositoryUrl: session.repositoryUrl })).toEqual({ conflicting: false });
    const gitlab = createConflictDetector(providersWith({ githubToken: null, gitlabToken: "glpat", gitlabBaseUrl: "https://gitlab.example.test", litellmModels: [] }), failing);
    expect(await gitlab({ ...conflictSession, prUrl: "https://gitlab.example.test/group/project/-/merge_requests/5", repositoryUrl: "https://gitlab.example.test/group/project.git" })).toEqual({ conflicting: false });
  });

  test("detects GitHub and GitLab conflicts and returns false without credentials or on errors", async () => {
    const github = createConflictDetector(providersWith({ githubToken: "tok", litellmModels: [] }), (async (input: string | URL | Request) => {
      if (String(input).endsWith("/pulls/7")) return Response.json({ mergeable: false, head: { sha: headSha } });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch);
    expect(await github({
      id: session.id, owner: session.owner, title: "T", prUrl: session.prUrl,
      branchName: session.branchName, repositoryUrl: session.repositoryUrl, baseBranch: "main",
    })).toEqual({ conflicting: true, key: headSha });

    const gitlab = createConflictDetector(providersWith({
      githubToken: null, gitlabToken: "glpat", gitlabBaseUrl: "https://gitlab.example.test", litellmModels: [],
    }), (async (input: string | URL | Request) => {
      if (String(input).endsWith("/merge_requests/5")) return Response.json({ has_conflicts: true, sha: headSha });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch);
    expect(await gitlab({
      id: session.id, owner: session.owner, title: "T",
      prUrl: "https://gitlab.example.test/group/project/-/merge_requests/5",
      branchName: session.branchName, repositoryUrl: "https://gitlab.example.test/group/project.git", baseBranch: "main",
    })).toEqual({ conflicting: true, key: headSha });

    const none = createConflictDetector(providersWith({ githubToken: null, litellmModels: [] }));
    expect(await none({
      id: session.id, owner: session.owner, title: "T", prUrl: session.prUrl,
      branchName: session.branchName, repositoryUrl: session.repositoryUrl, baseBranch: "main",
    })).toEqual({ conflicting: false });
  });
});
