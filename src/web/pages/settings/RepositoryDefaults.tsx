import { useEffect, useState } from "react";
import type { CustomProviderView } from "../../../server/custom-providers";
import { api, errorMessage } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { loadRepositories, type RepositoryGroups } from "../../app/repositories";
import { useJson } from "../../app/useJson";
import { modelGroups } from "./DefaultModel";

type GoModel = { id: string; name: string };

/** Per-repository default model: new and resumed sessions in that repository start with it. */
export function RepositoryDefaultsSection({ litellmModels, customProviders }: {
  litellmModels: string[];
  customProviders: CustomProviderView[];
}) {
  const go = useJson<{ models: GoModel[] }>("/api/settings/providers/opencode-go/models");
  const [repositories, setRepositories] = useState<RepositoryGroups>({ choices: [], status: "Carregando repositórios…", connectGithub: false });
  const [repository, setRepository] = useState("");
  const [model, setModel] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadRepositories().then(result => { if (!cancelled) setRepositories(result); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!repository) { setModel(""); return; }
    let cancelled = false;
    setLoading(true);
    setMessage(null);
    api<{ defaultModel: string }>(`/api/repository/default?repository=${encodeURIComponent(repository)}`)
      .then(result => { if (!cancelled) setModel(result.defaultModel); })
      .catch(failure => { if (!cancelled) setMessage({ ok: false, text: errorMessage(failure, "Não foi possível ler o padrão do repositório.") }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [repository]);

  const save = async () => {
    if (!repository) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await api<{ defaultModel: string }>("/api/repository/default", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repository, defaultModel: model.trim() || null }),
      });
      setModel(result.defaultModel);
      setMessage({ ok: true, text: result.defaultModel ? `Padrão de ${repository}: ${result.defaultModel}` : "Padrão do repositório removido." });
    } catch (failure) {
      setMessage({ ok: false, text: errorMessage(failure, "Não foi possível salvar o padrão do repositório.") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="repository-defaults" className="settings-card">
      <h2>Modelo padrão por repositório</h2>
      <p>Vale para as próximas sessões novas ou retomadas do repositório e tem prioridade sobre o modelo padrão da conta.</p>
      <ChoiceSelect id="repository-default-repository" label="Repositório" value={repository} onChange={setRepository}
        emptyLabel="Escolher repositório" groups={[{ choices: repositories.choices.map(choice => ({ value: choice.value, label: choice.repo.fullName, description: choice.provider === "github" ? "GitHub" : "GitLab" })) }]}
        placeholder="Buscar repositório" />
      {!repositories.choices.length && <small className="muted">{repositories.status}</small>}
      <ChoiceSelect id="repository-default-model" label="Modelo padrão deste repositório" value={model} onChange={setModel}
        emptyLabel="Usar o modelo padrão da conta"
        groups={modelGroups(go.data?.models ?? [], litellmModels, customProviders)} customLabel="Outro ID de modelo…"
        customProps={{ placeholder: "litellm/openai/gpt-4o-mini ou ollama/llama3.1:8b" }} />
      {loading && <small className="muted">Carregando o padrão atual do repositório…</small>}
      <div className="flex flex-wrap items-center gap-2">
        <button id="save-repository-default" type="button" className="button ghost small" disabled={!repository || loading || saving} onClick={() => void save()}>Salvar padrão do repositório</button>
        {message && <small id="repository-default-status" role={message.ok ? "status" : "alert"} className={message.ok ? "text-accent" : ""}>{message.text}</small>}
      </div>
    </section>
  );
}
