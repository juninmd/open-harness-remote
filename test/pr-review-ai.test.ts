import { describe, expect, test } from "bun:test";
import type { LlmFn } from "../src/server/llm";
import { chunkDiff, reviewWithAi } from "../src/server/pr-review-ai";
import { parseUnifiedDiff } from "../src/server/pr-review";

const diff = `diff --git a/src/pay.ts b/src/pay.ts
--- a/src/pay.ts
+++ b/src/pay.ts
@@ -1,2 +1,2 @@
 export function charge(total: number) {
-  if (total <= 0) throw new Error("invalid total");
+  return gateway.charge(total);
@@ -80,1 +80,2 @@
 export const refund = (total: number) =>
+  gateway.charge(-total);
`;
const input = { headSha: "a".repeat(40), title: "Cobrança", diff };
const finding = (over: Record<string, unknown> = {}) => ({
  severity: "blocker", path: "src/pay.ts", line: 1, evidence: "return gateway.charge(total);", message: "Cobra valores negativos.", ...over,
});

/** Answers the review prompt with `findings` and the verification prompt with `verdicts`. */
function model(findings: unknown[], verdicts?: unknown[]): LlmFn {
  return async (_prompt, system) => system?.includes("double-check")
    ? verdicts && JSON.stringify({ verdicts })
    : JSON.stringify({ summary: "Resumo.", findings });
}
const confirmed = [{ id: 0, verdict: "confirmed", scenario: "total = -5 cobra -5" }];

describe("AI review grounded in the diff", () => {
  test("keeps a finding whose quote exists and takes the line from the quote, not from the model", async () => {
    const review = await reviewWithAi(input, model([finding({ line: 999 })], confirmed));
    expect(review.findings).toEqual([{ severity: "blocker", path: "src/pay.ts", line: 2, message: "Cobra valores negativos." }]);
    expect(review.discarded).toBe(0);
    const second = await reviewWithAi(input, model([finding({ evidence: "gateway.charge(-total);" })], confirmed));
    expect(second.findings[0]!.line).toBe(81);
  });

  test("discards invented code, unknown files, trivial quotes and malformed items", async () => {
    const review = await reviewWithAi(input, model([
      finding({ evidence: "db.query(userInput)" }),
      finding({ path: "src/other.ts" }),
      finding({ evidence: "}" }),
      finding({ evidence: undefined }),
      finding({ severity: "critical" }),
      null,
    ], confirmed));
    expect(review.findings).toEqual([]);
    expect(review.discarded).toBe(6);
  });

  test("a quote found only in removed code cannot block", async () => {
    const review = await reviewWithAi(input, model([finding({ evidence: 'if (total <= 0) throw new Error("invalid total");' })]));
    expect(review.findings).toEqual([{ severity: "warning", path: "src/pay.ts", message: "Cobra valores negativos." }]);
  });

  test("refuted blockers disappear, unproven ones become warnings and unverified ones stay", async () => {
    const severities = async (verdicts?: unknown[]) =>
      (await reviewWithAi(input, model([finding()], verdicts))).findings.map(item => item.severity);
    expect(await severities([{ id: 0, verdict: "refuted", scenario: "x" }])).toEqual([]);
    expect(await severities([{ id: 0, verdict: "downgraded", scenario: "x" }])).toEqual(["warning"]);
    expect(await severities([{ id: 0, verdict: "confirmed", scenario: "" }])).toEqual(["warning"]);
    expect(await severities([])).toEqual(["blocker"]);
    expect(await severities(undefined)).toEqual(["blocker"]);
  });

  test("has no opinion of its own: code that looks risky yields nothing unless the model reports it", async () => {
    const risky = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -0,0 +1,2 @@\n+eval(code);\n+debugger;\n";
    expect((await reviewWithAi({ ...input, diff: risky }, model([]))).findings).toEqual([]);
  });

  test("an unusable or missing answer and an empty diff fail instead of reading as clean", async () => {
    let calls = 0;
    expect(reviewWithAi(input, async () => { calls++; return "looks good to me"; })).rejects.toThrow("usable review");
    await Bun.sleep(1);
    expect(calls).toBe(2);
    expect(reviewWithAi(input, async () => undefined)).rejects.toThrow("usable review");
    expect(reviewWithAi({ ...input, diff: "" }, model([]))).rejects.toThrow("empty");
  });

  test("large diffs are split without losing lines, and what does not fit is reported", () => {
    const file = (name: string, lines: number) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, index) => `+const v${index} = ${index};`).join("\n")}\n`;
    const files = parseUnifiedDiff(file("a.ts", 100) + file("b.ts", 100) + "diff --git a/c.png b/c.png\nBinary files a/c.png and b/c.png differ\n").files;
    const all = chunkDiff(files, 1000, 50);
    expect(all.chunks.every(chunk => chunk.text.length <= 1000)).toBe(true);
    expect(all.chunks.map(chunk => chunk.text).join("").match(/const v/g)).toHaveLength(200);
    expect(all.skipped).toEqual(["c.png"]);
    expect(chunkDiff(files, 1000, 1).skipped.sort()).toEqual(["a.ts", "b.ts", "c.png"]);
  });
});
