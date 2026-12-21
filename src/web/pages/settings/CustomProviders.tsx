import { plural } from "../../app/format";
import { useState } from "react";
import type { CustomProviderView } from "../../../server/custom-providers";
import { api, errorMessage, postJson } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { Icon } from "../../app/Icon";
import {
  AUTH_LABELS,
  EMPTY_CUSTOM_PROVIDER,
  SECRET_LABELS,
  toCustomProviderDraft,
  toCustomProviderInput,
  type AuthType,
  type CustomProviderDraft,
} from "./custom-provider-draft";

const AUTH_CHOICES = (Object.keys(AUTH_LABELS) as AuthType[]).map(value => ({ value, label: AUTH_LABELS[value] }));

/** Settings → Providers: OpenAI-compatible gateways (LiteLLM, vLLM, Ollama) with their own auth. */
export function CustomProvidersSection({ providers, onChange }: {
  providers: CustomProviderView[];
  onChange: (providers: CustomProviderView[]) => void;
}) {
  const [draft, setDraft] = useState<CustomProviderDraft | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = async () => {
    const result = await api<{ providers: CustomProviderView[] }>("/api/providers/custom");
    onChange(result.providers);
    return result.providers;
  };
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try { setMessage({ ok: true, text: await work() }); }
    catch (failure) { setMessage({ ok: false, text: errorMessage(failure, "Não foi possível concluir a operação.") }); }
    finally { setBusy(false); }
  };
  const set = (patch: Partial<CustomProviderDraft>) => draft && setDraft({ ...draft, ...patch });

  return (
    <section id="custom-providers-settings" className="settings-card" aria-labelledby="custom-providers-title">
      <div className="quota-header">
        <h2 id="custom-providers-title">Provedores customizados</h2>
        {!draft && (
          <span className="flex flex-wrap gap-2">
            <button id="add-custom-provider" type="button" className="button ghost small" onClick={() => { setDraft({ ...EMPTY_CUSTOM_PROVIDER }); setEditing(false); setMessage(null); }}>
              <Icon name="plus" />Adicionar provedor
            </button>
            <button id="add-litellm-header-provider" type="button" className="button ghost small" onClick={() => {
              setDraft({ ...EMPTY_CUSTOM_PROVIDER, id: "litellm-corp", name: "LiteLLM corporativo", authType: "header", headerName: "x-litellm-api-key" });
              setEditing(false);
              setMessage(null);
            }}>Modelo LiteLLM com header</button>
          </span>
        )}
      </div>
      <p>Gateways compatíveis com OpenAI (LiteLLM, vLLM, Ollama, proxy interno) com a autenticação que eles pedem. Os modelos aparecem como <code>id/modelo</code> no seletor do OpenCode.</p>
      {message && <p id="custom-provider-message" role={message.ok ? "status" : "alert"} className={message.ok ? "provider-status is-ok" : ""}>{message.text}</p>}
      {providers.length > 0 && (
        <ul id="custom-provider-list" className="m-0 grid list-none gap-2 p-0">
          {providers.map(provider => (
            <li key={provider.id} className="flex flex-wrap items-start gap-2 rounded-[0.8rem] border border-line px-3 py-2">
              <span className={`status-dot ${provider.enabled ? "tone-live" : "tone-error"}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <strong>{provider.name} <code>{provider.id}/…</code></strong>
                <small className="block text-fg-muted">
                  {provider.baseUrl} · {AUTH_LABELS[provider.auth.type]}
                  {provider.auth.type !== "none" && !provider.secretSet ? " · segredo pendente" : ""}
                  {provider.models.length ? ` · ${provider.models.join(", ")}` : ""}
                </small>
              </div>
              <span className="flex flex-wrap gap-1">
                <button type="button" className="button ghost small" disabled={busy} onClick={() => void run(async () => {
                  const result = await postJson<{ ok: boolean; models: string[]; error?: string }>(`/api/providers/custom/${encodeURIComponent(provider.id)}/test`, {});
                  if (!result.ok) throw new Error(`${provider.name}: ${result.error ?? "falha ao conectar"}`);
                  return `${provider.name} conectado · ${plural(result.models.length, "modelo", "modelos")}: ${result.models.slice(0, 8).join(", ") || "nenhum modelo retornado"}`;
                })}><Icon name="refresh-cw" />Testar</button>
                <button type="button" className="button ghost small" disabled={busy} onClick={() => { setDraft(toCustomProviderDraft(provider)); setEditing(true); setMessage(null); }}>Editar</button>
                <button type="button" className="button ghost small" disabled={busy} aria-label={`Remover ${provider.name}`} onClick={() => void run(async () => {
                  await api(`/api/providers/custom/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
                  await reload();
                  if (draft?.id === provider.id) { setDraft(null); setEditing(false); }
                  return `${provider.name} removido.`;
                })}>Remover</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!providers.length && !draft && <p id="custom-provider-empty" className="muted">Nenhum provedor customizado cadastrado.</p>}
      {draft && (
        <div id="custom-provider-editor" className="grid gap-2" aria-label="Provedor customizado">
          <label htmlFor="custom-provider-name">Nome</label>
          <input id="custom-provider-name" required maxLength={64} value={draft.name} onChange={event => set({ name: event.target.value })} />
          <label htmlFor="custom-provider-id">Id (prefixo dos modelos)</label>
          <input id="custom-provider-id" required pattern="[a-z][a-z0-9-]{1,31}" readOnly={editing} maxLength={32}
            value={draft.id} onChange={event => set({ id: event.target.value.toLowerCase() })} placeholder="litellm-corp" />
          <label htmlFor="custom-provider-url">URL base (OpenAI-compatible, inclua /v1 quando o gateway exigir)</label>
          <input id="custom-provider-url" required type="url" inputMode="url" maxLength={512} value={draft.baseUrl}
            onChange={event => set({ baseUrl: event.target.value })} placeholder="https://litellm.empresa.com/v1" />
          <ChoiceSelect id="custom-provider-auth" label="Autenticação" value={draft.authType}
            onChange={value => set({ authType: value as AuthType })} groups={[{ choices: AUTH_CHOICES }]} />
          {draft.authType === "header" && (
            <>
              <label htmlFor="custom-provider-header">Nome do header</label>
              <input id="custom-provider-header" required maxLength={64} value={draft.headerName}
                onChange={event => set({ headerName: event.target.value })} placeholder="x-litellm-api-key" />
              <label htmlFor="custom-provider-prefix">Prefixo do valor (opcional)</label>
              <input id="custom-provider-prefix" maxLength={32} value={draft.prefix}
                onChange={event => set({ prefix: event.target.value })} placeholder="Basic " />
            </>
          )}
          {draft.authType === "oauth2" && (
            <>
              <label htmlFor="custom-provider-token-url">URL do token</label>
              <input id="custom-provider-token-url" required type="url" maxLength={512} value={draft.tokenUrl}
                onChange={event => set({ tokenUrl: event.target.value })} placeholder="https://sso.empresa.com/oauth2/token" />
              <label htmlFor="custom-provider-client-id">Client id</label>
              <input id="custom-provider-client-id" required maxLength={256} value={draft.clientId}
                onChange={event => set({ clientId: event.target.value })} />
              <label htmlFor="custom-provider-scope">Escopo (opcional)</label>
              <input id="custom-provider-scope" maxLength={512} value={draft.scope}
                onChange={event => set({ scope: event.target.value })} />
            </>
          )}
          {draft.authType !== "none" && (
            <>
              <label htmlFor="custom-provider-secret">{SECRET_LABELS[draft.authType]}</label>
              <input id="custom-provider-secret" type="password" autoComplete="new-password" maxLength={8192} value={draft.secret}
                onChange={event => set({ secret: event.target.value })}
                placeholder={editing ? "Configurado · digite para substituir" : "Fica cifrado no servidor"} />
            </>
          )}
          <label htmlFor="custom-provider-headers">Headers extras (um por linha, Nome: valor)</label>
          <textarea id="custom-provider-headers" rows={2} spellCheck={false} value={draft.headers}
            onChange={event => set({ headers: event.target.value })} placeholder="x-tenant: acme" />
          <label htmlFor="custom-provider-models">Modelos fixos (opcional, separados por vírgula)</label>
          <input id="custom-provider-models" value={draft.models} onChange={event => set({ models: event.target.value })} placeholder="llama3.1:8b, qwen2.5-coder" />
          <label className="check-row">
            <input id="custom-provider-enabled" type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} /> Ativo
          </label>
          <span className="flex flex-wrap gap-2">
            <button id="save-custom-provider" type="button" className="button primary small" disabled={busy} onClick={() => void run(async () => {
              await api(`/api/providers/custom/${encodeURIComponent(draft.id.trim())}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(toCustomProviderInput(draft)),
              });
              setDraft(null);
              setEditing(false);
              await reload();
              return "Provedor salvo. Ele vale a partir da próxima sessão ou retomada.";
            })}><Icon name="check" />Salvar provedor</button>
            <button id="cancel-custom-provider" type="button" className="button ghost small" disabled={busy} onClick={() => { setDraft(null); setEditing(false); setMessage(null); }}>Cancelar</button>
          </span>
        </div>
      )}
    </section>
  );
}
