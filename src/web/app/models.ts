import { useEffect, useState } from "react";
import { api } from "./api";

export type ModelState = { loaded: boolean; values: string[]; defaultModel: string | undefined };

/** Splits "provider/model" at the first slash, as the /model endpoint expects. */
export function splitModel(value: string): { providerID: string; modelID: string } | undefined {
  const slash = value.indexOf("/");
  return slash < 1 || slash === value.length - 1 ? undefined : { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) };
}

/** Case-insensitive match of every typed word against the whole "provider/model" id. */
export function filterModels(options: string[], query: string): string[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length ? options.filter(option => terms.every(term => option.toLowerCase().includes(term))) : options;
}

export type ProviderModelView = {
  litellm?: { models?: string[] };
  customProviders?: { id: string; enabled: boolean; models: string[] }[];
  defaultModel?: string;
};

export function modelOptionsFromView(view: ProviderModelView): string[] {
  const values: string[] = [];
  for (const item of view.litellm?.models ?? []) values.push(item.includes("/") && !item.startsWith("litellm/") ? `litellm/${item}` : item);
  for (const provider of view.customProviders ?? []) {
    if (!provider.enabled) continue;
    for (const model of provider.models) values.push(`${provider.id}/${model}`);
  }
  if (view.defaultModel) values.push(view.defaultModel);
  return [...new Set(values)];
}

/** Models configured in Providers (LiteLLM list + custom providers + default model), loaded once `enabled` turns true. */
export function useModelOptions(enabled: boolean): ModelState {
  const [state, setState] = useState<ModelState>({ loaded: false, values: [], defaultModel: undefined });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const view = await api<ProviderModelView>("/api/settings/providers");
        if (!cancelled) setState({ loaded: true, values: modelOptionsFromView(view), defaultModel: view.defaultModel });
      } catch { if (!cancelled) setState(current => ({ ...current, loaded: true })); }
    })();
    return () => { cancelled = true; };
  }, [enabled]);
  return state;
}
