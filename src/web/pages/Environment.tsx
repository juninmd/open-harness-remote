import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errorMessage } from "../app/api";
import { plural } from "../app/format";
import { Icon } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { Shell } from "../app/Shell";
import type { EgressRule, EnvironmentSettingsView } from "../../server/environment-settings";

type EnvDraft = {
  id: string;
  name: string;
  value: string;
  secret: boolean;
  configured: boolean;
};

type EgressDraft = {
  id: string;
  target: string;
  ports: string;
  note: string;
};

function makeId() {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toEnvDrafts(view: EnvironmentSettingsView): EnvDraft[] {
  return view.envVars.map(item => ({
    id: makeId(),
    name: item.name,
    value: item.value ?? "",
    secret: item.secret,
    configured: item.configured,
  }));
}

function toEgressDrafts(rules: EgressRule[]): EgressDraft[] {
  return rules.map(rule => ({
    id: makeId(),
    target: rule.target,
    ports: rule.ports.join(", "),
    note: rule.note,
  }));
}

export function Environment() {
  const [view, setView] = useState<EnvironmentSettingsView>();
  const [envVars, setEnvVars] = useState<EnvDraft[]>([]);
  const [egress, setEgress] = useState<EgressDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [discardUnreadable, setDiscardUnreadable] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const next = await api<EnvironmentSettingsView>("/api/environment-settings");
      setView(next);
      setEnvVars(toEnvDrafts(next));
      setEgress(toEgressDrafts(next.egressAllowlist));
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar as configurações do ambiente."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addEnvVar = () => {
    setEnvVars(current => [...current, { id: makeId(), name: "", value: "", secret: false, configured: false }]);
    setStatus("");
  };

  const updateEnvVar = (id: string, patch: Partial<EnvDraft>) => {
    setEnvVars(current => current.map(row => (row.id === id ? { ...row, ...patch } : row)));
    setStatus("");
  };

  const removeEnvVar = (id: string) => {
    setEnvVars(current => current.filter(row => row.id !== id));
    setStatus("");
  };

  const addEgressRule = () => {
    setEgress(current => [...current, { id: makeId(), target: "", ports: "443", note: "" }]);
    setStatus("");
  };

  const updateEgressRule = (id: string, patch: Partial<EgressDraft>) => {
    setEgress(current => current.map(row => (row.id === id ? { ...row, ...patch } : row)));
    setStatus("");
  };

  const removeEgressRule = (id: string) => {
    setEgress(current => current.filter(row => row.id !== id));
    setStatus("");
  };

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const filled = envVars.filter(row => row.name.trim() || row.value);
      const payload = {
        // A secret answered in a session meanwhile must not be erased by this older list.
        basedOn: view?.updatedAt ?? null,
        // Unreadable variables stay stored until the person replaces or discards them.
        envVars: view?.envVarsUnreadable && !filled.length && !discardUnreadable ? undefined : filled
          .map(row => ({
            name: row.name.trim(),
            value: row.value,
            secret: row.secret,
            keepExisting: row.secret && row.configured && row.value === "",
          })),
        egressAllowlist: egress
          .filter(row => row.target.trim())
          .map(row => ({
            target: row.target.trim(),
            ports: row.ports.trim(),
            note: row.note.trim(),
          })),
      };
      const saved = await api<EnvironmentSettingsView>("/api/environment-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setView(saved);
      setDiscardUnreadable(false);
      setEnvVars(toEnvDrafts(saved));
      setEgress(toEgressDrafts(saved.egressAllowlist));
      setStatus("Configurações do ambiente salvas. Valem para novas sessões e sessões retomadas.");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível salvar as configurações do ambiente."));
    } finally {
      setSaving(false);
    }
  };

  const copyPolicy = async () => {
    if (!view?.networkPolicyYaml) return;
    try {
      await navigator.clipboard.writeText(view.networkPolicyYaml);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Não foi possível copiar o YAML automaticamente.");
    }
  };

  const updatedLabel = view?.updatedAt
    ? new Date(view.updatedAt).toLocaleString("pt-BR")
    : undefined;

  return (
    <Shell
      active="environment"
      eyebrow="Sistema"
      title="Ambiente"
      actions={
        <button id="env-save" type="submit" form="environment-form" className="button primary small" disabled={saving || !view}>
          <Icon name={saving ? "loader" : "check"} className={saving ? "icon spin" : "icon"} />
          <span>{saving ? "Salvando…" : "Salvar ambiente"}</span>
        </button>
      }
    >
      <div className="page-stack env-page">
        <PageHeader
          title="Ambiente"
          meta={updatedLabel ? <span className="page-count">Atualizado {updatedLabel}</span> : undefined}
          description="Gerencie variáveis de ambiente injetadas nas sessões e os endereços liberados para tráfego de saída (egress)."
        />

        <p id="error" role="alert" hidden={!error}>{error}</p>
        <p id="env-status" className="provider-status is-ok" role="status" hidden={!status}>{status}</p>

        {view && !view.encryptionEnabled && (
          <p className="home-reminder" role="note">
            Configure <code>HARNESS_AUTH_SECRET</code> com pelo menos 32 bytes no gerenciador para habilitar o armazenamento cifrado de variáveis de ambiente.
          </p>
        )}

        {view?.envVarsUnreadable && (
          <div id="env-unreadable" className="home-reminder" role="note">
            <p>
              Há variáveis salvas que não podem ser lidas; a chave <code>HARNESS_AUTH_SECRET</code> pode ter mudado.
              Sessões não iniciam até você informar as variáveis de novo ou descartá-las. Se a chave anterior voltar, elas voltam a funcionar.
            </p>
            <label className="check-row">
              <input type="checkbox" checked={discardUnreadable} onChange={event => { setDiscardUnreadable(event.target.checked); setStatus(""); }} />
              <span>Descartar as variáveis antigas ao salvar</span>
            </label>
          </div>
        )}

        <form id="environment-form" className="env-form" onSubmit={event => void save(event)}>
          <section id="env-vars-settings" className="settings-card env-section" aria-labelledby="env-vars-heading">
            <div className="env-section-head">
              <div>
                <h2 id="env-vars-heading">Variáveis de ambiente</h2>
                <p>
                  Injetadas via Kubernetes Secret apenas no container do OpenCode em sessões novas ou retomadas.
                  Nomes reservados (<code>HARNESS_*</code>, <code>XDG_*</code>, <code>HOME</code>, <code>PATH</code>, <code>OPENCODE_PASSWORD</code>) são bloqueados.
                </p>
              </div>
              <button id="env-add-var" type="button" className="button ghost small" onClick={addEnvVar}>
                <Icon name="plus" />
                <span>Adicionar variável</span>
              </button>
            </div>

            <div id="env-vars-list" className="env-rows">
              {envVars.length === 0 ? (
                <div className="env-empty">
                  <Icon name="key" />
                  <div>
                    <strong>Nenhuma variável personalizada</strong>
                    <p>Adicione variáveis de configuração ou segredos cifrados em repouso (AES-256-GCM).</p>
                  </div>
                </div>
              ) : envVars.map((row, index) => (
                <div key={row.id} className="env-row">
                  <div className="env-field">
                    <label htmlFor={`env-name-${index}`}>Nome</label>
                    <input
                      id={`env-name-${index}`}
                      className="env-mono"
                      placeholder="API_BASE_URL"
                      value={row.name}
                      maxLength={128}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={event => updateEnvVar(row.id, { name: event.target.value })}
                    />
                  </div>
                  <div className="env-field env-field-grow">
                    <label htmlFor={`env-value-${index}`}>
                      Valor
                      {row.secret && row.configured && <span className="env-badge">Configurada</span>}
                    </label>
                    <input
                      id={`env-value-${index}`}
                      type={row.secret ? "password" : "text"}
                      className="env-mono"
                      placeholder={row.secret && row.configured ? "Em branco mantém o valor salvo" : "Valor da variável"}
                      value={row.value}
                      maxLength={4096}
                      spellCheck={false}
                      autoComplete="new-password"
                      onChange={event => updateEnvVar(row.id, { value: event.target.value })}
                    />
                  </div>
                  <div className="env-row-actions">
                    <label className="check-row env-secret-toggle">
                      <input
                        type="checkbox"
                        checked={row.secret}
                        onChange={event => updateEnvVar(row.id, { secret: event.target.checked })}
                      />
                      <span>Secreta</span>
                    </label>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remover variável ${row.name || index + 1}`}
                      title="Remover variável"
                      onClick={() => removeEnvVar(row.id)}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {envVars.length > 0 && (
              <p className="env-summary">
                {plural(envVars.length, "variável configurada", "variáveis configuradas")}
                {envVars.some(item => item.secret)
                  ? ` · ${plural(envVars.filter(item => item.secret).length, "secreta", "secretas")} (valores nunca são exibidos após salvar)`
                  : ""}
              </p>
            )}
          </section>

          <section id="egress-settings" className="settings-card env-section" aria-labelledby="egress-heading">
            <div className="env-section-head">
              <div>
                <h2 id="egress-heading">Endereços liberados para egress</h2>
                <p>
                  Defina hostnames (<code>api.example.com</code>, <code>*.example.com</code>), IPs ou CIDRs permitidos para saída de rede.
                  As regras são aplicadas <strong>automaticamente</strong> no Kubernetes ao salvar (hostnames exatos são resolvidos via DNS).
                  Por segurança, <code>0.0.0.0/0</code> e <code>169.254.0.0/16</code> são bloqueados.
                </p>
              </div>
              <button id="egress-add-rule" type="button" className="button ghost small" onClick={addEgressRule}>
                <Icon name="plus" />
                <span>Adicionar endereço</span>
              </button>
            </div>

            <div id="egress-list" className="env-rows">
              {egress.length === 0 ? (
                <div className="env-empty">
                  <Icon name="globe" />
                  <div>
                    <strong>Nenhum endereço personalizado na allowlist</strong>
                    <p>Exemplos: <code>registry.npmjs.org</code>, <code>api.example.com</code> ou <code>203.0.113.0/24</code>.</p>
                  </div>
                </div>
              ) : egress.map((row, index) => (
                <div key={row.id} className="env-row env-row-egress">
                  <div className="env-field env-field-grow">
                    <label htmlFor={`egress-target-${index}`}>Host, IP ou CIDR</label>
                    <input
                      id={`egress-target-${index}`}
                      className="env-mono"
                      placeholder="api.example.com"
                      value={row.target}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={event => updateEgressRule(row.id, { target: event.target.value })}
                    />
                  </div>
                  <div className="env-field env-field-ports">
                    <label htmlFor={`egress-ports-${index}`}>Portas TCP</label>
                    <input
                      id={`egress-ports-${index}`}
                      className="env-mono"
                      placeholder="443"
                      value={row.ports}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={event => updateEgressRule(row.id, { ports: event.target.value })}
                    />
                  </div>
                  <div className="env-field env-field-note">
                    <label htmlFor={`egress-note-${index}`}>Nota</label>
                    <input
                      id={`egress-note-${index}`}
                      placeholder="Finalidade (opcional)"
                      value={row.note}
                      maxLength={160}
                      onChange={event => updateEgressRule(row.id, { note: event.target.value })}
                    />
                  </div>
                  <div className="env-row-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remover endereço ${row.target || index + 1}`}
                      title="Remover endereço"
                      onClick={() => removeEgressRule(row.id)}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div
              id="egress-sync-status"
              className={`env-sync-card${view?.egressSync.error ? " is-error" : view?.egressSync.applied ? " is-ok" : ""}`}
              role="status"
            >
              <div className="env-sync-head">
                <Icon name={view?.egressSync.error ? "alert-triangle" : view?.egressSync.applied ? "check" : "refresh-cw"} />
                <div>
                  <strong>
                    {view?.egressSync.error
                      ? "Falha ao sincronizar NetworkPolicy automaticamente"
                      : view?.egressSync.applied
                        ? "Sincronização automática ativa no cluster"
                        : "A política será aplicada automaticamente ao salvar"}
                  </strong>
                  <p>
                    {view?.egressSync.error
                      ? view.egressSync.error
                      : view?.egressSync.applied
                        ? `Policy ${view.egressSync.policyName} · ${plural(view.egressSync.appliedCidrCount, "regra IP/CIDR ativa", "regras IP/CIDR ativas")}${view.egressSync.resolvedHostCount ? ` (${plural(view.egressSync.resolvedHostCount, "host resolvido via DNS", "hosts resolvidos via DNS")})` : ""}${view.egressSync.syncedAt ? ` · ${new Date(view.egressSync.syncedAt).toLocaleTimeString("pt-BR")}` : ""}.`
                        : "Ao salvar, o gerenciador resolve hostnames exatos via DNS e aplica a NetworkPolicy no Kubernetes automaticamente."}
                  </p>
                  {Boolean(view?.egressSync.pendingHostnames.length) && (
                    <p className="env-sync-warn">
                      Hostnames pendentes (exigem CNI com suporte a FQDN ou resolução DNS válida):{" "}
                      <code>{view!.egressSync.pendingHostnames.join(", ")}</code>
                    </p>
                  )}
                </div>
              </div>
            </div>

            <details id="egress-policy-preview" className="env-policy-box env-policy-details">
              <summary className="env-policy-summary">
                <span>Inspecionar manifest técnico (NetworkPolicy)</span>
                <button id="egress-copy-policy" type="button" className="button ghost small" disabled={!view} onClick={event => { event.preventDefault(); void copyPolicy(); }}>
                  <Icon name={copied ? "check" : "copy"} />
                  <span>{copied ? "Copiado" : "Copiar YAML"}</span>
                </button>
              </summary>
              <pre className="env-policy-code"><code>{view?.networkPolicyYaml ?? "Carregando…"}</code></pre>
            </details>
          </section>
        </form>
      </div>
    </Shell>
  );
}
