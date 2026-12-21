import { describe, expect, test } from "bun:test";
import { createPullRequest, handle } from "../deploy/harness-mcp";

const env = { HARNESS_SESSION_ID: "11111111-2222-4333-8444-555555555555", HARNESS_CALLBACK_URL: "http://manager.test/", HARNESS_CALLBACK_TOKEN: "tok", HARNESS_WORK_BRANCH: "harness/11111111", HARNESS_DEFAULT_BRANCH: "main" };
type Reply = { code: number; out: string };
const gitWith = (answers: Record<string, Reply>) => async (args: string[]) => answers[args[0]!] ?? { code: 0, out: "" };
const clean = { branch: { code: 0, out: "harness/11111111\n" }, status: { code: 0, out: "" }, "rev-parse": { code: 0, out: "" }, "rev-list": { code: 0, out: "2\n" } };
const manager = (status: number, payload: unknown = {}, seen: { request?: Request } = {}) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => { seen.request = new Request(input, init); return Response.json(payload, { status }); }) as typeof fetch;

describe("create_pull_request tool", () => {
  test("queues the PR with the per-session bearer token and tells the agent to end its turn", async () => {
    const seen: { request?: Request } = {};
    const result = await createPullRequest({ title: " Fix login ", body: "Why" }, env, gitWith(clean), manager(202, { status: "queued" }, seen));
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("reply with a short summary");
    expect(seen.request!.url).toBe("http://manager.test/internal/sessions/11111111-2222-4333-8444-555555555555/pull-request");
    expect(seen.request!.headers.get("authorization")).toBe("Bearer tok");
    expect(await seen.request!.json()).toEqual({ title: "Fix login", body: "Why" });
  });

  test("refuses uncommitted work with the file list so the agent can commit first", async () => {
    const result = await createPullRequest({ title: "x" }, env, gitWith({ ...clean, status: { code: 0, out: " M src/a.ts\n?? new.txt\n" } }), manager(202));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("src/a.ts");
  });

  test("refuses the wrong branch and an empty branch before calling the manager", async () => {
    let calls = 0;
    const counting = (async () => { calls += 1; return Response.json({}, { status: 202 }); }) as unknown as typeof fetch;
    expect((await createPullRequest({ title: "x" }, env, gitWith({ ...clean, branch: { code: 0, out: "main\n" } }), counting)).content[0]!.text).toContain("session branch");
    expect((await createPullRequest({ title: "x" }, env, gitWith({ ...clean, "rev-list": { code: 0, out: "0\n" } }), counting)).content[0]!.text).toContain("no commits");
    expect(calls).toBe(0);
  });

  test("surfaces the manager's reason and tolerates it being unreachable", async () => {
    const rejected = await createPullRequest({ title: "x" }, env, gitWith(clean), manager(409, { error: "Esta sessão já tem um pull request." }));
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]!.text).toContain("já tem um pull request");
    const down = await createPullRequest({ title: "x" }, env, gitWith(clean), (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
    expect(down.content[0]!.text).toContain("Could not reach");
  });

  test("validates input and reports when the environment does not support it", async () => {
    expect((await createPullRequest({ title: "" }, env, gitWith(clean))).isError).toBe(true);
    expect((await createPullRequest({ title: "x".repeat(257) }, env, gitWith(clean))).isError).toBe(true);
    expect((await createPullRequest({ title: "ok" }, { ...env, HARNESS_CALLBACK_TOKEN: undefined }, gitWith(clean))).content[0]!.text).toContain("not available");
  });
});

describe("MCP protocol", () => {
  const call = (message: object) => handle(message as Record<string, unknown>, env, gitWith(clean), manager(202));

  test("answers initialize and lists exactly one tool with a JSON schema", async () => {
    expect((await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-03-26");
    const listed = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as { result: { tools: { name: string; inputSchema: { required: string[] } }[] } };
    expect(listed.result.tools.map(tool => tool.name)).toEqual(["create_pull_request"]);
    expect(listed.result.tools[0]!.inputSchema.required).toEqual(["title"]);
  });

  test("notifications get no reply and unknown methods or tools are JSON-RPC errors", async () => {
    expect(await call({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    expect((await call({ jsonrpc: "2.0", id: 3, method: "nope" }) as { error: { code: number } }).error.code).toBe(-32601);
    expect((await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rm_rf" } }) as { error: { code: number } }).error.code).toBe(-32602);
  });

  test("the real stdio process speaks newline-delimited JSON-RPC end to end", async () => {
    const child = Bun.spawn([process.execPath, new URL("../deploy/harness-mcp.ts", import.meta.url).pathname], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\nnot json\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);
    await child.stdin.end();
    const lines = (await new Response(child.stdout).text()).trim().split("\n").map(line => JSON.parse(line) as { id: number });
    expect(lines.map(line => line.id)).toEqual([1, 2]);
  });
});
