import { describe, expect, test } from "bun:test";
import {
  UNSEEN_SESSIONS_KEY,
  changedSessions,
  clearUnseenSession,
  loadUnseenSessions,
  sameSessionSet,
  saveUnseenSessions,
  sessionSignature,
} from "../src/web/app/session-attention";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

describe("unseen session storage", () => {
  test("round-trips a bounded list and ignores corrupt or non-string entries", () => {
    const store = memory();
    expect(loadUnseenSessions(store)).toEqual(new Set());
    saveUnseenSessions(new Set(["a", "b"]), store);
    expect(store.data.get(UNSEEN_SESSIONS_KEY)).toBe('["a","b"]');
    expect(loadUnseenSessions(store)).toEqual(new Set(["a", "b"]));
    store.setItem(UNSEEN_SESSIONS_KEY, JSON.stringify(["a", 7, "", null]));
    expect(loadUnseenSessions(store)).toEqual(new Set(["a"]));
    store.setItem(UNSEEN_SESSIONS_KEY, "not json");
    expect(loadUnseenSessions(store)).toEqual(new Set());
  });

  test("opening a session clears its marker", () => {
    const store = memory();
    saveUnseenSessions(new Set(["a", "b"]), store);
    clearUnseenSession("a", store);
    expect(loadUnseenSessions(store)).toEqual(new Set(["b"]));
    clearUnseenSession("missing", store);
    expect(loadUnseenSessions(store)).toEqual(new Set(["b"]));
  });
});

describe("changedSessions", () => {
  const base = { state: "running", title: "Trabalho", last_activity_at: "2026-12-01T10:00:00Z" };

  test("the first observation never marks a session unseen", () => {
    const result = changedSessions(new Map(), [{ id: "s1", ...base }], null);
    expect(result.unseen).toEqual(new Set());
    expect(result.snapshot.get("s1")).toBe(sessionSignature(base));
  });

  test("a changed title, state or activity marks the session until it is viewed", () => {
    const previous = new Map([["s1", sessionSignature(base)]]);
    const changed = { id: "s1", ...base, title: "Trabalho concluído" };
    const result = changedSessions(previous, [changed], null);
    expect(result.unseen).toEqual(new Set(["s1"]));
    expect(changedSessions(previous, [changed], "s1", new Set(["s1"])).unseen).toEqual(new Set());
    expect(changedSessions(previous, [{ id: "s1", ...base }], null, new Set(["s1"])).unseen).toEqual(new Set(["s1"]));
    expect(changedSessions(previous, [{ id: "s1", ...base }], null, new Set(["s1"]))).toEqual({
      snapshot: new Map([["s1", sessionSignature(base)]]),
      unseen: new Set(["s1"]),
    });
    expect(sessionSignature({ state: "stopped", title: "Trabalho", last_activity_at: null })).not.toBe(sessionSignature(base));
  });

  test("sessions removed from the list drop their unseen marker", () => {
    const previous = new Map([["s1", sessionSignature(base)]]);
    const result = changedSessions(previous, [], null, new Set(["s1", "gone"]));
    expect(result.snapshot.size).toBe(0);
    expect(result.unseen).toEqual(new Set());
  });

  test("set equality helper works both ways", () => {
    expect(sameSessionSet(new Set(["a"]), new Set(["a"]))).toBe(true);
    expect(sameSessionSet(new Set(["a"]), new Set(["b"]))).toBe(false);
    expect(sameSessionSet(new Set(["a", "b"]), new Set(["a"]))).toBe(false);
  });
});
