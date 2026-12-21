import { describe, expect, test } from "bun:test";
import { GithubApp, GithubAppError, needsRefresh } from "../src/server/github-app";

const origin = new URL("https://harness.example.com");
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const make = (request: typeof fetch) => new GithubApp({ clientId: "Iv1.client", clientSecret: "secret-value" }, origin, "state-secret-at-least-32-bytes-long!!", request);

describe("GitHub App connect flow", () => {
  test("binds the state to the owner and the browser, then stores the exchanged grant", async () => {
    const calls: string[] = [];
    const app = make((async (_url: string, init?: RequestInit) => {
      calls.push(String(init?.body));
      return json({ access_token: "ghu_abcdefgh1234", expires_in: 28800, refresh_token: "ghr_abcdefgh1234", refresh_token_expires_in: 15811200 });
    }) as unknown as typeof fetch);
    const started = app.start("github:1");
    const location = new URL(started.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("redirect_uri")).toBe("https://harness.example.com/auth/github-app/callback");
    const cookie = started.headers.get("set-cookie")!;
    expect(cookie).toContain("__Host-harness_gha=");
    expect(cookie).toMatch(/HttpOnly.*Secure|Secure.*HttpOnly/);
    const state = location.searchParams.get("state")!;
    const request = (owner: string, cookieValue: string) => ({ owner, request: new Request(`https://harness.example.com/auth/github-app/callback?code=abc&state=${state}`, { headers: { cookie: `__Host-harness_gha=${cookieValue}` } }) });
    const stored: unknown[] = [];
    const nonce = state.split(".")[0]!;

    for (const bad of [request("github:2", nonce), request("github:1", "other-browser-nonce")]) {
      const response = await app.finish(bad.request, bad.owner, async grant => void stored.push(grant));
      expect(response.headers.get("location")).toBe("/?github=failed");
    }
    expect(stored).toHaveLength(0);
    expect(calls).toHaveLength(0);

    const ok = request("github:1", nonce);
    const response = await app.finish(ok.request, ok.owner, async grant => void stored.push(grant));
    expect(response.headers.get("location")).toBe("/?github=connected");
    expect(stored).toMatchObject([{ accessToken: "ghu_abcdefgh1234", refreshToken: "ghr_abcdefgh1234" }]);
    expect(calls[0]).toContain("code=abc");
  });

  test("does not complete a connection when GitHub reports an error or storing fails", async () => {
    const denied = make((async () => json({ error: "bad_verification_code" })) as unknown as typeof fetch);
    const state = new URL(denied.start("o").headers.get("location")!).searchParams.get("state")!;
    const request = new Request(`https://harness.example.com/auth/github-app/callback?code=x&state=${state}`, { headers: { cookie: `__Host-harness_gha=${state.split(".")[0]}` } });
    expect((await denied.finish(request, "o", async () => { throw new Error("must not store"); })).headers.get("location")).toBe("/?github=failed");
  });
});

describe("token refresh", () => {
  test("marks refresh failures as permanent only when GitHub rejects the grant", async () => {
    await expect(make((async () => json({ error: "bad_refresh_token" })) as unknown as typeof fetch).refresh("ghr_abcdefgh1234")).rejects.toMatchObject({ permanent: true });
    await expect(make((async () => json({}, 502)) as unknown as typeof fetch).refresh("ghr_abcdefgh1234")).rejects.toMatchObject({ permanent: false });
    await expect(make((async () => { throw new Error("offline"); }) as unknown as typeof fetch).refresh("ghr_abcdefgh1234")).rejects.toBeInstanceOf(GithubAppError);
  });

  test("refreshes a minute before expiry and never for plain tokens", () => {
    const now = 1_000_000;
    expect(needsRefresh(undefined, now)).toBe(false);
    expect(needsRefresh({ expiresAt: now + 120_000 }, now)).toBe(false);
    expect(needsRefresh({ expiresAt: now + 59_000 }, now)).toBe(true);
  });
});

describe("repository listing through installations", () => {
  test("merges installations, drops malformed rows, dedupes and puts the most recently pushed first", async () => {
    const seen: string[] = [];
    const app = make((async (url: string) => {
      const path = new URL(url).pathname;
      seen.push(path);
      if (path === "/user/installations") return json({ installations: [{ id: 7 }, { id: 8 }, { id: "x" }] });
      if (path === "/user/installations/7/repositories") return json({ repositories: [
        { full_name: "me/old", default_branch: "main", private: true, pushed_at: "2026-01-01T00:00:00Z" },
        { full_name: "me/../evil", default_branch: "main", private: true },
        { full_name: "me/no-branch", private: true },
      ] });
      return json({ repositories: [
        { full_name: "org/new", default_branch: "master", private: false, pushed_at: "2026-12-01T00:00:00Z" },
        { full_name: "me/old", default_branch: "main", private: true, pushed_at: "2026-01-01T00:00:00Z" },
      ] });
    }) as unknown as typeof fetch);
    expect(await app.repositories("ghu_abcdefgh1234")).toEqual([
      { fullName: "org/new", defaultBranch: "master", private: false },
      { fullName: "me/old", defaultBranch: "main", private: true },
    ]);
    expect(seen).not.toContain("/user/installations/x/repositories");
  });

  test("treats 401/403 as a permanent grant failure", async () => {
    await expect(make((async () => json({}, 401)) as unknown as typeof fetch).repositories("ghu_abcdefgh1234")).rejects.toMatchObject({ permanent: true });
  });
});
