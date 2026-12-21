import { useState } from "react";
import { errorMessage, postJson } from "../../app/api";
import { parsedObject } from "./helpers";

export type CompanyMcp = { id: string; title: string; description: string; category: string; url: string; auth: "none" | "bearer" | "oauth"; risk: "low" | "medium" | "high"; note: string };
export type CompanyCatalog = { policy: "open" | "curated"; items: CompanyMcp[]; configured: Record<string, boolean> };

const RISK = { low: "Risco baixo", medium: "Risco médio", high: "Risco alto" } as const;
const AUTH = { none: "Sem credencial", bearer: "Chave de API pessoal", oauth: "OAuth interativo (não validado no pod)" } as const;

/** MCP servers the company approved. A personal key is stored encrypted on the server and never written into the JSON below. */
export function CompanyMcps({ catalog, servers, setServers, reload }: {
  catalog: CompanyCatalog; servers: string; setServers: (value: string) => void; reload: () => Promise<void>;
}) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const added = (item: CompanyMcp) => {
    try { return Object.values(parsedObject(servers, "Servidores MCP")).some(server => (server as { url?: string })?.url === item.url); } catch { return false; }
  };
  const add = (item: CompanyMcp) => {
    try {
      const parsed = parsedObject(servers, "Servidores MCP");
      const existing = parsed[item.id] as { url?: string } | undefined;
      if (existing && existing.url !== item.url) { setStatus(`Já existe um servidor chamado "${item.id}" com outra configuração. Renomeie ou remova esse servidor antes de adicionar o do catálogo.`); return; }
      parsed[item.id] = { type: "remote", url: item.url };
      setServers(JSON.stringify(parsed, null, 2));
      setStatus(`${item.title} adicionado. Salve as configurações para aplicar nas próximas sessões.`);
    } catch (failure) { setStatus(errorMessage(failure)); }
  };
  const saveKey = async (item: CompanyMcp, token: string) => {
    try {
      await postJson("/api/settings/providers", { mcpTokens: { [item.id]: token } });
      setKeys(current => ({ ...current, [item.id]: "" }));
      setStatus(token ? `Chave de ${item.title} salva.` : `Chave de ${item.title} removida.`);
      await reload();
    } catch (failure) { setStatus(errorMessage(failure)); }
  };
  if (!catalog.items.length) return null;
  return (
    <>
      <h3>Recomendados pela empresa</h3>
      <p id="company-mcp-note" className="provider-status">
        {catalog.policy === "curated" ? "O administrador limitou os MCPs a esta lista." : "Aprovados pelo administrador; você ainda pode pesquisar no registro oficial."}
      </p>
      <div id="company-mcps" className="catalog-list">
        {catalog.items.map(item => (
          <article key={item.id} className="catalog-item" data-company-mcp={item.id}>
            <div>
              <strong>{item.title}</strong>
              <small>{item.description}</small>
              <small className="catalog-meta">{item.category} · {RISK[item.risk]} · {AUTH[item.auth]}</small>
              {item.note && <small>{item.note}</small>}
              {item.auth === "bearer" && (
                <div className="catalog-search company-key">
                  <input type="password" autoComplete="off" maxLength={4096} aria-label={`Chave de API de ${item.title}`}
                    placeholder={Object.hasOwn(catalog.configured, item.id) ? "Chave salva — digite para trocar" : "Cole sua chave de API"}
                    value={keys[item.id] ?? ""} onChange={event => setKeys(current => ({ ...current, [item.id]: event.target.value }))} />
                  <button type="button" className="button ghost small" disabled={!(keys[item.id] ?? "").trim()} aria-label={`Salvar chave de ${item.title}`} onClick={() => void saveKey(item, (keys[item.id] ?? "").trim())}>Salvar chave</button>
                  {Object.hasOwn(catalog.configured, item.id) && <button type="button" className="button ghost small" aria-label={`Remover chave de ${item.title}`} onClick={() => void saveKey(item, "")}>Remover chave</button>}
                </div>
              )}
            </div>
            <button type="button" className="quiet" disabled={added(item)} aria-label={`${added(item) ? "Adicionado" : "Adicionar"}: ${item.title}`} onClick={() => add(item)}>{added(item) ? "Adicionado" : "Adicionar"}</button>
          </article>
        ))}
      </div>
      <p id="company-mcp-status" className="provider-status" role="status">{status}</p>
    </>
  );
}
