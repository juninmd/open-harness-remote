import { useCallback, useEffect, useState } from "react";
import type { AgentList } from "../../../server/agents";
import { api, errorMessage } from "../../app/api";
import { Icon } from "../../app/Icon";

export type AgentConfig = Record<string, Record<string, unknown>>;

const MODE_LABEL = { primary: "Principal", subagent: "Subagente", all: "Principal ou subagente" } as const;

/** Agents come from the running OpenCode; the user only turns them on or off. */
export function AgentsSection({ config, onChange }: { config: AgentConfig; onChange: (config: AgentConfig) => void }) {
  const [list, setList] = useState<AgentList>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try { setList(await api<AgentList>("/api/settings/agents")); }
    catch (failure) { setError(errorMessage(failure, "Não foi possível ler os agentes do OpenCode.")); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const discovered = list?.agents ?? [];
  const known = new Set(discovered.map(agent => agent.name));
  // Saved configuration for agents OpenCode did not report this time (e.g. from a repository).
  const saved = list ? Object.keys(config).filter(name => !known.has(name)) : [];
  const toggle = (name: string, on: boolean) => {
    const entry = { ...config[name] };
    if (on) delete entry.disabled;
    else entry.disabled = true;
    const next = { ...config };
    if (Object.keys(entry).length) next[name] = entry;
    else delete next[name];
    onChange(next);
  };
  const forget = (name: string) => {
    const next = { ...config };
    delete next[name];
    onChange(next);
  };

  return (
    <section id="agents-settings" className="settings-card">
      <div className="quota-header">
        <h2>Agentes</h2>
        <button id="refresh-agents" type="button" className="button ghost small" disabled={busy} onClick={() => void load()}><Icon name="refresh-cw" />Atualizar</button>
      </div>
      <p>O OpenCode informa os agentes disponíveis. Desative os que você não quer usar; as definições já salvas são preservadas.</p>
      <p id="agents-status" className={`provider-status${list?.live && !error ? " is-ok" : ""}`} role={error ? "alert" : "status"}>
        {error || (!list ? "Consultando o OpenCode…" : list.live ? "Lista lida do OpenCode em execução."
          : list.unreachable ? "O OpenCode em execução não respondeu; mostrando a lista padrão."
            : "Lista padrão do OpenCode. Inicie uma sessão para ler a lista real, com os agentes do repositório.")}
      </p>
      <ul id="agent-list" className="agent-list" role="list">
        {discovered.map(agent => (
          <li key={agent.name}>
            <label className="agent-row">
              <span className="agent-copy">
                <strong>{agent.name}</strong>
                <small id={`agent-${agent.name}-info`}>{MODE_LABEL[agent.mode]}{agent.builtin ? "" : " · personalizado"}{agent.description ? ` · ${agent.description}` : ""}</small>
              </span>
              <input type="checkbox" aria-label={`Ativar o agente ${agent.name}`} aria-describedby={`agent-${agent.name}-info`} checked={config[agent.name]?.disabled !== true} onChange={event => toggle(agent.name, event.target.checked)} />
            </label>
          </li>
        ))}
        {saved.map(name => (
          <li key={name}>
            <div className="agent-row">
              <span className="agent-copy"><strong>{name}</strong><small>Salvo na configuração, não reportado pelo OpenCode agora</small></span>
              <button type="button" className="quiet editor-remove" onClick={() => forget(name)}>Remover</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
