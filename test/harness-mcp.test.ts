import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPullRequest, handle, publishArtifact, requestSecret } from "../deploy/harness-mcp";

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

describe("request_secret tool", () => {
  test("asks by name and reason, and forwards nothing else the agent may pass", async () => {
    const seen: { request?: Request } = {};
    const result = await requestSecret({ name: "API_KEY", reason: "Ler pedidos", value: "vazou" }, env, manager(202, {}, seen));
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("$API_KEY");
    expect(seen.request!.url).toBe("http://manager.test/internal/sessions/11111111-2222-4333-8444-555555555555/secret-request");
    expect(await seen.request!.json()).toEqual({ name: "API_KEY", reason: "Ler pedidos" });
  });

  test("refuses bad input and passes on the manager's reason", async () => {
    expect((await requestSecret({ name: "1BAD", reason: "x" }, env)).isError).toBe(true);
    expect((await requestSecret({ name: "API_KEY", reason: " " }, env)).isError).toBe(true);
    expect((await requestSecret({ name: "API_KEY", reason: "x" }, { ...env, HARNESS_CALLBACK_URL: undefined })).content[0]!.text).toContain("not available");
    expect((await requestSecret({ name: "PATH", reason: "x" }, env, manager(400, { error: "A variável \"PATH\" é reservada" }))).content[0]!.text).toContain("reservada");
  });
});

describe("MCP protocol", () => {
  const call = (message: object) => handle(message as Record<string, unknown>, env, gitWith(clean), manager(202));

  test("answers initialize and lists the tools with JSON schemas", async () => {
    expect((await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-03-26");
    const listed = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as { result: { tools: { name: string; inputSchema: { required: string[]; properties: Record<string, unknown> } }[] } };
    expect(listed.result.tools.map(tool => tool.name)).toEqual(["create_pull_request", "publish_artifact", "request_secret", "delegate_task"]);
    expect(listed.result.tools[0]!.inputSchema.required).toEqual(["title"]);
    const artifactTool = listed.result.tools[1]!;
    expect(artifactTool.inputSchema.required).toEqual(["slug", "kind"]);
    expect(Object.keys(artifactTool.inputSchema.properties)).toEqual(expect.arrayContaining(["slug", "title", "kind", "content", "filePath", "language", "description", "summary"]));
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


describe("publish_artifact tool", () => {
  const workspace = () => mkdtempSync(join(tmpdir(), "harness-artifact-"));
  const manager = (status: number, payload: unknown = {}, seen: { request?: Request } = {}) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => { seen.request = new Request(input, init); return Response.json(payload, { status }); }) as typeof fetch;

  test("publishes inline content with the session bearer token", async () => {
    const seen: { request?: Request } = {};
    const result = await publishArtifact({ slug: "demo", kind: "html", title: "Demo", content: "<h1>Hi</h1>", summary: "v1" }, env, manager(201, { slug: "demo", version: 1, kind: "html", title: "Demo" }, seen), workspace());
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("version 1");
    expect(seen.request!.url).toBe("http://manager.test/internal/sessions/11111111-2222-4333-8444-555555555555/artifacts");
    expect(seen.request!.headers.get("authorization")).toBe("Bearer tok");
    expect(await seen.request!.json()).toMatchObject({ slug: "demo", kind: "html", title: "Demo", content: "<h1>Hi</h1>", summary: "v1" });
  });

  test("reads filePath only inside .harness/artifacts and rejects traversal or symlinks", async () => {
    const dir = workspace();
    mkdirSync(join(dir, ".harness/artifacts"), { recursive: true });
    writeFileSync(join(dir, ".harness/artifacts/demo.html"), "<h1>Arquivo</h1>");
    writeFileSync(join(dir, "secret.txt"), "segredo");
    symlinkSync(join(dir, "secret.txt"), join(dir, ".harness/artifacts/link.html"));
    const seen: { request?: Request } = {};
    const ok = await publishArtifact({ slug: "demo", kind: "html", filePath: ".harness/artifacts/demo.html" }, env, manager(201, { version: 1 }, seen), dir);
    expect(ok.isError).toBeUndefined();
    expect((await seen.request!.json() as { content: string }).content).toBe("<h1>Arquivo</h1>");

    let calls = 0;
    const counting = (async () => { calls += 1; return Response.json({}, { status: 201 }); }) as unknown as typeof fetch;
    for (const filePath of ["../secret.txt", ".harness/artifacts/../secret.txt", "/etc/passwd", ".harness/artifacts/link.html", "secret.txt"]) {
      const result = await publishArtifact({ slug: "demo", kind: "html", filePath }, env, counting, dir);
      expect(result.isError, filePath).toBe(true);
    }
    const linked = workspace();
    const outside = workspace();
    mkdirSync(join(outside, "artifacts"), { recursive: true });
    writeFileSync(join(outside, "artifacts/demo.html"), "<h1>Fora</h1>");
    mkdirSync(join(linked, ".harness"), { recursive: true });
    symlinkSync(join(outside, "artifacts"), join(linked, ".harness/artifacts"));
    expect((await publishArtifact({ slug: "demo", kind: "html", filePath: ".harness/artifacts/demo.html" }, env, counting, linked)).isError).toBe(true);
    expect(calls).toBe(0);
  });

  test("validates slug, kind and exactly one content source", async () => {
    const dir = workspace();
    let calls = 0;
    const counting = (async () => { calls += 1; return Response.json({}, { status: 201 }); }) as unknown as typeof fetch;
    expect((await publishArtifact({ slug: "Bad Slug", kind: "html", content: "x" }, env, counting, dir)).isError).toBe(true);
    expect((await publishArtifact({ slug: "ok", kind: "exe", content: "x" }, env, counting, dir)).isError).toBe(true);
    expect((await publishArtifact({ slug: "ok", kind: "html" }, env, counting, dir)).isError).toBe(true);
    expect((await publishArtifact({ slug: "ok", kind: "html", content: "x", filePath: ".harness/artifacts/a.html" }, env, counting, dir)).isError).toBe(true);
    expect(calls).toBe(0);
  });

  test("surfaces manager rejections and reports missing environment support", async () => {
    const dir = workspace();
    const rejected = await publishArtifact({ slug: "ok", kind: "html", content: "x" }, env, manager(409, { error: "A sessão precisa estar em execução." }), dir);
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]!.text).toContain("precisa estar em execução");
    const unavailable = await publishArtifact({ slug: "ok", kind: "html", content: "x" }, { ...env, HARNESS_CALLBACK_TOKEN: undefined }, manager(201), dir);
    expect(unavailable.isError).toBe(true);
    expect(unavailable.content[0]!.text).toContain("not available");
  });

  test("routes tools/call for publish_artifact through the MCP handler", async () => {
    const result = await handle(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "publish_artifact", arguments: { slug: "ok", kind: "code", content: "console.log(1)" } } },
      env,
      gitWith(clean),
      manager(201, { slug: "ok", version: 1, kind: "code", title: "ok" }),
      workspace(),
    ) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(result.result.isError).toBeUndefined();
    expect(result.result.content[0]!.text).toContain("Published artifact");
  });
});
