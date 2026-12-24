import type { McpCatalogItem, McpPolicy } from "./mcp-catalog";

type Servers = Record<string, unknown>;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const href = (value: unknown) => { try { return new URL(String(value)).href; } catch { return ""; } };

/** What Harness itself injects; curated mode accepts a built-in only when it is exactly this (no extra headers, args or env). */
export const context7Server = { type: "remote", url: "https://mcp.context7.com/mcp", oauth: false };
export const playwrightServer = {
  type: "local",
  command: ["playwright-mcp", "--headless", "--browser", "chromium", "--no-sandbox"],
  environment: { PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" },
};
export const harnessServer = {
  type: "local",
  command: ["bun", "/opt/harness/harness-mcp.ts"],
  // OpenCode 2.x hides MCP tools behind its "execute" Code Mode unless this is false; the model must see the tools directly.
  codemode: false,
  environment: Object.fromEntries(["HARNESS_SESSION_ID", "HARNESS_CALLBACK_URL", "HARNESS_CALLBACK_TOKEN", "HARNESS_WORK_BRANCH", "HARNESS_DEFAULT_BRANCH"].map(name => [name, `{env:${name}}`])),
};
const githubServer = { type: "remote", url: "https://api.githubcopilot.com/mcp/" };
export const defaultGitlabBaseUrl = "https://gitlab.com";

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => same(value, b[i]));
  const left = record(a), right = record(b);
  if (left && right) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
  }
  return a === b;
}

function isBuiltin(id: string, server: Record<string, unknown>, gitlabBaseUrl: string) {
  switch (id) {
    case "context7": return same(server, context7Server) || same(server, { type: "remote", url: context7Server.url });
    case "github": return same(server, githubServer);
    case "gitlab": return same(server, { type: "remote", url: `${gitlabBaseUrl.replace(/\/+$/, "")}/api/v4/mcp` });
    case "playwright": return same(server, playwrightServer);
    case "harness": return same(server, harnessServer);
    default: return false;
  }
}

const catalogMatch = (server: Record<string, unknown>, items: McpCatalogItem[]) =>
  server.type === "remote" ? items.find(item => item.enabled && item.url === href(server.url)) : undefined;

function permitted(id: string, server: Record<string, unknown>, items: McpCatalogItem[], gitlabBaseUrl: string) {
  return server.disabled === true || isBuiltin(id, server, gitlabBaseUrl) || Boolean(catalogMatch(server, items));
}

/** Ids of `mcp.servers` entries that a curated policy refuses (empty under the open policy). */
export function disallowedMcps(servers: Servers, items: McpCatalogItem[], policy: McpPolicy, gitlabBaseUrl = defaultGitlabBaseUrl): string[] {
  if (policy === "open") return [];
  return Object.entries(servers).filter(([id, value]) => !permitted(id, record(value) ?? {}, items, gitlabBaseUrl)).map(([id]) => id);
}

const TOKEN_REFERENCE = "{env:HARNESS_MCP_TOKEN_";
/** Users may not reference the injected key variables themselves: that would send a catalog key to another host. */
const referencesInjectedToken = (value: unknown) => JSON.stringify(value ?? null).includes(TOKEN_REFERENCE);
export const tokenReferenceIds = (servers: Servers) => Object.entries(servers).filter(([, value]) => referencesInjectedToken(value)).map(([id]) => id);

export const tokenEnvName = (id: string) => `HARNESS_MCP_TOKEN_${id.toUpperCase().replace(/-/g, "_")}`;

/**
 * Final `mcp.servers` for a pod: curated policy drops anything off the list, and catalog servers that use a bearer key get
 * the user's key through an `{env:...}` reference (or stay disabled until the user adds one, instead of failing at startup).
 */
export function resolveMcpServers(servers: Servers, items: McpCatalogItem[], policy: McpPolicy, tokens: Record<string, string>, gitlabBaseUrl = defaultGitlabBaseUrl) {
  const env: Record<string, string> = {};
  const dropped = [...new Set([...disallowedMcps(servers, items, policy, gitlabBaseUrl), ...tokenReferenceIds(servers)])];
  const result: Servers = {};
  for (const [id, value] of Object.entries(servers)) {
    if (dropped.includes(id)) continue;
    const server = record(value);
    const item = server && catalogMatch(server, items);
    if (!server || !item || item.auth !== "bearer") { result[id] = value; continue; }
    const token = Object.hasOwn(tokens, item.id) ? tokens[item.id] : undefined;
    if (!token) { result[id] = { ...server, disabled: true }; continue; }
    const name = tokenEnvName(item.id);
    env[name] = `${item.headerPrefix}${token}`;
    result[id] = { ...server, oauth: false, headers: { ...record(server.headers), [item.headerName]: `{env:${name}}` } };
  }
  return { servers: result, env, dropped };
}

/** Rejects control characters so a stored key can never smuggle extra HTTP headers. */
export const validToken = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\u0000-\u001f\u007f\s]/.test(value);
