import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const API = "https://api.github.com";
const REFRESH_SKEW_MS = 60_000;
const MAX_PAGES = 10;

export type GithubAppConfig = { clientId: string; clientSecret: string };
export type GithubAppGrant = { accessToken: string; refreshToken?: string; expiresAt?: number; refreshExpiresAt?: number };
export type GithubRepository = { fullName: string; defaultBranch: string; private: boolean };

/** `permanent` means GitHub refused the grant itself (revoked, expired, reused); anything else is worth retrying. */
export class GithubAppError extends Error {
  constructor(message: string, readonly permanent = false) {
    super(message);
    this.name = "GithubAppError";
  }
}

export function needsRefresh(app: { expiresAt: number } | undefined, now = Date.now()): boolean {
  return Boolean(app) && app!.expiresAt - REFRESH_SKEW_MS <= now;
}

function parseGrant(payload: unknown, now: number): GithubAppGrant {
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (typeof body.error === "string") throw new GithubAppError("O GitHub recusou a autorização.", true);
  if (typeof body.access_token !== "string" || !/^[A-Za-z0-9_-]{8,1024}$/.test(body.access_token)) {
    throw new GithubAppError("O GitHub retornou um token inválido.");
  }
  const seconds = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? now + value * 1000 : undefined;
  const refreshToken = typeof body.refresh_token === "string" && /^[A-Za-z0-9_-]{8,1024}$/.test(body.refresh_token) ? body.refresh_token : undefined;
  return { accessToken: body.access_token, refreshToken, expiresAt: seconds(body.expires_in), refreshExpiresAt: seconds(body.refresh_token_expires_in) };
}

const apiHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Harness-Remote",
});

export class GithubApp {
  constructor(
    private readonly config: GithubAppConfig,
    private readonly origin: URL,
    private readonly stateSecret: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  private get redirectUri() { return `${this.origin.origin}/auth/github-app/callback`; }
  private get cookieName() { return this.origin.protocol === "https:" ? "__Host-harness_gha" : "harness_gha"; }
  private cookie(value: string, age: number) {
    return `${this.cookieName}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${this.origin.protocol === "https:" ? "; Secure" : ""}`;
  }
  private mac(owner: string, nonce: string) {
    return createHmac("sha256", this.stateSecret).update(`github-app:${owner}:${nonce}`).digest("base64url");
  }

  /** Redirects to GitHub. The state is bound to the signed-in owner and to this browser through a short-lived cookie. */
  start(owner: string): Response {
    const nonce = randomBytes(24).toString("base64url");
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({ client_id: this.config.clientId, redirect_uri: this.redirectUri, state: `${nonce}.${this.mac(owner, nonce)}` }).toString();
    return new Response(null, { status: 303, headers: { Location: url.href, "Set-Cookie": this.cookie(nonce, 600), "Cache-Control": "no-store" } });
  }

  /** Validates state and cookie, exchanges the code and hands the grant to `store`. Always redirects home. */
  async finish(request: Request, owner: string, store: (grant: GithubAppGrant) => Promise<void>): Promise<Response> {
    const done = (result: "connected" | "failed") => new Response(null, {
      status: 303, headers: { Location: `/?github=${result}`, "Set-Cookie": this.cookie("", 0), "Cache-Control": "no-store" },
    });
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const [nonce = "", mac = ""] = (url.searchParams.get("state") ?? "").split(".");
    const cookie = request.headers.get("cookie")?.split(/;\s*/).find(part => part.startsWith(`${this.cookieName}=`))?.slice(this.cookieName.length + 1);
    const expected = Buffer.from(this.mac(owner, nonce));
    const given = Buffer.from(mac);
    if (!code || !nonce || cookie !== nonce || expected.length !== given.length || !timingSafeEqual(expected, given)) return done("failed");
    try {
      await store(await this.token({ code, redirect_uri: this.redirectUri }));
      return done("connected");
    } catch { return done("failed"); }
  }

  refresh(refreshToken: string, now = Date.now()) {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken }, now);
  }

  private async token(params: Record<string, string>, now = Date.now()): Promise<GithubAppGrant> {
    let response: Response;
    try {
      response = await this.request(TOKEN_URL, {
        method: "POST", headers: { Accept: "application/json" },
        body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.clientSecret, ...params }),
        redirect: "error", signal: AbortSignal.timeout(10_000),
      });
    } catch { throw new GithubAppError("Não foi possível falar com o GitHub agora."); }
    if (!response.ok) throw new GithubAppError(`O GitHub respondeu HTTP ${response.status}.`);
    return parseGrant(await response.json().catch(() => null), now);
  }

  /** Repositories the user can reach through the installations of this App (the only listing user tokens support). */
  async repositories(token: string): Promise<GithubRepository[]> {
    const get = async (path: string): Promise<unknown> => {
      let response: Response;
      try { response = await this.request(`${API}${path}`, { headers: apiHeaders(token), redirect: "error", signal: AbortSignal.timeout(8000) }); }
      catch { throw new GithubAppError("Não foi possível consultar os repositórios GitHub agora."); }
      if (response.status === 401 || response.status === 403) throw new GithubAppError("O GitHub recusou o token do App.", true);
      if (!response.ok) throw new GithubAppError(`O GitHub respondeu HTTP ${response.status} ao listar repositórios.`);
      return response.json().catch(() => null);
    };
    const rows = (payload: unknown, key: string): unknown[] => {
      const list = payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined;
      return Array.isArray(list) ? list : [];
    };
    const found = new Map<string, GithubRepository & { pushedAt: string }>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const installations = rows(await get(`/user/installations?per_page=100&page=${page}`), "installations");
      for (const item of installations) {
        const id = item && typeof item === "object" ? (item as Record<string, unknown>).id : undefined;
        if (!Number.isSafeInteger(id)) continue;
        for (let repoPage = 1; repoPage <= MAX_PAGES; repoPage++) {
          const repos = rows(await get(`/user/installations/${id}/repositories?per_page=100&page=${repoPage}`), "repositories");
          for (const value of repos) {
            const repo = value && typeof value === "object" ? value as Record<string, unknown> : {};
            if (typeof repo.full_name !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.full_name) ||
              typeof repo.default_branch !== "string" || !/^[A-Za-z0-9._/-]{1,200}$/.test(repo.default_branch) || typeof repo.private !== "boolean") continue;
            found.set(repo.full_name, { fullName: repo.full_name, defaultBranch: repo.default_branch, private: repo.private, pushedAt: typeof repo.pushed_at === "string" ? repo.pushed_at : "" });
          }
          if (repos.length < 100) break;
        }
      }
      if (installations.length < 100) break;
    }
    return [...found.values()].sort((a, b) => b.pushedAt.localeCompare(a.pushedAt)).map(({ pushedAt: _ignored, ...repo }) => repo);
  }
}
