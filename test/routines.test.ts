import { describe, expect, test } from "bun:test";
import { parseRoutineCreate, parseRoutinePatch, type Routine } from "../src/server/routines";
import { RoutineRunner, isCapacityError } from "../src/server/routine-runner";
import { SessionError } from "../src/server/sessions";

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "11111111-2222-4333-8444-555555555555",
  environmentId: "env",
  ownerId: "github:1",
  title: "Daily review",
  prompt: "Review dependencies and tests",
  repositoryUrl: "https://github.com/o/r.git",
  defaultBranch: "main",
  cronExpression: "0 9 * * 1-5",
  timeZone: null,
  openPr: true,
  priority: "high",
  enabled: true,
  deadlineAt: null,
  maxMinutes: null,
  maxTokens: null,
  consecutiveFailures: 0,
  disabledReason: null,
  lastRunAt: null,
  nextRunAt: "2026-12-17T09:00:00.000Z",
  ...over,
});

describe("routine input validation", () => {
  test("parses creation payloads with defaults and rejects malformed fields", () => {
    expect(parseRoutineCreate({
      title: "  Daily  ",
      prompt: "  Review ",
      repositoryUrl: "https://github.com/o/r.git",
      defaultBranch: "main",
      cronExpression: " 0  9 * * 1-5 ",
    })).toEqual({
      title: "Daily",
      prompt: "Review",
      repositoryUrl: "https://github.com/o/r.git",
      defaultBranch: "main",
      cronExpression: "0 9 * * 1-5",
      timeZone: null,
      openPr: false,
      priority: "none",
      enabled: true,
      deadlineAt: null,
      maxMinutes: null,
      maxTokens: null,
    });
    expect(parseRoutineCreate({
      title: "T", prompt: "P", repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main",
      cronExpression: "0 9 * * *", openPr: true, priority: "urgent", enabled: false, deadlineAt: "2027-01-01T00:00:00Z",
    })).toMatchObject({ openPr: true, priority: "urgent", enabled: false, deadlineAt: "2027-01-01T00:00:00.000Z" });
    const bads: Record<string, unknown>[] = [
      { title: "", prompt: "p", cronExpression: "0 9 * * *" },
      { title: "x".repeat(101), prompt: "p", cronExpression: "0 9 * * *" },
      { title: "t", prompt: "", cronExpression: "0 9 * * *" },
      { title: "t", prompt: "x".repeat(3001), cronExpression: "0 9 * * *" },
      { title: "t", prompt: "p", cronExpression: "bad" },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", openPr: "yes" },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", priority: "critical" },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", enabled: 1 },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", deadlineAt: "tomorrow" },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", repositoryUrl: "not-a-url" },
      { title: "t", prompt: "p", cronExpression: "0 9 * * *", defaultBranch: "../main" },
    ];
    for (const bad of bads) {
      expect(() => parseRoutineCreate({
        repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main", ...bad,
      } as Parameters<typeof parseRoutineCreate>[0])).toThrow(SessionError);
    }
  });

  test("keeps the time zone of the schedule and rejects unknown ones", () => {
    const base = { title: "T", prompt: "P", repositoryUrl: "https://github.com/o/r.git", defaultBranch: "main", cronExpression: "0 9 * * *" };
    expect(parseRoutineCreate({ ...base, timeZone: "America/Sao_Paulo" }).timeZone).toBe("America/Sao_Paulo");
    expect(parseRoutinePatch({ timeZone: "America/Sao_Paulo" })).toEqual({ timeZone: "America/Sao_Paulo" });
    for (const timeZone of ["", "Brasilia", 3, null]) {
      expect(() => parseRoutineCreate({ ...base, timeZone })).toThrow(SessionError);
      expect(() => parseRoutinePatch({ timeZone })).toThrow(SessionError);
    }
  });

  test("schedule patch requires cron on /schedule and preserves omitted openPr", () => {
    expect(parseRoutinePatch({ cronExpression: "0 10 * * *" }, { requireCron: true })).toEqual({
      cronExpression: "0 10 * * *",
    });
    expect(parseRoutinePatch({ openPr: false })).toEqual({ openPr: false });
    expect(parseRoutinePatch({ enabled: false, priority: "low", deadlineAt: null })).toEqual({
      enabled: false, priority: "low", deadlineAt: null,
    });
    expect(() => parseRoutinePatch({ openPr: true }, { requireCron: true })).toThrow(SessionError);
    for (const bad of [null, [], "x", { openPr: 1 }, { cronExpression: "not cron" }, { deadlineAt: 12 }]) {
      expect(() => parseRoutinePatch(bad)).toThrow(SessionError);
    }
  });
});

describe("RoutineRunner", () => {
  function harness(options: {
    due?: Routine[];
    trigger?: (routine: Routine) => Promise<unknown>;
    now?: number;
    queueSize?: number;
    computeNextRun?: (expression: string, from?: Date) => string | null;
  } = {}) {
    let now = options.now ?? Date.parse("2026-12-17T09:00:00.000Z");
    const triggered: string[] = [];
    const triggeredRoutines: Routine[] = [];
    const advanced: { id: string; next: string | null }[] = [];
    const errors: string[] = [];
    let expired = 0;
    let due = options.due ?? [routine()];
    const runner = new RoutineRunner({
      listDue: async () => due,
      disableExpired: async () => { expired++; },
      updateAfterRun: async (id, next) => { advanced.push({ id, next }); },
      trigger: async item => {
        triggered.push(item.id);
        triggeredRoutines.push(item);
        if (options.trigger) return options.trigger(item);
        return { id: "session" };
      },
      computeNextRun: options.computeNextRun ?? (() => "2026-12-18T09:00:00.000Z"),
      now: () => now,
      onError: (_routine, error) => { errors.push(error instanceof Error ? error.message : String(error)); },
    }, 60_000, options.queueSize ?? 10);
    return {
      runner, triggered, triggeredRoutines, advanced, errors,
      setDue(next: Routine[]) { due = next; },
      setNow(next: number) { now = next; },
      expired: () => expired,
    };
  }

  test("triggers due routines and advances next_run_at", async () => {
    const h = harness({ due: [routine(), routine({ id: "r2", priority: "low" })] });
    await h.runner.tick();
    expect(h.triggered).toEqual([routine().id, "r2"]);
    expect(h.advanced).toEqual([
      { id: routine().id, next: "2026-12-18T09:00:00.000Z" },
      { id: "r2", next: "2026-12-18T09:00:00.000Z" },
    ]);
    expect(h.expired()).toBe(1);
    expect(h.runner.queueStats()).toMatchObject({ depth: 0, active: 0, max: 10 });
  });

  test("priority order is respected when several routines are due", async () => {
    const h = harness({ due: [
      routine({ id: "low", priority: "low" }),
      routine({ id: "urgent", priority: "urgent" }),
      routine({ id: "high", priority: "high" }),
    ] });
    await h.runner.tick();
    expect(h.triggered).toEqual(["urgent", "high", "low"]);
  });

  test("capacity errors defer the routine without advancing its next run and retry on the next tick", async () => {
    let attempts = 0;
    const h = harness({
      trigger: async () => {
        attempts++;
        if (attempts === 1) throw new SessionError(409, "Todas as vagas estão ocupadas.", true);
      },
    });
    await h.runner.tick();
    expect(h.triggered).toHaveLength(1);
    expect(h.advanced).toEqual([]);
    expect(h.runner.queueStats().depth).toBe(1);
    // Its next run was not advanced, so it is still due and the next tick retries it.
    await h.runner.tick();
    expect(h.triggered).toHaveLength(2);
    expect(h.advanced).toHaveLength(1);
    expect(h.runner.queueStats().depth).toBe(0);
    expect(isCapacityError(new SessionError(409, "limite de sessões ativas"))).toBe(true);
    expect(isCapacityError(new Error("x"))).toBe(false);
  });

  test("a routine disabled, deleted or edited while waiting for a slot runs as it is now, or not at all", async () => {
    let full = true;
    const h = harness({
      due: [routine({ id: "gone", prompt: "old" }), routine({ id: "edited", prompt: "old" })],
      trigger: async () => { if (full) throw new SessionError(409, "Todas as vagas estão ocupadas.", true); },
    });
    await h.runner.tick();
    expect(h.runner.queueStats().depth).toBe(2);
    // "gone" was disabled or deleted, "edited" got a new prompt; then a slot frees up.
    h.setDue([routine({ id: "edited", prompt: "new" })]);
    full = false;
    await h.runner.tick();
    expect(h.triggeredRoutines.at(-1)).toMatchObject({ id: "edited", prompt: "new" });
    expect(h.triggeredRoutines.filter(item => item.id === "gone")).toHaveLength(1);
    expect(h.runner.queueStats().depth).toBe(0);
  });

  test("a priority raised while waiting moves the routine up the line", async () => {
    let full = true;
    const h = harness({
      due: [routine({ id: "first", priority: "low" }), routine({ id: "second", priority: "low" })],
      trigger: async () => { if (full) throw new SessionError(409, "Todas as vagas estão ocupadas.", true); },
    });
    await h.runner.tick();
    h.setDue([routine({ id: "first", priority: "low" }), routine({ id: "second", priority: "urgent" })]);
    full = false;
    await h.runner.tick();
    expect(h.triggered.slice(1)).toEqual(["second", "first"]);
  });

  test("non-capacity errors advance the schedule to avoid hammering a broken routine and keep going", async () => {
    const h = harness({
      due: [routine({ id: "bad" }), routine({ id: "good" })],
      trigger: async item => { if (item.id === "bad") throw new Error("repository missing"); },
    });
    await h.runner.tick();
    expect(h.triggered).toEqual(["bad", "good"]);
    expect(h.advanced.map(entry => entry.id)).toEqual(["bad", "good"]);
    expect(h.errors).toEqual(["repository missing"]);
    expect(h.runner.queueStats().depth).toBe(0);
  });

  test("queue backpressure rejects excess due routines until space frees up", async () => {
    const due = Array.from({ length: 4 }, (_, index) => routine({ id: `r${index}`, priority: "none" }));
    const h = harness({ due, queueSize: 2 });
    await h.runner.tick();
    // Only two fit in the queue; the rest stay due in the database and are picked next tick.
    expect(h.triggered).toEqual(["r0", "r1"]);
    await h.runner.tick();
    expect(h.triggered).toEqual(["r0", "r1", "r0", "r1"]);
  });

  test("runNow triggers immediately and advances next_run_at; unknown next run is stored as null", async () => {
    const h = harness({ computeNextRun: () => null });
    const result = await h.runner.runNow(routine({ id: "manual" }));
    expect(result).toEqual({ id: "session" });
    expect(h.triggered).toEqual(["manual"]);
    expect(h.advanced).toEqual([{ id: "manual", next: null }]);
  });
});
