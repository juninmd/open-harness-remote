import { afterEach, describe, expect, it } from "bun:test";
import { CONTENT_SECURITY_POLICY, PERMISSIONS_POLICY, contentSecurityPolicy, withSecurityHeaders } from "../src/server/security/headers";
import { AUTH_RATE_LIMIT, FixedWindowLimiter, clientKey, rateLimitResponse, trustedProxyHops } from "../src/server/security/rate-limit";
import { gitHubTokenStatus, gitLabTokenStatus, resetTokenHealthCache } from "../src/server/security/token-health";
import { REDACTED, redactJson, redactSecrets, registerSecretSource, resetSecretCache } from "../src/server/utils/secret-redactor";
import { ARTIFACT_SANDBOX, artifactContentSecurityPolicy } from "../src/server/artifacts";

afterEach(() => {
  resetSecretCache();
  resetTokenHealthCache();
});

describe("security headers", () => {
  it("keeps scripts first-party and closes framing, objects, base and forms", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("form-action 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("unsafe-eval");
    expect(CONTENT_SECURITY_POLICY).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(PERMISSIONS_POLICY).toContain("camera=()");
    expect(PERMISSIONS_POLICY).toContain("geolocation=()");
    // Voice dictation runs from our own origin, so microphone stays (self).
    expect(PERMISSIONS_POLICY).toContain("microphone=(self)");
  });

  it("keeps artifact rendering isolated from the manager origin and network", () => {
    const policy = artifactContentSecurityPolicy();
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("unsafe-eval");
    expect(ARTIFACT_SANDBOX).toBe("allow-scripts");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-same-origin");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-top-navigation");
  });

  it("allows only the configured preview wildcard in frame-src", () => {
    expect(contentSecurityPolicy("preview.example.test")).toContain("frame-src 'self' https://*.preview.example.test");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("*.preview.example.test");
  });

  it("adds headers to a response without clobbering an explicit policy", async () => {
    const plain = withSecurityHeaders(Response.json({ ok: true }), "preview.example.test");
    expect(plain.headers.get("Content-Security-Policy")).toContain("https://*.preview.example.test");
    expect(plain.headers.get("Permissions-Policy")).toBe(PERMISSIONS_POLICY);
    expect(plain.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await plain.json()).toEqual({ ok: true });
    const explicit = withSecurityHeaders(new Response("x", { headers: { "Content-Security-Policy": "default-src 'none'" } }));
    expect(explicit.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect(explicit.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("FixedWindowLimiter", () => {
  it("allows the limit and then refuses until the window resets", () => {
    let now = 1_000;
    const limiter = new FixedWindowLimiter(2, 60_000, () => now);
    expect(limiter.take("1.2.3.4")).toBe(true);
    expect(limiter.take("1.2.3.4")).toBe(true);
    expect(limiter.take("1.2.3.4")).toBe(false);
    now += 60_000;
    expect(limiter.take("1.2.3.4")).toBe(true);
  });

  it("counts each client separately and exposes the auth window", () => {
    const limiter = new FixedWindowLimiter(1, 60_000);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    expect(limiter.take("b")).toBe(true);
    expect(AUTH_RATE_LIMIT.limit).toBeGreaterThan(0);
    const response = rateLimitResponse();
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("300");
  });

  it("keys on the address the trusted proxy appended, never on one the client wrote", () => {
    // Traefik appends the peer it saw; anything before that came from the client.
    expect(clientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientKey(new Headers({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    // Two proxies in front (load balancer + Traefik): the client is second from the right.
    expect(clientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.9, 10.0.0.1" }), { trustedHops: 2 })).toBe("203.0.113.9");
    expect(clientKey(new Headers({ "x-forwarded-for": "203.0.113.9" }), { trustedHops: 2 })).toBe("203.0.113.9");
    // Without a proxy chain the client wrote X-Real-IP too, so the TCP peer wins.
    expect(clientKey(new Headers({ "x-real-ip": "198.51.100.2" }), { peer: "192.0.2.7" })).toBe("192.0.2.7");
    expect(clientKey(new Headers(), { peer: "192.0.2.7" })).toBe("192.0.2.7");
    expect(clientKey(new Headers(), { peer: "::ffff:192.0.2.7" })).toBe("192.0.2.7");
    expect(clientKey(new Headers({ "x-forwarded-for": "evil, 203.0.113.9:5555" }))).toBe("203.0.113.9");
    expect(clientKey(new Headers({ "x-forwarded-for": "[2001:db8::1]:443" }))).toBe("2001:db8::1");
    expect(clientKey(new Headers({ "x-forwarded-for": "2001:db8::1" }))).toBe("2001:db8::1");
    expect(clientKey(new Headers({ "x-forwarded-for": "203.0.113.9", "x-real-ip": "1.1.1.1" }), { trustedHops: 0, peer: "10.0.0.5" })).toBe("10.0.0.5");
    expect(clientKey(new Headers())).toBe("unknown");
  });

  it("cannot be bypassed by rotating a forged X-Forwarded-For prefix", () => {
    const limiter = new FixedWindowLimiter(AUTH_RATE_LIMIT.limit, AUTH_RATE_LIMIT.windowMs);
    let allowed = 0;
    for (let attempt = 0; attempt < 1000; attempt++) {
      if (limiter.take(clientKey(new Headers({ "x-forwarded-for": `10.9.${attempt >> 8}.${attempt & 255}, 203.0.113.9` })))) allowed++;
    }
    expect(allowed).toBe(AUTH_RATE_LIMIT.limit);
  });

  it("reads the trusted proxy count from the environment", () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ HARNESS_TRUSTED_PROXY_HOPS: "2" })).toBe(2);
    expect(trustedProxyHops({ HARNESS_TRUSTED_PROXY_HOPS: "0" })).toBe(0);
    expect(() => trustedProxyHops({ HARNESS_TRUSTED_PROXY_HOPS: "x" })).toThrow();
  });
});

describe("redactSecrets", () => {
  it("removes saved credentials and well-known token shapes", () => {
    registerSecretSource(() => ["my-litellm-static-key-123", null, "short"]);
    resetSecretCache();
    const text = [
      "key=my-litellm-static-key-123",
      "token ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789",
      "Authorization: Bearer " + "abcdefghijklmnop" + "qrstuvwxyz012345",
      "OPENAI=sk-proj-" + "abcdefghijklmnopqrstuvwxyz",
      "short stays",
    ].join("\n");
    const out = redactSecrets(text);
    expect(out).not.toContain("my-litellm-static-key-123");
    expect(out).not.toContain("ghp_abc");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(out).not.toContain("sk-proj-");
    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("short stays");
    expect(out.split(REDACTED).length - 1).toBe(4);
  });

  it("redacts credentials passed on a command line", () => {
    const commands = [
      "docker login --password S3cr3tValue registry.example.com",
      "gh auth login --token=abcd1234efgh",
      "curl -H 'X-Api-Key: 9f8e7d6c5b4a3210' https://api.example.com",
      "npm config set //registry.example.com/:_authToken npm_" + "a".repeat(36),
      "npm config set //registry.example.com/:_authToken=plainvalue99",
    ];
    for (const command of commands) expect(redactSecrets(command)).toContain(REDACTED);
    const out = redactSecrets(commands.join("\n"));
    for (const secret of ["S3cr3tValue", "abcd1234efgh", "9f8e7d6c5b4a3210", "npm_aaaa", "plainvalue99"]) expect(out).not.toContain(secret);
    expect(out).toContain("registry.example.com");
    expect(redactSecrets("mkdir -p src && git push origin main")).toBe("mkdir -p src && git push origin main");
  });

  it("redacts secret-like env values and assignments", () => {
    const before = process.env.HARNESS_TEST_SERVICE_TOKEN;
    process.env.HARNESS_TEST_SERVICE_TOKEN = "env-token-value-xyz";
    resetSecretCache();
    try {
      expect(redactSecrets("got env-token-value-xyz")).toBe(`got ${REDACTED}`);
      const out = redactSecrets("OPENCODE_API_KEY=oc_live_value_123456789 and VIBE_LITELLM_API_KEY='sk-" + "static-value'");
      expect(out).not.toContain("oc_live_value_123456789");
      expect(out).not.toContain("sk-" + "static-value");
      expect(out).toContain("OPENCODE_API_KEY=[REDACTED]");
    } finally {
      if (before === undefined) delete process.env.HARNESS_TEST_SERVICE_TOKEN;
      else process.env.HARNESS_TEST_SERVICE_TOKEN = before;
      resetSecretCache();
    }
  });

  it("redacts Basic auth values, JWTs and URL userinfo", () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const out = redactSecrets([
      "Authorization: Basic dXNlcjpwYXNz",
      `jwt ${jwt}`,
      "clone https://u:p@host.example.com/repo.git",
    ].join("\n"));
    expect(out).not.toContain("dXNlcjpwYXNz");
    expect(out).not.toContain("eyJzdWIi");
    expect(out).not.toContain("u:p@");
    expect(out).toContain("Authorization: Basic [REDACTED]");
    expect(out).toContain("https://[REDACTED]@host.example.com/repo.git");
  });

  it("leaves ordinary prose with Basic words, ports and paths untouched", () => {
    const text = "Basic information for https://example.com:8080/path and a.b.c";
    expect(redactSecrets(text)).toBe(text);
  });

  it("redacts nested transcript values while preserving the shape", () => {
    const clean = redactJson([
      { info: { role: "assistant" }, parts: [{ type: "text", text: "token ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789" }] },
      { ok: true, count: 3 },
    ]);
    expect(JSON.stringify(clean)).not.toContain("ghp_abc");
    const rows = clean as { parts?: { text: string }[]; ok?: boolean; count?: number }[];
    expect(rows[0]?.parts?.[0]?.text).toBe(`token ${REDACTED}`);
    expect(rows[1]).toEqual({ ok: true, count: 3 });
  });
});

describe("token health", () => {
  const response = (status: number) => new Response("{}", { status });

  it("marks a 401/403 token invalid and a 200 valid", async () => {
    expect(await gitHubTokenStatus("gho_bad", { fetchImpl: (async () => response(401)) as never })).toBe("invalid");
    expect(await gitHubTokenStatus("gho_forbidden", { fetchImpl: (async () => response(403)) as never })).toBe("invalid");
    expect(await gitHubTokenStatus("gho_good", { fetchImpl: (async () => response(200)) as never })).toBe("valid");
  });

  it("keeps a network failure as unknown, not invalid", async () => {
    const fetchImpl = (async () => { throw new Error("network down"); }) as never;
    expect(await gitHubTokenStatus("gho_x", { fetchImpl })).toBe("unknown");
  });

  it("caches the answer per token until the ttl", async () => {
    let calls = 0;
    let now = 1_000;
    const fetchImpl = (async () => { calls += 1; return response(200); }) as never;
    const first = await gitHubTokenStatus("gho_good", { fetchImpl, now: () => now, ttlMs: 60_000 });
    const second = await gitHubTokenStatus("gho_good", { fetchImpl, now: () => now, ttlMs: 60_000 });
    expect(first).toBe("valid");
    expect(second).toBe("valid");
    expect(calls).toBe(1);
    now += 60_001;
    await gitHubTokenStatus("gho_good", { fetchImpl, now: () => now, ttlMs: 60_000 });
    expect(calls).toBe(2);
  });

  it("probes the configured GitLab base URL", async () => {
    let seen = "";
    const fetchImpl = (async (url: string) => { seen = String(url); return response(200); }) as never;
    expect(await gitLabTokenStatus("https://gitlab.example.test/", "glpat-" + "fixture-token-123456", { fetchImpl })).toBe("valid");
    expect(seen).toBe("https://gitlab.example.test/api/v4/user");
  });
});
