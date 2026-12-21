import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Admin } from "../src/server/admin";
import { Audit } from "../src/server/audit";
import { McpCatalog, SEED_ITEMS } from "../src/server/mcp-catalog";
import { ProviderSettings, validateProviderUpdate } from "../src/server/providers";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const migrations = ["001_initial.sql", "002_auth.sql", "004_provider_settings.sql", "012_audit_log.sql", "013_mcp_catalog.sql"];
const origin = "https://harness.example.test";

async function setup(db: SQL) {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const migration of migrations) await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
  });
}

test.skipIf(!testUrl)("the catalog seeds once, admins manage it, and removals survive a restart", async () => {
  const db = new SQL(testUrl!);
  try {
    await setup(db);
    await db`DELETE FROM harness_mcp_catalog`;
    await db`DELETE FROM harness_mcp_catalog_meta`;
    const catalog = new McpCatalog(db, "curated");
    await catalog.initialize();
    expect((await catalog.list(true)).map(item => item.id).sort()).toEqual(SEED_ITEMS.map(item => item.id).sort());
    expect((await catalog.list()).map(item => item.id)).not.toContain("atlassian");

    const admin = new Admin(db, new Audit(db), new Set(["github:admin"]), "env", false, catalog);
    const call = (method: string, path: string, owner: string, body?: object) =>
      admin.handle(new Request(`${origin}${path}`, { method, body: body ? JSON.stringify(body) : undefined }), new URL(`${origin}${path}`), owner);
    const entry = { title: "Grafana", description: "Painéis e dados", category: "Observabilidade", url: "https://mcp.grafana.com/mcp", auth: "bearer", risk: "medium" };
    expect((await call("PUT", "/api/admin/mcp-catalog/grafana", "github:2", entry))!.status).toBe(403);
    expect((await call("PUT", "/api/admin/mcp-catalog/grafana", "github:admin", { ...entry, url: "http://mcp.grafana.com/mcp" }))!.status).toBe(400);
    expect((await call("PUT", "/api/admin/mcp-catalog/grafana", "github:admin", entry))!.status).toBe(200);
    expect((await call("GET", "/api/admin/mcp-catalog", "github:admin"))!.status).toBe(200);
    expect((await catalog.list()).map(item => item.id)).toContain("grafana");
    expect((await call("DELETE", "/api/admin/mcp-catalog/linear", "github:admin"))!.status).toBe(200);
    expect((await call("DELETE", "/api/admin/mcp-catalog/linear", "github:admin"))!.status).toBe(404);
    await new McpCatalog(db, "curated").initialize();
    expect((await catalog.list(true)).map(item => item.id)).not.toContain("linear");
    await db`DELETE FROM harness_mcp_catalog`;
    await new McpCatalog(db, "curated").initialize();
    expect(await catalog.list(true)).toEqual([]);
    expect((await call("PUT", "/api/admin/mcp-catalog/grafana", "github:admin", { ...entry, enabled: "false" }))!.status).toBe(400);
    const [{ count }] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_audit_log WHERE owner_id = 'github:admin' AND action LIKE 'admin.mcp-catalog.%'`;
    expect(count).toBe(2);
  } finally {
    await db`DELETE FROM harness_mcp_catalog`;
    await db`DELETE FROM harness_audit_log WHERE owner_id = 'github:admin'`;
    await db.close();
  }
});

test.skipIf(!testUrl)("a user's MCP key is stored encrypted, masked in the API view and reaches the pod only as an env value", async () => {
  const db = new SQL(testUrl!);
  const owner = `mcp-test-${crypto.randomUUID()}`;
  const key = "lin_api_fixture_private_key_never_in_config";
  try {
    await setup(db);
    await db`DELETE FROM harness_mcp_catalog`;
    await db`DELETE FROM harness_mcp_catalog_meta`;
    const catalog = new McpCatalog(db, "curated");
    await catalog.initialize();
    const providers = new ProviderSettings(db, "s".repeat(40));
    providers.mcp = { policy: "curated", items: () => catalog.list() };
    await providers.update(owner, validateProviderUpdate({
      openCodeConfig: JSON.stringify({ mcp: { servers: { linear: { type: "remote", url: "https://mcp.linear.app/mcp/readonly" }, rogue: { type: "remote", url: "https://evil.example.com/mcp" } } } }),
      mcpTokens: { "linear-readonly": key },
    }));
    const view = await providers.publicView(owner);
    expect(view.mcpTokens).toEqual({ "linear-readonly": true });
    expect(JSON.stringify(view)).not.toContain(key);
    const [row] = await db<{ ciphertext: Buffer }[]>`SELECT ciphertext FROM harness_provider_settings WHERE owner_id = ${owner}`;
    expect(Buffer.from(row.ciphertext).toString("utf8")).not.toContain(key);

    const runner = await providers.runnerEnvironment(owner);
    expect(runner!.env.HARNESS_MCP_TOKEN_LINEAR_READONLY).toBe(`Bearer ${key}`);
    const config = JSON.parse(runner!.env.OPENCODE_CONFIG_CONTENT!);
    expect(config.mcp.servers.linear).toEqual({ type: "remote", url: "https://mcp.linear.app/mcp/readonly", oauth: false, headers: { Authorization: "{env:HARNESS_MCP_TOKEN_LINEAR_READONLY}" } });
    expect(config.mcp.servers.rogue).toBeUndefined();
    expect(runner!.env.OPENCODE_CONFIG_CONTENT).not.toContain(key);

    await providers.update(owner, validateProviderUpdate({ mcpTokens: { "linear-readonly": "" } }));
    expect((await providers.publicView(owner)).mcpTokens).toEqual({});
    const withoutKey = JSON.parse((await providers.runnerEnvironment(owner))!.env.OPENCODE_CONFIG_CONTENT!);
    expect(withoutKey.mcp.servers.linear.disabled).toBe(true);
    expect(() => validateProviderUpdate({ mcpTokens: { "linear-readonly": "a\r\nX-Evil: 1" } })).toThrow();
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db`DELETE FROM harness_mcp_catalog`;
    await db.close();
  }
});
