import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { MAX_ATTACHMENT_BYTES, MAX_REQUEST_BODY_BYTES } from "../src/server/attachments";
import { AUTH_RATE_LIMIT } from "../src/server/security/rate-limit";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test("the request body limit fits the largest accepted image as base64 JSON", () => {
  const largest = JSON.stringify({ image: Buffer.alloc(MAX_ATTACHMENT_BYTES).toString("base64") });
  expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(largest.length);
});

describe.skipIf(!testUrl)("manager HTTP boundary", () => {
  const token = "manager-http-test-token-0123456789abcdef";
  let origin = "";
  let server: ReturnType<typeof Bun.spawn>;

  beforeAll(async () => {
    const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = reserve.port;
    await reserve.stop();
    origin = `http://127.0.0.1:${port}`;
    server = Bun.spawn([process.execPath, "src/server/index.ts"], {
      env: {
        ...process.env,
        DATABASE_URL: testUrl!,
        PORT: String(port),
        HARNESS_NAMESPACE: `http-test-${crypto.randomUUID()}`,
        HARNESS_BIND_ADDRESS: "127.0.0.1",
        HARNESS_PUBLIC_URL: origin,
        HARNESS_API_TOKEN: token,
        HARNESS_AUTH_SECRET: "manager-http-integration-secret-only",
        HARNESS_ROUTINES: "0",
        HARNESS_PR_AUTOMATION: "0",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    const deadline = Date.now() + 10_000;
    while (!(await fetch(`${origin}/api/auth`).catch(() => undefined))?.ok) {
      if (server.exitCode !== null || Date.now() > deadline) throw new Error("Test manager failed to start.");
      await Bun.sleep(50);
    }
  }, 15_000);

  afterAll(async () => {
    server?.kill();
    await server?.exited;
  });

  const call = (path: string, init: RequestInit = {}) => fetch(origin + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: origin, ...init.headers as Record<string, string> },
  });

  test("a malformed memory id is a client error", async () => {
    expect((await call("/api/memories/%E0%A4%A", { method: "DELETE" })).status).toBe(400);
  });

  test("a body bigger than two megabytes reaches the route", async () => {
    const response = await call(`/api/sessions/${crypto.randomUUID()}/attachments`, {
      method: "POST",
      body: JSON.stringify({ image: "A".repeat(4 * 1024 * 1024) }),
    });
    expect(response.status).toBe(404);
  });

  test("the daily token limit is saved, extended for today and removed", async () => {
    const send = (path: string, method: string, body: unknown) => call(path, { method, body: JSON.stringify(body) });
    expect((await send("/api/token-budget", "PUT", { dailyTokens: 10 })).status).toBe(400);
    const saved = await send("/api/token-budget", "PUT", { dailyTokens: 10_000, warnPercent: 70, timeZone: "America/Sao_Paulo" });
    expect(await saved.json()).toMatchObject({ dailyTokens: 10_000, warnPercent: 70, paused: false });
    const extended = await send("/api/token-budget/extend", "POST", { percent: 50 });
    expect((await extended.json() as { extraPercent: number }).extraPercent).toBeGreaterThanOrEqual(50);
    expect(await (await send("/api/token-budget", "PUT", { dailyTokens: null, timeZone: "UTC" })).json()).toMatchObject({ limitTokens: null, paused: false });
    expect((await send("/api/token-budget/extend", "POST", { percent: 50 })).status).toBe(409);
    expect((await fetch(`${origin}/api/token-budget`)).status).toBe(401);
  });

  test("token login is rate limited per client", async () => {
    const attempt = () => fetch(`${origin}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, "X-Forwarded-For": "203.0.113.7" },
      body: JSON.stringify({ token: "wrong" }),
    });
    for (let index = 0; index < AUTH_RATE_LIMIT.limit; index++) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });
});
