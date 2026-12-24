import { describe, expect, test } from "bun:test";
import { contextTokenBreakdown } from "../src/server/context-usage";
import { OpenCode, conversationId } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";
import { breakdownEntries, formatCompact } from "../src/web/app/context-usage";

describe("context token breakdown", () => {
  test("sums assistant turns, cache and reasoning while ignoring invalid and non-assistant rows", () => {
    const rows = [
      { info: { role: "user", tokens: { input: 999 } } },
      { info: { role: "assistant", tokens: { input: 120, output: 30, reasoning: 12, cache: { read: 20, write: 10 } } } },
      { info: { role: "assistant", tokens: { input: "bad", output: -4, reasoning: 8, cache: { read: 5 }, cacheWrite: 2 } } },
      { info: { role: "assistant" } },
    ];
    expect(contextTokenBreakdown(rows)).toEqual({
      input: 120,
      output: 30,
      reasoning: 20,
      cacheRead: 25,
      cacheWrite: 12,
      total: 207,
      turns: 2,
    });
  });

  test("falls back to absent breakdown when no assistant token counters exist", () => {
    expect(contextTokenBreakdown([])).toBeUndefined();
    expect(contextTokenBreakdown([{ info: { role: "user", tokens: { input: 50 } } }])).toBeUndefined();
  });

  test("/context exposes the breakdown from the messages it already fetched", async () => {
    const session: Session = {
      id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
    };
    const managedId = conversationId(session.id);
    const rows = [
      { type: "assistant", model: { id: "kimi-k2.5", providerID: "opencode-go" }, tokens: { input: 100, output: 20, reasoning: 4, cache: { read: 10, write: 5 } } },
      { type: "assistant", model: { id: "kimi-k2.5", providerID: "opencode-go" }, tokens: { input: 50, output: 10, reasoning: 2, cache: { read: 5, write: 1 } } },
    ];
    const openCode = new OpenCode(async (_id, _uid, path) => {
      if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
      if (path === `/api/session/${managedId}/message?limit=50`) return { status: 200, body: JSON.stringify({ data: rows }) };
      if (path === "/api/model") return { status: 200, body: JSON.stringify({ data: [{ id: "kimi-k2.5", providerID: "opencode-go", limit: { context: 262144 } }] }) };
      return { status: 404, body: "{}" };
    });
    const response = await openCode.handle(session, "context");
    expect(await response.json()).toMatchObject({ data: {
      breakdown: { input: 150, output: 30, reasoning: 6, cacheRead: 15, cacheWrite: 6, total: 207, turns: 2 },
    } });
  });

  test("formats compact token counters and hides zero entries", () => {
    expect(formatCompact(950)).toBe("950");
    expect(formatCompact(12_400)).toBe("12,4k");
    expect(formatCompact(1_240_000)).toBe("1,2M");
    expect(breakdownEntries({
      input: 12400, output: 800, reasoning: 0, cacheRead: 5600, cacheWrite: 0, total: 18800, turns: 3,
    })).toEqual([
      { key: "input", label: "Entrada", value: 12400 },
      { key: "output", label: "Saída", value: 800 },
      { key: "cacheRead", label: "Cache lido", value: 5600 },
    ]);
    expect(breakdownEntries(undefined)).toEqual([]);
  });
});
