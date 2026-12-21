import { describe, expect, test } from "bun:test";
import {
  attentionChannel,
  attentionMessage,
  finishedSessions,
  keepKnown,
  newlyAwaiting,
} from "../src/web/pages/session/attention";
import { clearUnseen, markUnseen, readUnseen, retainUnseen, titleWithUnseen, type UnseenStorage } from "../src/web/app/unseen";

describe("attention policy", () => {
  test("reports only sessions that left working since the last snapshot", () => {
    const previous = new Map([
      ["a", "working" as const],
      ["b", "working" as const],
      ["c", "idle" as const],
    ]);
    const now = [
      { id: "a", status: "idle" as const },
      { id: "b", status: "working" as const },
      { id: "c", status: "approval" as const },
      { id: "d", status: "idle" as const },
    ];
    expect(finishedSessions(previous, now)).toEqual([{ sessionId: "a", status: "idle" }]);
    expect(finishedSessions(new Map(), [{ id: "a", status: "idle" }])).toEqual([]);
  });

  test("chooses none, in-app or system based on presence", () => {
    const base = { sessionId: "a", viewingSessionId: "a", visible: true, focused: true, systemAllowed: true };
    expect(attentionChannel(base)).toBe("none");
    expect(attentionChannel({ ...base, viewingSessionId: "b" })).toBe("in-app");
    expect(attentionChannel({ ...base, visible: false })).toBe("system");
    expect(attentionChannel({ ...base, focused: false })).toBe("system");
    expect(attentionChannel({ ...base, visible: false, systemAllowed: false })).toBe("in-app");
  });

  test("describes what the user has to do next", () => {
    expect(attentionMessage("approval")).toContain("aprovação");
    expect(attentionMessage("idle")).toContain("terminou");
    expect(attentionMessage("stopped")).toContain("parada");
  });

  test("alerts once when a session starts waiting for approval", () => {
    expect(newlyAwaiting(new Set(), new Set(["a"]))).toEqual([{ sessionId: "a", status: "approval" }]);
    expect(newlyAwaiting(new Set(["a"]), new Set(["a", "b"]))).toEqual([{ sessionId: "b", status: "approval" }]);
    expect(newlyAwaiting(new Set(["a"]), new Set())).toEqual([]);
  });

  test("forgets archived sessions and keeps the same set when nothing left", () => {
    const kept = keepKnown(new Set(["a", "gone"]), [{ id: "a" }, { id: "b" }]);
    expect([...kept]).toEqual(["a"]);
    const ids = new Set(["a"]);
    expect(keepKnown(ids, [{ id: "a" }])).toBe(ids);
  });
});

describe("unseen sessions store", () => {
  const storage = (): UnseenStorage => {
    const data = new Map<string, string>();
    return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
  };

  test("marks and clears sessions and builds the title counter", () => {
    const store = storage();
    expect([...readUnseen(store)]).toEqual([]);
    expect([...markUnseen("a", store)]).toEqual(["a"]);
    expect([...markUnseen("b", store)]).toEqual(["a", "b"]);
    expect([...markUnseen("a", store)]).toEqual(["a", "b"]);
    expect([...clearUnseen("a", store)]).toEqual(["b"]);
    expect([...readUnseen(store)]).toEqual(["b"]);
    expect([...retainUnseen(new Set(["other"]), store)]).toEqual([]);
    expect([...markUnseen("c", store)]).toEqual(["c"]);
    expect([...retainUnseen(new Set(["c"]), store)]).toEqual(["c"]);
    expect(titleWithUnseen("Harness Remote", 0)).toBe("Harness Remote");
    expect(titleWithUnseen("Harness Remote", 2)).toBe("(2) Harness Remote");
  });

  test("ignores malformed stored data", () => {
    const store: UnseenStorage = { getItem: () => "not-json", setItem: () => {} };
    expect([...readUnseen(store)]).toEqual([]);
  });
});
