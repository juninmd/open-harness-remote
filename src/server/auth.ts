import type { SQL } from "bun";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const providers = {
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    user: "https://api.github.com/user",
    scope: "",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    user: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email",
  },
};

type Provider = keyof typeof providers | "oidc";
type Config = { id: string; secret: string };
type Flow = { provider: Provider; verifier: string; state: string; expires: number };
type LoginStore = {
  issue(hash: string, owner: string): Promise<void>;
  lookup(hash: string): Promise<string | undefined>;
  revoke(hash: string): Promise<void>;
};
/** Corporate single sign-on (any OpenID Connect provider). Endpoints are explicit: no discovery, no JWT parsing. */
export type OidcAccess = {
  authorize: string; token: string; userinfo: string; scope: string; label: string;
  /** Lower-case email domains whose verified addresses may sign in without being listed one by one. */
  domains: ReadonlySet<string>;
  /** `oidc:` accounts refused even when their domain is allowed (offboarding); checked on every request. */
  denied: ReadonlySet<string>;
  /** Set false only for IdPs that omit `email_verified` (for example a single-tenant Entra ID). */
  requireVerifiedEmail: boolean;
};
type GoogleAccess = { emails: ReadonlySet<string>; owner?: string; apiToken?: string };

export const apiTokenOwner = "api-token";

const sessionCookie = "harness_session";
const flowCookie = "harness_oauth";
const sessionSeconds = 8 * 60 * 60;
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const randomToken = () => randomBytes(32).toString("base64url");

function cookieValue(request: Request, name: string) {
  return request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function loginStore(db: SQL): LoginStore {
  return {
    async issue(token, owner) {
      await db.begin(async tx => {
        await tx`DELETE FROM harness_logins WHERE expires_at <= now()`;
        await tx`INSERT INTO harness_logins (token_hash, owner_id, expires_at)
          VALUES (${token}, ${owner}, now() + ${sessionSeconds} * interval '1 second')`;
      });
    },
    async lookup(token) {
      const [row] = await db<{ owner_id: string }[]>`SELECT owner_id FROM harness_logins
        WHERE token_hash = ${token} AND expires_at > now()`;
      return row?.owner_id;
    },
    async revoke(token) {
      await db`DELETE FROM harness_logins WHERE token_hash = ${token}`;
    },
  };
}

export class Auth {
  readonly enabled: Provider[];
  readonly tokenEnabled: boolean;
  private readonly callbackPaths: Partial<Record<Provider, string>>;

  constructor(
    private readonly origin: URL,
    private readonly key: string,
    private readonly configuration: Partial<Record<Provider, Config>>,
    private readonly allowed: ReadonlySet<string>,
    private readonly store: LoginStore,
    private readonly requestProvider: typeof fetch = fetch,
    callbackPaths: Partial<Record<Provider, string>> = {},
    private readonly googleAccess: GoogleAccess = { emails: new Set() },
    private readonly oidc?: OidcAccess,
  ) {
    if (Boolean(configuration.oidc) !== Boolean(oidc)) throw new Error("OIDC needs both client credentials and endpoint settings.");
    if (oidc) {
      for (const endpoint of [oidc.authorize, oidc.token, oidc.userinfo]) {
        if (!URL.canParse(endpoint) || new URL(endpoint).protocol !== "https:") throw new Error("OIDC endpoints must be HTTPS URLs.");
      }
      if (!oidc.domains.size && ![...allowed].some(account => account.startsWith("oidc:"))) {
        throw new Error("OIDC needs HARNESS_OIDC_ALLOWED_DOMAINS or oidc: accounts in HARNESS_ALLOWED_ACCOUNTS.");
      }
    }
    for (const path of Object.values(callbackPaths)) {
      if (path !== undefined && (!path.startsWith("/") || path.startsWith("//") || /[?#]/.test(path))) {
        throw new Error("OAuth callback paths must be absolute paths without query strings or fragments.");
      }
    }
    this.callbackPaths = callbackPaths;
    if (googleAccess.owner && !allowed.has(googleAccess.owner)) {
      throw new Error("Google OAuth must map to an allowed Harness account.");
    }
    this.enabled = (["github", "google", "oidc"] as const).filter(provider => configuration[provider]);
    this.tokenEnabled = Boolean(googleAccess.apiToken);
    if (this.tokenEnabled && Buffer.byteLength(googleAccess.apiToken!) < 32) {
      throw new Error("HARNESS_API_TOKEN must contain at least 32 bytes.");
    }
    if (this.enabled.length && (Buffer.byteLength(key) < 32 || (!allowed.size && !oidc))) {
      throw new Error("OAuth requires a signing secret of at least 32 bytes and an account allowlist.");
    }
  }

  /** Domain-based SSO accounts are not listed individually, so `oidc:` owners are trusted only while domains are configured. */
  private allows(owner: string) {
    if (this.oidc?.denied.has(owner)) return false;
    return this.allowed.has(owner) || (owner.startsWith("oidc:") && Boolean(this.oidc?.domains.size));
  }

  get oidcLabel() {
    return this.oidc?.label;
  }

  private endpoints(provider: Provider) {
    if (provider === "oidc") {
      const { authorize, token, userinfo, scope } = this.oidc!;
      return { authorize, token, user: userinfo, scope };
    }
    return providers[provider];
  }

  get required() {
    return this.enabled.length > 0 || this.tokenEnabled;
  }

  private tokenMatches(value: string | undefined) {
    const expected = this.googleAccess.apiToken;
    if (!expected || !value || value.length > 4096) return false;
    return timingSafeEqual(createHash("sha256").update(value).digest(), createHash("sha256").update(expected).digest());
  }

  hasApiToken(request: Request) {
    if (!this.tokenEnabled) return false;
    const authorization = request.headers.get("authorization")?.trim();
    const bearer = authorization?.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : undefined;
    return this.tokenMatches(bearer) || this.tokenMatches(request.headers.get("x-harness-token")?.trim());
  }

  private cookie(name: string, value: string, age: number) {
    const secure = this.origin.protocol === "https:" ? "; Secure" : "";
    return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${secure}`;
  }

  private redirect(location: string, cookies: string[]) {
    const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    for (const cookie of cookies) headers.append("Set-Cookie", cookie);
    return new Response(null, { status: 303, headers });
  }

  private sign(value: string) {
    return createHmac("sha256", this.key).update(value).digest("base64url");
  }

  private readFlow(request: Request): Flow | undefined {
    const [value, signature, extra] = cookieValue(request, flowCookie)?.split(".") ?? [];
    if (!value || !signature || extra !== undefined || !/^[\w-]{43}$/.test(signature)) return;
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(this.sign(value)))) return;
    try {
      const flow = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Flow;
      if (flow.expires > Date.now()) return flow;
    } catch {
      return;
    }
  }

  async owner(request: Request) {
    if (!this.required) return "local";
    if (this.hasApiToken(request)) return apiTokenOwner;
    const token = cookieValue(request, sessionCookie);
    if (!token || !/^[\w-]{43}$/.test(token)) return;
    const owner = await this.store.lookup(hash(token));
    if (owner && ((this.tokenEnabled && owner === apiTokenOwner) || this.allows(owner))) return owner;
  }

  async loginWithToken(request: Request) {
    if (!this.tokenEnabled) return Response.json({ error: "Token de homologação indisponível." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    const body: unknown = await request.json().catch(() => null);
    const token = body && typeof body === "object" && "token" in body && typeof body.token === "string" ? body.token.trim() : "";
    if (!this.tokenMatches(token)) {
      return Response.json({ error: "Token inválido." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const old = cookieValue(request, sessionCookie);
    if (old) await this.store.revoke(hash(old));
    const session = randomToken();
    await this.store.issue(hash(session), apiTokenOwner);
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", this.cookie(sessionCookie, session, sessionSeconds));
    return new Response(JSON.stringify({ signedIn: true }), { status: 200, headers });
  }

  start(provider: Provider) {
    const config = this.configuration[provider];
    if (!config) return new Response("Provedor indisponível", { status: 404 });
    const flow: Flow = { provider, state: randomToken(), verifier: randomToken(), expires: Date.now() + 600_000 };
    const value = Buffer.from(JSON.stringify(flow)).toString("base64url");
    const url = new URL(this.endpoints(provider).authorize);
    url.search = new URLSearchParams({
      client_id: config.id,
      redirect_uri: `${this.origin.origin}${this.callbackPaths[provider] ?? `/auth/${provider}/callback`}`,
      response_type: "code",
      scope: this.endpoints(provider).scope,
      state: flow.state,
      code_challenge: hash(flow.verifier),
      code_challenge_method: "S256",
    }).toString();
    return this.redirect(url.href, [this.cookie(flowCookie, `${value}.${this.sign(value)}`, 600)]);
  }

  async finish(request: Request, provider: Provider) {
    const config = this.configuration[provider];
    if (!config) return new Response("Provedor indisponível", { status: 404 });
    const clear = this.cookie(flowCookie, "", 0);
    const rejected = () => this.redirect("/?login=failed", [clear]);
    const url = new URL(request.url);
    const flow = this.readFlow(request);
    const code = url.searchParams.get("code");
    if (!flow || flow.provider !== provider || url.searchParams.get("state") !== flow.state || !code) return rejected();
    try {
      const settings = this.endpoints(provider);
      const response = await this.requestProvider(settings.token, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({
          client_id: config.id, client_secret: config.secret, code,
          grant_type: "authorization_code",
          redirect_uri: `${this.origin.origin}${this.callbackPaths[provider] ?? `/auth/${provider}/callback`}`,
          code_verifier: flow.verifier,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return rejected();
      const tokens = await response.json() as { access_token?: unknown };
      if (typeof tokens.access_token !== "string" || !tokens.access_token) return rejected();
      const user = await this.requestProvider(settings.user, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/json", "User-Agent": "Harness-Remote" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!user.ok) return rejected();
      const profile = await user.json() as { id?: unknown; sub?: unknown; email?: unknown; email_verified?: unknown };
      const subject = provider === "github" && typeof profile.id === "number" && Number.isSafeInteger(profile.id)
        ? String(profile.id) : provider !== "github" && typeof profile.sub === "string" ? profile.sub : "";
      const identity = `${provider}:${subject}`;
      const verifiedGoogleEmail = provider === "google" && profile.email_verified === true &&
        typeof profile.email === "string" && this.googleAccess.emails.has(profile.email.trim().toLowerCase());
      const owner = provider === "google" && verifiedGoogleEmail && this.googleAccess.owner
        ? this.googleAccess.owner : identity;
      const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
      // An explicit `false` always wins; the opt-out only covers IdPs that omit the claim altogether.
      const verified = profile.email_verified === true || profile.email_verified === "true"
        || (this.oidc?.requireVerifiedEmail === false && profile.email_verified === undefined);
      const verifiedOidcEmail = provider === "oidc" && verified && /^[^@\s]+@[^@\s]+$/.test(email) && Boolean(this.oidc?.domains.has(email.slice(email.lastIndexOf("@") + 1)));
      if (!subject || (!this.allowed.has(identity) && !verifiedGoogleEmail && !verifiedOidcEmail) || !this.allows(owner)) return rejected();
      const old = cookieValue(request, sessionCookie);
      if (old) await this.store.revoke(hash(old));
      const session = randomToken();
      await this.store.issue(hash(session), owner);
      return this.redirect("/", [clear, this.cookie(sessionCookie, session, sessionSeconds)]);
    } catch {
      return rejected();
    }
  }

  async logout(request: Request) {
    const token = cookieValue(request, sessionCookie);
    if (token) await this.store.revoke(hash(token));
    return this.redirect("/", [this.cookie(sessionCookie, "", 0)]);
  }
}
