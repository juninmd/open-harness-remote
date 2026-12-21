import { plural } from "../../app/format";
import { useEffect, useState } from "react";
import { LANE_STATUSES, type LaneStatus } from "../../../shared/lanes";
import type { LaneSettings } from "../../../server/lanes";
import { api, errorMessage } from "../../app/api";
import { useJson } from "../../app/useJson";
import { Icon } from "../../app/Icon";

const LANE_TITLES: Record<LaneStatus, string> = {
  backlog: "A fazer",
  in_progress: "Em execução",
  blocked: "Aguardando você",
  review: "Em revisão",
  done: "Concluído",
};

/** Settings for board columns <-> GitHub/GitLab issue labels. */
export function LanesSection() {
  const { data, loading, error, reload } = useJson<LaneSettings>("/api/lanes");
  const [enabled, setEnabled] = useState(false);
  const [labels, setLabels] = useState<Record<LaneStatus, string>>({
    backlog: "", in_progress: "", blocked: "", review: "", done: "",
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setLabels(Object.fromEntries(LANE_STATUSES.map((lane) => [lane, data.overrides[lane] ?? ""])) as Record<LaneStatus, string>);
  }, [data]);

  const save = async () => {
    setBusy(true);
    setMessage("");
    setFailure("");
    try {
      await api<LaneSettings>("/api/lanes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, labels }),
      });
      reload();
      setMessage("Configuração de labels salva.");
    } catch (failure) {
      setFailure(errorMessage(failure, "Não foi possível salvar os labels."));
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    setBusy(true);
    setMessage("");
    setFailure("");
    try {
      await api<LaneSettings>("/api/lanes/sync", { method: "POST" });
      reload();
      setMessage("Sincronização executada.");
    } catch (failure) {
      setFailure(errorMessage(failure, "Não foi possível sincronizar agora."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="lanes-settings" className="settings-card">
      <div className="quota-header">
        <h2>Quadro e issues</h2>
        <button id="lanes-sync" type="button" className="button ghost small" disabled={busy || !data?.enabled} onClick={() => void sync()}>
          <Icon name="refresh-cw" />Sincronizar agora
        </button>
      </div>
      <p>As colunas do <a href="/board">quadro</a> viram labels de issues abertas no GitHub (<code>status:review</code>) ou GitLab (<code>status::review</code>). Mover um card relabela a issue e relabelar a issue move o card; nada aqui inicia agentes.</p>
      <p id="lanes-status" className="provider-status" role="status">
        {loading ? "Carregando configuração de labels…" : data?.enabled
          ? data.status.repos.length
            ? `Sync ativo · ${data.status.repos.filter((repo) => repo.ok).length}/${data.status.repos.length} repositórios ok${data.status.lastSyncAt ? ` · último ${new Date(data.status.lastSyncAt).toLocaleString("pt-BR")}` : ""}`
            : "Sync ativo; aguardando a primeira sincronização."
          : "Sync desativado: nenhum label será escrito nas issues."}
      </p>
      <label className="check-row">
        <input id="lanes-enabled" type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Sincronizar colunas do quadro com labels de issues
      </label>
      <div className="lanes-grid">
        {LANE_STATUSES.map((lane) => (
          <label key={lane} htmlFor={`lane-label-${lane}`}>
            {LANE_TITLES[lane]}
            <input
              id={`lane-label-${lane}`}
              type="text"
              maxLength={50}
              placeholder={`Padrão: ${data?.defaults.github[lane] ?? ""} / ${data?.defaults.gitlab[lane] ?? ""}`}
              value={labels[lane]}
              onChange={(event) => setLabels((current) => ({ ...current, [lane]: event.target.value }))}
            />
          </label>
        ))}
      </div>
      <small>Deixe em branco para usar o label padrão de cada provedor. Issues abertas com um label de coluna viram sessões paradas no quadro (sem iniciar executor); arquivar a sessão remove os labels e impede reimportação.</small>
      {data && data.status.repos.some((repo) => !repo.ok) && (
        <ul className="lanes-repo-status" aria-label="Status da sincronização por repositório">
          {data.status.repos.map((repo) => (
            <li key={repo.repository}>
              <strong>{repo.name}</strong>: {repo.ok ? `${plural(repo.linked, "issue", "issues")}, ${repo.pushed} push, ${repo.pulled} pull, ${plural(repo.imported, "importada", "importadas")}` : repo.error}
            </li>
          ))}
        </ul>
      )}
      <p id="lanes-message" role="status" hidden={!message}>{message}</p>
      <p id="lanes-error" role="alert" hidden={!failure && !error}>{failure || error}</p>
      <button id="lanes-save" type="button" className="button primary small" disabled={busy || loading} onClick={() => void save()}>
        <Icon name="check" />Salvar labels
      </button>
    </section>
  );
}
