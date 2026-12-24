import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, callbackTokenFor, state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;
const MCP_SCRIPT = fileURLToPath(new URL("../../deploy/harness-mcp.ts", import.meta.url));

type McpReply = {
  id?: number;
  result?: { serverInfo?: { name?: string }; tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean };
  error?: { message?: string };
};

async function runMcp(requests: Array<Record<string, unknown>>, env: Record<string, string | undefined> = {}, cwd?: string): Promise<McpReply[]> {
  const s = state();
  const sessionId = s.ids.aliceRunning;
  const child = Bun.spawn([process.execPath, MCP_SCRIPT], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      HARNESS_SESSION_ID: sessionId,
      HARNESS_CALLBACK_URL: s.baseUrl,
      HARNESS_CALLBACK_TOKEN: callbackTokenFor(sessionId),
      HARNESS_WORK_BRANCH: "harness/a1111111",
      HARNESS_DEFAULT_BRANCH: "main",
      ...env,
    },
  });
  for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  await child.stdin.end();
  const raw = await new Response(child.stdout).text();
  await child.exited;
  return raw.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as McpReply);
}

function callTool(id: number, args: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name: "publish_artifact", arguments: args } };
}

describeReal("real-stack MCP publish_artifact: stdio process, HMAC, versioning and isolation", () => {
  test("MCP stdio initialize and tools/list advertise publish_artifact and create_pull_request", async () => {
    const replies = await runMcp([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    const byId = new Map(replies.map(reply => [reply.id, reply]));
    expect(byId.get(1)?.result?.serverInfo?.name).toBe("harness");
    expect(byId.get(2)?.result?.tools?.map(tool => tool.name).join(",")).toBe("create_pull_request,publish_artifact");
  });

  test("publish_artifact publishes v1 and an immutable v2 through the real manager HMAC endpoint", async () => {
    const replies = await runMcp([
      callTool(3, { slug: "mcp-tool-qa", title: "Publicado via MCP", kind: "code", language: "ts", content: "export const qa = true;", summary: "Tool MCP real" }),
      callTool(4, { slug: "mcp-tool-qa", title: "Publicado via MCP", kind: "code", language: "ts", content: "export const qa = 2;", summary: "Segunda versão via MCP" }),
    ]);
    const byId = new Map(replies.map(reply => [reply.id, reply]));
    expect(byId.get(3)?.result?.isError).not.toBe(true);
    expect(byId.get(3)?.result?.content?.[0]?.text).toContain('Published artifact "mcp-tool-qa" (code, version 1)');
    expect(byId.get(4)?.result?.isError).not.toBe(true);
    expect(byId.get(4)?.result?.content?.[0]?.text).toContain('Published artifact "mcp-tool-qa" (code, version 2)');
  });

  test("MCP artifacts are visible via the owner API with immutable v1 and v2 content", async () => {
    const sessionId = state().ids.aliceRunning;
    const list = await api(`/api/sessions/${sessionId}/artifacts`, { owner: "alice" });
    expect(list.status).toBe(200);
    const item = (list.json.artifacts as Array<Record<string, unknown>>).find(artifact => artifact.slug === "mcp-tool-qa");
    expect(item).toMatchObject({ current_version: 2, version_count: 2 });
    const v1 = await api(`/api/sessions/${sessionId}/artifacts/mcp-tool-qa?version=1`, { owner: "alice" });
    const v2 = await api(`/api/sessions/${sessionId}/artifacts/mcp-tool-qa?version=2`, { owner: "alice" });
    expect(v1.json.content).toBe("export const qa = true;");
    expect(v2.json.content).toBe("export const qa = 2;");
  });

  test("filePath confined to .harness/artifacts publishes a chart file", async () => {
    const workspace = join(state().tempDir, "mcp-workspace");
    mkdirSync(join(workspace, ".harness/artifacts"), { recursive: true });
    writeFileSync(join(workspace, ".harness/artifacts/chart.json"), JSON.stringify({ type: "bar", labels: ["a"], values: [1] }));
    const [reply] = await runMcp([
      callTool(10, { slug: "mcp-file-qa", title: "Do arquivo", kind: "chart", filePath: ".harness/artifacts/chart.json" }),
    ], {}, workspace);
    expect(reply?.result?.isError).not.toBe(true);
    expect(reply?.result?.content?.[0]?.text).toContain("version 1");
    const detail = await api(`/api/sessions/${state().ids.aliceRunning}/artifacts/mcp-file-qa`, { owner: "alice" });
    expect(detail.json.content).toContain('"values":[1]');
  });

  test("validation rejects invalid slug, invalid JSON and filePath traversal", async () => {
    const workspace = join(state().tempDir, "mcp-workspace");
    writeFileSync(join(workspace, "outside.json"), "{}");
    const replies = await runMcp([
      callTool(20, { slug: "Bad Slug", kind: "html", content: "<h1>x</h1>" }),
      callTool(21, { slug: "bad-json", kind: "chart", content: "{not-json" }),
      callTool(22, { slug: "escape", kind: "json", filePath: "../outside.json" }),
    ], {}, workspace);
    const byId = new Map(replies.map(reply => [reply.id, reply]));
    expect(byId.get(20)?.result?.isError).toBe(true);
    expect(byId.get(21)?.result?.isError).toBe(true);
    expect(byId.get(22)?.result?.isError).toBe(true);
    expect(byId.get(22)?.result?.content?.[0]?.text).toContain("inside .harness/artifacts/");
  });

  test("isolation: a callback token from another session is refused by the manager", async () => {
    const [reply] = await runMcp([
      callTool(30, { slug: "forged", kind: "code", content: "x" }),
    ], { HARNESS_CALLBACK_TOKEN: callbackTokenFor(state().ids.bobRunning) });
    expect(reply?.result?.isError).toBe(true);
    expect(reply?.result?.content?.[0]?.text).toContain("HTTP 401");
  });
});
