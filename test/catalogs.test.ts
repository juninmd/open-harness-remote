import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mergeSkillResults, marketplaceHttpError, parseMcpCatalog, parsePluginCatalog, parseSkillCatalog } from "../src/server/catalogs";

// Trimmed copies of real responses (registry.modelcontextprotocol.io, registry.npmjs.org, api.github.com), so a format change upstream breaks here.
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/catalogs/${name}`, import.meta.url), "utf8"));

test("keeps only MCP servers that expose an https streamable-http remote and flags secret headers", () => {
  const servers = parseMcpCatalog(fixture("mcp-registry.json"));
  expect(servers.map(server => server.name)).toEqual([
    "ai.agentapigate/github-huggingface-arxiv-papers-repos-search-api-mcp",
    "ai.smithery/Hint-Services-obsidian-github-mcp",
  ]);
  expect(servers[0]!.remotes).toEqual([{ url: "https://mcp.agentapigate.ai/mcp", requiresSecret: false }]);
  expect(servers[1]!.remotes[0]!.requiresSecret).toBe(true);
});

test("rejects MCP remotes that are insecure, templated, credentialed or inactive", () => {
  const remote = (url: string, type = "streamable-http") => ({ type, url });
  const row = (remotes: unknown[], status = "active") => ({
    server: { name: "acme/x", description: "d", version: "1.0.0", remotes },
    _meta: { "io.modelcontextprotocol.registry/official": { status } },
  });
  const servers = parseMcpCatalog({ servers: [
    row([remote("http://insecure.example/mcp")]),
    row([remote("https://{tenant}.example/mcp")]),
    row([remote("https://user:pw@example.com/mcp")]),
    row([remote("https://example.com/mcp?token=1")]),
    row([remote("https://example.com/sse", "sse")]),
    row([remote("https://example.com/mcp")], "deprecated"),
    row([remote("https://ok.example/mcp")]),
    null,
  ] });
  expect(servers.map(server => server.remotes[0]!.url)).toEqual(["https://ok.example/mcp"]);
  // An `official` block without a status is not a reason to hide the server.
  expect(parseMcpCatalog({ servers: [{ server: { name: "a/b", description: "d", remotes: [remote("https://ok.example/mcp")] }, _meta: { "io.modelcontextprotocol.registry/official": {} } }] })).toHaveLength(1);
  expect(() => parseMcpCatalog({})).toThrow("resposta inválida");
});

test("parses npm plugin results with weekly downloads as the popularity signal", () => {
  const plugins = parsePluginCatalog(fixture("npm-search.json"));
  expect(plugins).toHaveLength(2);
  expect(plugins[0]).toMatchObject({ name: expect.any(String), version: expect.stringMatching(/^\d/) });
  expect(plugins.every(plugin => plugin.weeklyDownloads > 0)).toBe(true);
  expect(parsePluginCatalog({ objects: [{ package: { name: "p", version: "1.0.0" }, downloads: { weekly: "x" } }, { package: { name: 3 } }, null] }))
    .toEqual([{ name: "p", version: "1.0.0", description: "Plugin OpenCode", publisher: "Desconhecido", weeklyDownloads: 0, repositoryUrl: "" }]);
  expect(() => parsePluginCatalog(null)).toThrow("resposta inválida");
});

test("parses the skills marketplace GitHub search payload defensively", () => {
  const real = parseSkillCatalog(fixture("github-skills.json"));
  expect(real.length).toBeGreaterThan(0);
  expect(real.every(skill => skill.repositoryUrl.startsWith("https://github.com/"))).toBe(true);
  expect(parseSkillCatalog({
    items: [
      { full_name: "acme/opencode-skills", description: "Skills úteis", stargazers_count: 42, html_url: "https://github.com/acme/opencode-skills" },
      { full_name: "evil/repo", html_url: "https://evil.example/repo" },
      { full_name: 7, html_url: "https://github.com/x/y" },
      null,
    ],
  })).toEqual([{ name: "acme/opencode-skills", description: "Skills úteis", stars: 42, repositoryUrl: "https://github.com/acme/opencode-skills" }]);
  expect(() => parseSkillCatalog({})).toThrow("resposta inválida");
});

test("merges per-topic skill results without duplicates, most starred first", () => {
  const skill = (name: string, stars: number) => ({ name, description: "", stars, repositoryUrl: `https://github.com/${name}` });
  const merged = mergeSkillResults([[skill("a/one", 5), skill("a/two", 50)], [skill("a/one", 5), skill("b/three", 500)]]);
  expect(merged.map(entry => entry.name)).toEqual(["b/three", "a/two", "a/one"]);
  expect(mergeSkillResults([[skill("a/one", 1), skill("a/two", 2)]], 1)).toHaveLength(1);
});

test("explains GitHub rate limits instead of a bare HTTP status", () => {
  const now = Date.UTC(2026, 11, 7, 12, 0, 0);
  const limited = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 420) });
  expect(marketplaceHttpError(403, limited, now).message).toContain("cerca de 7 min");
  expect(marketplaceHttpError(429, new Headers({ "retry-after": "30" }), now).message).toContain("cerca de 1 min");
  expect(marketplaceHttpError(403, new Headers(), now).message).toBe("O marketplace respondeu HTTP 403.");
  expect(marketplaceHttpError(500, new Headers(), now).message).toBe("O marketplace respondeu HTTP 500.");
});
