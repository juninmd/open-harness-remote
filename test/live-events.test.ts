import { describe, expect, test } from "bun:test";
import {
  applyLiveEvent,
  conversationIdForSession,
  createLiveState,
  eventMatchesSession,
  parseSessionEvent,
  withLiveParts,
  type LiveState,
  type SessionEvent,
} from "../src/web/pages/session/live-events";
import type { Message } from "../src/web/pages/session/types";

const SID = "ses_harnessabc";

const partUpdate = (part: Record<string, unknown>, extra: Record<string, unknown> = {}): SessionEvent => ({
  type: "message.part.updated",
  properties: { sessionID: SID, ...extra, part },
});

const row = (role: "user" | "assistant", text: string, id = `${role}-1`): Message => ({
  info: { id, role },
  parts: [{ type: "text", text }],
});

const apply = (state: LiveState, event: SessionEvent) => applyLiveEvent(state, event, SID).state;

describe("live session events", () => {
  test("parses SSE data and ignores malformed frames", () => {
    expect(parseSessionEvent('{"type":"session.idle"}')).toEqual({ type: "session.idle" });
    expect(parseSessionEvent("not json")).toBeUndefined();
    expect(parseSessionEvent('{"no":"type"}')).toBeUndefined();
    expect(parseSessionEvent("[]")).toBeUndefined();
    expect(conversationIdForSession("b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc")).toBe("ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc");
  });

  test("drops events from another conversation but keeps server heartbeats", () => {
    expect(eventMatchesSession({ type: "session.idle", properties: { sessionID: SID } }, SID)).toBe(true);
    expect(eventMatchesSession({ type: "session.idle", properties: { sessionID: "other" } }, SID)).toBe(false);
    expect(eventMatchesSession({ type: "message.part.updated", properties: { part: { sessionID: SID } } }, SID)).toBe(true);
    expect(eventMatchesSession({ type: "server.heartbeat" }, SID)).toBe(true);
    const state = createLiveState();
    const foreign = applyLiveEvent(state, partUpdate({ id: "p1", type: "text", text: "x", time: { start: 1 } }, { sessionID: "other" }), SID);
    expect(foreign.state).toBe(state);
    expect(foreign.changed).toBe(false);
  });

  test("replaces a streaming part with its latest snapshot and finishes on time.end", () => {
    let state = createLiveState();
    let result = applyLiveEvent(state, partUpdate({ id: "p1", type: "text", text: "Vou", time: { start: 1 } }), SID);
    expect(result.changed).toBe(true);
    expect(result.refresh).toBe(false);
    state = result.state;
    result = applyLiveEvent(state, partUpdate({ id: "p1", type: "text", text: "Vou criar", time: { start: 1 } }), SID);
    state = result.state;
    expect([...state.parts.values()].map(part => part.text)).toEqual(["Vou criar"]);
    result = applyLiveEvent(state, partUpdate({ id: "p1", type: "text", text: "Vou criar", time: { start: 1, end: 2 } }), SID);
    expect(result.refresh).toBe(true);
    expect(result.state.parts.get("p1")).toMatchObject({ kind: "text", text: "Vou criar", done: true });
  });

  test("appends text deltas to a known part and ignores other fields", () => {
    let state = createLiveState();
    state = apply(state, partUpdate({ id: "p1", type: "text", text: "Vou", time: { start: 1 } }));
    const next = applyLiveEvent(state, { type: "message.part.delta", properties: { sessionID: SID, partID: "p1", field: "text", delta: " criar" } }, SID);
    expect(next.state.parts.get("p1")?.text).toBe("Vou criar");
    const ignored = applyLiveEvent(next.state, { type: "message.part.delta", properties: { sessionID: SID, partID: "p1", field: "reasoning", delta: "x" } }, SID);
    expect(ignored.changed).toBe(false);
  });

  test("shows reasoning while streaming, hides it when done, and keeps a bounded number of parts", () => {
    let state = createLiveState();
    state = apply(state, partUpdate({ id: "r1", type: "reasoning", text: "Pensando", time: { start: 1 } }));
    expect(withLiveParts([], state.parts, true)[0]).toMatchObject({ parts: [{ type: "reasoning", text: "Pensando" }] });
    state = apply(state, partUpdate({ id: "r1", type: "reasoning", text: "Pensei", time: { start: 1, end: 2 } }));
    expect(withLiveParts([], state.parts, true)).toEqual([]);
    for (let i = 0; i < 40; i++) state = apply(state, partUpdate({ id: `p${i}`, type: "text", text: `t${i}`, time: { start: 1 } }));
    expect(state.parts.size).toBe(24);
    expect(state.parts.has("p0")).toBe(false);
    expect(state.parts.has("p39")).toBe(true);
  });

  test("keeps a finished reply until history carries it and drops unfinished parts once idle", () => {
    let state = createLiveState();
    state = apply(state, partUpdate({ id: "p1", type: "text", text: "Pronto, criei.", time: { start: 1, end: 2 } }));
    expect(withLiveParts([row("assistant", "Antes")], state.parts, false)).toHaveLength(2);
    expect(withLiveParts([row("assistant", "Pronto, criei.")], state.parts, false)).toHaveLength(1);
    const partial = apply(createLiveState(), partUpdate({ id: "p2", type: "text", text: "Vou", time: { start: 1 } }));
    expect(withLiveParts([row("assistant", "Antes")], partial.parts, false)).toHaveLength(1);
    // Only the current turn can hide a finished part: an earlier identical reply does not.
    let fresh = createLiveState();
    fresh = apply(fresh, partUpdate({ id: "p3", type: "text", text: "Pronto.", time: { start: 1, end: 2 } }));
    expect(withLiveParts([row("assistant", "Pronto."), row("user", "de novo", "u2")], fresh.parts, true)).toHaveLength(3);
  });

  test("ignores user echoes and requests a refresh for tools, permissions and session status", () => {
    let state = createLiveState();
    state = apply(state, { type: "message.updated", properties: { sessionID: SID, info: { id: "u1", role: "user" } } });
    const echo = applyLiveEvent(state, partUpdate({ id: "p1", type: "text", text: "prompt", messageID: "u1", time: { start: 1 } }), SID);
    expect(echo.changed).toBe(false);
    const tool = applyLiveEvent(state, partUpdate({ id: "t1", type: "tool", state: { status: "running" } }), SID);
    expect(tool.refresh).toBe(true);
    const permission = applyLiveEvent(state, { type: "permission.asked", properties: { sessionID: SID } }, SID);
    expect(permission.refresh).toBe(true);
    const idle = applyLiveEvent(state, { type: "session.idle", properties: { sessionID: SID } }, SID);
    expect(idle).toMatchObject({ refresh: true, status: "idle" });
    const running = applyLiveEvent(state, { type: "session.status", properties: { sessionID: SID, status: { type: "running" } } }, SID);
    expect(running).toMatchObject({ refresh: true, status: "working" });
  });
});
