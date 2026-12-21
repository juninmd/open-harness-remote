import { describe, expect, test } from "bun:test";
import { attentionChannel, attentionMessage, finishedSessions, keepKnown, newlyAwaiting } from "../src/web/app/attention";

describe("presence-aware attention", () => {
  test("reports only sessions that left work since the previous snapshot", () => {
    const previous = new Map([["a", "working"], ["b", "working"], ["c", "stopped"], ["d", "running"]]);
    const events = finishedSessions(previous, [
      { id: "a", status: "review" },
      { id: "b", status: "working" },
      { id: "c", status: "failed" },
      { id: "d", status: "stopped" },
      { id: "e", status: "failed" },
    ]);
    expect(events).toEqual([
      { sessionId: "a", status: "review" },
      { sessionId: "d", status: "stopped" },
    ]);
  });

  test("stays quiet on the first snapshot", () => {
    expect(finishedSessions(new Map(), [{ id: "a", status: "failed" }])).toEqual([]);
  });

  test("chooses none, in-app or system based on presence and permission", () => {
    const base = { sessionId: "a", viewingSessionId: "a", visible: true, focused: true, systemAllowed: true };
    expect(attentionChannel(base)).toBe("none");
    expect(attentionChannel({ ...base, viewingSessionId: "b" })).toBe("in-app");
    expect(attentionChannel({ ...base, visible: false })).toBe("system");
    expect(attentionChannel({ ...base, focused: false })).toBe("system");
    expect(attentionChannel({ ...base, visible: false, systemAllowed: false })).toBe("in-app");
  });

  test("announces approvals once and explains statuses", () => {
    expect(newlyAwaiting(new Set(), new Set(["a", "b"]))).toEqual([{ sessionId: "a", status: "approval" }, { sessionId: "b", status: "approval" }]);
    expect(newlyAwaiting(new Set(["a"]), new Set(["a", "b"]))).toEqual([{ sessionId: "b", status: "approval" }]);
    expect(attentionMessage("approval")).toContain("aprovação");
    expect(attentionMessage("failed")).toBe("precisa de atenção");
    expect(attentionMessage("review")).toContain("revisão");
    expect(attentionMessage("stopped")).toContain("aguarda sua mensagem");
  });

  test("forgets ids that left the session list and keeps the same set otherwise", () => {
    const ids = new Set(["a", "gone"]);
    expect([...keepKnown(ids, [{ id: "a" }, { id: "b" }])]).toEqual(["a"]);
    const stable = new Set(["a"]);
    expect(keepKnown(stable, [{ id: "a" }])).toBe(stable);
  });
});
