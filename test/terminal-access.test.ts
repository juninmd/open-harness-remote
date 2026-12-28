import { SQL } from "bun";
import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { loginStore } from "../src/server/auth";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("terminal handshake requires same origin, a live login, and session ownership", async () => {
  const db = new SQL(testUrl!);
  const environment = `terminal-test-${crypto.randomUUID()}`;
  const owner = "github:111";
  const other = "github:222";
  const session = crypto.randomUUID();
  const token = () => randomBytes(32).toString("base64url");
  const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
  const ownerToken = token();
  const otherToken = token();
  const reservePort = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservePort.port;
  await reservePort.stop();
  const origin = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, "src/server/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL: testUrl!,
      PORT: String(port),
      HARNESS_NAMESPACE: environment,
      HARNESS_BIND_ADDRESS: "127.0.0.1",
      HARNESS_PUBLIC_URL: origin,
      HARNESS_CAPACITY: "1",
      HARNESS_ENABLE_TERMINAL: "1",
      HARNESS_GITHUB_CLIENT_ID: "fixture",
      HARNESS_GITHUB_CLIENT_SECRET: "fixture",
      HARNESS_GOOGLE_CLIENT_ID: "",
      HARNESS_GOOGLE_CLIENT_SECRET: "",
      HARNESS_AUTH_SECRET: "terminal-integration-test-secret-only",
      HARNESS_ALLOWED_ACCOUNTS: `${owner},${other}`,
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  const logins = loginStore(db);
  try {
    const startupDeadline = Date.now() + 10000;
    for (;;) {
      const result = await fetch(origin + "/api/auth").catch(() => undefined);
      if (result?.ok) break;
      if (server.exitCode !== null) {
        throw new Error("Test manager failed to start. " + await new Response(server.stderr).text());
      }
      if (Date.now() >= startupDeadline) throw new Error("Test manager failed to start before the deadline.");
      await Bun.sleep(100);
    }
    const manifest = await fetch(origin + "/manifest.webmanifest");
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
    expect((await manifest.json()).display).toBe("standalone");
    const worker = await fetch(origin + "/sw.js");
    expect(worker.headers.get("service-worker-allowed")).toBe("/");
    const workerSource = await worker.text();
    // The build fills the per-build cache name and the precache list (vite-sw-precache.ts).
    expect(workerSource).toMatch(/const BUILD = "[0-9a-f]{10}";/);
    expect(workerSource).toContain('const PRECACHE = ["/assets/');
    expect(workerSource).toContain('addEventListener("push"');
    for (const route of ["/", "/session", "/settings", "/environment", "/pull-requests", "/board", "/inbox", "/terminal", "/mobile"]) {
      const page = await fetch(origin + route);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(page.headers.get("permissions-policy")).toContain("camera=()");
      expect(await page.text()).toContain('<div id="root"></div>');
    }
    // Login/callback routes are public and rate-limited per client behind the ingress.
    const forwarded = { "x-forwarded-for": "203.0.113.77" };
    for (let attempt = 0; attempt < 60; attempt++) {
      const started = await fetch(`${origin}/auth/github`, { headers: forwarded, redirect: "manual" });
      expect(started.status).toBe(303);
    }
    const limited = await fetch(`${origin}/auth/github`, { headers: forwarded, redirect: "manual" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("300");
    expect((await fetch(origin + "/assets/does-not-exist.js")).status).not.toBe(200);
    expect((await fetch(origin + "/..%2f..%2fpackage.json")).status).not.toBe(200);
    expect(await (await fetch(origin + "/api/auth")).json()).toHaveProperty("signedIn", false);
    await logins.issue(hash(ownerToken), owner);
    await logins.issue(hash(otherToken), other);
    const providerKey = "oc_test_key_do_not_return_to_browser";
    const savedProviders = await fetch(`${origin}/api/settings/providers`, {
      method: "POST",
      headers: { Origin: origin, Cookie: `harness_session=${ownerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        goApiKey: providerKey,
        litellmBaseUrl: "http://litellm.test.svc:4000/v1",
        litellmApiKey: "sk_test_private_gateway_key",
        litellmModels: ["openai/gpt-4o-mini"],
        defaultModel: "litellm/openai/gpt-4o-mini",
      }),
    });
    expect(savedProviders.status).toBe(200);
    const providerView = await savedProviders.json();
    expect(providerView.opencodeGo.configured).toBe(true);
    expect(providerView.litellm.configured).toBe(true);
    expect(JSON.stringify(providerView)).not.toContain(providerKey);
    const doctor = await fetch(`${origin}/api/doctor`, { headers: { Cookie: `harness_session=${ownerToken}`, "x-forwarded-for": "203.0.113.78" } });
    expect(doctor.status).toBe(200);
    const doctorView = await doctor.json();
    expect(doctorView.engine).toBe("opencode");
    expect(doctorView.checks.map((check: { id: string }) => check.id)).toContain("catalog");
    expect(JSON.stringify(doctorView)).not.toContain(providerKey);
    const otherProviders = await fetch(`${origin}/api/settings/providers`, {
      headers: { Cookie: `harness_session=${otherToken}` },
    });
    expect((await otherProviders.json()).opencodeGo.configured).toBe(false);
    await db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state)
      VALUES (${session}, ${environment}, ${owner}, ${crypto.randomUUID()}, 'Terminal fixture', 'stopped')`;
    function request(token?: string, suppliedOrigin = origin) {
      const headers = new Headers({
        Origin: suppliedOrigin,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      });
      if (token) headers.set("Cookie", `harness_session=${token}`);
      return fetch(`${origin}/api/sessions/${session}/terminal?columns=80&rows=24`, { headers });
    }
    expect((await request()).status).toBe(401);
    expect((await request(ownerToken, "https://outsider.example")).status).toBe(403);
    expect((await request(otherToken)).status).toBe(404);
    expect((await request(ownerToken)).status).toBe(409);
    await logins.revoke(hash(ownerToken));
    expect((await request(ownerToken)).status).toBe(401);
  } finally {
    server.kill();
    await server.exited;
    await logins.revoke(hash(ownerToken));
    await logins.revoke(hash(otherToken));
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db`DELETE FROM harness_provider_settings WHERE owner_id IN (${owner}, ${other})`;
    await db.close();
  }
}, 20000);
