import { useState } from "react";
import type { CiMetricsSummary } from "../../../server/ci-metrics";
import type { CiGoal, GoalMetric, GoalStatus } from "../../../server/goals";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { Icon } from "../../app/Icon";
import { api, errorMessage, postJson } from "../../app/api";
import { useJson } from "../../app/useJson";

const STATUS_META: Record<GoalStatus | "pending", { label: string; tone: string }> = {
  met: { label: "Meta atingida", tone: "met" },
  missed: { label: "Meta não atingida", tone: "missed" },
  insufficient_data: { label: "Sem dados suficientes", tone: "pending" },
  pending: { label: "Aguardando avaliação", tone: "pending" },
};

const TREND_LABEL: Record<CiMetricsSummary["trend"], string> = {
  improving: "Melhorando",
  worsening: "Piorando",
  stable: "Estável",
  unknown: "Sem histórico",
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(totalSeconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

function metricLabel(metric: GoalMetric): string {
  return metric === "ci_p50_ms" ? "p50" : "p90";
}

/** CI duration summary and measurable weekly optimization goals. */
export function GoalsSection() {
  const [windowDays, setWindowDays] = useState<7 | 30>(7);
  const metrics = useJson<CiMetricsSummary>(`/api/metrics/ci?windowDays=${windowDays}`);
  const goalsState = useJson<CiGoal[]>("/api/goals");
  const [repository, setRepository] = useState("");
  const [targetMinutes, setTargetMinutes] = useState("5");
  const [metric, setMetric] = useState<GoalMetric>("ci_p90_ms");
  const [goalWindow, setGoalWindow] = useState<7 | 30>(7);
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");
  const [failure, setFailure] = useState("");

  const goals = goalsState.data ?? [];
  const summary = metrics.data;

  const reload = () => {
    goalsState.reload();
    metrics.reload();
  };

  const createGoal = async () => {
    const minutes = Number(targetMinutes.replace(",", "."));
    if (!repository.trim()) {
      setFailure("Informe o repositório da meta (owner/repo ou URL).");
      return;
    }
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setFailure("Informe a meta em minutos (maior que zero).");
      return;
    }
    setBusy("create");
    setFailure("");
    setStatus("");
    try {
      await postJson<CiGoal>("/api/goals", {
        repository: repository.trim(),
        metric,
        targetMs: Math.round(minutes * 60_000),
        windowDays: goalWindow,
        enabled: true,
      });
      setRepository("");
      setStatus("Meta criada.");
      reload();
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível criar a meta."));
    } finally {
      setBusy("");
    }
  };

  const toggleGoal = async (goal: CiGoal) => {
    setBusy(goal.id);
    setFailure("");
    setStatus("");
    try {
      await api<CiGoal>(`/api/goals/${encodeURIComponent(goal.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !goal.enabled }),
      });
      setStatus(goal.enabled ? "Meta pausada." : "Meta ativada.");
      goalsState.reload();
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível atualizar a meta."));
    } finally {
      setBusy("");
    }
  };

  const removeGoal = async (goal: CiGoal) => {
    if (!window.confirm(`Excluir a meta de CI de ${goal.repository}?`)) return;
    setBusy(goal.id);
    setFailure("");
    setStatus("");
    try {
      await api(`/api/goals/${encodeURIComponent(goal.id)}`, { method: "DELETE" });
      setStatus("Meta excluída.");
      goalsState.reload();
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível excluir a meta."));
    } finally {
      setBusy("");
    }
  };

  const error = failure || metrics.error || goalsState.error;
  const loading = metrics.loading || goalsState.loading;

  return (
    <section id="goals-settings" className="settings-card ci-goals-card" aria-labelledby="goals-title">
      <div className="quota-header">
        <div>
          <h2 id="goals-title">Metas de CI</h2>
          <p>Duração dos workflows concluídos e metas semanais de otimização avaliadas automaticamente.</p>
        </div>
        <div className="ci-goals-window" role="group" aria-label="Janela de análise do CI">
          {([7, 30] as const).map(days => (
            <button
              key={days}
              type="button"
              id={`ci-window-${days}`}
              className={`button ghost small${windowDays === days ? " is-active" : ""}`}
              aria-pressed={windowDays === days}
              onClick={() => setWindowDays(days)}
            >
              {days} dias
            </button>
          ))}
        </div>
      </div>

      <div className="ci-goals-cards" aria-label="Resumo de duração do CI">
        <article className="ci-metric-card">
          <span>p50 CI</span>
          <strong>{summary && summary.count > 0 ? formatDuration(summary.p50Ms) : "—"}</strong>
          <small>{summary ? `${summary.count} execuções · ${summary.windowDays} dias` : "Carregando…"}</small>
        </article>
        <article className="ci-metric-card">
          <span>p90 CI</span>
          <strong>{summary && summary.count > 0 ? formatDuration(summary.p90Ms) : "—"}</strong>
          <small>{summary?.slowestWorkflows[0] ? `Mais lento: ${summary.slowestWorkflows[0].workflowName}` : "Sem workflows registrados"}</small>
        </article>
        <article className="ci-metric-card">
          <span>Taxa de sucesso</span>
          <strong>{summary && summary.count > 0 ? `${Math.round(summary.passRate * 100)}%` : "—"}</strong>
          <small>Aprovados na janela</small>
        </article>
        <article className="ci-metric-card">
          <span>Tendência</span>
          <strong>{summary ? TREND_LABEL[summary.trend] : "—"}</strong>
          <small>{summary?.count ? (summary.trendDeltaPct ? `${summary.trendDeltaPct > 0 ? "+" : ""}${summary.trendDeltaPct}% no p90` : "Variação do p90") : "Aguardando execuções"}</small>
        </article>
      </div>

      <div
        className="ci-goals-form"
        role="group"
        aria-label="Nova meta de CI"
        onKeyDown={event => {
          if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
            event.preventDefault();
            void createGoal();
          }
        }}
      >
        <div className="field">
          <label htmlFor="goal-repository">Repositório</label>
          <input
            id="goal-repository"
            type="text"
            maxLength={300}
            placeholder="acme/site"
            value={repository}
            onChange={event => setRepository(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="goal-target">Meta (minutos)</label>
          <input
            id="goal-target"
            type="number"
            min="0.5"
            step="0.5"
            max="1440"
            inputMode="decimal"
            value={targetMinutes}
            onChange={event => setTargetMinutes(event.target.value)}
          />
        </div>
        <ChoiceSelect
          id="goal-metric"
          label="Métrica"
          value={metric}
          onChange={value => setMetric(value === "ci_p50_ms" ? "ci_p50_ms" : "ci_p90_ms")}
          groups={[{ choices: [
            { value: "ci_p90_ms", label: "p90", description: "Recomendado" },
            { value: "ci_p50_ms", label: "p50" },
          ] }]}
        />
        <ChoiceSelect
          id="goal-window"
          label="Janela"
          value={String(goalWindow)}
          onChange={value => setGoalWindow(value === "30" ? 30 : 7)}
          groups={[{ choices: [
            { value: "7", label: "7 dias" },
            { value: "30", label: "30 dias" },
          ] }]}
        />
        <button id="goal-create" type="button" className="button primary small" disabled={busy === "create"} onClick={() => void createGoal()}>
          <Icon name="plus" />Criar meta
        </button>
      </div>

      <p id="goal-status" className={`provider-status${error ? "" : " is-ok"}`} role={error ? "alert" : "status"}>
        {error || (loading ? "Carregando metas de CI…" : status || `${goals.length} ${goals.length === 1 ? "meta cadastrada" : "metas cadastradas"}.`)}
      </p>

      {goals.length === 0 && !loading ? (
        <p className="ci-goals-empty">Nenhuma meta de CI ativa. Crie uma meta acima para acompanhar o p90 e acionar uma sessão quando ela for excedida.</p>
      ) : (
        <ul id="goal-list" className="ci-goals-list">
          {goals.map(goal => {
            const meta = STATUS_META[goal.lastStatus ?? "pending"];
            return (
              <li key={goal.id} className="ci-goal-item">
                <div className="ci-goal-head">
                  <div className="ci-goal-copy">
                    <strong>{goal.repository}</strong>
                    <small>{metricLabel(goal.metric)} ≤ {formatDuration(goal.targetMs)} · janela de {goal.windowDays} dias</small>
                  </div>
                  <span className={`ci-goal-badge ${meta.tone}`}>{meta.label}</span>
                </div>
                <div className="ci-goal-measure">
                  <span>Medido: <strong>{goal.lastMeasuredMs === null ? "—" : formatDuration(goal.lastMeasuredMs)}</strong></span>
                  <span>Meta: <strong>{formatDuration(goal.targetMs)}</strong></span>
                  <span>{goal.lastEvaluatedAt ? `Avaliada ${new Date(goal.lastEvaluatedAt).toLocaleString("pt-BR")}` : "Ainda não avaliada"}</span>
                </div>
                <div className="ci-goal-actions">
                  <label className="check-row" htmlFor={`goal-enabled-${goal.id}`}>
                    <input
                      id={`goal-enabled-${goal.id}`}
                      type="checkbox"
                      checked={goal.enabled}
                      disabled={busy === goal.id}
                      onChange={() => void toggleGoal(goal)}
                    />
                    {goal.enabled ? "Ativa" : "Pausada"}
                  </label>
                  <button
                    id={`goal-delete-${goal.id}`}
                    type="button"
                    className="button ghost small"
                    disabled={busy === goal.id}
                    onClick={() => void removeGoal(goal)}
                  >
                    <Icon name="trash" />Excluir
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
