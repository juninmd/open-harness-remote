import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Auth, apiTokenOwner } from "../src/server/auth";

const origin = new URL("https://harness.example.test");
const config = { id: "test-client", secret: "test-secret" };

for (const provider of ["github", "google"] as const) {
  test(`${provider}: checks callback state and PKCE, issues a revocable login only for an allowed owner`, async () => {
    const store = new Map<string, string>();
    let exchangeCount = 0;
    let challenge = "";
    let allowedAccount = true;
    const requestProvider = (async (url, options) => {
      if (String(url).includes("token")) {
        exchangeCount++;
        const params = options?.body as URLSearchParams;
        expect(params.get("redirect_uri")).toBe(`${origin.origin}/auth/${provider}/callback`);
        expect(createHash("sha256").update(params.get("code_verifier")!).digest("base64url")).toBe(challenge);
        return Response.json({ access_token: "fixture-access" });
      }
      expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer fixture-access");
      return Response.json(provider === "github" ? { id: allowedAccount ? 123 : 999 } : { sub: allowedAccount ? "123" : "999" });
    }) as typeof fetch;
    const auth = new Auth(origin, "a".repeat(32), { [provider]: config }, new Set([`${provider}:123`]), {
      async issue(token, owner) { store.set(token, owner); },
      async lookup(token) { return store.get(token); },
      async revoke(token) { store.delete(token); },
    }, requestProvider);
    const start = auth.start(provider);
    const authorization = new URL(start.headers.get("Location")!);
    const flow = start.headers.get("Set-Cookie")!.split(";")[0];
    challenge = authorization.searchParams.get("code_challenge")!;
    const state = authorization.searchParams.get("state");
    const callback = (value: string) => new Request(`${origin.origin}/auth/${provider}/callback?code=fixture&state=${value}`, { headers: { Cookie: flow } });
    expect(await auth.owner(new Request(origin))).toBeUndefined();
    expect((await auth.finish(callback("unrelated"), provider)).headers.get("Location")).toBe("/?login=failed");
    expect(exchangeCount).toBe(0);
    const result = await auth.finish(callback(state!), provider);
    expect(result.headers.get("Location")).toBe("/");
    const sessionCookie = result.headers.getSetCookie().find(item => item.startsWith("harness_session="))!;
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("Secure");
    const cookie = sessionCookie.split(";")[0];
    expect([...store.keys()]).not.toContain(cookie.split("=")[1]);
    const request = new Request(origin, { headers: { Cookie: cookie } });
    expect(await auth.owner(request)).toBe(`${provider}:123`);
    await auth.logout(request);
    expect(await auth.owner(request)).toBeUndefined();
    allowedAccount = false;
    expect((await auth.finish(callback(state!), provider)).headers.get("Location")).toBe("/?login=failed");
    expect(store.size).toBe(0);
  });
}

test("api token: homologation login, bearer and short-token rejection", async () => {
  const store = new Map<string, string>();
  const token = "h".repeat(48);
  const auth = new Auth(origin, "a".repeat(32), {}, new Set<string>(), {
    async issue(value, owner) { store.set(value, owner); },
    async lookup(value) { return store.get(value); },
    async revoke(value) { store.delete(value); },
  }, fetch, {}, { emails: new Set(), apiToken: token });
  expect(auth.tokenEnabled).toBe(true);
  expect(auth.required).toBe(true);
  expect(await auth.owner(new Request(origin, { headers: { Authorization: `Bearer ${token}` } }))).toBe(apiTokenOwner);
  expect(await auth.owner(new Request(origin, { headers: { "x-harness-token": token } }))).toBe(apiTokenOwner);
  expect(await auth.owner(new Request(origin, { headers: { Authorization: "Bearer wrong" } }))).toBeUndefined();
  const login = (value: string) => new Request(`${origin.origin}/auth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: value }),
  });
  expect((await auth.loginWithToken(login("wrong"))).status).toBe(401);
  const ok = await auth.loginWithToken(login(token));
  expect(ok.status).toBe(200);
  const cookie = ok.headers.getSetCookie().find(value => value.startsWith("harness_session="))!.split(";")[0];
  expect(await auth.owner(new Request(origin, { headers: { Cookie: cookie } }))).toBe(apiTokenOwner);
  expect(() => new Auth(origin, "a".repeat(32), {}, new Set<string>(), {
    async issue() {}, async lookup() { return undefined; }, async revoke() {},
  }, fetch, {}, { emails: new Set(), apiToken: "short" })).toThrow("32 bytes");
});

test("supports a fixed external callback route and rejects unsafe callback paths", () => {
  const store = { issue: async () => {}, lookup: async () => undefined, revoke: async () => {} };
  const auth = new Auth(origin, "a".repeat(32), { github: config }, new Set(["github:123"]), store, fetch, {
    github: "/api/auth/github/callback",
  });
  expect(new URL(auth.start("github").headers.get("Location")!).searchParams.get("redirect_uri"))
    .toBe(`${origin.origin}/api/auth/github/callback`);
  expect(() => new Auth(origin, "a".repeat(32), { github: config }, new Set(["github:123"]), store, fetch, {
    github: "//attacker.example/callback",
  })).toThrow();
});

test("Google can securely link an allowlisted verified email to the existing Harness account", async () => {
  const store = new Map<string, string>();
  let profile = { sub: "google-subject", email: "user@example.test", email_verified: true };
  const requestProvider = (async (url) => String(url).includes("token")
    ? Response.json({ access_token: "fixture-access" })
    : Response.json(profile)) as typeof fetch;
  const auth = new Auth(origin, "a".repeat(32), { google: config }, new Set(["github:123"]), {
    async issue(token, owner) { store.set(token, owner); },
    async lookup(token) { return store.get(token); },
    async revoke(token) { store.delete(token); },
  }, requestProvider, {}, { emails: new Set(["user@example.test"]), owner: "github:123" });
  const start = auth.start("google");
  const location = new URL(start.headers.get("Location")!);
  expect(location.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email"]);
  const flow = start.headers.get("Set-Cookie")!.split(";")[0];
  const callback = new Request(`${origin.origin}/auth/google/callback?code=fixture&state=${location.searchParams.get("state")}`, { headers: { Cookie: flow } });
  const response = await auth.finish(callback, "google");
  expect(response.headers.get("Location")).toBe("/");
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("harness_session="))!.split(";")[0];
  expect(await auth.owner(new Request(origin, { headers: { Cookie: cookie } }))).toBe("github:123");
  await auth.logout(new Request(origin, { headers: { Cookie: cookie } }));

  profile = { ...profile, email_verified: false };
  expect((await auth.finish(callback, "google")).headers.get("Location")).toBe("/?login=failed");
});
