import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REACTIONS,
  ReactionTracker,
  parseDuration,
  parseReactionsConfig,
  resolveReaction,
  shouldEscalate,
} from "../src/server/pr-reactions";

describe("PR reaction policy", () => {
  test("parses durations in seconds, minutes and hours and rejects malformed values", () => {
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("30m")).toBe(1_800_000);
    expect(parseDuration("1h")).toBe(3_600_000);
    expect(parseDuration("0m")).toBe(0);
    for (const invalid of [undefined, "", "10", "1d", "m", "1.5h", "-1s"]) {
      expect(parseDuration(invalid), String(invalid)).toBeNull();
    }
  });

  test("merges user overrides with defaults without mutating them", () => {
    const override = { ci_failed: { action: "notify" as const } };
    expect(resolveReaction("ci_failed", override)).toEqual({
      action: "notify",
      max_retries: 3,
      escalate_after: "30m",
    });
    expect(resolveReaction("changes_requested", override)).toEqual(DEFAULT_REACTIONS.changes_requested);
    expect(DEFAULT_REACTIONS.ci_failed.action).toBe("reinvoke");
  });

  test("escalates when retry budget or escalation window is exhausted", () => {
    const reaction = { action: "reinvoke" as const, max_retries: 2, escalate_after: "1h" };
    const now = 10_000_000;
    expect(shouldEscalate(reaction, 0, now, now)).toBe(false);
    expect(shouldEscalate(reaction, 1, now, now)).toBe(false);
    expect(shouldEscalate(reaction, 2, now, now)).toBe(true);
    expect(shouldEscalate(reaction, 0, now - 3_600_000, now)).toBe(true);
    expect(shouldEscalate({ action: "reinvoke" }, 99, 0, now)).toBe(false);
  });

  test("tracker reinvokes until the budget is exhausted, then escalates without counting more attempts", () => {
    const tracker = new ReactionTracker();
    const config = { ci_failed: { action: "reinvoke" as const, max_retries: 2 } };
    expect(tracker.decide("s1", "ci_failed", config)).toEqual({ action: "reinvoke", escalate: false, attempt: 1 });
    expect(tracker.decide("s1", "ci_failed", config)).toEqual({ action: "reinvoke", escalate: false, attempt: 2 });
    expect(tracker.decide("s1", "ci_failed", config)).toEqual({ action: "notify", escalate: true, attempt: 2 });
    expect(tracker.decide("s1", "ci_failed", config)).toEqual({ action: "notify", escalate: true, attempt: 2 });
    // Other sessions and events keep independent budgets.
    expect(tracker.decide("s2", "ci_failed", config).action).toBe("reinvoke");
    expect(tracker.decide("s1", "changes_requested", config).action).toBe("reinvoke");
  });

  test("reset clears one event or every event of a session", () => {
    const tracker = new ReactionTracker();
    const config = { ci_failed: { action: "reinvoke" as const, max_retries: 1 }, changes_requested: { action: "reinvoke" as const, max_retries: 1 } };
    expect(tracker.decide("s1", "ci_failed", config).action).toBe("reinvoke");
    tracker.reset("s1", "ci_failed");
    expect(tracker.decide("s1", "ci_failed", config).action).toBe("reinvoke");
    expect(tracker.decide("s1", "changes_requested", config).action).toBe("reinvoke");
    tracker.reset("s1");
    expect(tracker.decide("s1", "changes_requested", config).action).toBe("reinvoke");
    expect(tracker.decide("s1", "ci_failed", config).action).toBe("reinvoke");
    // A reset does not touch another session.
    tracker.decide("s2", "ci_failed", config);
    tracker.reset("s1");
    expect(tracker.decide("s2", "ci_failed", config)).toMatchObject({ action: "notify", escalate: true });
  });

  test("skip and notify actions never spend a retry budget", () => {
    const tracker = new ReactionTracker();
    const config = { ci_failed: { action: "skip" as const }, approved: { action: "notify" as const } };
    expect(tracker.decide("s1", "ci_failed", config)).toEqual({ action: "skip", escalate: false, attempt: 0 });
    expect(tracker.decide("s1", "approved", config)).toEqual({ action: "notify", escalate: false, attempt: 0 });
  });

  test("parses reaction overrides from config and rejects unknown events or malformed fields", () => {
    expect(parseReactionsConfig(undefined)).toEqual({});
    expect(parseReactionsConfig({ ci_failed: { action: "reinvoke", max_retries: 0, escalate_after: "10m" } })).toEqual({
      ci_failed: { action: "reinvoke", max_retries: 0, escalate_after: "10m" },
    });
    expect(parseReactionsConfig({ approved: { action: "notify" } })).toEqual({ approved: { action: "notify" } });
    for (const invalid of [
      "string",
      [],
      { unknown_event: { action: "notify" } },
      { ci_failed: { action: "retry" } },
      { ci_failed: { action: "reinvoke", max_retries: -1 } },
      { ci_failed: { action: "reinvoke", max_retries: 1.5 } },
      { ci_failed: { action: "reinvoke", escalate_after: "10d" } },
    ]) {
      expect(() => parseReactionsConfig(invalid)).toThrow();
    }
  });
});
