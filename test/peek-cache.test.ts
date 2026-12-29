import { describe, expect, test } from "bun:test";
import { PeekCache } from "../src/server/peek-cache";

describe("peek cache", () => {
  test("coalesces concurrent probes and reuses the result within the TTL", async () => {
    let calls = 0;
    const cache = new PeekCache<number>(50);
    const load = async () => { calls += 1; await Bun.sleep(5); return calls; };
    const [first, second] = await Promise.all([cache.peek("a", load), cache.peek("a", load)]);
    expect([first, second]).toEqual([1, 1]);
    expect(await cache.peek("a", load)).toBe(1);
    expect(calls).toBe(1);
    await Bun.sleep(60);
    expect(await cache.peek("a", load)).toBe(2);
    expect(calls).toBe(2);
  });

  test("does not cache failures and retries on the next call", async () => {
    let calls = 0;
    const cache = new PeekCache<number>(100);
    const failing = async () => { calls += 1; throw new Error("pod down"); };
    await expect(cache.peek("a", failing)).rejects.toThrow("pod down");
    await expect(cache.peek("a", failing)).rejects.toThrow("pod down");
    expect(calls).toBe(2);
  });

  test("invalidate drops cached entries for one session only", async () => {
    const cache = new PeekCache<number>(1_000);
    let calls = 0;
    const load = async () => { calls += 1; return calls; };
    expect(await cache.peek("s1:full", load)).toBe(1);
    expect(await cache.peek("s2:full", load)).toBe(2);
    cache.invalidate("s1");
    expect(await cache.peek("s1:full", load)).toBe(3);
    expect(await cache.peek("s2:full", load)).toBe(2);
  });

  test("aborting one reader keeps the shared probe alive for the others", async () => {
    let aborted = false;
    const cache = new PeekCache<number>(100);
    const controller = new AbortController();
    const load = async (signal: AbortSignal) => {
      signal.addEventListener("abort", () => { aborted = true; });
      await Bun.sleep(20);
      return 7;
    };
    const first = cache.peek("a", load, controller.signal);
    const second = cache.peek("a", load);
    controller.abort();
    await expect(first).rejects.toThrow("aborted");
    expect(await second).toBe(7);
    expect(aborted).toBe(false);
  });

  test("cancels the shared probe when every reader aborts and does not cache it", async () => {
    let aborted = false;
    let calls = 0;
    const cache = new PeekCache<number>(100);
    const controller = new AbortController();
    const load = async (signal: AbortSignal) => {
      calls += 1;
      signal.addEventListener("abort", () => { aborted = true; });
      await Bun.sleep(50);
      return calls;
    };
    const first = cache.peek("a", load, controller.signal);
    const second = cache.peek("a", load, controller.signal);
    await Bun.sleep(0);
    controller.abort();
    await expect(first).rejects.toThrow("aborted");
    await expect(second).rejects.toThrow("aborted");
    expect(aborted).toBe(true);
    expect(await cache.peek("a", async () => 9)).toBe(9);
  });
});
