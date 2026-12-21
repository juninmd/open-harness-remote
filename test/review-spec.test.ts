import { describe, expect, test } from "bun:test";
import {
  buildReviewFingerprint,
  buildReviewRecoveryPrompt,
  fetchPrDiff,
  fetchReviewComments,
  fetchReviewDecision,
  parsePrNumber,
  parseReviewDecision,
} from "../src/server/review-monitor";
import {
  buildComplianceRecoveryPrompt,
  buildCompliancePrompt,
  extractAcceptanceCriteria,
  formatSpecCompliance,
  verifySpecCompliance,
} from "../src/server/spec-compliance";
import { fitSessionPrompt } from "../src/server/automation-prompt";

describe("review monitor", () => {
  test("parses decisions, PR numbers and stable comment fingerprints", () => {
    expect(parseReviewDecision("APPROVED")).toBe("approved");
    expect(parseReviewDecision("CHANGES_REQUESTED")).toBe("changes_requested");
    expect(parseReviewDecision("REVIEW_REQUIRED")).toBe("review_pending");
    expect(parseReviewDecision(undefined)).toBe("review_pending");
    expect(parsePrNumber("https://github.com/o/r/pull/42")).toBe(42);
    expect(parsePrNumber("https://gitlab.com/a/b/-/merge_requests/7")).toBeNull();
    const comment = (id: string, extra: Partial<{ path: string; line: number }> = {}) =>
      ({ id, author: "ana", body: "troque isso", url: `u${id}`, ...extra });
    expect(buildReviewFingerprint([comment("2"), comment("1")])).toBe(buildReviewFingerprint([comment("1"), comment("2")]));
    expect(buildReviewFingerprint([comment("1")])).not.toBe(buildReviewFingerprint([comment("1"), comment("2")]));
    expect(buildReviewFingerprint([])).toBe("");
  });

  test("review recovery prompt locates comments on files and forbids branches/pushes", () => {
    const prompt = buildReviewRecoveryPrompt(
      { id: "s1", title: "Add search" },
      [
        { id: "1", author: "ana", body: "valide a entrada", url: "u1", path: "src/search.ts", line: 12 },
        { id: "2", author: "bia", body: "faltou teste", url: "u2" },
      ],
      "harness/1234abcd",
    );
    expect(prompt).toContain("**File:** `src/search.ts`:12");
    expect(prompt).toContain("**General comment**");
    expect(prompt).toContain("valide a entrada");
    expect(prompt).toContain("fix: address review feedback");
    expect(prompt).toContain("do not run git push");
    expect(prompt).toContain("harness/1234abcd");
  });

  test("fetches review decision, comments and diff from GitHub with the token", async () => {
    const urls: string[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok");
      if (url === "https://api.github.com/graphql") {
        const body = JSON.parse(String(init?.body)) as { query: string; variables: { p: number } };
        expect(body.variables.p).toBe(7);
        return Response.json({ data: { repository: { pullRequest: { reviewDecision: "CHANGES_REQUESTED" } } } });
      }
      if (url.includes("/pulls/7/comments")) {
        return Response.json([
          { id: 11, user: { login: "ana" }, body: "corrija", path: "a.ts", line: 3, html_url: "u11" },
          { id: 12, user: null, body: "geral", html_url: "u12" },
          "malformed",
        ]);
      }
      if (url === "https://api.github.com/repos/o/r/pulls/7") return new Response("diff --git a/a b/a\n+fix");
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    expect(await fetchReviewDecision("https://github.com/o/r.git", 7, "tok", fake)).toBe("changes_requested");
    expect(await fetchReviewComments("https://github.com/o/r.git", 7, "tok", fake)).toEqual([
      { id: "11", author: "ana", body: "corrija", path: "a.ts", line: 3, url: "u11" },
      { id: "12", author: "unknown", body: "geral", path: undefined, line: undefined, url: "u12" },
    ]);
    expect(await fetchPrDiff("https://github.com/o/r.git", 7, "tok", fake)).toContain("+fix");
    expect(await fetchReviewDecision("https://gitlab.com/o/r", 7, "tok", fake)).toBe("review_pending");
    expect(await fetchReviewComments("https://gitlab.com/o/r", 7, "tok", fake)).toEqual([]);
    expect(await fetchPrDiff("https://gitlab.com/o/r", 7, "tok", fake)).toBe("");
    expect(await fetchReviewDecision("https://github.com/o/r", 7, "tok", (async () => new Response("", { status: 500 })) as unknown as typeof fetch))
      .toBe("review_pending");
    expect(await fetchReviewComments("https://github.com/o/r", 7, "tok", (async () => { throw new Error("offline"); }) as unknown as typeof fetch))
      .toEqual([]);
    expect(await fetchPrDiff("https://github.com/o/r", 7, "tok", (async () => new Response("", { status: 500 })) as unknown as typeof fetch))
      .toBe("");
    expect(urls.length).toBeGreaterThan(0);
  });
});

describe("spec compliance", () => {
  test("extracts checklist criteria and markdown list criteria in Portuguese and English", () => {
    expect(extractAcceptanceCriteria("- [ ] login funciona\n- [x] ignorado\n- [ ] logout funciona")).toEqual([
      "login funciona",
      "logout funciona",
    ]);
    expect(extractAcceptanceCriteria("Critérios de aceite:\n- um\n2. dois\n## seção")).toEqual(["um", "dois"]);
    expect(extractAcceptanceCriteria("Acceptance Criteria:\n* first\n- second\n---\nlater")).toEqual(["first", "second"]);
    expect(extractAcceptanceCriteria("texto sem critérios")).toEqual([]);
  });

  test("verifies criteria through an injected LLM, parses fenced JSON and reports unmet items", async () => {
    const prompts: string[] = [];
    const llm = async (prompt: string) => {
      prompts.push(prompt);
      return '```json\n{"criteria":[{"criterion":"a","met":true,"evidence":"ok"},{"criterion":"b","met":false,"evidence":"faltou"}],"summary":"1/2","passed":false}\n```';
    };
    const result = await verifySpecCompliance("Tarefa", "- [ ] a\n- [ ] b", "diff --git", llm);
    expect(result.success).toBe(false);
    expect(result.unmetCriteria).toEqual(["b: faltou"]);
    expect(result.allResults).toHaveLength(2);
    expect(prompts[0]).toContain("1. a\n2. b");
    const formatted = formatSpecCompliance(result.allResults);
    expect(formatted).toContain("**1/2 criteria met**");
    expect(formatted).toContain("| b | Not Met | faltou |");
    expect(formatted).toContain("| a | Met | ok |");
  });

  test("passes when all criteria are met and skips when there are no criteria", async () => {
    const llm = async () => '{"criteria":[{"criterion":"a","met":true,"evidence":"ok"}],"passed":true}';
    expect(await verifySpecCompliance("T", "- [ ] a", "diff", llm)).toMatchObject({ success: true, unmetCriteria: [] });
    let called = false;
    const none = await verifySpecCompliance("T", "sem critérios", "diff", async () => { called = true; return "x"; });
    expect(none).toEqual({ success: true, unmetCriteria: [], allResults: [] });
    expect(called).toBe(false);
  });

  test("fails safe without LLM, without diff, on LLM failure or malformed JSON", async () => {
    expect(await verifySpecCompliance("T", "- [ ] a", "diff", undefined)).toMatchObject({ success: false, unmetCriteria: ["Failed to verify criteria: LLM unavailable"] });
    expect(await verifySpecCompliance("T", "- [ ] a", "  ", async () => "x")).toMatchObject({ success: false, unmetCriteria: ["Diff is empty, cannot verify criteria"] });
    expect(await verifySpecCompliance("T", "- [ ] a", "diff", async () => undefined)).toMatchObject({ success: false, unmetCriteria: ["Failed to verify criteria: LLM unavailable"] });
    expect(await verifySpecCompliance("T", "- [ ] a", "diff", async () => "not json")).toMatchObject({ success: false, unmetCriteria: ["Invalid LLM response for spec verification"] });
    expect(await verifySpecCompliance("T", "- [ ] a", "diff", async () => '{"criteria":"nope"}')).toMatchObject({ success: false });
  });

  test("compliance prompts include criteria, diff and recovery instructions", () => {
    expect(buildCompliancePrompt("T", ["a", "b"], "DIFF")).toContain("1. a\n2. b");
    expect(buildCompliancePrompt("T", ["a"], "DIFF")).toContain("```diff\nDIFF\n```");
    const recovery = buildComplianceRecoveryPrompt("T", [{ criterion: "a", evidence: "faltou" }]);
    expect(recovery).toContain('continuing work on: "T"');
    expect(recovery).toContain("**a**");
    expect(recovery).toContain("do not run git push");
  });

  test("fits automation prompts inside the OpenCode 3000 character limit without breaking short ones", () => {
    expect(fitSessionPrompt("  hello  ")).toBe("hello");
    const long = fitSessionPrompt("x".repeat(5000));
    expect(long.length).toBeLessThanOrEqual(3000);
    expect(long).toContain("[resumo truncado");
    expect(fitSessionPrompt("abcdef", 4)).toBe("abcd");
  });
});
