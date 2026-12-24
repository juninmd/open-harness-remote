import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { readdirSync } from "node:fs";
import { pollGitHubCi, workflowRunDurationMs } from "../src/server/ci-monitor";
import {
  CiMetrics,
  computeCiMetrics,
  normalizeRepository,
  p50,
  p90,
  percentile,
  type CiRunSample,
} from "../src/server/ci-metrics";
import {
  GoalRunner,
  Goals,
  buildGoalPrompt,
  evaluateGoal,
  isGoalDue,
  parseGoalCreate,
  parseGoalPatch,
  type CiGoal,
} from "../src/server/goals";
import { SessionError } from "../src/server/sessions";

const now = new Date("2026-12-23T12:00:00.000Z");
const at = (daysAgo: number, hoursAgo = 0) => new Date(now.getTime() - daysAgo * 86_400_000 - hoursAgo * 3_600_000).toISOString();

const sample = (over: Partial<CiRunSample> = {}): CiRunSample => ({
  repository: "acme/site",
  workflowName: "CI",
  runId: "1",
  status: "success",
  durationMs: 120_000,
  recordedAt: at(1),
  ...over,
});

describe("CI duration metric math", () => {
  test("computes p50/p90 with linear interpolation and empty/single edges", () => {
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([], 0.9)).toBe(0);
    expect(percentile([100], 0.5)).toBe(100);
    expect(percentile([100], 0.9)).toBe(100);
    expect(p50([100, 200, 300, 400])).toBe(250);
    expect(p90([100, 200, 300, 400])).toBe(370);
    expect(p50([400, 100, 300, 200])).toBe(250);
    expect(percentile([10, 20, 30], 1)).toBe(30);
    expect(percentile([10, 20, 30], -1)).toBe(10);
  });

  test("aggregates count, p50, p90, pass rate, trend, workflows and slowest runs", () => {
    const samples: CiRunSample[] = [
      sample({ runId: "a", durationMs: 100_000, recordedAt: at(4, 1) }),
      sample({ runId: "b", durationMs: 200_000, recordedAt: at(3, 1), workflowName: "Lint" }),
      sample({ runId: "c", durationMs: 300_000, status: "failure", recordedAt: at(2, 1) }),
      sample({ runId: "d", durationMs: 400_000, recordedAt: at(1, 1), workflowName: "Lint" }),
      sample({ runId: "e", durationMs: 500_000, recordedAt: at(0, 1) }),
    ];
    const summary = computeCiMetrics(samples, { now, windowDays: 7 });
    expect(summary).toMatchObject({
      windowDays: 7,
      count: 5,
      p50Ms: 300_000,
      p90Ms: 460_000,
      passRate: 0.8,
      trend: "worsening",
      previousP90Ms: 190_000,
      trendDeltaPct: 152.6,
    });
    expect(summary.workflows.map(workflow => workflow.workflowName)).toEqual(["CI", "Lint"]);
    expect(summary.slowestWorkflows[0]).toMatchObject({ workflowName: "CI", count: 3, passRate: 2 / 3 });
    expect(summary.recentRuns).toHaveLength(5);
    expect(summary.recentRuns[0]!.runId).toBe("e");

    const single = computeCiMetrics([sample({ durationMs: 90_000 })], { now });
    expect(single).toMatchObject({ count: 1, p50Ms: 90_000, p90Ms: 90_000, passRate: 1, trend: "unknown", previousP90Ms: null });
    expect(single.slowestWorkflows).toHaveLength(1);

    const empty = computeCiMetrics([], { now });
    expect(empty).toMatchObject({ count: 0, p50Ms: 0, p90Ms: 0, passRate: 0, trend: "unknown", workflows: [], slowestWorkflows: [], recentRuns: [] });
  });

  test("filters by window, repository and improved trend", () => {
    const samples: CiRunSample[] = [
      sample({ runId: "old", durationMs: 900_000, recordedAt: at(20) }),
      sample({ runId: "recent-slow", durationMs: 300_000, recordedAt: at(3) }),
      sample({ runId: "recent-fast", durationMs: 120_000, recordedAt: at(1) }),
      sample({ runId: "other", repository: "acme/other", durationMs: 50_000, recordedAt: at(1) }),
    ];
    expect(computeCiMetrics(samples, { now, windowDays: 7 }).count).toBe(3);
    const wider = computeCiMetrics(samples, { now, windowDays: 30 });
    expect(wider.count).toBe(4);
    const filtered = computeCiMetrics(samples, { now, windowDays: 7, repository: "https://github.com/Acme/Site.git" });
    expect(filtered).toMatchObject({ repository: "acme/site", count: 2, trend: "improving" });
    expect(normalizeRepository("https://github.com/Acme/Site.git")).toBe("acme/site");
    expect(normalizeRepository("acme/site")).toBe("acme/site");
    expect(() => computeCiMetrics(samples, { now, windowDays: 0 })).toThrow(SessionError);
  });
});

describe("CI optimization goals validation and evaluation", () => {
  const goal: CiGoal = {
    id: "11111111-2222-4333-8444-555555555555",
    ownerId: "github:1",
    repository: "acme/site",
    metric: "ci_p90_ms",
    targetMs: 300_000,
    windowDays: 7,
    scheduleCron: "0 9 * * 1",
    enabled: true,
    lastEvaluatedAt: null,
    lastMeasuredMs: null,
    lastStatus: null,
  };

  test("parses goal creation defaults, aliases and rejects malformed fields", () => {
    expect(parseGoalCreate({
      repository: "https://github.com/Acme/Site.git",
      targetMs: 300_000,
    })).toEqual({
      repository: "acme/site",
      metric: "ci_p90_ms",
      targetMs: 300_000,
      windowDays: 7,
      scheduleCron: "0 9 * * 1",
      enabled: true,
    });
    expect(parseGoalCreate({
      repository: "acme/site", metric: "p50", targetMs: 120_000, windowDays: 30,
      scheduleCron: "0 8 * * 1", enabled: false,
    })).toMatchObject({ metric: "ci_p50_ms", windowDays: 30, enabled: false });
    expect(parseGoalPatch({ enabled: false, targetMs: 200_000, metric: "p90" }))
      .toEqual({ enabled: false, targetMs: 200_000, metric: "ci_p90_ms" });
    const bads: unknown[] = [
      null, [], "x",
      { repository: "", targetMs: 300_000 },
      { repository: "not a repo", targetMs: 300_000 },
      { repository: "acme/site", targetMs: 0 },
      { repository: "acme/site", targetMs: -1 },
      { repository: "acme/site", targetMs: "5min" },
      { repository: "acme/site", targetMs: 300_000, metric: "duration" },
      { repository: "acme/site", targetMs: 300_000, windowDays: 0 },
      { repository: "acme/site", targetMs: 300_000, windowDays: 91 },
      { repository: "acme/site", targetMs: 300_000, scheduleCron: "bad" },
      { repository: "acme/site", targetMs: 300_000, enabled: "yes" },
    ];
    for (const bad of bads) expect(() => parseGoalCreate(bad)).toThrow(SessionError);
    for (const bad of [null, [], { targetMs: "1" }, { enabled: 1 }, { scheduleCron: "bad" }]) {
      expect(() => parseGoalPatch(bad)).toThrow(SessionError);
    }
  });

  test("evaluates met, missed and insufficient data against the configured metric", () => {
    const summary = computeCiMetrics([
      sample({ runId: "1", durationMs: 240_000, recordedAt: at(2) }),
      sample({ runId: "2", durationMs: 280_000, recordedAt: at(1) }),
    ], { now });
    expect(evaluateGoal(goal, summary)).toMatchObject({ status: "met", met: true, measuredMs: 276_000 });
    expect(evaluateGoal({ metric: "ci_p90_ms", targetMs: 200_000 }, summary))
      .toMatchObject({ status: "missed", met: false, measuredMs: 276_000 });
    expect(evaluateGoal({ metric: "ci_p50_ms", targetMs: 250_000 }, summary))
      .toMatchObject({ status: "missed", met: false, measuredMs: 260_000 });
    const empty = computeCiMetrics([], { now });
    expect(evaluateGoal(goal, empty)).toMatchObject({ status: "insufficient_data", met: false, measuredMs: null });
  });

  test("builds a rich goal prompt with target, measured percentiles, slowest workflows and recent runs", () => {
    const summary = computeCiMetrics([
      sample({ runId: "r1", workflowName: "E2E tests", durationMs: 420_000, status: "failure", recordedAt: at(3) }),
      sample({ runId: "r2", workflowName: "Build", durationMs: 150_000, recordedAt: at(2) }),
      sample({ runId: "r3", workflowName: "E2E tests", durationMs: 390_000, recordedAt: at(1) }),
    ], { now });
    const prompt = buildGoalPrompt(goal, summary);
    expect(prompt).toContain("acme/site");
    expect(prompt).toContain("5 min (300000 ms)");
    expect(prompt).toContain("p90");
    expect(prompt).toContain("Slowest workflows");
    expect(prompt).toContain("E2E tests");
    expect(prompt).toContain("Recent CI duration breakdown");
    expect(prompt).toContain("E2E tests");
    expect(prompt).toContain("Do NOT create a new branch");
    expect(prompt).toContain("Measured CI performance");
  });

  test("goal runner evaluates due goals and launches only when missed", async () => {
    const constrained = computeCiMetrics([sample({ runId: "1", workflowName: "E2E tests", durationMs: 400_000, recordedAt: at(1) })], { now });
    const good = computeCiMetrics([sample({ runId: "2", durationMs: 100_000, recordedAt: at(1) })], { now });
    const measured = new Map([[goal.id, constrained], ["met-goal", good]]);
    const saved: string[] = [];
    const launched: Array<{ id: string; prompt: string }> = [];
    const errors: string[] = [];
    const runner = new GoalRunner({
      listDue: async () => [goal, { ...goal, id: "met-goal" }],
      measure: async item => measured.get(item.id)!,
      saveEvaluation: async (item, evaluation) => { saved.push(`${item.id}:${evaluation.status}`); },
      launch: async (item, prompt) => { launched.push({ id: item.id, prompt }); },
      now: () => now.getTime(),
      onError: (_item, error) => { errors.push(String(error)); },
    });
    await runner.tick(now.getTime());
    expect(saved).toEqual([`${goal.id}:missed`, "met-goal:met"]);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.id).toBe(goal.id);
    expect(launched[0]!.prompt).toContain("E2E tests");
    expect(errors).toEqual([]);
    expect(isGoalDue({ ...goal, createdAt: "2026-12-14T09:00:00.000Z" }, now)).toBe(true);
    expect(isGoalDue({ ...goal, createdAt: now.toISOString() }, now)).toBe(false);
    expect(isGoalDue({ ...goal, enabled: false, createdAt: "2026-12-01T00:00:00.000Z" }, now)).toBe(false);
  });
});

describe("ci-monitor duration capture", () => {
  test("computes duration from run_started_at/updated_at with created_at fallback and ignores pending runs", () => {
    expect(workflowRunDurationMs({
      status: "completed",
      run_started_at: "2026-12-23T10:00:00Z",
      updated_at: "2026-12-23T10:04:12Z",
      created_at: "2026-12-23T09:59:00Z",
    })).toBe(252_000);
    expect(workflowRunDurationMs({
      status: "completed",
      created_at: "2026-12-23T10:00:00Z",
      updated_at: "2026-12-23T10:02:00Z",
    })).toBe(120_000);
    expect(workflowRunDurationMs({ status: "in_progress", created_at: "2026-12-23T10:00:00Z", updated_at: "2026-12-23T10:02:00Z" })).toBeNull();
    expect(workflowRunDurationMs({ status: "completed", created_at: "2026-12-23T10:03:00Z", updated_at: "2026-12-23T10:02:00Z" })).toBeNull();
  });

  test("reports completed workflow run samples to the observer", async () => {
    const seen: CiRunSample[] = [];
    const fake = (async () => Response.json({ workflow_runs: [{
      id: 42,
      name: "CI",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/acme/site/actions/runs/42",
      run_started_at: "2026-12-23T10:00:00Z",
      updated_at: "2026-12-23T10:03:20Z",
    }] })) as unknown as typeof fetch;
    const run = await pollGitHubCi("acme/site", "main", "tok", fake, value => { seen.push(value); });
    expect(run).toMatchObject({ status: "success", id: "42", name: "CI", durationMs: 200_000 });
    expect(seen).toEqual([{
      repository: "acme/site",
      workflowName: "CI",
      runId: "42",
      status: "success",
      durationMs: 200_000,
      recordedAt: "2026-12-23T10:03:20.000Z",
    }]);
  });
});

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("CiMetrics and Goals persist samples, aggregates and owner-scoped goals", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:${crypto.randomUUID()}`;
  const other = `github:${crypto.randomUUID()}`;
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    const fixedNow = new Date();
    const metrics = new CiMetrics(db, () => fixedNow);
    const repo = `acme/metrics-${crypto.randomUUID()}`;
    await metrics.record({ repository: repo, workflowName: "CI", runId: "1", status: "success", durationMs: 100_000, recordedAt: new Date(fixedNow.getTime() - 3_600_000).toISOString() });
    await metrics.record({ repository: repo, workflowName: "CI", runId: "2", status: "failure", durationMs: 300_000, recordedAt: new Date(fixedNow.getTime() - 1_800_000).toISOString() });
    // Upsert keeps one sample per run.
    await metrics.record({ repository: repo, workflowName: "CI", runId: "2", status: "success", durationMs: 200_000, recordedAt: new Date(fixedNow.getTime() - 1_800_000).toISOString() });
    const summary = await metrics.summary({ repository: repo, windowDays: 7, now: fixedNow });
    expect(summary).toMatchObject({ repository: repo.toLowerCase(), count: 2, p50Ms: 150_000, p90Ms: 190_000, passRate: 1 });
    expect(summary.workflows[0]).toMatchObject({ workflowName: "CI", count: 2 });

    const goals = new Goals(db, () => fixedNow);
    const goal = await goals.create(owner, parseGoalCreate({ repository: repo, targetMs: 150_000 }));
    expect(goal).toMatchObject({ ownerId: owner, repository: repo.toLowerCase(), targetMs: 150_000, lastStatus: null });
    expect(await goals.get(goal.id, other)).toBeNull();
    expect(await goals.list(other)).toEqual([]);
    const toggled = await goals.update(goal.id, owner, parseGoalPatch({ enabled: false }));
    expect(toggled).toMatchObject({ enabled: false });
    await goals.recordEvaluation(goal.id, { status: "missed", measuredMs: 190_000 }, fixedNow);
    expect(await goals.get(goal.id, owner)).toMatchObject({ lastStatus: "missed", lastMeasuredMs: 190_000 });
    expect(await goals.remove(goal.id, other)).toBe(false);
    expect(await goals.remove(goal.id, owner)).toBe(true);
    await db`DELETE FROM harness_ci_runs WHERE repository = ${repo.toLowerCase()}`;
  } finally {
    await db.close();
  }
}, 15000);
