import { ProviderRequestError } from "./providers";

export type McpCatalogEntry = { name: string; title: string; description: string; version: string; websiteUrl: string; repositoryUrl: string; remotes: { url: string; requiresSecret: boolean }[] };
export type PluginCatalogEntry = { name: string; version: string; description: string; publisher: string; weeklyDownloads: number; repositoryUrl: string };
export type SkillCatalogEntry = { name: string; description: string; stars: number; repositoryUrl: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const httpsUrl = (value: unknown) => typeof value === "string" && value.startsWith("https://") ? value : "";

/** Parses the official MCP registry: only active servers with a plain HTTPS streamable-http remote are usable from a pod. */
export function parseMcpCatalog(payload: unknown): McpCatalogEntry[] {
  const servers = record(payload)?.servers;
  if (!Array.isArray(servers)) throw new ProviderRequestError("O registro MCP retornou uma resposta inválida.");
  return servers.flatMap(row => {
    const server = record(record(row)?.server);
    if (!server) return [];
    const official = record(record(record(row)?._meta)?.["io.modelcontextprotocol.registry/official"]);
    if (official && "status" in official && official.status !== "active") return [];
    const remotes = (Array.isArray(server.remotes) ? server.remotes : []).flatMap(item => {
      const remote = record(item);
      if (remote?.type !== "streamable-http" || typeof remote.url !== "string") return [];
      let endpoint: URL;
      try { endpoint = new URL(remote.url); } catch { return []; }
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.href.includes("{")) return [];
      const headers = Array.isArray(remote.headers) ? remote.headers : [];
      return [{ url: endpoint.href, requiresSecret: headers.some(header => record(header)?.isSecret === true) }];
    });
    if (!remotes.length || typeof server.name !== "string" || typeof server.description !== "string") return [];
    return [{
      name: server.name,
      title: typeof server.title === "string" ? server.title : server.name,
      description: server.description.slice(0, 500),
      version: typeof server.version === "string" ? server.version : "latest",
      websiteUrl: httpsUrl(server.websiteUrl),
      repositoryUrl: httpsUrl(record(server.repository)?.url),
      remotes,
    }];
  });
}

/** Parses npm search results for packages tagged `opencode-plugin`. Downloads are the only popularity signal npm gives. */
export function parsePluginCatalog(payload: unknown): PluginCatalogEntry[] {
  const objects = record(payload)?.objects;
  if (!Array.isArray(objects)) throw new ProviderRequestError("O registro npm retornou uma resposta inválida.");
  return objects.flatMap(row => {
    const pkg = record(record(row)?.package);
    if (!pkg || typeof pkg.name !== "string" || typeof pkg.version !== "string") return [];
    const weekly = record(record(row)?.downloads)?.weekly;
    const publisher = record(pkg.publisher)?.username;
    return [{
      name: pkg.name,
      version: pkg.version,
      description: typeof pkg.description === "string" ? pkg.description.slice(0, 400) : "Plugin OpenCode",
      publisher: typeof publisher === "string" ? publisher : "Desconhecido",
      weeklyDownloads: typeof weekly === "number" && Number.isFinite(weekly) ? weekly : 0,
      repositoryUrl: httpsUrl(record(pkg.links)?.repository),
    }];
  });
}

/** Parses GitHub repository-search payloads for the skills marketplace. */
export function parseSkillCatalog(payload: unknown): SkillCatalogEntry[] {
  const items = record(payload)?.items;
  if (!Array.isArray(items)) throw new ProviderRequestError("A busca de skills retornou uma resposta inválida.");
  return items.flatMap(row => {
    const repo = record(row);
    if (!repo || typeof repo.full_name !== "string" || typeof repo.html_url !== "string") return [];
    let url: URL;
    try { url = new URL(repo.html_url); } catch { return []; }
    if (url.protocol !== "https:" || url.hostname !== "github.com") return [];
    return [{
      name: repo.full_name,
      description: typeof repo.description === "string" ? repo.description.slice(0, 400) : "Repositório de skills para OpenCode.",
      stars: typeof repo.stargazers_count === "number" && Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : 0,
      repositoryUrl: url.href,
    }];
  });
}

/** Topics that mark a repository as a skills collection; each is searched separately because GitHub has no OR for topics. */
export const SKILL_TOPICS = ["opencode-skills", "agent-skills"] as const;

/** Merges per-topic results: dedupe by repository, most starred first. */
export function mergeSkillResults(lists: SkillCatalogEntry[][], limit = 15): SkillCatalogEntry[] {
  const byUrl = new Map<string, SkillCatalogEntry>();
  for (const entry of lists.flat()) if (!byUrl.has(entry.repositoryUrl)) byUrl.set(entry.repositoryUrl, entry);
  return [...byUrl.values()].sort((a, b) => b.stars - a.stars).slice(0, limit);
}

/** Turns a failed marketplace response into a message that says what to do (GitHub reports rate limits as 403/429). */
export function marketplaceHttpError(status: number, headers: Headers, now = Date.now()): ProviderRequestError {
  if ((status === 403 || status === 429) && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after"))) {
    const retry = Number(headers.get("retry-after"));
    const reset = Number(headers.get("x-ratelimit-reset"));
    const seconds = Number.isFinite(retry) && headers.has("retry-after") ? retry : Number.isFinite(reset) && reset > 0 ? reset - Math.floor(now / 1000) : 60;
    const minutes = Math.max(1, Math.ceil(Math.min(Math.max(seconds, 0), 3600) / 60));
    return new ProviderRequestError(`O marketplace limitou as buscas. Tente de novo em cerca de ${minutes} min.`);
  }
  return new ProviderRequestError(`O marketplace respondeu HTTP ${status}.`);
}
