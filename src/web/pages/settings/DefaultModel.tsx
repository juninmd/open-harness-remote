import type { CustomProviderView } from "../../../server/custom-providers";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import type { ChoiceGroup } from "../../app/choices";
import { useJson } from "../../app/useJson";

type GoModel = { id: string; name: string };

/** LiteLLM ids are stored bare (`openai/gpt-4o-mini`) but the default model needs the `litellm/` provider prefix. */
export function litellmChoice(model: string): string {
  return model.startsWith("litellm/") ? model : `litellm/${model}`;
}

export function modelGroups(go: GoModel[], litellm: string[], customProviders: CustomProviderView[] = []): ChoiceGroup[] {
  const groups: ChoiceGroup[] = [];
  if (go.length) groups.push({ label: "OpenCode Go", choices: go.map(model => ({ value: model.id, label: model.name })) });
  if (litellm.length) groups.push({ label: "LiteLLM", choices: litellm.map(model => ({ value: litellmChoice(model) })) });
  for (const provider of customProviders) {
    if (!provider.enabled || !provider.models.length) continue;
    groups.push({
      label: provider.name,
      choices: provider.models.map(model => ({ value: `${provider.id}/${model}`, label: model, description: provider.name })),
    });
  }
  return groups;
}

export function DefaultModelSection({ value, onChange, litellmModels, customProviders = [] }: {
  value: string;
  onChange: (value: string) => void;
  litellmModels: string[];
  customProviders?: CustomProviderView[];
}) {
  const go = useJson<{ models: GoModel[] }>("/api/settings/providers/opencode-go/models");
  return (
    <section id="model-settings" className="settings-card">
      <h2>Modelo padrão</h2>
      <ChoiceSelect id="default-model" label="Modelo usado nas sessões novas" value={value} onChange={onChange} emptyLabel="Escolher pela TUI (sem padrão)"
        groups={modelGroups(go.data?.models ?? [], litellmModels, customProviders)} customLabel="Outro ID de modelo…"
        customProps={{ placeholder: "opencode-go/kimi-k2.5, litellm/openai/gpt-4o-mini ou ollama/llama3.1:8b" }} />
      {value && <small id="default-model-id">{value}</small>}
      <small>{go.loading ? "Carregando modelos do OpenCode Go… " : go.error ? "Não foi possível listar os modelos do OpenCode Go; use “Outro ID”. " : ""}Os modelos LiteLLM vêm da lista marcada na seção LiteLLM e os customizados dos provedores cadastrados acima. A chave e o modelo passam a valer quando a sessão iniciar ou for retomada.</small>
    </section>
  );
}
