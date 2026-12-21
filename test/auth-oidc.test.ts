import { expect, test } from "bun:test";
import { Auth, type OidcAccess } from "../src/server/auth";

const origin = new URL("https://harness.example.test");
const credentials = { id: "client", secret: "secret" };
const access = (over: Partial<OidcAccess> = {}): OidcAccess => ({
  authorize: "https://idp.example.test/authorize", token: "https://idp.example.test/token", userinfo: "https://idp.example.test/userinfo",
  scope: "openid email profile", label: "Acme SSO", domains: new Set(["acme.test"]), denied: new Set(), requireVerifiedEmail: true, ...over,
});

function build(profile: Record<string, unknown>, options: { access?: OidcAccess; allowed?: string[]; store?: Map<string, string> } = {}) {
  const store = options.store ?? new Map<string, string>();
  const requests: string[] = [];
  const auth = new Auth(origin, "a".repeat(32), { oidc: credentials }, new Set(options.allowed ?? []), {
    async issue(token, owner) { store.set(token, owner); },
    async lookup(token) { return store.get(token); },
    async revoke(token) { store.delete(token); },
  }, (async (url: string) => {
    requests.push(String(url));
    return String(url).endsWith("/token") ? Response.json({ access_token: "fixture" }) : Response.json(profile);
  }) as unknown as typeof fetch, {}, undefined, options.access ?? access());
  return { auth, store, requests };
}

async function signIn(auth: Auth) {
  const start = auth.start("oidc");
  const location = new URL(start.headers.get("Location")!);
  const flow = start.headers.get("Set-Cookie")!.split(";")[0];
  const result = await auth.finish(new Request(`${origin.origin}/auth/oidc/callback?code=x&state=${location.searchParams.get("state")}`, { headers: { Cookie: flow } }), "oidc");
  return { location, result, cookie: result.headers.getSetCookie().find(item => item.startsWith("harness_session="))?.split(";")[0] };
}

test("oidc: sends the user to the corporate IdP with PKCE and the configured scope", async () => {
  const { location } = await signIn(build({ sub: "u1", email: "ana@acme.test", email_verified: true }).auth);
  expect(location.origin + location.pathname).toBe("https://idp.example.test/authorize");
  expect(location.searchParams.get("scope")).toBe("openid email profile");
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  expect(location.searchParams.get("redirect_uri")).toBe(`${origin.origin}/auth/oidc/callback`);
});

test("oidc: a verified address at an allowed domain becomes a per-user oidc account", async () => {
  const { auth } = build({ sub: "u1", email: "Ana@ACME.test", email_verified: true });
  const { result, cookie } = await signIn(auth);
  expect(result.headers.get("Location")).toBe("/");
  expect(await auth.owner(new Request(origin, { headers: { Cookie: cookie! } }))).toBe("oidc:u1");
});

test("oidc: rejects unverified, look-alike and foreign domains", async () => {
  for (const profile of [
    { sub: "u1", email: "ana@acme.test" },
    { sub: "u1", email: "ana@acme.test", email_verified: false },
    { sub: "u1", email: "ana@evil.acme.test", email_verified: true },
    { sub: "u1", email: "ana@acme.test.evil.io", email_verified: true },
    { sub: "u1", email: "ana@gmail.com", email_verified: true },
    { sub: "u1", email: "acme.test", email_verified: true },
    { email: "ana@acme.test", email_verified: true },
  ]) {
    const { auth, store } = build(profile);
    expect((await signIn(auth)).result.headers.get("Location")).toBe("/?login=failed");
    expect(store.size).toBe(0);
  }
});

test("oidc: requireVerifiedEmail=false covers IdPs that never send email_verified, but still checks the domain", async () => {
  const options = { access: access({ requireVerifiedEmail: false }) };
  expect((await signIn(build({ sub: "u1", email: "ana@acme.test" }, options).auth)).result.headers.get("Location")).toBe("/");
  expect((await signIn(build({ sub: "u1", email: "ana@other.test" }, options).auth)).result.headers.get("Location")).toBe("/?login=failed");
});

test("oidc: without domains only listed oidc accounts can sign in", async () => {
  const options = { access: access({ domains: new Set() }), allowed: ["oidc:u1"] };
  expect((await signIn(build({ sub: "u1", email: "ana@acme.test", email_verified: true }, options).auth)).result.headers.get("Location")).toBe("/");
  expect((await signIn(build({ sub: "u2", email: "bia@acme.test", email_verified: true }, options).auth)).result.headers.get("Location")).toBe("/?login=failed");
});

test("oidc: turning domain access off invalidates sessions that were issued through it", async () => {
  const first = build({ sub: "u1", email: "ana@acme.test", email_verified: true });
  const { cookie } = await signIn(first.auth);
  const request = new Request(origin, { headers: { Cookie: cookie! } });
  expect(await first.auth.owner(request)).toBe("oidc:u1");
  const second = build({}, { store: first.store, access: access({ domains: new Set() }), allowed: ["oidc:someone-else"] });
  expect(await second.auth.owner(request)).toBeUndefined();
});

test("oidc: refuses plaintext endpoints, missing access rules and half configuration", () => {
  const store = { async issue() {}, async lookup() { return undefined; }, async revoke() {} };
  const make = (cfg: object, rules?: OidcAccess, allowed = new Set<string>()) =>
    () => new Auth(origin, "a".repeat(32), cfg, allowed, store, fetch, {}, undefined, rules);
  expect(make({ oidc: credentials }, access({ token: "http://idp.example.test/token" }))).toThrow("HTTPS");
  expect(make({ oidc: credentials }, access({ domains: new Set() }))).toThrow("ALLOWED_DOMAINS");
  expect(make({ oidc: credentials })).toThrow("both");
  expect(make({}, access())).toThrow("both");
  expect(make({ oidc: credentials }, access())).not.toThrow();
});

test("oidc: an explicit email_verified=false is rejected even when the IdP check is relaxed", async () => {
  const options = { access: access({ requireVerifiedEmail: false }) };
  expect((await signIn(build({ sub: "u1", email: "ana@acme.test", email_verified: false }, options).auth)).result.headers.get("Location")).toBe("/?login=failed");
});

test("oidc: a denied account cannot sign in again and its existing session stops working", async () => {
  const first = build({ sub: "u1", email: "ana@acme.test", email_verified: true });
  const { cookie } = await signIn(first.auth);
  const request = new Request(origin, { headers: { Cookie: cookie! } });
  expect(await first.auth.owner(request)).toBe("oidc:u1");
  const denied = build({ sub: "u1", email: "ana@acme.test", email_verified: true }, { store: first.store, access: access({ denied: new Set(["oidc:u1"]) }) });
  expect(await denied.auth.owner(request)).toBeUndefined();
  expect((await signIn(denied.auth)).result.headers.get("Location")).toBe("/?login=failed");
});
