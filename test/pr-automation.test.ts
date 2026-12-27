import { describe, expect, test } from "bun:test";
import {
  PrAutomation,
  type AutomationSession,
  type PrAutomationGateway,
  type PullRequestSnapshot,
} from "../src/server/pr-automation";
import type { CiFailure } from "../src/server/ci-failure";
import { MemoryPrAutomationStateStore, type PrAutomationStateStore } from "../src/server/pr-automation-state";
import { PrReviewService, type PrReviewResult } from "../src/server/pr-review";
import type { LlmFn } from "../src/server/llm";
import type { ReactionsConfig } from "../src/server/pr-reactions";

const session: AutomationSession = {
  id: "11111111-2222-4333-8444-555555555555",
  owner: "github:1",
  title: "Fix checkout",
  prUrl: "https://github.com/o/r/pull/7",
  prNumber: 7,
  branchName: "harness/1234abcd",
  repositoryUrl: "https://github.com/o/r.git",
  description: "",
  state: "stopped",
};

const snapshot = (over: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot => ({
  headSha: "a".repeat(40),
  ci: { status: "success", id: "run-1" },
  review: null,
  ...over,
});

function harness(initial: {
  sessions?: AutomationSession[];
  snapshots?: (PullRequestSnapshot | null)[];
  diffs?: string[];
  busy?: boolean;
  llm?: LlmFn;
  reactions?: ReactionsConfig;
  relaunchError?: Error;
  now?: number;
  failure?: CiFailure | ((id: string) => CiFailure);
  state?: PrAutomationStateStore;
} = {}) {
  let now = initial.now ?? 1_000_000;
  const snapshots = [...(initial.snapshots ?? [snapshot()])];
  const diffs = [...(initial.diffs ?? [""])];
  const launches: { prompt: string }[] = [];
  const notes: { message: string; kind: string }[] = [];
  let busy = initial.busy ?? false;
  const sessions = initial.sessions ?? [session];
  const gateway: PrAutomationGateway = {
    async snapshot() { return snapshots.length > 1 ? snapshots.shift()! : snapshots[0] ?? null; },
    async diff() { return diffs.length > 1 ? diffs.shift()! : diffs[0] ?? ""; },
    async ciFailure(_session, current) {
      const failure = initial.failure ?? { kind: "code" as const, text: "Job: test\n  - step: unit" };
      return typeof failure === "function" ? failure(current.ci!.id) : failure;
    },
  };
  const automation = new PrAutomation({
    listSessions: async () => sessions,
    gateway,
    isBusy: () => busy,
    relaunch: async (_session, prompt) => {
      if (initial.relaunchError) throw initial.relaunchError;
      launches.push({ prompt });
    },
    notify: async (_session, message, kind) => { notes.push({ message, kind }); },
    reactions: () => initial.reactions,
    llmFor: async () => initial.llm,
    now: () => now,
    state: initial.state,
  });
  return {
    automation,
    launches,
    notes,
    setBusy(value: boolean) { busy = value; },
    advance(ms: number) { now += ms; },
  };
}

describe("PrAutomation", () => {
  test("re-invokes on a new failed CI run only once, then ignores the same run", async () => {
    const h = harness({ snapshots: [snapshot({ ci: { status: "failure", id: "9" } })] });
    await h.automation.tick();
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.prompt).toContain("Job: test");
    expect(h.launches[0]!.prompt).toContain("do NOT run git push");
    expect(h.launches[0]!.prompt.length).toBeLessThanOrEqual(3000);
    // A different failing run triggers again within the retry budget.
    const h2 = harness({ failure: id => ({ kind: "code", text: id === "9" ? "first" : "second" }), snapshots: [
      snapshot({ ci: { status: "failure", id: "9" } }),
      snapshot({ ci: { status: "failure", id: "10" } }),
    ] });
    await h2.automation.tick();
    await h2.automation.tick();
    expect(h2.launches).toHaveLength(2);
    expect(h2.launches[1]!.prompt).toContain("second");
  });

  test("ci_failed respects max_retries and escalates to the user when the budget is exhausted", async () => {
    let run = 0;
    const h = harness({
      reactions: { ci_failed: { action: "reinvoke", max_retries: 2 } },
      snapshots: [{ get ci() { run++; return { status: "failure" as const, id: `run-${run}` }; }, headSha: "a".repeat(40), review: null }],
    });
    // The getter above increments on each snapshot access, so each tick sees a new run id.
    await h.automation.tick();
    await h.automation.tick();
    await h.automation.tick();
    expect(h.launches).toHaveLength(2);
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]!.kind).toBe("escalation");
    expect(h.notes[0]!.message).toContain("limite de tentativas atingido");
    expect(h.notes[0]!.message).toContain(session.prUrl);
    // Escalation is not repeated forever on the same exhausted budget.
    await h.automation.tick();
    expect(h.notes).toHaveLength(2);
    expect(h.launches).toHaveLength(2);
  });

  test("successful CI resets the ci_failed retry budget", async () => {
    const snapshots: PullRequestSnapshot[] = [
      snapshot({ ci: { status: "failure", id: "1" } }),
      snapshot({ ci: { status: "failure", id: "2" } }),
      snapshot({ ci: { status: "success", id: "2" } }),
      snapshot({ ci: { status: "failure", id: "3" } }),
    ];
    const h = harness({ snapshots, reactions: { ci_failed: { action: "reinvoke", max_retries: 2 } } });
    await h.automation.tick();
    await h.automation.tick();
    await h.automation.tick(); // success resets
    // A later failure with the same run id still re-invokes after reset.
    await h.automation.tick();
    expect(h.launches).toHaveLength(3);
    expect(h.notes).toHaveLength(0);
  });

  test("changes_requested is processed once per feedback fingerprint and again for new comments", async () => {
    const review = (id: string) => ({ decision: "changes_requested" as const, comments: [{ id, author: "ana", body: `fix ${id}`, url: `u${id}` }] });
    const h = harness({ snapshots: [
      snapshot({ review: review("1") }),
      snapshot({ review: review("1") }),
      snapshot({ review: review("2") }),
    ] });
    await h.automation.tick();
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.prompt).toContain("fix 1");
    expect(h.launches[0]!.prompt).toContain("do not run git push");
    await h.automation.tick();
    expect(h.launches).toHaveLength(2);
    expect(h.launches[1]!.prompt).toContain("fix 2");
  });

  test("approval notifies once, resets on a new head commit and can notify again", async () => {
    const approved = snapshot({ headSha: "a".repeat(40), review: { decision: "approved", comments: [] } });
    const later = snapshot({ headSha: "b".repeat(40), review: { decision: "approved", comments: [] } });
    const h = harness({ snapshots: [approved, approved, later] });
    await h.automation.tick();
    expect(h.launches).toHaveLength(0);
    expect(h.notes).toEqual([{ message: expect.stringContaining("PR aprovado"), kind: "info" }]);
    await h.automation.tick();
    expect(h.notes).toHaveLength(1);
    await h.automation.tick();
    expect(h.notes).toHaveLength(2);
  });

  test("spec compliance runs against criteria, re-invokes with unmet criteria and re-checks only on a new head", async () => {
    const criteria = "- [ ] checkout works\n- [ ] tests pass";
    const llm: LlmFn = async () => '{"criteria":[{"criterion":"checkout works","met":false,"evidence":"button missing"},{"criterion":"tests pass","met":true,"evidence":"ok"}]}';
    const h = harness({
      sessions: [{ ...session, description: criteria }],
      llm,
      diffs: ["diff --git a/x b/x\n+code"],
      snapshots: [
        snapshot({ headSha: "a".repeat(40) }),
        snapshot({ headSha: "a".repeat(40) }),
        snapshot({ headSha: "b".repeat(40) }),
      ],
    });
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.prompt).toContain("checkout works");
    expect(h.launches[0]!.prompt).toContain("Spec Compliance");
    expect(h.launches[0]!.prompt.length).toBeLessThanOrEqual(3000);
    // Same head does not re-verify and repeat.
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
    // New commit triggers a fresh compliance verification (and here still unmet, up to budget).
    await h.automation.tick();
    expect(h.launches).toHaveLength(2);
  });

  test("spec compliance passes when all criteria are met and skips sessions without criteria", async () => {
    const llm: LlmFn = async () => '{"criteria":[{"criterion":"a","met":true,"evidence":"ok"}]}';
    const passing = harness({ sessions: [{ ...session, description: "- [ ] a" }], llm, diffs: ["diff"], snapshots: [snapshot()] });
    await passing.automation.tick();
    expect(passing.launches).toHaveLength(0);
    const noCriteria = harness({ sessions: [{ ...session, description: "" }], llm, snapshots: [snapshot()] });
    await noCriteria.automation.tick();
    expect(noCriteria.launches).toHaveLength(0);
  });

  test("spec compliance failure fails safe without an LLM and escalates after validation_failed budget", async () => {
    const h = harness({
      sessions: [{ ...session, description: "- [ ] a" }],
      snapshots: [snapshot({ headSha: "a".repeat(40) }), snapshot({ headSha: "b".repeat(40) }), snapshot({ headSha: "c".repeat(40) })],
      diffs: ["diff"],
      reactions: { validation_failed: { action: "reinvoke", max_retries: 1 } },
    });
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
    await h.automation.tick();
    expect(h.notes.at(-1)).toMatchObject({ kind: "escalation" });
    expect(h.notes.at(-1)!.message).toContain("Critérios de aceite não cumpridos");
  });

  test("busy sessions and sessions without snapshot are skipped; relaunch errors notify instead of throwing", async () => {
    const busy = harness({ busy: true, snapshots: [snapshot({ ci: { status: "failure", id: "1" } })] });
    await busy.automation.tick();
    expect(busy.launches).toHaveLength(0);
    const none = harness({ snapshots: [null] });
    await none.automation.tick();
    expect(none.launches).toHaveLength(0);
    const failing = harness({
      snapshots: [snapshot({ ci: { status: "failure", id: "1" } })],
      relaunchError: new Error("Sem vagas"),
    });
    await failing.automation.tick();
    expect(failing.launches).toHaveLength(0);
    expect(failing.notes[0]).toMatchObject({ kind: "escalation" });
    expect(failing.notes[0]!.message).toContain("não foi possível retomar a sessão");
    expect(failing.notes[0]!.message).toContain("Sem vagas");
  });

  test("forgets removed sessions and resets their budgets when they return", async () => {
    let sessions: AutomationSession[] = [session];
    let runId = 0;
    const launches: string[] = [];
    const automation = new PrAutomation({
      listSessions: async () => sessions,
      gateway: {
        async snapshot() { runId++; return snapshot({ ci: { status: "failure", id: `run-${runId}` } }); },
        async diff() { return ""; },
        async ciFailure() { return { kind: "code" as const, text: "x" }; },
      },
      isBusy: () => false,
      relaunch: async (_s, prompt) => { launches.push(prompt); },
      notify: async () => {},
      reactions: () => ({ ci_failed: { action: "reinvoke", max_retries: 1 } }),
    });
    await automation.tick();
    await automation.tick();
    expect(launches).toHaveLength(1);
    sessions = [];
    await automation.tick(); // forgets session and budget
    sessions = [session];
    await automation.tick();
    expect(launches).toHaveLength(2);
  });

  test("Tick is guarded against concurrent runs", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const automation = new PrAutomation({
      listSessions: async () => { calls++; return [session]; },
      gateway: {
        async snapshot() { await gate; return snapshot(); },
        async diff() { return ""; },
        async ciFailure() { return { kind: "code" as const, text: "x" }; },
      },
      isBusy: () => false,
      relaunch: async () => {},
      notify: async () => {},
    });
    const first = automation.tick();
    await new Promise(resolve => setTimeout(resolve, 0));
    await automation.tick();
    release?.();
    await first;
    expect(calls).toBe(1);
  });

  test("a job refused for billing tells the owner once and never spends an attempt", async () => {
    const h = harness({
      failure: { kind: "blocked", text: "recent account payments have failed" },
      snapshots: [snapshot({ ci: { status: "failure", id: "1" } }), snapshot({ ci: { status: "failure", id: "2" } })],
      reactions: { ci_failed: { action: "reinvoke", max_retries: 1 } },
    });
    await h.automation.tick();
    await h.automation.tick();
    expect(h.launches).toHaveLength(0);
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]!.message).toContain("recent account payments have failed");
    expect(h.notes[0]!.message).toContain("O código não foi testado");
  });

  test("a CI failure that cannot be read is retried on the next tick instead of being lost", async () => {
    let calls = 0;
    const h = harness({
      snapshots: [snapshot({ ci: { status: "failure", id: "1" } })],
      failure: () => { if (++calls === 1) throw new Error("offline"); return { kind: "code", text: "boom" }; },
    });
    const warn = console.warn;
    console.warn = () => {};
    try { await h.automation.tick(); } finally { console.warn = warn; }
    expect(h.launches).toHaveLength(0);
    await h.automation.tick();
    expect(h.launches).toHaveLength(1);
  });

  test("a change request without any usable text reaches the owner once", async () => {
    const h = harness({ snapshots: [snapshot({ review: { decision: "changes_requested", comments: [] } })] });
    await h.automation.tick();
    await h.automation.tick();
    expect(h.launches).toHaveLength(0);
    expect(h.notes).toHaveLength(1);
  });

  test("the retry budget survives a manager restart", async () => {
    const state = new MemoryPrAutomationStateStore();
    const options = (id: string) => ({
      state, reactions: { ci_failed: { action: "reinvoke" as const, max_retries: 1 } },
      snapshots: [snapshot({ ci: { status: "failure" as const, id } })],
    });
    const first = harness(options("1"));
    await first.automation.tick();
    expect(first.launches).toHaveLength(1);
    const restarted = harness(options("2"));
    await restarted.automation.tick();
    expect(restarted.launches).toHaveLength(0);
    expect(restarted.notes[0]).toMatchObject({ kind: "escalation" });
  });
});

describe("automated review of a commit", () => {
  const review: PrReviewResult = {
    headSha: "a".repeat(40), findings: [], changedFiles: ["src/app.ts"], unreviewedFiles: [], discarded: 0, diffLines: 1, summary: "",
  };

  function reviewed(state: PrAutomationStateStore, ci: PullRequestSnapshot["ci"][], options: { analyze?: () => PrReviewResult; publish?: () => boolean } = {}) {
    let now = 0;
    let analyzed = 0;
    const posts: string[] = [];
    const notes: string[] = [];
    const service = new PrReviewService({ llmFor: async () => undefined });
    const automation = new PrAutomation({
      listSessions: async () => [session],
      gateway: {
        async snapshot() { return snapshot({ ci: ci.length > 1 ? ci.shift()! : ci[0]! }); },
        async diff() { return "diff"; },
        async ciFailure() { return { kind: "code", text: "boom" }; },
      },
      isBusy: () => false,
      relaunch: async () => {},
      notify: async (_session, message) => { notes.push(message); },
      reviewer: {
        analyze: async () => { analyzed++; return options.analyze ? options.analyze() : review; },
        decide: input => service.decide(input),
        publish: async input => {
          if (options.publish && !options.publish()) return false;
          posts.push(input.decision.decision);
          return true;
        },
      },
      reviewConfig: () => ({ policy: { autoApprove: true } }),
      state,
      now: () => now,
    });
    return { automation, posts, notes, analyzed: () => analyzed, advance: (ms: number) => { now += ms; } };
  }

  test("is approved once CI passes, without asking the model again", async () => {
    const h = reviewed(new MemoryPrAutomationStateStore(), [{ status: "pending", id: "1" }, { status: "pending", id: "1" }, { status: "success", id: "1" }]);
    for (let tick = 0; tick < 5; tick++) await h.automation.tick();
    expect(h.posts).toEqual(["comment", "approve"]);
    expect(h.analyzed()).toBe(1);
  });

  test("is not repeated after a manager restart", async () => {
    const state = new MemoryPrAutomationStateStore();
    const before = reviewed(state, [{ status: "success", id: "1" }]);
    await before.automation.tick();
    const after = reviewed(state, [{ status: "success", id: "1" }]);
    await after.automation.tick();
    expect(before.posts).toEqual(["approve"]);
    expect(after.posts).toEqual([]);
    expect(after.analyzed()).toBe(0);
  });

  test("a review that keeps failing is never approved, backs off and tells the owner", async () => {
    const h = reviewed(new MemoryPrAutomationStateStore(), [{ status: "success", id: "1" }], { analyze: () => { throw new Error("model down"); } });
    const warn = console.warn;
    console.warn = () => {};
    try {
      await h.automation.tick();
      await h.automation.tick();
      expect(h.analyzed()).toBe(1);
      for (let tick = 0; tick < 5; tick++) { h.advance(60 * 60_000); await h.automation.tick(); }
    } finally { console.warn = warn; }
    expect(h.analyzed()).toBe(3);
    expect(h.posts).toEqual([]);
    expect(h.notes).toEqual([expect.stringContaining("model down")]);
  });

  test("a post the provider refused is tried again, a limited number of times", async () => {
    let calls = 0;
    const h = reviewed(new MemoryPrAutomationStateStore(), [{ status: "success", id: "1" }], { publish: () => { calls++; return false; } });
    for (let tick = 0; tick < 6; tick++) await h.automation.tick();
    expect(calls).toBe(3);
    expect(h.analyzed()).toBe(1);
  });
});
