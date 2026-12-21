import type { SQL } from "bun";
import type { Audit } from "./audit";
import { apiTokenOwner } from "./auth";
import { McpCatalogError, validateCatalogItem, type McpCatalog } from "./mcp-catalog";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Operator view of a multi-user deployment. It exposes counts and audit rows, never conversations or credentials. */
export class Admin {
  /** `open` is true when authentication is off (local development), where the only user is the operator. */
  constructor(
    private readonly db: SQL,
    private readonly audit: Audit,
    private readonly admins: ReadonlySet<string>,
    private readonly environment: string,
    private readonly open: boolean,
    private readonly mcpCatalog?: McpCatalog,
  ) {}

  isAdmin(owner: string | undefined) {
    return Boolean(owner) && (this.open || owner === apiTokenOwner || this.admins.has(owner!));
  }

  async overview() {
    const [totals] = await this.db<{ occupied: number }[]>`SELECT count(*)::int AS occupied FROM harness_sessions
      WHERE environment_id = ${this.environment} AND state NOT IN ('stopped', 'archived')`;
    const accounts = await this.db<{ owner_id: string; active: number; stopped: number; archived: number }[]>`
      SELECT owner_id,
        count(*) FILTER (WHERE state NOT IN ('stopped', 'archived'))::int AS active,
        count(*) FILTER (WHERE state = 'stopped')::int AS stopped,
        count(*) FILTER (WHERE state = 'archived')::int AS archived
      FROM harness_sessions WHERE environment_id = ${this.environment}
      GROUP BY owner_id ORDER BY active DESC, owner_id LIMIT 500`;
    const [environment] = await this.db<{ capacity: number }[]>`SELECT capacity FROM harness_environments WHERE id = ${this.environment}`;
    return { capacity: environment?.capacity ?? 0, occupied: totals?.occupied ?? 0, accounts };
  }

  /** Ends every browser login of an account; it signs in again only if the IdP and the allowlist still accept it. */
  async revokeLogins(owner: string) {
    const rows = await this.db<{ token_hash: string }[]>`DELETE FROM harness_logins WHERE owner_id = ${owner} RETURNING token_hash`;
    return rows.length;
  }

  async handle(request: Request, url: URL, owner: string | undefined): Promise<Response | undefined> {
    if (!url.pathname.startsWith("/api/admin/")) return undefined;
    if (!owner) return json({ error: "Entre para continuar." }, 401);
    if (!this.isAdmin(owner)) return json({ error: "Acesso restrito a administradores." }, 403);
    if (request.method === "GET" && url.pathname === "/api/admin/overview") return json(await this.overview());
    if (request.method === "GET" && url.pathname === "/api/admin/audit") {
      const before = url.searchParams.get("before");
      if (before !== null && !/^\d{1,15}$/.test(before)) return json({ error: "Cursor inválido." }, 400);
      return json(await this.audit.list(Number(url.searchParams.get("limit") ?? 50), before === null ? undefined : Number(before)));
    }
    if (request.method === "POST" && url.pathname === "/api/admin/accounts/revoke") {
      const body: unknown = await request.json().catch(() => null);
      const target = body && typeof body === "object" && "owner" in body && typeof body.owner === "string" ? body.owner.trim() : "";
      if (!/^(github|google|oidc):[^\s\x00-\x1f]{1,512}$/.test(target)) return json({ error: "Informe a conta, por exemplo github:123." }, 400);
      const revoked = await this.revokeLogins(target);
      await this.audit.record(owner, "admin.revoke-logins", target, { revoked });
      return json({ revoked });
    }
    const mcpEntry = /^\/api\/admin\/mcp-catalog(?:\/([^/]+))?$/.exec(url.pathname);
    if (mcpEntry && this.mcpCatalog) {
      try { return await this.handleMcpCatalog(request, owner, mcpEntry[1], this.mcpCatalog); }
      catch (error) {
        if (error instanceof McpCatalogError) return json({ error: error.message }, error.status);
        throw error;
      }
    }
    return json({ error: "Not found" }, 404);
  }

  private async handleMcpCatalog(request: Request, owner: string, id: string | undefined, catalog: McpCatalog) {
    if (!id && request.method === "GET") return json({ policy: catalog.policy, items: await catalog.list(true) });
    if (!id) return json({ error: "Not found" }, 404);
    if (request.method === "PUT") {
      const item = validateCatalogItem(id, await request.json().catch(() => null));
      await catalog.upsert(item, owner);
      await this.audit.record(owner, "admin.mcp-catalog.upsert", id, { url: item.url, enabled: item.enabled, auth: item.auth });
      return json(item);
    }
    if (request.method === "DELETE") {
      if (!(await catalog.remove(id))) return json({ error: "MCP não encontrado no catálogo." }, 404);
      await this.audit.record(owner, "admin.mcp-catalog.delete", id);
      return json({ removed: id });
    }
    return json({ error: "Not found" }, 404);
  }
}
