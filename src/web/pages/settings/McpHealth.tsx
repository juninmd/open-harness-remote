import { useState } from "react";
import type { McpHealth, McpHealthReport } from "../../../server/mcp-health";
import { api, errorMessage } from "../../app/api";
import { Icon } from "../../app/Icon";
import { objectValue, type BuiltinState } from "./helpers";

const LABEL: Record<McpHealth, { label: string; hint: string; tone: string }> = {
  connected: { label: "Conectado", hint: "", tone: "" },
  auth: { label: "Credencial recusada", hint: "O servidor respondeu, mas negou o acesso. Confira a credencial ou conclua o login OAuth na sessão.", tone: " is-failed" },
  unreachable: { label: "Fora do ar", hint: "A sessão não conseguiu falar com o servidor. Confira o endereço e a liberação de rede em Ambiente.", tone: " is-failed" },
  command: { label: "Comando falhou", hint: "O servidor local não iniciou na sessão. Confira o comando e as variáveis que ele exige.", tone: " is-failed" },
  invalid: { label: "Não é um servidor MCP", hint: "O endereço respondeu, mas não com o protocolo MCP. Confira a URL.", tone: " is-failed" },
  disabled: { label: "Desativado", hint: "", tone: " is-paused" },
  error: { label: "Falhou", hint: "", tone: " is-failed" },
};

/** Servers switched on in the form, whether or not they were saved. */
function expectedServers(servers: string, builtin: BuiltinState): string[] {
  let custom: Record<string, unknown> = {};
  try { custom = objectValue(JSON.parse(servers || "{}")); } catch { /* Saving already reports invalid JSON. */ }
  return [
    ...Object.entries(builtin).filter(([, enabled]) => enabled).map(([id]) => id),
    ...Object.keys(custom).filter(name => objectValue(custom[name]).disabled !== true),
  ];
}

export function McpHealthCheck({ servers, builtin }: { servers: string; builtin: BuiltinState }) {
  const [report, setReport] = useState<McpHealthReport>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      setReport(await api<McpHealthReport>("/api/settings/mcp/test", { method: "POST" }));
    } catch (failure) {
      setReport(undefined);
      setError(errorMessage(failure, "Não foi possível testar os servidores MCP."));
    } finally {
      setBusy(false);
    }
  };
  const known = new Set(report?.servers.map(server => server.name));
  const missing = report ? [...new Set(expectedServers(servers, builtin))].filter(name => !known.has(name)) : [];
  return (
    <div id="mcp-health">
      <div className="quota-header">
        <h3>Conexão dos servidores</h3>
        <button id="mcp-test" type="button" className="button ghost small" disabled={busy} onClick={() => void run()}>
          <Icon name={busy ? "loader" : "refresh-cw"} className={busy ? "icon spin" : "icon"} />{busy ? "Testando…" : "Testar conexão"}
        </button>
      </div>
      <p id="mcp-health-status" className="provider-status" role={error ? "alert" : "status"}>
        {error || (busy ? "Testando a partir de uma sessão em execução…"
          : report ? `Testado de dentro da sessão “${report.session.title}”.${report.servers.length ? "" : " Ela não tem servidores MCP."}`
            : "O teste roda em uma sessão em execução, com a rede e as credenciais que o agente usa.")}
      </p>
      {report && (
        <div className="catalog-list" aria-label="Resultado do teste de MCP">
          {report.servers.map(server => {
            const { label, hint, tone } = LABEL[server.health];
            return (
              <article key={server.name} className="catalog-item" data-mcp-health={server.health}>
                <div>
                  <strong>{server.name}</strong>
                  <small className="catalog-meta"><span className={`routine-status${tone}`}>{label}</span></small>
                  {hint && <small>{hint}</small>}
                  {server.detail && <small className="catalog-meta">{server.detail}</small>}
                </div>
              </article>
            );
          })}
          {missing.map(name => (
            <article key={name} className="catalog-item" data-mcp-health="missing">
              <div>
                <strong>{name}</strong>
                <small className="catalog-meta"><span className="routine-status is-paused">Ainda não chegou à sessão</span></small>
                <small>Salve as configurações e retome a sessão para testar este servidor.</small>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
