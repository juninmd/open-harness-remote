import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { callbackToken } from "../src/server/internal-callback";
import { ARTIFACT_RESPONSE_CSP } from "../src/shared/artifacts";
import { buildArtifactSrcdoc } from "../src/shared/artifact-srcdoc";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

describe.skipIf(!testUrl)("artifact HTTP boundary", () => {
  const token = "artifacts-http-api-token-0123456789abcdef";
  const secret = "artifacts-http-integration-secret-32-bytes";
  const namespace = `artifacts-http-${crypto.randomUUID()}`;
  const ownSession = crypto.randomUUID();
  const foreignSession = crypto.randomUUID();
  const archivedSession = crypto.randomUUID();
  let origin = "";
  let server: ReturnType<typeof Bun.spawn>;
  let db: SQL;

  beforeAll(async () => {
    db = new SQL(testUrl!);
    const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = reserve.port;
    await reserve.stop();
    origin = `http://127.0.0.1:${port}`;
    server = Bun.spawn([process.execPath, "src/server/index.ts"], {
      env: {
        ...process.env,
        DATABASE_URL: testUrl!,
        PORT: String(port),
        HARNESS_NAMESPACE: namespace,
        HARNESS_BIND_ADDRESS: "127.0.0.1",
        HARNESS_PUBLIC_URL: origin,
        HARNESS_API_TOKEN: token,
        HARNESS_AUTH_SECRET: secret,
        HARNESS_ROUTINES: "0",
        HARNESS_GOALS: "0",
        HARNESS_PR_AUTOMATION: "0",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    const deadline = Date.now() + 15_000;
    while (!(await fetch(`${origin}/api/auth`).catch(() => undefined))?.ok) {
      if (server.exitCode !== null || Date.now() > deadline) throw new Error("Test manager failed to start.");
      await Bun.sleep(50);
    }
    const insert = (id: string, owner: string, state: string) =>
      db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state)
         VALUES (${id}, ${namespace}, ${owner}, ${crypto.randomUUID()}, 'Artifacts HTTP', ${state})`;
    await insert(ownSession, "api-token", "running");
    await insert(foreignSession, "github:other", "running");
    await insert(archivedSession, "api-token", "archived");
  }, 20_000);

  afterAll(async () => {
    server?.kill();
    await server?.exited;
    await db`DELETE FROM harness_sessions WHERE environment_id = ${namespace}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${namespace}`.catch(() => {});
    await db?.close();
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(origin + path, { headers: { Authorization: `Bearer ${token}`, ...headers } });
  const internal = (sessionId: string, body: unknown, authToken: string | null = callbackToken(secret, sessionId)) =>
    fetch(`${origin}/internal/sessions/${sessionId}/artifacts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify(body),
    });

  test("requires authentication and own sessions; another owner gets 404", async () => {
    const unauthenticated = await fetch(`${origin}/api/sessions/${ownSession}/artifacts`);
    expect(unauthenticated.status).toBe(401);
    expect((await get(`/api/sessions/${ownSession}/artifacts`)).status).toBe(200);
    expect((await get(`/api/sessions/${ownSession}/artifacts`, { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await get(`/api/sessions/${foreignSession}/artifacts`)).status).toBe(404);
    expect((await get(`/api/sessions/${foreignSession}/artifacts/demo`)).status).toBe(404);
  });

  test("validates the internal HMAC and running state", async () => {
    const body = { slug: "demo", title: "Demo", kind: "html", content: "<h1>v1</h1>" };
    expect((await internal(ownSession, body, null)).status).toBe(401);
    expect((await internal(ownSession, body, "invalid-token")).status).toBe(401);
    expect((await internal(archivedSession, body)).status).toBe(409);
    expect((await internal(ownSession, { ...body, kind: "exe" })).status).toBe(400);
    expect((await internal(ownSession, { ...body, content: "x".repeat(512 * 1024 + 1) })).status).toBe(413);
  });

  test("publishes versions, serves owner-scoped detail and strict render headers", async () => {
    const first = await internal(ownSession, { slug: "demo", title: "Demo", kind: "html", content: "<h1>v1</h1>" });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ slug: "demo", version: 1, kind: "html", title: "Demo" });

    const list = await get(`/api/sessions/${ownSession}/artifacts`);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { artifacts: Array<Record<string, unknown>> };
    expect(listBody.artifacts).toHaveLength(1);
    expect(listBody.artifacts[0]).toMatchObject({ slug: "demo", current_version: 1, version_count: 1 });

    const second = await internal(ownSession, { slug: "demo", title: "Demo v2", kind: "html", content: "<h1>v2</h1>", summary: "Atualizado" });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ slug: "demo", version: 2, title: "Demo v2" });

    const latest = await get(`/api/sessions/${ownSession}/artifacts/demo`);
    expect(latest.status).toBe(200);
    expect(await latest.json()).toMatchObject({ version: 2, content: "<h1>v2</h1>" });
    const detailBody = await (await get(`/api/sessions/${ownSession}/artifacts/demo`)).json() as { versions: Array<{ version: number }>; content: string };
    expect(detailBody.versions.map(item => item.version)).toEqual([1, 2]);
    expect(detailBody.content).toBe("<h1>v2</h1>");

    const v1 = await get(`/api/sessions/${ownSession}/artifacts/demo?version=1`);
    expect(v1.status).toBe(200);
    expect(await v1.json()).toMatchObject({ version: 1, content: "<h1>v1</h1>" });
    const v1Alias = await get(`/api/sessions/${ownSession}/artifacts/demo/versions/1`);
    expect(v1Alias.status).toBe(200);
    expect(await v1Alias.json()).toMatchObject({ version: 1, content: "<h1>v1</h1>" });
    expect((await get(`/api/sessions/${ownSession}/artifacts/demo?version=0`)).status).toBe(400);
    expect((await get(`/api/sessions/${ownSession}/artifacts/demo?version=abc`)).status).toBe(400);
    expect((await get(`/api/sessions/${ownSession}/artifacts/demo?version=9`)).status).toBe(404);
    expect((await get(`/api/sessions/${ownSession}/artifacts/missing`)).status).toBe(404);

    // Archived sessions can still read persisted artifacts.
    expect((await internal(archivedSession, { slug: "spec", kind: "markdown", content: "# Spec" })).status).toBe(409);
    await db`UPDATE harness_sessions SET state = 'running' WHERE id = ${archivedSession}`;
    expect((await internal(archivedSession, { slug: "spec", kind: "markdown", content: "# Spec" })).status).toBe(201);
    await db`UPDATE harness_sessions SET state = 'archived' WHERE id = ${archivedSession}`;
    expect((await get(`/api/sessions/${archivedSession}/artifacts`)).status).toBe(200);
    expect(await (await get(`/api/sessions/${archivedSession}/artifacts/spec`)).json()).toMatchObject({ content: "# Spec" });

    const render = await get(`/api/sessions/${ownSession}/artifacts/demo/versions/2/render`);
    expect(render.status).toBe(200);
    expect(render.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(render.headers.get("Content-Security-Policy")).toBe(ARTIFACT_RESPONSE_CSP);
    expect(render.headers.get("Content-Security-Policy")).toContain("connect-src 'none'");
    expect(render.headers.get("Content-Security-Policy")).not.toContain("allow-same-origin");
    expect(render.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(render.headers.get("Referrer-Policy")).toBe("no-referrer");
    const renderBody = await render.text();
    expect(renderBody).toBe(buildArtifactSrcdoc("html", "<h1>v2</h1>", "Demo v2"));
    expect(renderBody).toContain('http-equiv="Content-Security-Policy"');

    const markdownRender = await get(`/api/sessions/${archivedSession}/artifacts/spec/versions/1/render`);
    expect(markdownRender.status).toBe(200);
    expect(markdownRender.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(markdownRender.headers.get("Content-Security-Policy")).toBe(ARTIFACT_RESPONSE_CSP);
    const markdownBody = await markdownRender.text();
    expect(markdownBody).toContain("<h1>Spec</h1>");
    expect(markdownBody).toContain('class="kind-markdown"');
  });
});
