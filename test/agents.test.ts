import { expect, test } from "bun:test";
import { BUILTIN_AGENTS, discoverAgents, parseAgents } from "../src/server/agents";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";

const running = (id: string): Session => ({ id, state: "running", title: "t", pod_uid: `pod-${id}`, last_error: null });

test("parseAgents keeps only selectable agents and never forwards prompts", () => {
  const body = JSON.stringify([
    { name: "explore", description: "Explore code", mode: "subagent", native: true, prompt: "PRIVATE" },
    { name: "build", mode: "primary", native: true },
    { name: "title", mode: "primary" },
    { name: "compaction" },
    { name: "secret-helper", hidden: true },
    { name: "../bad" },
    { id: "reviewer", description: "x".repeat(500), system: "PRIVATE" },
    { name: "build" },
  ]);
  const agents = parseAgents(body)!;
  expect(agents.map(agent => agent.name)).toEqual(["build", "reviewer", "explore"]);
  expect(agents.find(agent => agent.name === "reviewer")).toEqual({ name: "reviewer", description: "x".repeat(240), mode: "all", builtin: false });
  expect(JSON.stringify(agents)).not.toContain("PRIVATE");
  expect(parseAgents(JSON.stringify({ data: [{ name: "plan" }] }))?.[0]).toMatchObject({ name: "plan", builtin: true });
  expect(parseAgents("not json")).toBeUndefined();
  expect(parseAgents("{}")).toBeUndefined();
});

test("discoverAgents reads the first answering executor and falls back to the built-ins", async () => {
  const live = [{ name: "reviewer", description: "", mode: "subagent" as const, builtin: false }];
  const asked: string[] = [];
  const result = await discoverAgents({
    running: async () => [running("a"), running("b")],
    agents: async session => { asked.push(session.id); if (session.id === "a") throw new Error("pod gone"); return live; },
  });
  expect(result).toEqual({ live: true, unreachable: false, agents: live });
  expect(asked).toEqual(["a", "b"]);
  expect(await discoverAgents({ running: async () => [], agents: async () => live })).toEqual({ live: false, unreachable: false, agents: [...BUILTIN_AGENTS] });
  expect(await discoverAgents({ running: async () => [running("a")], agents: async () => [] })).toMatchObject({ live: false, unreachable: true });
});

test("OpenCode.agents asks the executor without creating a conversation", async () => {
  const calls: string[] = [];
  const openCode = new OpenCode(async (_id, _uid, path) => {
    calls.push(path);
    return { status: 200, body: JSON.stringify([{ name: "plan", mode: "primary" }]) };
  });
  expect((await openCode.agents(running("a")))?.[0]).toMatchObject({ name: "plan" });
  expect(calls).toEqual(["/api/agent"]);
  expect(await openCode.agents({ ...running("a"), state: "stopped" })).toBeUndefined();
});
