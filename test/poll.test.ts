import { afterEach, beforeEach, expect, test } from "bun:test";
import { pollWhileVisible } from "../src/web/app/poll";

type Listener = () => void;
const listeners = new Set<Listener>();
let hidden = false;

beforeEach(() => {
  hidden = false;
  listeners.clear();
  Object.assign(globalThis, {
    document: {
      get hidden() { return hidden; },
      addEventListener: (_: string, fn: Listener) => listeners.add(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    },
  });
});
afterEach(() => { delete (globalThis as { document?: unknown }).document; });

const flush = () => new Promise(resolve => setTimeout(resolve, 5));

test("catches up when the tab becomes visible and never overlaps an in-flight tick", async () => {
  let calls = 0;
  let release: () => void = () => {};
  const stop = pollWhileVisible(() => { calls++; return new Promise<void>(resolve => { release = resolve; }); }, 100_000);
  hidden = true;
  listeners.forEach(fn => fn());
  await flush();
  expect(calls).toBe(0);
  hidden = false;
  listeners.forEach(fn => fn());
  listeners.forEach(fn => fn());
  await flush();
  expect(calls).toBe(1);
  release();
  await flush();
  listeners.forEach(fn => fn());
  await flush();
  expect(calls).toBe(2);
  stop();
  expect(listeners.size).toBe(0);
});
