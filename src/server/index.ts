import { SQL } from "bun";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAgents } from "./agents";
import { AgentTemplateRegistry } from "./agent-templates";
import { PromptTemplateError, PromptTemplates, validatePromptInput } from "./prompt-templates";
import { createTelegramSender } from "./telegram";
import { Admin } from "./admin";
import { Audit } from "./audit";
import { AutoPermissionGate } from "./permission-policy";
import { McpCatalog, type McpPolicy } from "./mcp-catalog";
import { disallowedMcps, tokenReferenceIds } from "./mcp-policy";
import { Auth, loginStore, type OidcAccess } from "./auth";
import { metricsAuthorized, renderMetrics } from "./metrics";
import { parsePlacement } from "./placement";
import { GithubApp } from "./github-app";
import { Kubernetes } from "./kubernetes";
import { OpenCode } from "./opencode";
import { ProviderConfigurationError, ProviderRequestError, ProviderSettings, ProviderSettingsInputError, validateProviderUpdate } from "./providers";
import { EnvironmentSettings, EnvironmentSettingsInputError, EnvironmentSettingsStaleError, EnvironmentSettingsUnreadableError, SqlEnvironmentSettingsStore, validateEnvironmentSettingsUpdate } from "./environment-settings";
import { SKILL_TOPICS, marketplaceHttpError, mergeSkillResults, parseMcpCatalog, parsePluginCatalog, parseSkillCatalog, type McpCatalogEntry, type PluginCatalogEntry, type SkillCatalogEntry } from "./catalogs";
import { SessionError, Sessions, type Session } from "./sessions";
import { answerProblem, parseQuestionAnswers } from "../shared/questions";
import { MemoryError, Memories, SqlMemoryStore } from "./memories";
import { parseTurnInput, PgTurnStore, SessionTurns } from "./session-turns";
import { isTerminalMode, isTerminalSize, terminalSockets, type SessionSocket } from "./terminal";
import { PushService, SessionWatcher, parseSubscriptionInput } from "./push";
import { PullRequestProcessor, PullRequestRequests, handleInternalPullRequest } from "./pr-requests";
import { Delegations, handleInternalDelegation, handleInternalDelegationResult, parseDelegationMaxDepth } from "./delegations";
import { DelegationProcessor } from "./delegation-processor";
import { ArtifactStore, artifactContentSecurityPolicy, buildArtifactSrcdoc, handleInternalArtifact, isValidArtifactSlug, parseArtifactVersion } from "./artifacts";
import { parsePullRequestInput, pullRequestOpener } from "./pull-request-flow";
import { ValidationStore } from "./validation-store";
import { listGoModels } from "./go-models";
import { buildInbox, collectPendingAttention, type InboxSecretRequest } from "./inbox";
import { PeekCache } from "./peek-cache";
import { issueLinkForRepository, type IssueCredentials } from "./issues";
import { SqlLaneStore } from "./lane-store";
import { LaneConfigError, LaneSyncService, validateLaneSettingsUpdate } from "./lanes";
import { isLaneStatus, type LaneStatus } from "../shared/lanes";
import { makePreviewToken, readPreviewToken, type PreviewClaims } from "./preview-auth";
import { VSCODE_PORT, VsCodeService } from "./vscode";
import { VsCodeProxy } from "./vscode-proxy";
import { GzipCache } from "./static-gzip";
import { MAX_REQUEST_BODY_BYTES, parseImageAttachment } from "./attachments";
import { AutomationStore, SessionAutomation } from "./session-automation";
import { applyMigrations } from "./migrations";
import { SqlPrAutomationStateStore } from "./pr-automation-state";
import { parseTokenBudget, TokenBudget, TokenUsageMeter } from "./token-budget";
import { PrAutomation } from "./pr-automation";
import { PrReviewService } from "./pr-review";
import { ClosedPullRequests, pollablePullRequests, publishRefusal } from "./closed-pull-requests";
import { ConflictResolver } from "./conflict-resolver";
import { Routines, parseRoutineCreate, parseRoutinePatch, type Routine } from "./routines";
import { ROUTINE_TEMPLATES } from "./routine-templates";
import { callbackToken } from "./internal-callback";
import { checkMcpServers } from "./mcp-health";
import { handleInternalSecretRequest, parseSecretAnswer, SecretRequests, SecretRequestStore } from "./secret-requests";
import { RoutineRuns } from "./routine-runs";
import { RoutineSupervisor } from "./routine-supervisor";
import { RoutineRunner } from "./routine-runner";
import { parseGitHubSlug } from "./ci-monitor";
import { CiMetrics } from "./ci-metrics";
import { GoalRunner, Goals, parseGoalCreate, parseGoalPatch, type CiGoal } from "./goals";
import { DEFAULT_REACTIONS, REACTION_EVENTS_DOC, parseReactionsConfig, type ReactionsConfig } from "./pr-reactions";
import { buildExecutionWaves, parsePlanValidationRequest, validatePlan } from "./plan-validation";
import { buildTaskExecutionPlan } from "./task-plan";
import { expandShortDescription } from "./planner";
import { createAutomationLlmGetter, createConflictDetector, createPrAutomationGateway, createPrReviewPublisher } from "./pr-automation-service";
import { withSecurityHeaders } from "./security/headers";
import { AUTH_RATE_LIMIT, FixedWindowLimiter, clientKey, rateLimitResponse, trustedProxyHops } from "./security/rate-limit";
import { redactSecrets } from "./utils/secret-redactor";
import { inspectOpenCode } from "./opencode-doctor";

const databaseUrl = process.env.DATABASE_URL;
const namespace = process.env.HARNESS_NAMESPACE;
const capacity = Number(process.env.HARNESS_CAPACITY ?? "1");
const port = Number(process.env.PORT ?? "3000");
const hostname = process.env.HARNESS_BIND_ADDRESS ?? "127.0.0.1";
if (!databaseUrl || !namespace || !Number.isSafeInteger(capacity) || capacity < 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Configure DATABASE_URL, HARNESS_NAMESPACE, HARNESS_CAPACITY and PORT.");
}

const publicUrl = new URL(process.env.HARNESS_PUBLIC_URL ?? `http://127.0.0.1:${port}`);
if (publicUrl.href !== `${publicUrl.origin}/` || !["http:", "https:"].includes(publicUrl.protocol)) {
  throw new Error("HARNESS_PUBLIC_URL must be an HTTP(S) origin.");
}
const previewDomain = process.env.HARNESS_PREVIEW_DOMAIN ?? "";
if (previewDomain && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(previewDomain)) {
  throw new Error("HARNESS_PREVIEW_DOMAIN must be a DNS domain with wildcard DNS and TLS support.");
}
if (previewDomain && publicUrl.hostname !== previewDomain && !publicUrl.hostname.endsWith(`.${previewDomain}`)) {
  throw new Error("HARNESS_PREVIEW_DOMAIN must be the same-site parent domain of HARNESS_PUBLIC_URL.");
}
const previewSecret = process.env.HARNESS_AUTH_SECRET ?? "";
if (previewDomain && (publicUrl.protocol !== "https:" || Buffer.byteLength(previewSecret) < 32)) {
  throw new Error("Browser previews require HTTPS and an HARNESS_AUTH_SECRET with at least 32 bytes.");
}
function oauthConfig(name: "GITHUB" | "GOOGLE" | "OIDC") {
  const id = process.env[`HARNESS_${name}_CLIENT_ID`];
  const secret = process.env[`HARNESS_${name}_CLIENT_SECRET`];
  if (id && secret) return { id, secret };
  if (id || secret) throw new Error(`Incomplete ${name} OAuth configuration.`);
}

const callbackPaths = {
  github: process.env.HARNESS_GITHUB_CALLBACK_PATH,
  google: process.env.HARNESS_GOOGLE_CALLBACK_PATH,
};
const googleAllowedEmails = new Set((process.env.HARNESS_GOOGLE_ALLOWED_EMAILS ?? "")
  .split(",").map(email => email.trim().toLowerCase()).filter(Boolean));

function oidcAccess(): OidcAccess | undefined {
  if (!oauthConfig("OIDC")) return undefined;
  const required = ["AUTHORIZE_URL", "TOKEN_URL", "USERINFO_URL"].map(name => process.env[`HARNESS_OIDC_${name}`]?.trim() ?? "");
  if (required.some(value => !value)) throw new Error("OIDC needs HARNESS_OIDC_AUTHORIZE_URL, HARNESS_OIDC_TOKEN_URL and HARNESS_OIDC_USERINFO_URL.");
  return {
    authorize: required[0]!, token: required[1]!, userinfo: required[2]!,
    scope: process.env.HARNESS_OIDC_SCOPE?.trim() || "openid email profile",
    label: process.env.HARNESS_OIDC_NAME?.trim().slice(0, 40) || "SSO corporativo",
    domains: new Set((process.env.HARNESS_OIDC_ALLOWED_DOMAINS ?? "").split(",").map(domain => domain.trim().toLowerCase().replace(/^@/, "")).filter(Boolean)),
    denied: new Set((process.env.HARNESS_OIDC_DENIED_ACCOUNTS ?? "").split(",").map(account => account.trim()).filter(Boolean)),
    requireVerifiedEmail: process.env.HARNESS_OIDC_REQUIRE_VERIFIED_EMAIL !== "0",
  };
}
function nonNegativeInteger(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`);
  return value;
}

const db = new SQL(databaseUrl);
const audit = new Audit(db, nonNegativeInteger("HARNESS_AUDIT_RETENTION_DAYS", 90));
const ciMetrics = new CiMetrics(db);
const logins = loginStore(db);
const loopback = hostname === "127.0.0.1" && publicUrl.hostname === "127.0.0.1";
const terminalEnabled = process.env.HARNESS_ENABLE_TERMINAL === "1";
const vscodeEnabled = process.env.HARNESS_ENABLE_VSCODE === "1";
// Development and local-cluster homologation may run without OAuth. This flag
// is intentionally explicit so a production deployment cannot lose auth by
// forgetting an environment variable.
const developmentNoAuth = process.env.HARNESS_DEV_NO_AUTH === "1";
const configuredApiToken = process.env.HARNESS_API_TOKEN ?? "";
if (configuredApiToken && !loopback && !developmentNoAuth) {
  throw new Error("HARNESS_API_TOKEN is only allowed for local homologation: set HARNESS_DEV_NO_AUTH=1 explicitly outside loopback.");
}
const auth = new Auth(publicUrl, process.env.HARNESS_AUTH_SECRET ?? "", {
  github: oauthConfig("GITHUB"),
  google: oauthConfig("GOOGLE"),
  oidc: oauthConfig("OIDC"),
}, new Set(process.env.HARNESS_ALLOWED_ACCOUNTS?.split(",").map(value => value.trim()).filter(Boolean)),
{ ...logins, async issue(token, owner) { await logins.issue(token, owner); await audit.record(owner, "login"); } }, fetch, callbackPaths, {
  emails: googleAllowedEmails,
  owner: process.env.HARNESS_GOOGLE_OWNER,
  apiToken: configuredApiToken || undefined,
}, oidcAccess());
const mcpPolicy = (process.env.HARNESS_MCP_POLICY ?? "open") as McpPolicy;
if (!["open", "curated"].includes(mcpPolicy)) throw new Error("HARNESS_MCP_POLICY must be open or curated.");
const mcpCatalog = new McpCatalog(db, mcpPolicy);
const admin = new Admin(db, audit, new Set((process.env.HARNESS_ADMIN_ACCOUNTS ?? "").split(",").map(value => value.trim()).filter(Boolean)), namespace, !auth.required, mcpCatalog);
if (auth.required && !process.env.HARNESS_ADMIN_ACCOUNTS?.trim()) console.warn("HARNESS_ADMIN_ACCOUNTS is empty: nobody can use /api/admin.");
const metricsToken = (process.env.HARNESS_METRICS_TOKEN ?? "").trim();
if (metricsToken && Buffer.byteLength(metricsToken) < 32) throw new Error("HARNESS_METRICS_TOKEN must contain at least 32 bytes.");
if (!loopback && !developmentNoAuth && (!auth.required || publicUrl.protocol !== "https:")) {
  throw new Error("Remote access requires HTTPS and an authentication method.");
}
if (developmentNoAuth) console.warn("HARNESS_DEV_NO_AUTH=1: local development mode is enabled.");
if (auth.tokenEnabled) console.warn("HARNESS_API_TOKEN: API-token authentication is enabled for homologation only; production must use OAuth without this variable.");

await applyMigrations(db);
// Pods reach the manager at HARNESS_INTERNAL_URL (cluster DNS) to ask for a pull request through the agent tool.
const internalUrl = process.env.HARNESS_INTERNAL_URL?.trim().replace(/\/+$/, "");
if (internalUrl && !/^https?:\/\/[^/\s]+$/.test(internalUrl)) throw new Error("HARNESS_INTERNAL_URL must be an http(s) origin without a path.");
const authSecret = process.env.HARNESS_AUTH_SECRET ?? "";
const agentPullRequests = Boolean(internalUrl) && Buffer.byteLength(authSecret) >= 32;
const executor = new Kubernetes(namespace, process.env.HARNESS_SSH_HOST, agentPullRequests ? { url: internalUrl!, token: (id: string) => callbackToken(authSecret, id) } : undefined, parsePlacement(process.env));
// Optional GitHub App: lets the signed-in user grant per-repository access instead of pasting a personal token.
const githubAppId = process.env.HARNESS_GITHUB_APP_CLIENT_ID ?? "";
const githubAppSecret = process.env.HARNESS_GITHUB_APP_CLIENT_SECRET ?? "";
if (Boolean(githubAppId) !== Boolean(githubAppSecret)) throw new Error("Set both HARNESS_GITHUB_APP_CLIENT_ID and HARNESS_GITHUB_APP_CLIENT_SECRET, or neither.");
if (githubAppId && Buffer.byteLength(process.env.HARNESS_AUTH_SECRET ?? "") < 32) throw new Error("The GitHub App requires an HARNESS_AUTH_SECRET with at least 32 bytes.");
const githubApp = githubAppId ? new GithubApp({ clientId: githubAppId, clientSecret: githubAppSecret }, publicUrl, process.env.HARNESS_AUTH_SECRET ?? "") : undefined;
const memories = new Memories(new SqlMemoryStore(db));
const providerSettings = new ProviderSettings(db, process.env.HARNESS_AUTH_SECRET ?? "", fetch, githubApp, agentPullRequests);
if (process.env.HARNESS_MEMORY_INJECTION !== "0") {
  providerSettings.memories = { instructionsFor: (owner, repositoryUrl, context) => memories.instructionsFor(owner, repositoryUrl, context) };
}
await mcpCatalog.initialize();
providerSettings.mcp = { policy: mcpPolicy, items: () => mcpCatalog.list() };
const environmentSettings = new EnvironmentSettings(
  new SqlEnvironmentSettingsStore(db),
  namespace,
  namespace,
  process.env.HARNESS_AUTH_SECRET ?? "",
  { apply: (ownerId, rules) => executor.syncEgressPolicy(ownerId, rules) },
);
const unreadableSettings = await environmentSettings.loadSecrets();
if (unreadableSettings) console.warn(`Environment settings: ${unreadableSettings} owner(s) have variables that cannot be decrypted with the current HARNESS_AUTH_SECRET.`);
const sessions = new Sessions(db, namespace, executor, async (owner, repositoryUrl, defaultBranch, workBranch, context) => {
  const [base, customEnv] = await Promise.all([
    providerSettings.runnerEnvironment(owner, repositoryUrl, defaultBranch, workBranch, context),
    environmentSettings.runtimeEnv(owner),
  ]);
  void environmentSettings.syncEgress(owner).catch(() => {});
  if (!base && !Object.keys(customEnv).length) return undefined;
  return { ...(base ?? {}), env: { ...customEnv, ...(base?.env ?? {}) } };
}, async session => {
  // Capture the transcript while the executor pod still exists (stop/archive).
  // The DB state is already stopping/archiving, so present the session as
  // running to the bridge; the executor re-validates pod readiness/uid.
  try {
    const response = await Promise.race([
      openCode.handle({ ...session, state: "running" }, "history"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("transcript capture timeout")), 20_000)),
    ]);
    if (!response.ok) return undefined;
    const payload = await response.json().catch(() => null) as { data?: unknown } | null;
    if (!Array.isArray(payload?.data)) return undefined;
    // Last chance to count this session: its executor is about to go away.
    if (session.owner_id) await tokenBudget.recordSession(session.owner_id, session.id, payload.data)
      .catch(() => console.warn(`Token usage [${session.id}]: final count failed`));
    return payload.data;
  } catch { return undefined; }
});
const laneStore = new SqlLaneStore(db);
const laneSync = new LaneSyncService({ store: laneStore, sessions, issues: providerSettings });
laneSync.start();
const permissionGate = new AutoPermissionGate({ providers: providerSettings, audit });
const openCode = new OpenCode(executor.openCode.bind(executor), executor.openCodeEvents.bind(executor), permissionGate);
const peekCache = new PeekCache<Awaited<ReturnType<OpenCode["peek"]>>>();
const peekSession = (session: Session, options: { questions?: boolean } = {}, signal?: AbortSignal) =>
  peekCache.peek(
    `${session.id}:${session.pod_uid ?? "no-pod"}:${options.questions ? "full" : "status"}`,
    probeSignal => openCode.peek(session, { ...options, signal: probeSignal }),
    signal,
  );
const delegations = new Delegations(db, namespace, sessions, audit, parseDelegationMaxDepth(process.env.HARNESS_DELEGATION_MAX_DEPTH));
const sessionTurns = new SessionTurns(new PgTurnStore(db), executor, (session, messageId) => openCode.revert(session, messageId));
sessions.maxPerAccount = nonNegativeInteger("HARNESS_MAX_SESSIONS_PER_ACCOUNT", 0);
await sessions.initialize(capacity);
const agentTemplates = new AgentTemplateRegistry();
const promptTemplates = new PromptTemplates(db);
const telegram = createTelegramSender({
  resolve: async owner => {
    try { return await providerSettings.read(owner); }
    catch { return undefined; }
  },
  publicUrl,
});
const push = new PushService(db, process.env.HARNESS_AUTH_SECRET ?? "", publicUrl, process.env, undefined, async (owner, payload) => {
  await telegram.sendPayload(owner, payload);
});
await push.initialize();
const watcher = new SessionWatcher(push, () => sessions.listRunning(), async (id, owner) => peekSession(await sessions.get(id, owner), { questions: true }));
// Auto permission mode needs background observation even when push notifications are disabled.
watcher.start(true);
const pullRequestRequests = new PullRequestRequests(db, namespace);
const artifacts = new ArtifactStore(db);
const validations = new ValidationStore(db);
const openPullRequest = pullRequestOpener({ sessions, providers: providerSettings, executor, validations });
const pullRequestProcessor = new PullRequestProcessor({
  requests: pullRequestRequests,
  stop: (id, owner) => sessions.change(id, "stop", owner),
  peek: async (id, owner) => openCode.peek(await sessions.get(id, owner)),
  open: openPullRequest,
  notify: (owner, payload) => push.sendToOwner(owner, payload),
  finished: (id, end) => routineSupervisor.finish(id, end),
});
const delegationProcessor = new DelegationProcessor({
  delegations,
  prompt: (child, text) => openCode.handle(child, "prompt", { text }),
  peek: child => openCode.peek(child),
  history: async child => {
    const response = await openCode.handle(child, "history");
    return response.json();
  },
  deliverPrompt: (parent, text) => openCode.handle(parent, "prompt", { text }),
  stop: child => sessions.change(child.id, "stop", child.owner_id ?? "local"),
}, positiveInterval("HARNESS_DELEGATION_INTERVAL_MS", 5_000));

let reconciling = false;
let reconcilePending = false;
let reconcileFastTimer: ReturnType<typeof setTimeout> | undefined;
let retaining = false;
const previewActivity = new Map<string, number>();
async function handlePreviewRequest(
  request: Request,
  url: URL,
  match: RegExpExecArray,
  upgrade: (request: Request, data: { previewUrl: string; upstreamHeaders: Record<string, string>; protocols: string[]; release: () => void }) => boolean,
): Promise<Response | undefined> {
  if (!previewDomain) return new Response("Preview de navegador indisponível neste domínio.", { status: 404 });
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const externalProtocol = forwardedProto === "https" ? "https:" : url.protocol;
  const externalOrigin = `${externalProtocol}//${url.host}`;
  const compactId = match[1]!;
  const id = `${compactId.slice(0, 8)}-${compactId.slice(8, 12)}-${compactId.slice(12, 16)}-${compactId.slice(16, 20)}-${compactId.slice(20)}`;
  const port = Number(match[2]);
  const validForHost = (token: string | undefined) => {
    const claims = readPreviewToken(previewSecret, token);
    return claims && claims.id === id && claims.port === port ? claims : undefined;
  };
  if (request.method === "GET" && url.pathname === "/__harness/initialize") {
    const claims = validForHost(url.searchParams.get("token") ?? undefined);
    if (!claims) return new Response("Link de prévia inválido ou expirado.", { status: 401 });
    const session = await sessions.get(id, claims.owner).catch(() => undefined);
    if (!session || session.state !== "running" || session.pod_uid !== claims.uid) return new Response("A sessão não está em execução.", { status: 409 });
    return new Response(null, { status: 303, headers: {
      Location: "/",
      "Set-Cookie": `__Host-harness_preview=${makePreviewToken(previewSecret, claims)}; Path=/; Max-Age=900; Secure; HttpOnly; SameSite=Strict`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    } });
  }
  const cookie = request.headers.get("cookie")?.split(/;\s*/).find(value => value.startsWith("__Host-harness_preview="))?.slice("__Host-harness_preview=".length);
  const claims = validForHost(cookie);
  if (!claims) return new Response("A prévia expirou. Gere um novo link na sessão.", { status: 401 });
  if (externalProtocol !== "https:") return new Response("A prévia exige HTTPS.", { status: 403 });
  const session = await sessions.get(id, claims.owner).catch(() => undefined);
  if (!session || session.state !== "running" || session.pod_uid !== claims.uid) return new Response("A sessão não está em execução.", { status: 409 });
  const websocket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  const originHeader = request.headers.get("origin");
  if ((websocket || ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) && originHeader !== externalOrigin) {
    return new Response("Origem da prévia inválida.", { status: 403 });
  }
  const target = await executor.previewTarget(id, claims.uid, port);
  if (websocket) {
    const upstreamHeaders: Record<string, string> = {
      Origin: url.origin,
      "X-Forwarded-Host": url.host,
      "X-Forwarded-Proto": "https",
    };
    const authorization = request.headers.get("authorization");
    if (authorization) upstreamHeaders.Authorization = authorization;
    const userAgent = request.headers.get("user-agent");
    if (userAgent) upstreamHeaders["User-Agent"] = userAgent;
    const cookieHeader = request.headers.get("cookie")?.split(/;\s*/)
      .filter(item => !item.startsWith("__Host-harness_preview="));
    if (cookieHeader?.length) upstreamHeaders.Cookie = cookieHeader.join("; ");
    const release = executor.retainPreview(id, port);
    const upgraded = upgrade(request, {
      // Plain ws only to the local port-forward; the browser side is wss through the ingress.
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket
      previewUrl: `ws://${target.host}:${target.port}${url.pathname}${url.search}`,
      upstreamHeaders,
      protocols: (request.headers.get("sec-websocket-protocol") ?? "").split(",").map(value => value.trim()).filter(Boolean),
      release,
    });
    if (!upgraded) release();
    return upgraded ? undefined : new Response("WebSocket required.", { status: 426 });
  }
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(request.method)) return new Response("Método não permitido.", { status: 405 });
  const headers = new Headers();
  const hopHeaders = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);
  for (const [key, value] of request.headers) {
    if (hopHeaders.has(key.toLowerCase())) continue;
    if (key.toLowerCase() === "cookie") {
      const appCookies = value.split(/;\s*/).filter(item => !item.startsWith("__Host-harness_preview="));
      if (appCookies.length) headers.set(key, appCookies.join("; "));
      continue;
    }
    headers.set(key, value);
  }
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", "https");
  headers.set("accept-encoding", "identity");
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  const controller = new AbortController();
  const headerTimer = setTimeout(() => controller.abort(), 15_000);
  let upstream: Response;
  try {
    upstream = await fetch(new Request(`http://${target.host}:${target.port}${url.pathname}${url.search}`, {
      method: request.method, headers, body, redirect: "manual",
    }), { signal: controller.signal });
  } finally {
    clearTimeout(headerTimer);
  }
  const responseHeaders = new Headers();
  for (const [key, value] of upstream.headers) {
    const lower = key.toLowerCase();
    if (hopHeaders.has(lower) || lower === "x-frame-options" || lower === "content-encoding" || lower === "content-length") continue;
    if (lower === "set-cookie") {
      if (responseHeaders.has("set-cookie")) continue;
      const getSetCookie = (upstream.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
      for (const cookieValue of getSetCookie ? getSetCookie.call(upstream.headers) : [value]) {
        const appCookie = cookieValue.replace(/^(?:__Host-)?harness_preview=/i, "harness_app_preview=");
        responseHeaders.append(key, appCookie.replace(/;\s*Domain\s*=\s*[^;]*/gi, ""));
      }
      continue;
    }
    if (lower === "content-security-policy") {
      const ancestor = `frame-ancestors ${origin}`;
      const policies = value.split(/\s*,\s*/).map(policy => [
        ...policy.split(";").map(part => part.trim()).filter(part => part && !/^frame-ancestors\b/i.test(part)),
        ancestor,
      ].join("; "));
      responseHeaders.append(key, policies.join(", "));
      continue;
    }
    if (lower === "location") {
      try {
        const location = new URL(value, `http://${target.host}:${target.port}`);
        if (location.hostname === "127.0.0.1" || location.hostname === "localhost" || location.hostname === "0.0.0.0" || location.hostname === "[::1]") {
          responseHeaders.set(key, `https://${url.host}${location.pathname}${location.search}${location.hash}`);
          continue;
        }
      } catch { /* Preserve malformed upstream values for the browser to reject. */ }
      responseHeaders.append(key, value);
      continue;
    }
    responseHeaders.append(key, value);
  }
  responseHeaders.set("Referrer-Policy", "no-referrer");
  responseHeaders.set("Cache-Control", "no-store");
  if (Date.now() - (previewActivity.get(id) ?? 0) > 30_000) {
    previewActivity.set(id, Date.now());
    if (previewActivity.size > 1000) {
      const cutoff = Date.now() - 60 * 60_000;
      for (const [sessionId, touchedAt] of previewActivity) if (touchedAt < cutoff) previewActivity.delete(sessionId);
      if (previewActivity.size > 1000) previewActivity.delete(previewActivity.keys().next().value!);
    }
    await sessions.recordActivity(id, claims.owner).catch(() => {});
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

async function reconcile() {
  if (reconciling) {
    reconcilePending = true;
    return;
  }
  reconciling = true;
  if (reconcileFastTimer) {
    clearTimeout(reconcileFastTimer);
    reconcileFastTimer = undefined;
  }
  let transitioning = false;
  try {
    do {
      reconcilePending = false;
      const result = await sessions.reconcile();
      transitioning = result.transitioning;
    } while (reconcilePending);
  } catch {
    console.error("Session reconciliation failed; retrying.");
  } finally {
    reconciling = false;
    if (transitioning && !reconcileFastTimer) {
      reconcileFastTimer = setTimeout(() => {
        reconcileFastTimer = undefined;
        void reconcile();
      }, 1000);
      reconcileFastTimer.unref?.();
    }
  }
}

async function retainPullRequestSessions() {
  if (retaining) return;
  retaining = true;
  try {
    await sessions.archiveExpiredPullRequests();
    void reconcile();
  } catch {
    console.error("Session retention failed; retrying.");
  } finally {
    retaining = false;
  }
}

function positiveInterval(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 500) throw new Error(`${name} must be at least 500 milliseconds.`);
  return Math.floor(value);
}

function boundedInteger(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name]?.trim() || fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

let reactionOverrides: ReactionsConfig = {};
const reactionsEnv = process.env.HARNESS_PR_REACTIONS?.trim();
if (reactionsEnv) {
  try { reactionOverrides = parseReactionsConfig(JSON.parse(reactionsEnv)); }
  catch (failure) {
    throw new Error(`HARNESS_PR_REACTIONS is invalid: ${failure instanceof Error ? failure.message : "invalid JSON"}`);
  }
}

const automationStore = new AutomationStore(db, namespace);
const secretRequestStore = new SecretRequestStore(db, namespace);
const routines = new Routines(db, namespace);
const goals = new Goals(db);
// Merged or closed PRs stop being polled by the PR automation and the conflict check.
const closedPullRequests = new ClosedPullRequests();
const sessionAutomation = new SessionAutomation({
  store: automationStore,
  getSession: (id, owner) => sessions.get(id, owner),
  resume: async (id, owner) => {
    const session = await sessions.change(id, "resume", owner, true);
    void reconcile();
    return session;
  },
  stop: async (id, owner) => {
    const session = await sessions.change(id, "stop", owner);
    void reconcile();
    return session;
  },
  peek: session => openCode.peek(session),
  sendPrompt: (session, text) => openCode.handle(session, "prompt", { text }),
  publish: async (session, job) => {
    if (job.mode === "stop") return;
    if (!session.repository_url || !session.default_branch || !session.work_branch) {
      throw new Error("A sessão não está vinculada a um repositório GitHub ou GitLab.");
    }
    const provider = await providerSettings.runnerEnvironment(job.ownerId, session.repository_url, session.default_branch, session.work_branch);
    if (!provider) throw new ProviderConfigurationError("As credenciais Git não estão disponíveis para publicar a branch.");
    // The PR may have been merged or closed while the agent worked on the fix.
    const refusal = await publishRefusal(job, session, number => providerSettings.pullRequestStatus(job.ownerId, session.repository_url!, number), closedPullRequests);
    if (refusal) throw new Error(refusal);
    await executor.pushBranch(session.id, provider, { forceWithLease: job.mode === "conflict" });
    if (job.mode === "create" && !session.github_pr_number) {
      await sessions.createPullRequest(session.id, job.ownerId, async current =>
        providerSettings.createPullRequest(
          job.ownerId,
          current.repository_url!,
          current.work_branch!,
          current.default_branch!,
          job.title || current.title,
          job.body,
        ));
    }
  },
  notify: (owner, payload) => push.sendToOwner(owner, payload),
  waitingForPerson: id => secretRequestStore.hasPending(id),
  finished: (id, end) => routineSupervisor.finish(id, end),
}, positiveInterval("HARNESS_AUTOMATION_INTERVAL_MS", 5_000));

const secretRequests = new SecretRequests({
  store: secretRequestStore,
  settings: environmentSettings,
  getSession: (id, owner) => sessions.get(id, owner),
  deliver: (session, variables) => executor.setConversationEnvironment(session.id, session.pod_uid!, variables),
  prompt: (id, owner, text) => automationStore.enqueuePrompt(id, owner, text),
  notify: (owner, payload) => push.sendToOwner(owner, payload),
});

const routineRuns = new RoutineRuns(db, namespace, boundedInteger("HARNESS_ROUTINE_MAX_FAILURES", 3, 1, 100));
const routineSupervisor: RoutineSupervisor = new RoutineSupervisor({
  runs: routineRuns,
  createSession: routine => sessions.create(crypto.randomUUID(), routine.title, routine.ownerId, {
    url: routine.repositoryUrl,
    defaultBranch: routine.defaultBranch,
  }),
  arm: async (session, routine) => {
    await automationStore.linkRoutine(session.id, routine.ownerId, routine.id, routine.prompt);
    await sessionAutomation.launchRoutine(session, routine, `Rotina agendada automaticamente.\n\n${routine.prompt}`);
  },
  stopSession: async (id, owner) => {
    await sessions.change(id, "stop", owner);
    void reconcile();
  },
  clearJobs: async id => {
    await automationStore.clearSessionJobs(id);
    await pullRequestRequests.clear(id);
  },
  liveMessages,
  transcript: (id, owner) => sessions.readTranscript(id, owner),
  notify: (owner, payload) => push.sendToOwner(owner, payload),
});

const notifyAutomation = async (owner: string, sessionId: string, title: string, body: string) => {
  await push.sendToOwner(owner, {
    kind: "pull-request",
    title,
    body: body.slice(0, 240),
    tag: `automation-${sessionId}`,
    url: `/session?id=${encodeURIComponent(sessionId)}`,
  }).catch(() => {});
};

const prCandidateRows = async () => {
  const rows = pollablePullRequests(await automationStore.listPullRequestSessions(), closedPullRequests);
  return rows.flatMap(row => {
    if (!row.prUrl || !row.prNumber || !row.branchName || !row.repositoryUrl) return [];
    return [{ row, candidate: {
      id: row.id,
      owner: row.owner,
      title: row.title,
      prUrl: row.prUrl,
      prNumber: row.prNumber,
      branchName: row.branchName,
      repositoryUrl: row.repositoryUrl,
      description: row.description,
      state: row.state,
    } }];
  });
};

async function liveMessages(id: string, owner: string): Promise<unknown[]> {
  const response = await openCode.handle(await sessions.get(id, owner), "history");
  const payload = await response.json() as { data?: unknown };
  return Array.isArray(payload.data) ? payload.data : [];
}

const tokenBudget = new TokenBudget(db, (owner, notice) => push.sendToOwner(owner, {
  kind: "completed", ...notice, tag: "token-budget", url: "/settings#token-budget-settings",
}).catch(() => {}));
const tokenMeter = new TokenUsageMeter({
  budget: tokenBudget,
  listRunning: () => sessions.listRunning(),
  messages: liveMessages,
}, positiveInterval("HARNESS_TOKEN_USAGE_INTERVAL_MS", 60_000));
const automationLlm = createAutomationLlmGetter(providerSettings, fetch, (owner, tokens) => {
  void tokenBudget.recordManager(owner, tokens).catch(() => console.warn("Token usage: manager call not counted"));
});
const prReviewService = new PrReviewService({
  llmFor: automationLlm,
  publisher: createPrReviewPublisher(providerSettings),
  audit,
});
const prAutoApprove = process.env.HARNESS_PR_AUTO_APPROVE === "1";
const prAutomation = new PrAutomation({
  listSessions: async () => (await prCandidateRows()).map(item => item.candidate),
  gateway: createPrAutomationGateway(
    providerSettings,
    fetch,
    (session, state) => closedPullRequests.record(session.id, session.prNumber, state),
    sample => {
      void ciMetrics.record(sample).catch(failure => {
        console.warn(`CI duration sample failed: ${failure instanceof Error ? failure.message : "unknown error"}`);
      });
    },
  ),
  isBusy: async session => session.state !== "stopped" || await automationStore.hasPending(session.id) || await tokenBudget.paused(session.owner),
  state: new SqlPrAutomationStateStore(db),
  relaunch: async (session, prompt) => {
    const current = await sessions.get(session.id, session.owner);
    await sessionAutomation.launch(current, session.owner, prompt, { mode: "update" });
  },
  notify: async (session, message, kind) => {
    const [first = "", ...rest] = message.split("\n");
    await notifyAutomation(
      session.owner,
      session.id,
      kind === "escalation" ? "Automação de PR precisa de atenção" : first.slice(0, 120),
      rest.join("\n") || first,
    );
  },
  reactions: () => reactionOverrides,
  llmFor: automationLlm,
  reviewer: prReviewService,
  reviewConfig: () => ({ policy: { autoApprove: prAutoApprove } }),
}, positiveInterval("HARNESS_PR_AUTOMATION_INTERVAL_MS", 60_000));

const conflictResolver = new ConflictResolver({
  listSessions: async () => (await prCandidateRows()).flatMap(({ row, candidate }) => {
    if (!row.defaultBranch) return [];
    return [{
      id: row.id,
      owner: row.owner,
      title: row.title,
      prUrl: candidate.prUrl,
      branchName: candidate.branchName,
      repositoryUrl: candidate.repositoryUrl,
      baseBranch: row.defaultBranch,
    }];
  }),
  check: createConflictDetector(providerSettings),
  isBusy: async session => {
    try {
      const current = await sessions.get(session.id, session.owner);
      return current.state !== "stopped" || await automationStore.hasPending(session.id) || await tokenBudget.paused(session.owner);
    } catch { return true; }
  },
  relaunch: async (session, prompt) => {
    const current = await sessions.get(session.id, session.owner);
    await sessionAutomation.launch(current, session.owner, prompt, { mode: "conflict" });
  },
  notify: async (session, message) => {
    await notifyAutomation(session.owner, session.id, "Conflito de merge precisa de atenção", message);
  },
}, 5 * 60_000);

const triggerRoutine = async (routine: Routine) => {
  const session = await routineSupervisor.launch(routine);
  void audit.record(routine.ownerId, "routine.run", session.id, { routine: routine.id });
  void reconcile();
  return session;
};

const routineRunner = new RoutineRunner({
  listDue: async now => tokenBudget.withoutPaused(await routines.listDue(now)),
  disableExpired: now => routines.disableExpired(now),
  updateAfterRun: (id, nextRunAt, now) => routines.updateAfterRun(id, nextRunAt, now),
  trigger: triggerRoutine,
  onError: (routine, failure) => {
    console.warn(`Routine ${routine.id} failed: ${failure instanceof Error ? failure.message : "unknown error"}`);
  },
}, positiveInterval("HARNESS_ROUTINE_INTERVAL_MS", 60_000), boundedInteger("HARNESS_ROUTINE_QUEUE_SIZE", 10, 1, 1000));

async function goalRepository(owner: string, repository: string) {
  const slug = parseGitHubSlug(repository);
  if (!slug) return { url: /^https:\/\//.test(repository) ? repository : `https://github.com/${repository}.git`, defaultBranch: "main" };
  const resolved = await providerSettings.githubRepository(owner, slug).catch(() => undefined);
  return resolved ?? { url: `https://github.com/${slug}.git`, defaultBranch: "main" };
}

const triggerGoal = async (goal: CiGoal, prompt: string) => {
  const repository = await goalRepository(goal.ownerId, goal.repository);
  const title = `Meta de CI: ${goal.repository}`.slice(0, 100);
  const session = await sessions.create(crypto.randomUUID(), title, goal.ownerId, repository);
  try {
    await sessionAutomation.launch(session, goal.ownerId, prompt, { mode: "create", title, body: prompt });
  } catch (failure) {
    await sessions.change(session.id, "stop", goal.ownerId).catch(() => {});
    throw failure;
  }
  void audit.record(goal.ownerId, "goal.run", session.id, { goal: goal.id });
  void reconcile();
  return session;
};

const goalRunner = new GoalRunner({
  listDue: async now => tokenBudget.withoutPaused(await goals.listDue(now)),
  measure: (goal, now) => ciMetrics.summary({ repository: goal.repository, windowDays: goal.windowDays, now }),
  saveEvaluation: (goal, evaluation, now) => goals.recordEvaluation(goal.id, evaluation, now),
  launch: (goal, prompt) => triggerGoal(goal, prompt),
  onError: (goal, failure) => {
    console.warn(`Goal ${goal.id} evaluation failed: ${failure instanceof Error ? failure.message : "unknown error"}`);
  },
}, positiveInterval("HARNESS_GOAL_INTERVAL_MS", 60_000));

async function resolveRoutineRepository(owner: string, requested: unknown, baseBranchInput: unknown) {
  const requestedRepository = typeof requested === "string" ? requested.trim() : "";
  if (!requestedRepository) throw new SessionError(400, "Selecione um repositório GitHub ou GitLab para a rotina.");
  let repository: { url: string; defaultBranch: string } | undefined;
  if (requestedRepository.startsWith("github:")) repository = await providerSettings.githubRepository(owner, requestedRepository.slice("github:".length));
  else if (requestedRepository.startsWith("gitlab:")) repository = await providerSettings.gitlabRepository(owner, requestedRepository.slice("gitlab:".length));
  else repository = await providerSettings.githubRepository(owner, requestedRepository);
  if (!repository) throw new SessionError(400, "Repositório inválido para a rotina.");
  if (baseBranchInput !== undefined && baseBranchInput !== "" && baseBranchInput !== null) {
    if (typeof baseBranchInput !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(baseBranchInput)
      || baseBranchInput.includes("..") || baseBranchInput.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))
      || baseBranchInput.endsWith(".")) {
      throw new SessionError(400, "Informe uma branch padrão válida para a rotina.");
    }
    if (baseBranchInput !== repository.defaultBranch) {
      await providerSettings.verifyRepositoryBranch(owner, repository.url, baseBranchInput);
      repository = { url: repository.url, defaultBranch: baseBranchInput };
    }
  }
  return repository;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const origin = publicUrl.origin;
// Login and OAuth callbacks are public: cap scripted abuse per client before parsing state/codes.
const authLimiter = new FixedWindowLimiter(AUTH_RATE_LIMIT.limit, AUTH_RATE_LIMIT.windowMs);
const proxyHops = trustedProxyHops();
function limitPublicAuth(request: Request, peer?: string): Response | undefined {
  return authLimiter.take(clientKey(request.headers, { trustedHops: proxyHops, peer })) ? undefined : rateLimitResponse();
}
const previewHostPattern = previewDomain
  ? new RegExp(`^p([0-9a-f]{32})x([0-9]{4,5})\\.${previewDomain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i")
  : undefined;
const catalogCache = new Map<string, { expiresAt: number; value: unknown }>();

async function catalogResult(key: string, url: URL, shape: (payload: unknown) => unknown) {
  const cached = catalogCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  let response: Response;
  try { response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8000) }); }
  catch { throw new ProviderRequestError("O marketplace está indisponível no momento."); }
  if (!response.ok) throw marketplaceHttpError(response.status, response.headers);
  const payload: unknown = await response.json().catch(() => null);
  const value = shape(payload);
  catalogCache.set(key, { expiresAt: Date.now() + 5 * 60_000, value });
  if (catalogCache.size > 100) catalogCache.delete(catalogCache.keys().next().value!);
  return value;
}

const searchMcpCatalog = (query: string) =>
  catalogResult(`mcp:${query.toLowerCase()}`, new URL(`https://registry.modelcontextprotocol.io/v0.1/servers?${new URLSearchParams({ search: query, version: "latest", limit: "20" })}`), parseMcpCatalog) as Promise<McpCatalogEntry[]>;

const searchPluginCatalog = (query: string) =>
  catalogResult(`plugin:${query.toLowerCase()}`, new URL(`https://registry.npmjs.org/-/v1/search?${new URLSearchParams({ text: `keywords:opencode-plugin ${query}`, size: "15" })}`), parsePluginCatalog) as Promise<PluginCatalogEntry[]>;

/** One search per skills topic (GitHub has no OR for topics); the merged list is cached under the query. */
async function searchSkillCatalog(query: string): Promise<SkillCatalogEntry[]> {
  const settled = await Promise.allSettled(SKILL_TOPICS.map(topic => {
    const url = new URL(`https://api.github.com/search/repositories?${new URLSearchParams({ q: `${query} topic:${topic}`, sort: "stars", order: "desc", per_page: "15" })}`);
    return catalogResult(`skill:${topic}:${query.toLowerCase()}`, url, parseSkillCatalog) as Promise<SkillCatalogEntry[]>;
  }));
  const lists = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  // One topic can hit the rate limit while the other answers: show what we have, fail only when nothing came back.
  const failed = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (!lists.length && failed) throw failed.reason;
  return mergeSkillResults(lists);
}

// The React client is built by Vite into dist/web (`bun run build:web`); the server only serves it.
const webRoot = resolve(process.env.HARNESS_WEB_ROOT ?? fileURLToPath(new URL("../../dist/web", import.meta.url)));
const spaRoutes = new Set(["/", "/session", "/settings", "/environment", "/pull-requests", "/board", "/inbox", "/terminal", "/mobile"]);
if (!(await Bun.file(join(webRoot, "index.html")).exists())) throw new Error(`Web client not built: ${webRoot}/index.html is missing. Run "bun run build:web".`);

const gzipCache = new GzipCache();

async function staticResponse(pathname: string, acceptEncoding: string | null): Promise<Response | undefined> {
  const relative = spaRoutes.has(pathname) ? "index.html" : pathname.replace(/^\/+/, "");
  const target = resolve(webRoot, relative);
  if (target !== webRoot && !target.startsWith(webRoot + sep)) return undefined;
  const file = Bun.file(target);
  if (!file.size) return undefined;
  const headers: Record<string, string> = {};
  if (relative === "sw.js") {
    headers["Service-Worker-Allowed"] = "/";
    headers["Cache-Control"] = "no-cache";
  } else if (relative === "index.html" || relative === "theme-init.js") headers["Cache-Control"] = "no-cache";
  else if (relative.startsWith("assets/")) headers["Cache-Control"] = "public, max-age=31536000, immutable";
  else if (relative.startsWith("icons/") || relative === "icon.svg" || relative === "favicon.ico" || relative === "favicon-32.png") {
    headers["Cache-Control"] = "public, max-age=86400";
  }
  if (relative === "manifest.webmanifest") {
    headers["Content-Type"] = "application/manifest+json";
    headers["Cache-Control"] = "no-cache";
  }
  if (relative.endsWith(".woff2")) {
    headers["Content-Type"] = "font/woff2";
    if (relative.startsWith("fonts/")) headers["Cache-Control"] = "public, max-age=604800";
  }
  // GzipCache keys by size:mtime, so rebuilt shell files invalidate automatically while no-cache keeps them fresh.
  const packed = await gzipCache.lookup(target, file, acceptEncoding);
  if (!packed) return new Response(file, { headers });
  headers.Vary = "Accept-Encoding";
  headers["Content-Encoding"] = "gzip";
  headers["Content-Type"] ??= file.type;
  return new Response(packed, { headers });
}

const vscodeService = new VsCodeService(executor);
const vscodeProxy = new VsCodeProxy(vscodeService);
const terminalWebSocket = terminalSockets(executor, vscodeProxy);
Bun.serve<SessionSocket>({
  hostname,
  port,
  maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  websocket: terminalWebSocket,
  async fetch(request, server) {
    const url = new URL(request.url);
    // Called by pods over the cluster network, so it answers before the public-host check and has its own bearer credential.
    if (url.pathname.startsWith("/internal/")) {
      if (/^\/internal\/sessions\/[^/]+\/artifacts$/.test(url.pathname)) {
        return handleInternalArtifact(request, authSecret, async id => {
          const [row] = await db<{ id: string; owner_id: string; state: string }[]>`
            SELECT id, owner_id, state FROM harness_sessions
            WHERE environment_id = ${namespace} AND id = ${id}`;
          return row ?? null;
        }, artifacts);
      }
      if (/^\/internal\/sessions\/[^/]+\/secret-request$/.test(url.pathname)) return handleInternalSecretRequest(request, authSecret, secretRequests);
      if (/^\/internal\/sessions\/[^/]+\/delegate$/.test(url.pathname)) return handleInternalDelegation(request, authSecret, delegations);
      if (/^\/internal\/sessions\/[^/]+\/delegation-result$/.test(url.pathname)) return handleInternalDelegationResult(request, authSecret, delegations);
      return handleInternalPullRequest(request, authSecret, pullRequestRequests);
    }
    const previewHost = previewHostPattern?.exec(url.hostname);
    if (previewHost) {
      if (url.port && url.port !== "443" && url.port !== publicUrl.port) return new Response("Invalid preview port", { status: 403 });
      try { return await handlePreviewRequest(request, url, previewHost, (req, data) => server.upgrade(req, { data })); }
      catch { return new Response("Não foi possível carregar a prévia desta sessão.", { status: 502 }); }
    }
    // Scraped by Prometheus inside the cluster under its own Host header, so it answers before the public-host check (but after preview hosts, which belong to the user's own dev server).
    if (url.pathname === "/metrics" && request.method === "GET") {
      if (!metricsToken) return new Response("Not found", { status: 404 });
      if (!metricsAuthorized(request, metricsToken)) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      return new Response(await renderMetrics(db, namespace), { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.host !== publicUrl.host) return new Response("Invalid host", { status: 403 });
    const response = await (async () => {
    try {
      if (request.method === "GET" && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/auth/")) {
        const asset = await staticResponse(url.pathname, request.headers.get("accept-encoding"));
        if (asset) return asset;
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
        const clientOrigin = request.headers.get("origin");
        const bearerToken = auth.hasApiToken(request);
        if ((auth.required || clientOrigin) && clientOrigin !== origin && !bearerToken) return new Response("Invalid origin", { status: 403 });
        if (request.method === "POST" && url.pathname === "/auth/logout") return auth.logout(request);
        if (url.pathname === "/auth/token") {
          const limited = limitPublicAuth(request, server.requestIP(request)?.address);
          if (limited) return limited;
          return auth.loginWithToken(request);
        }
      }
      if (request.method === "GET") {
        const login = /^\/auth\/(github|google|oidc)(\/callback)?$/.exec(url.pathname);
        const customCallback = (Object.entries(callbackPaths) as ["github" | "google", string | undefined][])
          .find(([, path]) => path === url.pathname)?.[0];
        if (customCallback || login) {
          const limited = limitPublicAuth(request, server.requestIP(request)?.address);
          if (limited) return limited;
        }
        if (customCallback) return auth.finish(request, customCallback);
        if (login) return login[2]
          ? auth.finish(request, login[1] as "github" | "google" | "oidc")
          : auth.start(login[1] as "github" | "google" | "oidc");
      }
      const owner = await auth.owner(request);
      if (request.method === "GET" && url.pathname === "/api/auth") {
        return Response.json({ signedIn: Boolean(owner), providers: auth.enabled, oidcLabel: auth.oidcLabel, tokenEnabled: auth.tokenEnabled, terminalEnabled, vscodeEnabled, admin: admin.isAdmin(owner), account: owner ?? null }, { headers: { "Cache-Control": "no-store" } });
      }
      if (githubApp && request.method === "GET" && (url.pathname === "/auth/github-app" || url.pathname === "/auth/github-app/callback")) {
        const limited = limitPublicAuth(request, server.requestIP(request)?.address);
        if (limited) return limited;
        if (!owner) return new Response(null, { status: 303, headers: { Location: "/" } });
        return url.pathname === "/auth/github-app"
          ? githubApp.start(owner)
          : githubApp.finish(request, owner, grant => providerSettings.connectGithubApp(owner, grant));
      }
      if (!owner) return Response.json({ error: "Entre para acessar suas sessões." }, { status: 401 });
      if (request.method === "GET" && ["/api/doctor", "/api/opencode/doctor", "/api/engines/opencode/doctor"].includes(url.pathname)) {
        const running = (await sessions.list(owner)).sessions.find(session => session.state === "running" && session.pod_uid);
        const profile = await providerSettings.doctorProfile(owner);
        const report = await inspectOpenCode({
          image: executor.runnerImage(),
          runningSessionId: running?.id ?? null,
          profile,
          probe: running ? async () => {
            const [version, catalog] = await Promise.allSettled([
              executor.openCodeVersion(running.id, running.pod_uid!),
              openCode.catalog(running),
            ]);
            if (version.status === "rejected") throw version.reason;
            return { version: version.value, catalog: catalog.status === "fulfilled" ? catalog.value : null };
          } : undefined,
        });
        return Response.json(report, { headers: { "Cache-Control": "no-store" } });
      }
      const adminResponse = await admin.handle(request, url, owner);
      if (adminResponse) return adminResponse;
      const vscodeRoute = /^\/vscode\/([^/]+)(\/.*)?$/.exec(url.pathname);
      if (vscodeRoute) {
        if (!vscodeEnabled) return new Response("Not found", { status: 404 });
        if (!uuid.test(vscodeRoute[1])) return new Response("Sessão inválida.", { status: 404 });
        const session = await sessions.get(vscodeRoute[1], owner);
        if (session.state !== "running" || !session.pod_uid) return new Response("A sessão não está em execução.", { status: 409 });
        if (!vscodeService.target(session.id, session.pod_uid)) {
          return new Response("O VS Code desta sessão não está aberto. Use o botão VS Code na sessão.", { status: 404 });
        }
        return vscodeProxy.handleRequest(request, session.id, data => {
          const release = executor.retainPreview(session.id, VSCODE_PORT);
          const headers = data.protocols[0] ? { "Sec-WebSocket-Protocol": data.protocols[0] } : undefined;
          const upgraded = server.upgrade(request, { data: { ...data, release }, headers });
          if (!upgraded) release();
          return upgraded;
        });
      }
      if (request.method === "GET" && url.pathname === "/api/vscode/status") {
        return Response.json({ enabled: vscodeEnabled, active: vscodeService.count() }, { headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/push/key" && request.method === "GET") {
        return Response.json({ enabled: push.enabled && Boolean(push.publicKey()), publicKey: push.publicKey() ?? null, subscriptions: await push.count(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/push/subscribe" && request.method === "POST") {
        const input = parseSubscriptionInput(await request.json().catch(() => null), request.headers.get("user-agent") ?? undefined);
        if (!push.enabled || !input) return Response.json({ error: "Assinatura de notificações inválida." }, { status: 400 });
        await push.subscribe(owner, input);
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/push/unsubscribe" && request.method === "POST") {
        const body = await request.json().catch(() => null) as { endpoint?: unknown } | null;
        if (typeof body?.endpoint !== "string") return Response.json({ error: "Endpoint inválido." }, { status: 400 });
        await push.unsubscribe(owner, body.endpoint);
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/push/test" && request.method === "POST") {
        const result = await push.sendToOwner(owner, { kind: "test", title: "Notificações ativas", body: "Você será avisado quando o agente precisar de você.", tag: "push-test", url: "/" });
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/sessions") {
        return Response.json(await sessions.list(owner), { headers: { "Cache-Control": "no-store" } });
      }
      const delegationRoute = /^\/api\/sessions\/([^/]+)\/delegations$/.exec(url.pathname);
      if (delegationRoute && uuid.test(delegationRoute[1]!)) {
        if (request.method === "GET") {
          return Response.json(await delegations.list(delegationRoute[1]!, owner), { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "POST") {
          const requestId = request.headers.get("idempotency-key")?.trim() || crypto.randomUUID();
          const body: unknown = await request.json().catch(() => null);
          const child = await delegations.delegate(delegationRoute[1]!, owner, body, requestId);
          void delegationProcessor.tick();
          void reconcile();
          return Response.json({ child }, { status: 202, headers: { "Cache-Control": "no-store" } });
        }
        return new Response(null, { status: 405, headers: { Allow: "GET, POST", "Cache-Control": "no-store" } });
      }
      const delegationCancelRoute = /^\/api\/sessions\/([^/]+)\/delegations\/([^/]+)\/cancel$/.exec(url.pathname);
      if (delegationCancelRoute && uuid.test(delegationCancelRoute[1]!) && uuid.test(delegationCancelRoute[2]!)) {
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } });
        const child = await delegations.cancel(delegationCancelRoute[1]!, delegationCancelRoute[2]!, owner);
        void delegationProcessor.tick();
        void reconcile();
        return Response.json({ child }, { status: 202, headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/memories") {
        if (request.method === "GET") {
          const scope = url.searchParams.get("scope");
          if (scope && scope !== "global" && scope !== "repository") throw new MemoryError(400, "Escopo de memória inválido.");
          const scopeFilter = scope === "global" || scope === "repository" ? scope : undefined;
          const repository = url.searchParams.get("repository") ?? undefined;
          const query = url.searchParams.get("q") ?? undefined;
          const list = await memories.list(owner, {
            ...(scopeFilter ? { scope: scopeFilter } : {}),
            ...(repository ? { repository } : {}),
            ...(query?.trim() ? { query: query.trim() } : {}),
          });
          return Response.json({ memories: list }, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "POST") {
          const memory = await memories.create(owner, await request.json().catch(() => null));
          void audit.record(owner, "memory.create", memory.id, { scope: memory.scope });
          return Response.json({ memory }, { status: 201, headers: { "Cache-Control": "no-store" } });
        }
        return new Response(null, { status: 405, headers: { "Cache-Control": "no-store" } });
      }
      const memoryRoute = /^\/api\/memories\/([^/]+)$/.exec(url.pathname);
      if (memoryRoute) {
        let memoryId: string;
        try { memoryId = decodeURIComponent(memoryRoute[1]!); }
        catch { throw new MemoryError(400, "Identificador de memória inválido."); }
        if (request.method === "PATCH") {
          const memory = await memories.update(owner, memoryId, await request.json().catch(() => null));
          if (!memory) throw new MemoryError(404, "Memória não encontrada.");
          void audit.record(owner, "memory.update", memory.id, { scope: memory.scope });
          return Response.json({ memory }, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "DELETE") {
          const removed = await memories.remove(owner, memoryId);
          if (!removed) throw new MemoryError(404, "Memória não encontrada.");
          void audit.record(owner, "memory.delete", memoryId);
          return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        }
        return new Response(null, { status: 405, headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/pull-requests") {
        const result = await sessions.list(owner);
        return Response.json(result.sessions.filter(session => session.github_pr_url), { headers: { "Cache-Control": "no-store" } });
      }
      const artifactListRoute = /^\/api\/sessions\/([^/]+)\/artifacts$/.exec(url.pathname);
      if (artifactListRoute && uuid.test(artifactListRoute[1]!)) {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } });
        const session = await sessions.get(artifactListRoute[1]!, owner);
        return Response.json({ artifacts: await artifacts.list(session.id, owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      const artifactRenderRoute = /^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)\/versions\/([^/]+)\/render$/.exec(url.pathname);
      if (artifactRenderRoute && uuid.test(artifactRenderRoute[1]!)) {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } });
        const [, id, slug, rawVersion] = artifactRenderRoute;
        if (!isValidArtifactSlug(slug)) throw new SessionError(404, "Artefato não encontrado.");
        const version = parseArtifactVersion(rawVersion);
        const session = await sessions.get(id!, owner);
        const detail = await artifacts.detail(session.id, owner, slug, version);
        if (!detail) throw new SessionError(404, "Artefato não encontrado.");
        // A URL-loaded document owns its response CSP; srcdoc would inherit the manager's script-src 'self'.
        const document = buildArtifactSrcdoc(detail.artifact.kind, detail.content, detail.artifact.title);
        return new Response(document, { headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": artifactContentSecurityPolicy(detail.artifact.kind),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        } });
      }
      const artifactVersionRoute = /^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)\/versions\/([^/]+)$/.exec(url.pathname);
      if (artifactVersionRoute && uuid.test(artifactVersionRoute[1]!)) {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } });
        const [, id, slug, rawVersion] = artifactVersionRoute;
        if (!isValidArtifactSlug(slug)) throw new SessionError(404, "Artefato não encontrado.");
        const version = parseArtifactVersion(rawVersion);
        const session = await sessions.get(id!, owner);
        const detail = await artifacts.detail(session.id, owner, slug, version);
        if (!detail) throw new SessionError(404, "Artefato não encontrado.");
        return Response.json({
          artifact: detail.artifact,
          versions: detail.versions,
          version: detail.version,
          content: detail.content,
          content_bytes: detail.content_bytes,
          sha256: detail.sha256,
          summary: detail.summary,
          created_at: detail.created_at,
        }, { headers: { "Cache-Control": "no-store" } });
      }
      const artifactDetailRoute = /^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)$/.exec(url.pathname);
      if (artifactDetailRoute && uuid.test(artifactDetailRoute[1]!)) {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } });
        const [, id, slug] = artifactDetailRoute;
        if (!isValidArtifactSlug(slug)) throw new SessionError(404, "Artefato não encontrado.");
        const rawVersion = url.searchParams.get("version");
        const version = rawVersion === null ? undefined : parseArtifactVersion(rawVersion);
        const session = await sessions.get(id!, owner);
        const detail = await artifacts.detail(session.id, owner, slug, version);
        if (!detail) throw new SessionError(404, "Artefato não encontrado.");
        return Response.json({
          artifact: detail.artifact,
          versions: detail.versions,
          version: detail.version,
          content: detail.content,
          content_bytes: detail.content_bytes,
          sha256: detail.sha256,
          summary: detail.summary,
          created_at: detail.created_at,
        }, { headers: { "Cache-Control": "no-store" } });
      }
      const sessionTurnsRoute = /^\/api\/sessions\/([^/]+)\/turns$/.exec(url.pathname);
      if (request.method === "GET" && sessionTurnsRoute && uuid.test(sessionTurnsRoute[1])) {
        const session = await sessions.get(sessionTurnsRoute[1], owner);
        return Response.json({ turns: await sessionTurns.list(session.id, owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      const rewindRoute = /^\/api\/sessions\/([^/]+)\/rewind$/.exec(url.pathname);
      if (request.method === "POST" && rewindRoute && uuid.test(rewindRoute[1])) {
        const session = await sessions.get(rewindRoute[1], owner);
        if (session.state === "archived") throw new SessionError(409, "Sessões arquivadas não têm workspace para voltar.");
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "Inicie a sessão antes de voltar um turno.");
        const parsed = parseTurnInput(await request.json().catch(() => null));
        if (!parsed.ok) throw new SessionError(400, "Informe um turno válido para voltar.");
        const { working } = await openCode.peek(session);
        if (working) throw new SessionError(409, "Aguarde o turno atual terminar antes de voltar um turno.");
        const outcome = await sessionTurns.rewind(session, owner, parsed.turnId);
        if (!outcome.ok) throw new SessionError(outcome.status, outcome.message);
        void audit.record(owner, "session.rewind", session.id, { turnId: parsed.turnId });
        return Response.json({ rewound: outcome.rewound, message: outcome.message }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/routines") {
        return Response.json(await routines.list(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/routines/runs") {
        return Response.json({ runs: await routineRuns.list(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/goals") {
        return Response.json(await goals.list(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/token-budget") {
        return Response.json(await tokenBudget.status(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/metrics/ci") {
        const rawWindow = url.searchParams.get("windowDays") ?? url.searchParams.get("window") ?? "7";
        const windowDays = Number(rawWindow.trim().replace(/d$/i, ""));
        if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 90) {
          throw new SessionError(400, "Informe uma janela de 1 a 90 dias.");
        }
        const repository = url.searchParams.get("repository")?.trim() || undefined;
        return Response.json(
          await ciMetrics.summary({ ...(repository ? { repository } : {}), windowDays, now: new Date() }),
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      if (request.method === "GET" && url.pathname === "/api/routines/templates") {
        return Response.json({ templates: ROUTINE_TEMPLATES }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/automation/reactions") {
        return Response.json({ defaults: DEFAULT_REACTIONS, events: REACTION_EVENTS_DOC }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/automation/queue") {
        return Response.json(routineRunner.queueStats(), { headers: { "Cache-Control": "no-store" } });
      }
      const criteriaRoute = /^\/api\/sessions\/([^/]+)\/acceptance-criteria$/.exec(url.pathname);
      if (request.method === "GET" && criteriaRoute && uuid.test(criteriaRoute[1])) {
        await sessions.get(criteriaRoute[1], owner);
        return Response.json({ criteria: await automationStore.getAcceptanceCriteria(criteriaRoute[1], owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/pull-requests/statuses") {
        const ids = [...new Set((url.searchParams.get("ids") ?? "").split(",").map(value => value.trim()).filter(Boolean))];
        if (ids.length > 80 || ids.some(id => !uuid.test(id))) throw new SessionError(400, "Informe no máximo 80 sessões válidas para consultar os checks.");
        const owned = new Map((await sessions.list(owner)).sessions.map(session => [session.id, session]));
        const statuses: Record<string, Awaited<ReturnType<ProviderSettings["pullRequestStatus"]>> | null> = {};
        await Promise.all(ids.map(async id => {
          const session = owned.get(id);
          if (!session?.repository_url || !session.github_pr_number) { statuses[id] = null; return; }
          statuses[id] = await providerSettings.pullRequestStatus(owner, session.repository_url, session.github_pr_number).catch(() => null);
        }));
        return Response.json(statuses, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/inbox") {
        const { sessions: owned } = await sessions.list(owner);
        const redact = (value: string) => redactSecrets(value, owner);
        const attention = await collectPendingAttention(
          owned,
          (session, options) => peekSession({ ...session, owner_id: owner }, { questions: true }, options.signal),
          { redact },
        ).catch(() => undefined);
        const secretRequestsBySession = new Map<string, InboxSecretRequest[]>();
        for (const item of await secretRequestStore.pendingForOwner(owner).catch(() => [])) {
          const list = secretRequestsBySession.get(item.sessionId) ?? [];
          list.push({ id: item.id, name: item.name, reason: item.reason });
          secretRequestsBySession.set(item.sessionId, list);
        }
        return Response.json(buildInbox(owned, {
          laneStatus: laneSync.status(owner),
          permissionsBySession: attention?.permissions ?? new Map(),
          questionsBySession: attention?.questions ?? new Map(),
          secretRequestsBySession,
          redact,
        }), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/lanes") {
        return Response.json(await laneSync.getSettings(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "PUT" && url.pathname === "/api/lanes") {
        const update = validateLaneSettingsUpdate(await request.json().catch(() => null));
        return Response.json(await laneSync.update(owner, update), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/lanes/sync") {
        if (!(await laneSync.getSettings(owner)).enabled) throw new SessionError(409, "Ative o sync de labels primeiro.");
        return Response.json(await laneSync.syncOwner(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/environment-settings") {
        return Response.json(await environmentSettings.publicView(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "PUT" && url.pathname === "/api/environment-settings") {
        const update = validateEnvironmentSettingsUpdate(await request.json().catch(() => null));
        const saved = await environmentSettings.update(owner, update);
        void audit.record(owner, "environment.update", namespace, {
          envCount: saved.envVars.length,
          secretCount: saved.envVars.filter(item => item.secret).length,
          egressCount: saved.egressAllowlist.length,
        });
        return Response.json(saved, { headers: { "Cache-Control": "no-store" } });
      }
      const sessionPatch = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
      if (request.method === "PATCH" && sessionPatch && uuid.test(sessionPatch[1])) {
        const body: unknown = await request.json().catch(() => null);
        const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
        if (!fields || Object.keys(fields).some(key => key !== "title") || typeof fields.title !== "string") {
          throw new SessionError(400, "Informe o novo título da sessão.");
        }
        const updated = await sessions.rename(sessionPatch[1], owner, fields.title);
        void audit.record(owner, "session.rename", updated.id);
        return Response.json(updated, { headers: { "Cache-Control": "no-store" } });
      }
      const lanePatch = /^\/api\/sessions\/([^/]+)\/lane$/.exec(url.pathname);
      if (request.method === "PATCH" && lanePatch && uuid.test(lanePatch[1])) {
        const body: unknown = await request.json().catch(() => null);
        const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
        if (!fields || Object.keys(fields).some(key => key !== "lane" && key !== "issueUrl") || !("lane" in fields || "issueUrl" in fields)) {
          throw new SessionError(400, "Informe lane ou issueUrl para atualizar o card.");
        }
        const session = await sessions.get(lanePatch[1], owner);
        if ("lane" in fields && fields.lane !== null && !isLaneStatus(fields.lane)) {
          throw new SessionError(400, "Coluna do quadro inválida.");
        }
        if ("issueUrl" in fields && fields.issueUrl !== null && (typeof fields.issueUrl !== "string" || fields.issueUrl.trim().length > 500)) {
          throw new SessionError(400, "URL de issue inválida.");
        }
        if ("issueUrl" in fields && fields.issueUrl !== null) {
          if (!session.repository_url) throw new SessionError(409, "Esta sessão não está vinculada a um repositório.");
          const profile = await providerSettings.publicView(owner);
          const credentials: IssueCredentials = { gitlabBaseUrl: profile.gitlab.baseUrl };
          if (!issueLinkForRepository(session.repository_url, (fields.issueUrl as string).trim(), credentials)) {
            throw new SessionError(400, "A issue precisa pertencer ao repositório desta sessão.");
          }
        }
        if ("lane" in fields && fields.lane !== null && session.state !== "stopped") {
          throw new SessionError(409, "Pare a sessão antes de mover o card no quadro.");
        }
        let updated = session;
        if ("issueUrl" in fields) {
          const issueUrl = fields.issueUrl === null ? null : (fields.issueUrl as string).trim();
          updated = await sessions.setIssueLink(session.id, owner, issueUrl);
        }
        if ("lane" in fields) {
          updated = await sessions.setBoardLane(session.id, owner, fields.lane === null ? null : fields.lane as LaneStatus);
        }
        if (updated.issue_url && updated.repository_url) void laneSync.nudge(owner, updated);
        return Response.json(updated, { headers: { "Cache-Control": "no-store" } });
      }
      const vscodeSession = /^\/api\/sessions\/([^/]+)\/vscode$/.exec(url.pathname);
      if (vscodeSession && uuid.test(vscodeSession[1]) && (request.method === "POST" || request.method === "DELETE")) {
        if (!vscodeEnabled) throw new SessionError(404, "Suporte a VS Code desativado neste servidor.");
        const session = await sessions.get(vscodeSession[1], owner);
        if (request.method === "DELETE") {
          await vscodeService.stop(session.id, session.pod_uid);
          return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        }
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "Inicie a sessão antes de abrir o VS Code.");
        try {
          await vscodeService.ensure(session);
        } catch (failure) {
          const detail = failure instanceof Error ? failure.message : "Não foi possível abrir o VS Code.";
          throw new SessionError(/não está instalado|não respondeu/.test(detail) ? 503 : 502, detail);
        }
        return Response.json({ url: `/vscode/${session.id}/` }, { headers: { "Cache-Control": "no-store" } });
      }
      const workspaceDiff = /^\/api\/sessions\/([^/]+)\/diff$/.exec(url.pathname);
      if (request.method === "GET" && workspaceDiff && uuid.test(workspaceDiff[1])) {
        const session = await sessions.get(workspaceDiff[1], owner);
        if (session.state === "archived") throw new SessionError(409, "Sessões arquivadas não têm workspace para diff.");
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível para o diff.");
        const turnId = url.searchParams.get("turn");
        try {
          if (turnId) {
            if (!uuid.test(turnId)) throw new SessionError(400, "Turno inválido para o diff.");
            const range = await sessionTurns.range(session.id, owner, turnId);
            if (!range.ok) throw new SessionError(range.status, range.message);
            return Response.json(await executor.turnDiff(session.id, session.pod_uid, range.from, range.to), { headers: { "Cache-Control": "no-store" } });
          }
          return Response.json(await executor.workspaceDiff(session.id, session.pod_uid), { headers: { "Cache-Control": "no-store" } });
        } catch (failure) {
          if (failure instanceof SessionError) throw failure;
          const detail = failure instanceof Error ? failure.message : "erro desconhecido";
          throw new SessionError(502, `Não foi possível ler o diff do workspace: ${detail}`);
        }
      }
      const attachment = /^\/api\/sessions\/([^/]+)\/attachments$/.exec(url.pathname);
      if (request.method === "POST" && attachment && uuid.test(attachment[1])) {
        const session = await sessions.get(attachment[1], owner);
        if (session.state === "archived") throw new SessionError(409, "Sessões arquivadas não aceitam anexos.");
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível para anexar imagens.");
        const input: unknown = await request.json().catch(() => null);
        const data = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).data : undefined;
        const parsed = parseImageAttachment(data);
        if (!parsed.ok) {
          if (parsed.error === "too_large") throw new SessionError(413, "A imagem passa de 5 MB.");
          if (parsed.error === "not_an_image") throw new SessionError(415, "Use uma imagem PNG, JPEG, GIF ou WebP.");
          throw new SessionError(400, "Informe os dados da imagem em base64.");
        }
        try {
          const path = await executor.saveImageAttachment(session.id, session.pod_uid, parsed.kind, parsed.base64);
          return Response.json({ path }, { headers: { "Cache-Control": "no-store" } });
        } catch (failure) {
          const detail = failure instanceof Error ? failure.message : "erro desconhecido";
          throw new SessionError(502, `Não foi possível salvar a imagem no workspace: ${detail}`);
        }
      }
      const prStatus = /^\/api\/sessions\/([^/]+)\/pull-request\/status$/.exec(url.pathname);
      if (request.method === "GET" && prStatus && uuid.test(prStatus[1])) {
        const session = await sessions.get(prStatus[1], owner);
        if (!session.repository_url || !session.github_pr_number) throw new SessionError(404, "Esta sessão ainda não tem um pull request associado.");
        return Response.json(await providerSettings.pullRequestStatus(owner, session.repository_url, session.github_pr_number), { headers: { "Cache-Control": "no-store" } });
      }
      const sessionPorts = /^\/api\/sessions\/([^/]+)\/ports$/.exec(url.pathname);
      if (request.method === "GET" && sessionPorts && uuid.test(sessionPorts[1])) {
        const session = await sessions.get(sessionPorts[1], owner);
        if (session.state !== "running" || !session.pod_uid) return Response.json({ ports: [] }, { headers: { "Cache-Control": "no-store" } });
        try { return Response.json({ ports: await executor.listeningPorts(session.id, session.pod_uid) }, { headers: { "Cache-Control": "no-store" } }); }
        catch (failure) { throw new SessionError(502, failure instanceof Error ? failure.message : "Não foi possível listar as portas da sessão."); }
      }
      const previewLink = /^\/api\/sessions\/([^/]+)\/preview$/.exec(url.pathname);
      if (request.method === "POST" && previewLink && uuid.test(previewLink[1])) {
        if (!previewDomain) throw new SessionError(503, "Configure HARNESS_PREVIEW_DOMAIN e um DNS/certificado wildcard para ativar o navegador embutido.");
        if (publicUrl.protocol !== "https:") throw new SessionError(503, "A prévia exige um domínio HTTPS.");
        const input: unknown = await request.json().catch(() => null);
        const fields = input && typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
        const previewPort = fields.port;
        if (!Number.isInteger(previewPort) || typeof previewPort !== "number" || previewPort < 1024 || previewPort > 65535) {
          throw new SessionError(400, "Informe a porta HTTP da aplicação entre 1024 e 65535.");
        }
        const session = await sessions.get(previewLink[1], owner);
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "Inicie a sessão antes de abrir a prévia.");
        try { await executor.previewTarget(session.id, session.pod_uid, previewPort); }
        catch (failure) {
          const detail = failure instanceof Error ? failure.message : "Não foi possível encaminhar a porta da sessão.";
          throw new SessionError(502, detail);
        }
        const claims: PreviewClaims = { id: session.id, uid: session.pod_uid, owner, port: previewPort, exp: Math.floor(Date.now() / 1000) + 900 };
        const host = `p${session.id.replaceAll("-", "")}x${previewPort}.${previewDomain}`;
        const token = makePreviewToken(previewSecret, claims);
        const portSuffix = publicUrl.port ? `:${publicUrl.port}` : "";
        return Response.json({ url: `${publicUrl.protocol}//${host}${portSuffix}/__harness/initialize?token=${encodeURIComponent(token)}` }, {
          headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
        });
      }
      if (request.method === "GET" && url.pathname === "/api/mcp/catalog") {
        const { mcpTokens: configured } = await providerSettings.publicView(owner);
        return Response.json({ policy: mcpPolicy, items: await mcpCatalog.list(), configured }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/providers") {
        return Response.json(await providerSettings.publicView(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/providers/custom") {
        return Response.json({ providers: await providerSettings.listCustomProviders(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      const customProvider = /^\/api\/providers\/custom\/([^/]+)$/.exec(url.pathname);
      if (customProvider) {
        const id = customProvider[1]!;
        if (request.method === "PUT") {
          const provider = await providerSettings.saveCustomProvider(owner, id, await request.json().catch(() => null));
          return Response.json({ provider }, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "DELETE") {
          const removed = await providerSettings.deleteCustomProvider(owner, id);
          if (!removed) return Response.json({ error: "Provedor customizado não encontrado." }, { status: 404 });
          return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        }
      }
      const customProviderTest = /^\/api\/providers\/custom\/([^/]+)\/test$/.exec(url.pathname);
      if (request.method === "POST" && customProviderTest) {
        const result = await providerSettings.testCustomProvider(owner, customProviderTest[1]!);
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/agents") {
        const list = await discoverAgents({
          running: async () => (await sessions.list(owner)).sessions.filter(session => session.state === "running" && session.pod_uid),
          agents: session => openCode.agents(session),
        });
        return Response.json(list, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/settings/mcp/test") {
        // Slow servers are what this looks for: polling and reconnecting outlast the default 10 s idle limit.
        server.timeout(request, 120);
        const report = await checkMcpServers({
          running: async () => (await sessions.list(owner)).sessions.filter(session => session.state === "running" && session.pod_uid),
          servers: session => openCode.mcpServers(session),
          connect: (session, name) => openCode.connectMcp(session, name),
        });
        return Response.json(report, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/agent-templates") {
        return Response.json({ templates: agentTemplates.list() }, { headers: { "Cache-Control": "no-store" } });
      }
      const agentTemplate = /^\/api\/settings\/agent-templates\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(url.pathname);
      if (request.method === "GET" && agentTemplate) {
        const template = agentTemplates.get(agentTemplate[1]!);
        if (!template) throw new SessionError(404, "Template de agente não encontrado.");
        return Response.json({ template }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/prompts") {
        return Response.json({ prompts: await promptTemplates.list(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/prompts") {
        const body = await request.json().catch(() => null);
        const input = validatePromptInput(body);
        const prompt = await promptTemplates.create(owner, input as Parameters<PromptTemplates["create"]>[1]);
        void audit.record(owner, "prompt.create", prompt.id);
        return Response.json({ prompt }, { status: 201, headers: { "Cache-Control": "no-store" } });
      }
      const promptRoute = /^\/api\/prompts\/([^/]{1,120})$/.exec(url.pathname);
      if (promptRoute) {
        let id: string;
        try { id = decodeURIComponent(promptRoute[1]!); }
        catch { throw new SessionError(400, "Identificador de prompt inválido."); }
        if (request.method === "PATCH") {
          const input = validatePromptInput(await request.json().catch(() => null), true);
          const prompt = await promptTemplates.update(owner, id, input);
          if (!prompt) throw new SessionError(404, "Prompt não encontrado.");
          void audit.record(owner, "prompt.update", id);
          return Response.json({ prompt }, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "DELETE") {
          if (!(await promptTemplates.remove(owner, id))) throw new SessionError(404, "Prompt não encontrado.");
          void audit.record(owner, "prompt.delete", id);
          return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        }
      }
      if (request.method === "POST" && url.pathname === "/api/settings/test/telegram") {
        if (!(await telegram.isConfigured(owner))) throw new ProviderSettingsInputError("Configure o token e o chat ID do Telegram antes de testar.");
        try {
          await telegram.sendPayload(owner, { kind: "test", title: "Harness Remote", body: "Notificações do Telegram configuradas.", tag: "telegram-test", url: "/" });
        } catch { throw new ProviderRequestError("Não foi possível enviar a mensagem de teste ao Telegram."); }
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/catalog/mcps") {
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (query.length < 3 || query.length > 100) throw new ProviderSettingsInputError("Digite entre 3 e 100 caracteres para pesquisar servidores MCP.");
        return Response.json({ servers: await searchMcpCatalog(query) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/catalog/plugins") {
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (query.length < 2 || query.length > 100) throw new ProviderSettingsInputError("Digite entre 2 e 100 caracteres para pesquisar plugins.");
        return Response.json({ plugins: await searchPluginCatalog(query) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/catalog/skills") {
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (query.length < 2 || query.length > 100) throw new ProviderSettingsInputError("Digite entre 2 e 100 caracteres para pesquisar skills.");
        return Response.json({ skills: await searchSkillCatalog(query) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/providers/opencode-go/usage") {
        return Response.json(await providerSettings.goUsage(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/settings/providers/opencode-go/models") {
        try { return Response.json({ models: await listGoModels() }, { headers: { "Cache-Control": "no-store" } }); }
        catch (failure) { return Response.json({ error: failure instanceof Error ? failure.message : "Não foi possível listar os modelos do OpenCode Go." }, { status: 502 }); }
      }
      if (request.method === "GET" && url.pathname === "/api/repository/branches") {
        const branches = await providerSettings.listRepositoryBranches(owner, url.searchParams.get("repository") ?? "");
        return Response.json({ branches }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/repository/defaults") {
        return Response.json({ defaults: await providerSettings.repositoryDefaults(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/repository/default") {
        const selected = url.searchParams.get("repository")?.trim() ?? "";
        if (!selected) throw new ProviderSettingsInputError("Escolha um repositório GitHub ou GitLab.");
        let repositoryUrl: string;
        if (selected.startsWith("github:")) repositoryUrl = (await providerSettings.githubRepository(owner, selected.slice("github:".length))).url;
        else if (selected.startsWith("gitlab:")) repositoryUrl = (await providerSettings.gitlabRepository(owner, selected.slice("gitlab:".length))).url;
        else if (/^https:\/\//.test(selected)) repositoryUrl = selected;
        else throw new ProviderSettingsInputError("Escolha um repositório GitHub ou GitLab.");
        return Response.json({ repositoryUrl, defaultModel: await providerSettings.repositoryDefault(owner, repositoryUrl) ?? "" }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "PUT" && url.pathname === "/api/repository/default") {
        const body = await request.json().catch(() => null) as { repository?: unknown; defaultModel?: unknown } | null;
        if (!body || typeof body.repository !== "string" || !body.repository.trim()) {
          throw new ProviderSettingsInputError("Escolha um repositório GitHub ou GitLab.");
        }
        if (!("defaultModel" in body)) throw new ProviderSettingsInputError("Informe o modelo padrão do repositório.");
        const selected = body.repository.trim();
        let repositoryUrl: string;
        if (selected.startsWith("github:")) repositoryUrl = (await providerSettings.githubRepository(owner, selected.slice("github:".length))).url;
        else if (selected.startsWith("gitlab:")) repositoryUrl = (await providerSettings.gitlabRepository(owner, selected.slice("gitlab:".length))).url;
        else if (/^https:\/\//.test(selected)) repositoryUrl = selected;
        else throw new ProviderSettingsInputError("Escolha um repositório GitHub ou GitLab.");
        const defaultModel = await providerSettings.setRepositoryDefault(owner, repositoryUrl, body.defaultModel);
        return Response.json({ repositoryUrl, defaultModel }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/github/repositories") {
        return Response.json({ repositories: await providerSettings.githubRepositories(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/gitlab/repositories") {
        return Response.json({ repositories: await providerSettings.gitlabRepositories(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/settings/providers") {
        const body: unknown = await request.json().catch(() => null);
        const update = validateProviderUpdate(body);
        if (update.openCodeConfig) {
          const mcp = update.openCodeConfig.mcp as { servers?: Record<string, unknown> } | undefined;
          const servers = mcp?.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers) ? mcp.servers : {};
          const gitlabBase = update.gitlabBaseUrl ?? (await providerSettings.publicView(owner)).gitlab.baseUrl;
          const leaking = tokenReferenceIds(servers);
          if (leaking.length) throw new ProviderSettingsInputError(`As chaves do catálogo são injetadas pelo servidor; remova a referência HARNESS_MCP_TOKEN_* de: ${leaking.join(", ")}.`);
          const refused = disallowedMcps(servers, await mcpCatalog.list(), mcpPolicy, gitlabBase);
          if (refused.length) throw new ProviderSettingsInputError(`O administrador permite só os MCPs do catálogo da empresa. Remova: ${refused.join(", ")}.`);
        }
        await providerSettings.update(owner, update);
        return Response.json(await providerSettings.publicView(owner), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/settings/providers/discover") {
        return Response.json({ models: await providerSettings.discoverLiteLLMModels(owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      const terminal = /^\/api\/sessions\/([^/]+)\/terminal$/.exec(url.pathname);
      if (request.method === "GET" && terminal && uuid.test(terminal[1])) {
        if (!terminalEnabled) return new Response("Not found", { status: 404 });
        if (request.headers.get("origin") !== origin) return new Response("Invalid origin", { status: 403 });
        const id = terminal[1];
        const session = await sessions.get(id, owner);
        if (session.state !== "running" || !session.pod_uid) throw new SessionError(409, "O executor ainda não está disponível.");
        const columns = Number(url.searchParams.get("columns"));
        const rows = Number(url.searchParams.get("rows"));
        if (!isTerminalSize(columns, rows)) {
          throw new SessionError(400, "Dimensões do terminal inválidas.");
        }
        const requestedMode = url.searchParams.get("mode") ?? "tui";
        if (!isTerminalMode(requestedMode)) throw new SessionError(400, "Modo de terminal inválido.");
        const uid = session.pod_uid;
        const upgraded = server.upgrade(request, {
          data: {
            id, uid, columns, rows, title: session.title, mode: requestedMode,
            async authorized() {
              if (await auth.owner(request) !== owner) return false;
              const current = await sessions.get(id, owner);
              return current.state === "running" && current.pod_uid === uid;
            },
            async recordActivity() { await sessions.recordActivity(id, owner); },
          },
        });
        return upgraded ? undefined : new Response("WebSocket required", { status: 426 });
      }
      if (request.method === "DELETE" && terminal && uuid.test(terminal[1])) {
        if (!terminalEnabled) return new Response("Not found", { status: 404 });
        const session = await sessions.get(terminal[1], owner);
        const requestedMode = url.searchParams.get("mode") ?? "tui";
        if (!isTerminalMode(requestedMode)) throw new SessionError(400, "Modo de terminal inválido.");
        const stopped = terminalWebSocket.stop(session.id, requestedMode, { code: 1000, reason: "Terminal encerrado." });
        return Response.json({ ok: stopped }, { headers: { "Cache-Control": "no-store" } });
      }
      const agentRequest = /^\/api\/sessions\/([^/]+)\/pull-request-request$/.exec(url.pathname);
      if (request.method === "GET" && agentRequest && uuid.test(agentRequest[1])) {
        await sessions.get(agentRequest[1], owner);
        return Response.json({ enabled: agentPullRequests, request: await pullRequestRequests.view(agentRequest[1], owner) }, { headers: { "Cache-Control": "no-store" } });
      }
      const pullRequest = /^\/api\/sessions\/([^/]+)\/pull-request$/.exec(url.pathname);
      if (request.method === "POST" && pullRequest && uuid.test(pullRequest[1])) {
        const session = await openPullRequest(pullRequest[1], owner, parsePullRequestInput(await request.json().catch(() => null)));
        void audit.record(owner, "session.pull-request", pullRequest[1]);
        return Response.json(session, { headers: { "Cache-Control": "no-store" } });
      }
      const sessionEvents = /^\/api\/sessions\/([^/]+)\/events$/.exec(url.pathname);
      if (request.method === "GET" && sessionEvents && uuid.test(sessionEvents[1])) {
        server.timeout(request, 0);
        const session = await sessions.get(sessionEvents[1], owner);
        const stream = await openCode.events(session, request.signal);
        request.signal.addEventListener("abort", () => { void stream.cancel().catch(() => {}); }, { once: true });
        return new Response(stream, { headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        } });
      }
      const sessionValidation = /^\/api\/sessions\/([^/]+)\/validation$/.exec(url.pathname);
      if (sessionValidation && uuid.test(sessionValidation[1])) {
        const session = await sessions.get(sessionValidation[1], owner);
        if (request.method === "GET") {
          const result = await validations.latestBoth(session.id, owner);
          if (!result.baseline && session.state === "running" && session.pod_uid) {
            const baseline = await executor.readBaseline(session.id, session.pod_uid).catch(() => undefined);
            if (baseline) result.baseline = await validations.record(session.id, owner, "baseline", baseline);
          }
          return Response.json(result, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "POST") {
          if (session.state === "archived") throw new SessionError(409, "Sessões arquivadas não têm workspace para validar.");
          if (session.state !== "running" && session.state !== "stopped") {
            throw new SessionError(409, "Aguarde o executor estabilizar antes de validar o workspace.");
          }
          let outcome: Awaited<ReturnType<Kubernetes["validateWorkspace"]>>;
          try { outcome = await executor.validateWorkspace(session.id); }
          catch (failure) {
            const detail = failure instanceof Error ? failure.message : "erro desconhecido";
            throw new SessionError(502, `Não foi possível executar a validação: ${detail}`);
          }
          const baseline = outcome.baseline ? await validations.record(session.id, owner, "baseline", outcome.baseline) : null;
          const validation = await validations.record(session.id, owner, "validation", outcome.validation);
          void audit.record(owner, "session.validate", session.id);
          return Response.json({ baseline, validation }, { headers: { "Cache-Control": "no-store" } });
        }
      }
      const conversation = /^\/api\/sessions\/([^/]+)\/(history|permissions|questions|context|status|prompt|command|suggestions|files|interrupt|model|info)$/.exec(url.pathname);
      if (conversation && uuid.test(conversation[1])) {
        const [, id, operation] = conversation;
        if (request.method === "GET" && (operation === "history" || operation === "permissions" || operation === "questions" || operation === "context" || operation === "status" || operation === "suggestions" || operation === "files" || operation === "info")) {
          const input = operation === "files" ? { query: url.searchParams.get("q") ?? "" } : undefined;
          const session = await sessions.get(id, owner);
          if (session.state === "archived") {
            if (operation === "history") return Response.json({ data: await sessions.readTranscript(id, owner) }, { headers: { "Cache-Control": "no-store" } });
            if (operation === "permissions" || operation === "questions") return Response.json({ data: [] }, { headers: { "Cache-Control": "no-store" } });
            if (operation === "context") return Response.json({ data: null }, { headers: { "Cache-Control": "no-store" } });
            if (operation === "status") return Response.json({ data: { state: "idle" } }, { headers: { "Cache-Control": "no-store" } });
            throw new SessionError(409, "Sessões arquivadas permitem apenas consultar a transcrição.");
          }
          const response = await openCode.handle(session, operation, input);
          if (operation === "history" && response.ok) {
            const payload = await response.clone().json().catch(() => null) as { data?: unknown } | null;
            if (Array.isArray(payload?.data)) {
              try { await sessions.saveTranscript(id, owner, payload.data); }
              catch (failure) {
                if (!(failure instanceof SessionError && failure.status === 413)) throw failure;
              }
              // Adopt the title OpenCode generated from the first prompt.
              try {
                const info = await (await openCode.handle(session, "info")).json().catch(() => null) as { data?: { title?: unknown } } | null;
                if (typeof info?.data?.title === "string") await sessions.renameGeneratedTitle(id, owner, info.data.title);
              } catch { /* Title sync is best-effort. */ }
            }
          }
          return response;
        }
        if (request.method === "POST" && (operation === "prompt" || operation === "command" || operation === "interrupt" || operation === "model")) {
          const input = operation === "prompt" || operation === "command" || operation === "model" ? await request.json().catch(() => null) : undefined;
          const current = await sessions.get(id, owner);
          await sessions.recordActivity(id, owner);
          let turn: Awaited<ReturnType<typeof sessionTurns.begin>> | undefined;
          if (operation === "prompt" || operation === "command") {
            const fields = input && typeof input === "object" ? input as Record<string, unknown> : {};
            const label = operation === "prompt"
              ? typeof fields.text === "string" ? fields.text : ""
              : `/${typeof fields.command === "string" ? fields.command : ""}${typeof fields.arguments === "string" && fields.arguments ? ` ${fields.arguments}` : ""}`;
            turn = await sessionTurns.begin(current, owner, label).catch(() => undefined);
          }
          try {
            const response = await openCode.handle(current, operation, input);
            if (turn && (operation === "prompt" || operation === "command") && response.ok) {
              const payload = await response.clone().json().catch(() => null) as { data?: { id?: unknown } } | null;
              const messageId = typeof payload?.data?.id === "string" ? payload.data.id : undefined;
              if (messageId) await sessionTurns.attachMessage(turn.id, owner, messageId).catch(() => {});
            }
            if (response.ok && operation !== "model") peekCache.invalidate(id);
            return response;
          } catch (failure) {
            if (turn) await sessionTurns.discard(turn.id, owner).catch(() => {});
            throw failure;
          }
        }
      }
      const permission = /^\/api\/sessions\/([^/]+)\/permissions\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && permission && uuid.test(permission[1])) {
        const input: unknown = await request.json().catch(() => null);
        const fields = typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
        await sessions.recordActivity(permission[1], owner);
        const response = await openCode.handle(await sessions.get(permission[1], owner), "reply", {
          permissionId: permission[2], reply: fields.reply,
        });
        peekCache.invalidate(permission[1]);
        if (response.ok) {
          void audit.record(owner, "session.permission", permission[1], {
            permissionId: permission[2], reply: String(fields.reply),
          });
        }
        return response;
      }
      const secretRequestRoute = /^\/api\/sessions\/([^/]+)\/secret-requests(?:\/([^/]+))?$/.exec(url.pathname);
      if (secretRequestRoute && uuid.test(secretRequestRoute[1]!)) {
        const [, id, requestId] = secretRequestRoute as unknown as [string, string, string | undefined];
        if (request.method === "GET" && !requestId) {
          return Response.json({ requests: await secretRequests.list(id, owner) }, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "POST" && requestId && uuid.test(requestId)) {
          // Delivery goes through `kubectl exec`, and answers of the same session take turns.
          server.timeout(request, 120);
          const answer = parseSecretAnswer(await request.json().catch(() => null));
          const result = await secretRequests.answer(id, owner, requestId, answer);
          peekCache.invalidate(id);
          await sessions.recordActivity(id, owner);
          void audit.record(owner, "session.secret-request", id, { name: result.name, state: result.state });
          return Response.json(result, { headers: { "Cache-Control": "no-store" } });
        }
      }
      const questionAction = /^\/api\/sessions\/([^/]+)\/questions\/([^/]+)\/(reply|reject)$/.exec(url.pathname);
      if (request.method === "POST" && questionAction && uuid.test(questionAction[1])) {
        const [, id, questionId, action] = questionAction;
        const session = await sessions.get(id, owner);
        await sessions.recordActivity(id, owner);
        if (action === "reject") {
          const response = await openCode.handle(session, "questionReject", { questionId });
          peekCache.invalidate(id);
          return response;
        }
        const input: unknown = await request.json().catch(() => null);
        const fields = typeof input === "object" && input !== null && !Array.isArray(input)
          ? input as Record<string, unknown> : {};
        const answers = parseQuestionAnswers(fields.answers);
        if (!answers) throw new SessionError(400, "Informe as respostas das perguntas em uma lista.");
        const pendingResponse = await openCode.handle(session, "questions");
        const pending = await pendingResponse.json().catch(() => null) as { data?: import("../shared/questions").PendingQuestion[] } | null;
        const pendingQuestion = pending?.data?.find(item => item.id === questionId);
        if (!pendingQuestion) throw new SessionError(404, "A pergunta não está mais pendente.");
        const problem = answerProblem(pendingQuestion.questions, answers);
        if (problem) throw new SessionError(400, problem);
        const result = await openCode.handle(session, "questionReply", { questionId, answers });
        peekCache.invalidate(id);
        return result;
      }
      if (request.method === "PUT" && criteriaRoute && uuid.test(criteriaRoute[1])) {
        const body: unknown = await request.json().catch(() => null);
        const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        const raw = fields.criteria;
        if (raw !== null && raw !== undefined && typeof raw !== "string") {
          throw new SessionError(400, "Informe os critérios de aceite como texto.");
        }
        const criteria = typeof raw === "string" ? raw.trim() : null;
        if (criteria && criteria.length > 4000) throw new SessionError(400, "Os critérios de aceite excedem 4 mil caracteres.");
        await sessions.get(criteriaRoute[1], owner);
        await automationStore.setAcceptanceCriteria(criteriaRoute[1], owner, criteria || null);
        return Response.json({ criteria: criteria || null }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/routines") {
        const body: unknown = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new SessionError(400, "Dados da rotina inválidos.");
        const fields = body as Record<string, unknown>;
        const repository = await resolveRoutineRepository(owner, fields.repository, fields.baseBranch);
        const input = parseRoutineCreate({
          ...fields,
          repositoryUrl: repository.url,
          defaultBranch: repository.defaultBranch,
        });
        const routine = await routines.create(owner, input);
        void audit.record(owner, "routine.create", routine.id, { openPr: routine.openPr });
        return Response.json(routine, { status: 201 });
      }
      if (request.method === "PUT" && url.pathname === "/api/token-budget") {
        const settings = parseTokenBudget(await request.json().catch(() => null));
        const status = await tokenBudget.update(owner, settings);
        void audit.record(owner, "token-budget.update", undefined, settings);
        return Response.json(status);
      }
      if (request.method === "POST" && url.pathname === "/api/token-budget/extend") {
        const body = await request.json().catch(() => null) as { percent?: unknown } | null;
        const status = await tokenBudget.extend(owner, body?.percent);
        void audit.record(owner, "token-budget.extend", undefined, { percent: body?.percent, limitTokens: status.limitTokens });
        return Response.json(status);
      }
      if (request.method === "POST" && url.pathname === "/api/goals") {
        const goal = await goals.create(owner, parseGoalCreate(await request.json().catch(() => null)));
        void audit.record(owner, "goal.create", goal.id, { repository: goal.repository, targetMs: goal.targetMs });
        return Response.json(goal, { status: 201 });
      }
      if (request.method === "POST" && url.pathname === "/api/automation/validate-plan") {
        const body: unknown = await request.json().catch(() => null);
        const parsed = parsePlanValidationRequest(body);
        const result = await validatePlan(parsed.goal, parsed.tasks, parsed.context, await automationLlm(owner));
        return Response.json({
          ...result,
          waves: buildExecutionWaves(parsed.tasks).map(wave => wave.map(task => task.order)),
        }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/api/automation/plan") {
        const body: unknown = await request.json().catch(() => null);
        const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        const goal = typeof fields.goal === "string" ? fields.goal.trim() : "";
        if (!goal || goal.length > 2000) throw new SessionError(400, "Informe um objetivo de até 2000 caracteres.");
        const description = typeof fields.description === "string" ? fields.description.trim() : "";
        if (description.length > 8000) throw new SessionError(400, "A descrição do plano excede 8 mil caracteres.");
        const llm = await automationLlm(owner);
        const spec = fields.expand === true ? await expandShortDescription(goal, description, llm) : null;
        const plan = buildTaskExecutionPlan({
          title: goal,
          description: description || goal,
          goal,
          ...(spec ? { plannerSpec: spec } : {}),
        });
        const tasks = plan.nodes.map((node, index) => ({
          order: index + 1,
          title: node.title,
          description: node.description,
          acceptanceCriteria: node.acceptanceCriteria,
          dependsOn: node.dependsOn.map(dependency => Number(dependency.replace("node-", ""))).filter(value => Number.isInteger(value) && value > 0),
          relevantFiles: [] as string[],
        }));
        const validation = await validatePlan(goal, tasks, spec, llm);
        return Response.json({
          plan,
          spec,
          tasks,
          waves: buildExecutionWaves(tasks).map(wave => wave.map(task => task.order)),
          findings: validation.findings,
          passed: validation.passed,
          refinedIssues: validation.refinedIssues,
        }, { headers: { "Cache-Control": "no-store" } });
      }
      const routineIdRoute = /^\/api\/routines\/([^/]+)$/.exec(url.pathname);
      if (request.method === "PUT" && routineIdRoute && uuid.test(routineIdRoute[1])) {
        const current = await routines.get(routineIdRoute[1], owner);
        if (!current) throw new SessionError(404, "Rotina não encontrada.");
        const patch = parseRoutinePatch(await request.json().catch(() => null));
        const updated = await routines.update(routineIdRoute[1], owner, patch);
        if (!updated) throw new SessionError(404, "Rotina não encontrada.");
        void audit.record(owner, "routine.update", updated.id, { openPr: updated.openPr, enabled: updated.enabled });
        return Response.json(updated, { headers: { "Cache-Control": "no-store" } });
      }
      const routineScheduleRoute = /^\/api\/routines\/([^/]+)\/schedule$/.exec(url.pathname);
      if (request.method === "PUT" && routineScheduleRoute && uuid.test(routineScheduleRoute[1])) {
        const current = await routines.get(routineScheduleRoute[1], owner);
        if (!current) throw new SessionError(404, "Rotina não encontrada.");
        const patch = parseRoutinePatch(await request.json().catch(() => null), { requireCron: true });
        const updated = await routines.update(routineScheduleRoute[1], owner, patch);
        if (!updated) throw new SessionError(404, "Rotina não encontrada.");
        void audit.record(owner, "routine.update", updated.id, { openPr: updated.openPr });
        return Response.json(updated, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "DELETE" && routineIdRoute && uuid.test(routineIdRoute[1])) {
        const removed = await routines.remove(routineIdRoute[1], owner);
        if (!removed) throw new SessionError(404, "Rotina não encontrada.");
        void audit.record(owner, "routine.delete", routineIdRoute[1]);
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      const goalIdRoute = /^\/api\/goals\/([^/]+)$/.exec(url.pathname);
      if (goalIdRoute && uuid.test(goalIdRoute[1])) {
        if (request.method === "GET") {
          const goal = await goals.get(goalIdRoute[1], owner);
          if (!goal) throw new SessionError(404, "Meta não encontrada.");
          return Response.json(goal, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "PATCH" || request.method === "PUT") {
          const patch = parseGoalPatch(await request.json().catch(() => null));
          const updated = await goals.update(goalIdRoute[1], owner, patch);
          if (!updated) throw new SessionError(404, "Meta não encontrada.");
          void audit.record(owner, "goal.update", updated.id, { enabled: updated.enabled, targetMs: updated.targetMs });
          return Response.json(updated, { headers: { "Cache-Control": "no-store" } });
        }
        if (request.method === "DELETE") {
          const removed = await goals.remove(goalIdRoute[1], owner);
          if (!removed) throw new SessionError(404, "Meta não encontrada.");
          void audit.record(owner, "goal.delete", goalIdRoute[1]);
          return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        }
      }
      const routineRunNow = /^\/api\/routines\/([^/]+)\/run-now$/.exec(url.pathname);
      if (request.method === "POST" && routineRunNow && uuid.test(routineRunNow[1])) {
        const routine = await routines.get(routineRunNow[1], owner);
        if (!routine) throw new SessionError(404, "Rotina não encontrada.");
        const result = await routineRunner.runNow(routine);
        void audit.record(owner, "routine.run-now", routine.id);
        return Response.json(result, { status: 202, headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "POST") {
        if (url.pathname === "/api/sessions") {
          const requestId = request.headers.get("idempotency-key");
          const body: unknown = await request.json().catch(() => null);
          const title = body && typeof body === "object" && "title" in body && typeof body.title === "string" ? body.title.trim() : "";
          const requestedRepository = body && typeof body === "object" && "repository" in body && typeof body.repository === "string" ? body.repository : "";
          const baseBranch = body && typeof body === "object" && "baseBranch" in body ? body.baseBranch : "";
          if (typeof baseBranch !== "string" || baseBranch && (!requestedRepository
            || !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(baseBranch)
            || baseBranch.includes("..") || baseBranch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))
            || baseBranch.endsWith("."))) {
            throw new SessionError(400, "Informe uma branch base válida para o repositório selecionado.");
          }
          if (!requestId || !uuid.test(requestId) || title.length > 100) {
            throw new SessionError(400, "Informe um título de até 100 caracteres (opcional) e uma chave de solicitação UUID.");
          }
          let repository: { url: string; defaultBranch: string } | undefined;
          if (requestedRepository.startsWith("github:")) repository = await providerSettings.githubRepository(owner, requestedRepository.slice("github:".length));
          else if (requestedRepository.startsWith("gitlab:")) repository = await providerSettings.gitlabRepository(owner, requestedRepository.slice("gitlab:".length));
          else if (requestedRepository) repository = await providerSettings.githubRepository(owner, requestedRepository);
          if (repository && baseBranch && baseBranch !== repository.defaultBranch) {
            await providerSettings.verifyRepositoryBranch(owner, repository.url, baseBranch);
            repository.defaultBranch = baseBranch;
          }
          const session = await sessions.create(requestId, title, owner, repository);
          void audit.record(owner, "session.create", session.id, repository ? { repository: repository.url } : undefined);
          void reconcile();
          return Response.json(session, { status: 202 });
        }
        const match = /^\/api\/sessions\/([^/]+)\/(stop|resume)$/.exec(url.pathname);
        if (match && uuid.test(match[1])) {
          const session = await sessions.change(match[1], match[2] === "stop" ? "stop" : "resume", owner);
          peekCache.invalidate(match[1]);
          if (match[2] === "stop") void vscodeService.stop(session.id, session.pod_uid);
          void audit.record(owner, `session.${match[2]}`, match[1]);
          void reconcile();
          if (match[2] === "resume") void delegationProcessor.tick();
          return Response.json(session, { status: 202 });
        }
        const archive = /^\/api\/sessions\/([^/]+)\/archive$/.exec(url.pathname);
        if (archive && uuid.test(archive[1])) {
          const existing = await sessions.get(archive[1], owner);
          const session = await sessions.archive(archive[1], owner);
          peekCache.invalidate(archive[1]);
          void vscodeService.stop(existing.id, existing.pod_uid);
          void laneSync.forget(owner, existing).catch(() => {});
          void audit.record(owner, "session.archive", archive[1]);
          void reconcile();
          return Response.json(session, { status: 202 });
        }
      }
      return new Response("Not found", { status: 404 });
    } catch (error) {
      if (error instanceof PromptTemplateError) return Response.json({ error: redactSecrets(error.message) }, { status: error.status });
      if (error instanceof MemoryError) return Response.json({ error: redactSecrets(error.message) }, { status: error.status });
      if (error instanceof SessionError) return Response.json({ error: redactSecrets(error.message) }, { status: error.status });
      if (error instanceof LaneConfigError) return Response.json({ error: redactSecrets(error.message) }, { status: 400 });
      if (error instanceof ProviderSettingsInputError) return Response.json({ error: redactSecrets(error.message) }, { status: 400 });
      if (error instanceof EnvironmentSettingsUnreadableError || error instanceof EnvironmentSettingsStaleError) return Response.json({ error: error.message }, { status: 409 });
      if (error instanceof EnvironmentSettingsInputError) return Response.json({ error: redactSecrets(error.message) }, { status: 400 });
      if (error instanceof ProviderRequestError) return Response.json({ error: redactSecrets(error.message) }, { status: 502 });
      if (error instanceof ProviderConfigurationError) return Response.json({ error: redactSecrets(error.message) }, { status: 503 });
      console.error("Session API failed.", redactSecrets(error instanceof Error ? error.message : "erro desconhecido"));
      return Response.json({ error: "Falha interna do gerenciador." }, { status: 500 });
    }
    })();
    return response ? withSecurityHeaders(response, previewDomain) : undefined;
  },
});

console.log(`Harness Remote disponível em ${origin}`);
setInterval(() => void reconcile(), 2500);
void reconcile();
setInterval(() => void retainPullRequestSessions(), 60_000);
setInterval(() => void audit.prune().catch(() => console.error("Audit prune failed.")), 60 * 60_000);
setInterval(() => void providerSettings.checkStoredGithubTokens()
  .then(result => { if (result.invalid > 0) console.warn(`GitHub token health: ${result.invalid} conta(s) precisam reconectar.`); })
  .catch(() => console.error("GitHub token health check failed.")), 60 * 60_000);
void retainPullRequestSessions();
sessionAutomation.start();
pullRequestProcessor.start();
delegationProcessor.start();
routineSupervisor.start();
tokenMeter.start();
if (process.env.HARNESS_ROUTINES !== "0") routineRunner.start();
if (process.env.HARNESS_GOALS !== "0") goalRunner.start();
if (process.env.HARNESS_PR_AUTOMATION !== "0") {
  prAutomation.start();
  conflictResolver.start();
}
