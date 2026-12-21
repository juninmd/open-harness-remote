import type { SQL } from "bun";

export type McpPolicy = "open" | "curated";
export type McpAuth = "none" | "bearer" | "oauth";
export type McpCatalogItem = {
  id: string; title: string; description: string; category: string; url: string; auth: McpAuth;
  headerName: string; headerPrefix: string; risk: "low" | "medium" | "high"; note: string; enabled: boolean;
};

export class McpCatalogError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Only entries whose endpoint and API-key flow were checked against the vendor documentation start enabled. */
export const SEED_ITEMS: McpCatalogItem[] = [
  { id: "linear-readonly", title: "Linear (somente leitura)", description: "Consulta issues, projetos e documentos do Linear sem poder alterar nada.", category: "Tarefas", url: "https://mcp.linear.app/mcp/readonly", auth: "bearer", headerName: "Authorization", headerPrefix: "Bearer ", risk: "low", note: "Use uma chave de API do Linear criada só com a permissão Read.", enabled: true },
  { id: "linear", title: "Linear (leitura e escrita)", description: "Cria e atualiza issues, projetos e comentários no Linear.", category: "Tarefas", url: "https://mcp.linear.app/mcp", auth: "bearer", headerName: "Authorization", headerPrefix: "Bearer ", risk: "medium", note: "A chave de API dá ao agente as mesmas permissões que você tem no Linear.", enabled: true },
  { id: "atlassian", title: "Atlassian (Jira e Confluence)", description: "Busca e gerencia trabalho no Jira e no Confluence.", category: "Tarefas", url: "https://mcp.atlassian.com/v2/mcp", auth: "oauth", headerName: "Authorization", headerPrefix: "Bearer ", risk: "medium", note: "Usa OAuth interativo, que não foi validado dentro do pod. Ative só depois de testar com um piloto.", enabled: false },
];

const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const headerNamePattern = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const text = (value: unknown, max: number, label: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new McpCatalogError(400, `${label} é obrigatório e deve ter até ${max} caracteres.`);
  }
  return value.trim();
};

/** Normalizes an admin-supplied entry; throws a 400 error that names the field to fix. */
function enabledFlag(value: unknown) {
  if (value === undefined) return true;
  if (typeof value !== "boolean") throw new McpCatalogError(400, "enabled deve ser true ou false.");
  return value;
}

export function validateCatalogItem(id: string, input: unknown): McpCatalogItem {
  if (!idPattern.test(id)) throw new McpCatalogError(400, "O id deve ter até 40 caracteres: letras minúsculas, números e hífen.");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new McpCatalogError(400, "Informe o MCP como um objeto JSON.");
  const value = input as Record<string, unknown>;
  let url: URL;
  try { url = new URL(String(value.url)); } catch { throw new McpCatalogError(400, "A URL do MCP é inválida."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href.includes("{")) {
    throw new McpCatalogError(400, "A URL do MCP deve ser HTTPS, sem credenciais, query ou fragmento.");
  }
  if (!["none", "bearer", "oauth"].includes(String(value.auth))) throw new McpCatalogError(400, "auth deve ser none, bearer ou oauth.");
  if (!["low", "medium", "high"].includes(String(value.risk))) throw new McpCatalogError(400, "risk deve ser low, medium ou high.");
  const headerName = value.headerName === undefined ? "Authorization" : String(value.headerName);
  if (!headerNamePattern.test(headerName)) throw new McpCatalogError(400, "headerName é inválido.");
  const headerPrefix = value.headerPrefix === undefined ? "Bearer " : String(value.headerPrefix);
  if (headerPrefix.length > 20 || /[\u0000-\u001f]/.test(headerPrefix)) throw new McpCatalogError(400, "headerPrefix é inválido.");
  return {
    id, title: text(value.title, 80, "title"), description: text(value.description, 300, "description"), category: text(value.category, 40, "category"),
    url: url.href, auth: value.auth as McpAuth, headerName, headerPrefix, risk: value.risk as McpCatalogItem["risk"],
    note: value.note === undefined || value.note === "" ? "" : text(value.note, 300, "note"), enabled: enabledFlag(value.enabled),
  };
}

type Row = { id: string; title: string; description: string; category: string; url: string; auth: McpAuth; header_name: string; header_prefix: string; risk: McpCatalogItem["risk"]; note: string; enabled: boolean };
const toItem = (row: Row): McpCatalogItem => ({ id: row.id, title: row.title, description: row.description, category: row.category, url: row.url, auth: row.auth, headerName: row.header_name, headerPrefix: row.header_prefix, risk: row.risk, note: row.note, enabled: row.enabled });

export class McpCatalog {
  constructor(private readonly db: SQL, readonly policy: McpPolicy = "open") {}

  /** Seeds an empty catalog once; later admin removals stay removed. */
  async initialize() {
    await this.db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321927)`;
      const [{ seeded }] = await tx<{ seeded: boolean }[]>`SELECT EXISTS (SELECT 1 FROM harness_mcp_catalog_meta WHERE key = 'seeded') AS seeded`;
      if (seeded) return;
      await tx`INSERT INTO harness_mcp_catalog_meta (key) VALUES ('seeded')`;
      const [{ count }] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_mcp_catalog`;
      if (count) return;
      for (const item of SEED_ITEMS) {
        await tx`INSERT INTO harness_mcp_catalog (id, title, description, category, url, auth, header_name, header_prefix, risk, note, enabled)
          VALUES (${item.id}, ${item.title}, ${item.description}, ${item.category}, ${item.url}, ${item.auth}, ${item.headerName}, ${item.headerPrefix}, ${item.risk}, ${item.note}, ${item.enabled})`;
      }
    });
  }

  async list(includeDisabled = false): Promise<McpCatalogItem[]> {
    const rows = await this.db<Row[]>`SELECT id, title, description, category, url, auth, header_name, header_prefix, risk, note, enabled
      FROM harness_mcp_catalog WHERE enabled OR ${includeDisabled} ORDER BY category, title LIMIT 200`;
    return rows.map(toItem);
  }

  async upsert(item: McpCatalogItem, actor: string) {
    await this.db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321927)`;
      const [{ count }] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_mcp_catalog WHERE id <> ${item.id}`;
      if (count >= 200) throw new McpCatalogError(409, "O catálogo comporta até 200 MCPs.");
      await tx`INSERT INTO harness_mcp_catalog (id, title, description, category, url, auth, header_name, header_prefix, risk, note, enabled, updated_by)
        VALUES (${item.id}, ${item.title}, ${item.description}, ${item.category}, ${item.url}, ${item.auth}, ${item.headerName}, ${item.headerPrefix}, ${item.risk}, ${item.note}, ${item.enabled}, ${actor})
        ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description, category = EXCLUDED.category, url = EXCLUDED.url,
          auth = EXCLUDED.auth, header_name = EXCLUDED.header_name, header_prefix = EXCLUDED.header_prefix, risk = EXCLUDED.risk, note = EXCLUDED.note,
          enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    });
  }

  async remove(id: string) {
    const rows = await this.db<{ id: string }[]>`DELETE FROM harness_mcp_catalog WHERE id = ${id} RETURNING id`;
    return rows.length > 0;
  }
}
