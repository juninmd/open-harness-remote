import { expect, test } from "bun:test";
import { sameRows, stabilizeRows } from "../src/web/pages/session/stable-rows";
import type { Message } from "../src/web/pages/session/types";

const message = (id: string, text: string): Message => ({ info: { id, role: "assistant", time: { created: 1 } }, parts: [{ type: "text", text }] });
const clone = (rows: Message[]) => JSON.parse(JSON.stringify(rows)) as Message[];

test("unchanged rows keep their identity across polls, so memoized rows are skipped", () => {
  const first = stabilizeRows([message("a", "um"), message("b", "dois")], new Map());
  const second = stabilizeRows(clone(first.rows), first.cache);
  expect(second.rows[0]).toBe(first.rows[0]);
  expect(second.rows[1]).toBe(first.rows[1]);
  expect(sameRows(first.rows, second.rows)).toBe(true);
});

test("only the row that changed gets a new identity (the streaming message)", () => {
  const first = stabilizeRows([message("a", "um"), message("b", "dois")], new Map());
  const polled = clone(first.rows);
  polled[1]!.parts![0]!.text = "dois mais";
  const second = stabilizeRows(polled, first.cache);
  expect(second.rows[0]).toBe(first.rows[0]);
  expect(second.rows[1]).not.toBe(first.rows[1]);
  expect(second.rows[1]!.parts![0]!.text).toBe("dois mais");
  expect(sameRows(first.rows, second.rows)).toBe(false);
});

test("rows without an id fall back to their position, and removed rows leave the cache", () => {
  const anonymous = [{ parts: [{ type: "text", text: "x" }] }] as Message[];
  const first = stabilizeRows(anonymous, new Map());
  expect(stabilizeRows(clone(anonymous), first.cache).rows[0]).toBe(first.rows[0]);
  const shrunk = stabilizeRows([], first.cache);
  expect(shrunk.cache.size).toBe(0);
});

test("rows are matched by message id, not position, so removals and reorders keep identity", () => {
  const a = { info: { id: "a" }, parts: [{ type: "text", text: "A" }] } as any;
  const b = { info: { id: "b" }, parts: [{ type: "text", text: "B" }] } as any;
  const first = stabilizeRows([a, b], new Map());
  const copies = [JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a))];
  const second = stabilizeRows(copies, first.cache);
  expect(second.rows[0]).toBe(first.rows[1]);
  expect(second.rows[1]).toBe(first.rows[0]);
  const third = stabilizeRows([JSON.parse(JSON.stringify(a))], second.cache);
  expect(third.rows[0]).toBe(first.rows[0]);
  expect(third.cache.size).toBe(1);
});
