import { useEffect, useState } from "react";
import type { TokenBudgetStatus } from "../../../server/token-budget";
import { Icon } from "../../app/Icon";
import { api, errorMessage, postJson } from "../../app/api";
import { useJson } from "../../app/useJson";

const EXTRA_PERCENT = 50;
const tokens = (value: number) => value.toLocaleString("pt-BR");
const digits = (value: string) => Number(value.replace(/[.\s]/g, "") || "0");

/** Daily token limit that pauses automatic work, with today's usage. */
export function TokenBudgetSection() {
  const state = useJson<TokenBudgetStatus>("/api/token-budget");
  const [saved, setSaved] = useState<TokenBudgetStatus>();
  const [limit, setLimit] = useState("");
  const [warn, setWarn] = useState("80");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const budget = saved ?? state.data;

  useEffect(() => {
    if (!state.data) return;
    setSaved(undefined);
    setLimit(state.data.dailyTokens === null ? "" : tokens(state.data.dailyTokens));
    setWarn(String(state.data.warnPercent));
  }, [state.data]);

  const run = async (action: () => Promise<TokenBudgetStatus>, done: string) => {
    setBusy(true);
    setFailure("");
    setMessage("");
    try {
      setSaved(await action());
      setMessage(done);
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível salvar o limite de tokens."));
    } finally {
      setBusy(false);
    }
  };

  const save = () => run(() => api<TokenBudgetStatus>("/api/token-budget", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dailyTokens: limit.trim() ? digits(limit) : null,
      warnPercent: Number(warn),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  }), limit.trim() ? "Limite salvo." : "Limite removido.");

  const percent = budget?.limitTokens ? Math.round((budget.usedTokens / budget.limitTokens) * 100) : 0;
  const error = failure || state.error;
  const summary = !budget ? "Carregando o uso de hoje…"
    : budget.limitTokens === null ? "Sem limite: as automações não são pausadas por uso."
      : budget.paused ? "Automações pausadas. O uso manual continua."
        : "Automações liberadas.";

  return (
    <section id="token-budget-settings" className="settings-card" aria-labelledby="token-budget-title">
      <div className="quota-header">
        <h2 id="token-budget-title">Limite diário de tokens</h2>
        <button id="refresh-token-budget" type="button" className="button ghost small" disabled={busy || state.loading} onClick={state.reload}><Icon name="refresh-cw" />Atualizar</button>
      </div>
      <p>Ao atingir o limite, a automação de PRs, as rotinas e as metas de CI param até a meia-noite. Conversas e turnos em andamento continuam.</p>

      {budget && budget.limitTokens !== null && (
        <div className="quota-meters">
          <div className="quota-meter">
            <div className="quota-meter-heading">
              <strong>Hoje</strong>
              <span>{tokens(budget.usedTokens)} de {tokens(budget.limitTokens)} ({percent}%)</span>
            </div>
            <progress id="token-budget-meter" max={100} value={Math.min(percent, 100)} aria-label={`Uso de hoje: ${percent}% do limite`} />
            <small>Reinicia em {new Date(budget.resetsAt).toLocaleString("pt-BR")}{budget.extraPercent > 0 && ` · +${budget.extraPercent}% liberado hoje`}</small>
          </div>
          <button id="token-budget-extend" type="button" className="button ghost small" disabled={busy}
            onClick={() => void run(() => postJson<TokenBudgetStatus>("/api/token-budget/extend", { percent: EXTRA_PERCENT }), `Mais ${EXTRA_PERCENT}% liberado hoje.`)}>
            <Icon name="plus" />Liberar +{EXTRA_PERCENT}% hoje
          </button>
        </div>
      )}

      <div
        className="token-budget-form"
        role="group"
        aria-label="Configurar limite diário"
        onKeyDown={event => {
          // The page has one outer form; Enter here must save only this limit.
          if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
            event.preventDefault();
            void save();
          }
        }}
      >
        <div className="field">
          <label htmlFor="token-budget-limit">Tokens por dia</label>
          <input id="token-budget-limit" type="text" inputMode="numeric" maxLength={20} placeholder="Sem limite" aria-describedby="token-budget-help" value={limit} onChange={event => setLimit(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="token-budget-warn">Avisar em (%)</label>
          <input id="token-budget-warn" type="number" min={1} max={99} inputMode="numeric" value={warn} onChange={event => setWarn(event.target.value)} />
        </div>
        <button id="token-budget-save" type="button" className="button primary small" disabled={busy || !budget} onClick={() => void save()}>Salvar limite</button>
      </div>
      <small id="token-budget-help">Conta entrada, saída, raciocínio e cache, como o medidor de contexto da sessão. Deixe em branco para remover o limite.</small>

      <p id="token-budget-status" className={`provider-status${error || budget?.paused ? "" : " is-ok"}`} role={error ? "alert" : "status"}>
        {error || [message, summary].filter(Boolean).join(" ")}
      </p>
    </section>
  );
}
