import { describe, expect, test } from "bun:test";
import { computeNextRun, isValidCron, nextCronRun, parseCron } from "../src/server/cron";
import { WorkQueue, calculateBackoffMs } from "../src/server/work-queue";

const at = (text: string) => new Date(text);

describe("cron parser and next run", () => {
  test("parses five fields with ranges, lists, steps and names", () => {
    const parsed = parseCron("*/15 9-17 * JAN-MAR,dec mon-fri");
    expect(parsed.minutes).toEqual([0, 15, 30, 45]);
    expect(parsed.hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(parsed.months).toEqual([1, 2, 3, 12]);
    expect(parsed.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron("0 0 * * 7").daysOfWeek).toEqual([0]);
  });

  test("rejects malformed expressions and out-of-range values", () => {
    for (const bad of ["", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "*/0 * * * *", "1-2-3 * * * *", "x * * * *"]) {
      expect(isValidCron(bad), bad).toBe(false);
      expect(() => parseCron(bad), bad).toThrow();
    }
    expect(isValidCron("0 9 * * 1-5")).toBe(true);
  });

  test("computes the next matching run strictly in the future", () => {
    // 2026-12-17 is a Thursday.
    expect(nextCronRun("0 9 * * *", at("2026-12-17T08:00:00"))?.toISOString()).toBe(at("2026-12-17T09:00:00").toISOString());
    expect(nextCronRun("0 9 * * *", at("2026-12-17T09:00:00"))?.toISOString()).toBe(at("2026-12-18T09:00:00").toISOString());
    expect(nextCronRun("*/15 * * * *", at("2026-12-17T08:07:30"))?.toISOString()).toBe(at("2026-12-17T08:15:00").toISOString());
    expect(nextCronRun("30 6 1 * *", at("2026-12-17T10:00:00"))?.toISOString()).toBe(at("2027-01-01T06:30:00").toISOString());
    // Weekdays only: Friday 10:00 -> Monday 09:00.
    expect(nextCronRun("0 9 * * 1-5", at("2026-12-18T10:00:00"))?.toISOString()).toBe(at("2026-12-21T09:00:00").toISOString());
    // Both day fields restricted: either may match (POSIX); Sunday the 20th matches dom before Friday the 25th.
    expect(nextCronRun("0 0 20 * 5", at("2026-12-18T00:00:01"))?.toISOString()).toBe(at("2026-12-20T00:00:00").toISOString());
  });

  test("computeNextRun returns ISO strings or null for invalid/unreachable schedules", () => {
    expect(computeNextRun("0 9 * * 1-5", at("2026-12-17T08:00:00"))).toBe(at("2026-12-17T09:00:00").toISOString());
    expect(computeNextRun("bogus")).toBeNull();
    expect(computeNextRun("0 0 31 2 *", at("2026-01-01T00:00:00"))).toBeNull();
  });
});

describe("WorkQueue", () => {
  test("orders by priority then arrival time and keeps duplicate ids idempotent", () => {
    let now = 100;
    const queue = new WorkQueue<string>(10, () => now);
    expect(queue.enqueue("a", "low", "low")).toBe(true);
    now = 200;
    expect(queue.enqueue("b", "urgent", "urgent")).toBe(true);
    now = 150;
    expect(queue.enqueue("c", "high", "high")).toBe(true);
    now = 250;
    expect(queue.enqueue("d", "high", "high")).toBe(true);
    expect(queue.enqueue("a", "changed", "urgent")).toBe(true);
    expect(queue.size()).toBe(4);
    expect(queue.peek()?.id).toBe("b");
    expect(queue.dequeue()?.id).toBe("b");
    expect(queue.dequeue()?.id).toBe("c");
    expect(queue.dequeue()?.id).toBe("d");
    expect(queue.dequeue()?.item).toBe("low");
    expect(queue.dequeue()).toBeUndefined();
    expect(queue.has("a")).toBe(false);
  });

  test("rejects new items when full (backpressure) and reports stats", () => {
    let now = 1000;
    const queue = new WorkQueue<number>(2, () => now);
    expect(queue.enqueue("1", 1, "none")).toBe(true);
    now = 1500;
    expect(queue.enqueue("2", 2, "unknown-priority")).toBe(true);
    expect(queue.enqueue("3", 3, "urgent")).toBe(false);
    expect(queue.size()).toBe(2);
    now = 4000;
    expect(queue.stats()).toEqual({
      depth: 2, max: 2, isFull: true, percentFull: 100, oldestAgeMs: 3000,
    });
    expect(queue.clear()).toBe(2);
    expect(queue.stats()).toMatchObject({ depth: 0, isFull: false, oldestAgeMs: 0 });
    expect(() => new WorkQueue<number>(0)).toThrow();
  });

  test("validates queues and calculates exponential backoff capped with jitter", () => {
    expect(calculateBackoffMs(0, 5, () => 0)).toBe(1000);
    expect(calculateBackoffMs(1, 5, () => 0)).toBe(2000);
    expect(calculateBackoffMs(4, 5, () => 0)).toBe(16000);
    expect(calculateBackoffMs(5, 5, () => 0)).toBe(-1);
    expect(calculateBackoffMs(20, 5, () => 0)).toBe(-1);
    expect(calculateBackoffMs(10, 30, () => 0.999)).toBe(60_000);
    expect(calculateBackoffMs(0, 2, () => 0.5)).toBe(1050);
  });
});
