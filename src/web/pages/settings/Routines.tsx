import { useCallback, useEffect, useState } from "react";
import type { RoutineRun } from "../../../server/routine-runs";
import type { Routine, RoutinePriority } from "../../../server/routines";
import type { RoutineTemplate } from "../../../server/routine-templates";
import { api, errorMessage, postJson } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { plural, repoLabel } from "../../app/format";
import { Icon } from "../../app/Icon";
import { loadRepositories, type RepositoryGroups } from "../../app/repositories";
import { whenLabel } from "./helpers";
import { RoutineHistory } from "./RoutineHistory";
import { DEFAULT_LIMITS, limitsPayload, limitsSummary, RoutineLimitFields, RoutineLimitsEditor } from "./RoutineLimits";

const PRIORITIES: RoutinePriority[] = ["none", "low", "medium", "high", "urgent"];
const PRIORITY_LABEL: Record<RoutinePriority, string> = {
  none: "Nenhuma",
  low: "Baixa",
  medium: "Média",
  high: "Alta",
  urgent: "Urgente",
};

const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Scheduled routines, built-in maintenance recipes and recent run history. */
export function RoutinesSection() {
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [runs, setRuns] = useState<RoutineRun[]>([]);
  const [templates, setTemplates] = useState<RoutineTemplate[]>([]);
  const [repositories, setRepositories] = useState<RepositoryGroups>({ choices: [], status: "Carregando repositórios…", connectGithub: false });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const [repository, setRepository] = useState("");
  const [title, setTitle] = useState("");
  const [cronExpression, setCronExpression] = useState("");
  const [prompt, setPrompt] = useState("");
  const [openPr, setOpenPr] = useState(true);
  const [priority, setPriority] = useState<RoutinePriority>("none");
  const [limits, setLimits] = useState(DEFAULT_LIMITS);
  const [editingLimits, setEditingLimits] = useState("");

  const load = useCallback(async () => {
    try {
      const [routineList, runList, templateResult] = await Promise.all([
        api<Routine[]>("/api/routines", { cache: "no-store" }),
        api<{ runs?: RoutineRun[] }>("/api/routines/runs", { cache: "no-store" }),
        api<{ templates?: RoutineTemplate[] }>("/api/routines/templates", { cache: "no-store" }),
      ]);
      setRoutines(Array.isArray(routineList) ? routineList : []);
      setRuns(runList.runs ?? []);
      setTemplates(templateResult.templates ?? []);
      setError("");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar as rotinas."));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    void loadRepositories().then(result => { if (!cancelled) setRepositories(result); });
    return () => { cancelled = true; };
  }, []);

  const resetForm = () => {
    setRepository("");
    setTitle("");
    setCronExpression("");
    setPrompt("");
    setOpenPr(true);
    setPriority("none");
    setLimits(DEFAULT_LIMITS);
  };

  const useTemplate = (template: RoutineTemplate) => {
    setTitle(template.name);
    setCronExpression(template.scheduleCron);
    setPrompt(template.prompt);
    setOpenPr(template.openPr);
    setPriority(template.priority);
    setStatus(`Receita “${template.name}” carregada no formulário. Edite os campos e salve quando quiser.`);
    setError("");
    document.getElementById("routine-title")?.focus();
  };

  const create = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await postJson<Routine>("/api/routines", {
        repository,
        title: title.trim(),
        cronExpression: cronExpression.trim(),
        timeZone: LOCAL_TIME_ZONE,
        prompt: prompt.trim(),
        openPr,
        priority,
        ...limitsPayload(limits),
      });
      setStatus(`Rotina “${title.trim()}” criada.`);
      resetForm();
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível criar a rotina."));
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (routine: Routine) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api(`/api/routines/${encodeURIComponent(routine.id)}/run-now`, { method: "POST" });
      setStatus(`Rotina “${routine.title}” disparada agora.`);
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível executar a rotina agora."));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (routine: Routine) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api<Routine>(`/api/routines/${encodeURIComponent(routine.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !routine.enabled }),
      });
      setStatus(`Rotina “${routine.title}” ${routine.enabled ? "pausada" : "ativada"}.`);
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível alterar o status da rotina."));
    } finally {
      setBusy(false);
    }
  };

  const applyLocalTimeZone = async (routine: Routine) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const updated = await api<Routine>(`/api/routines/${encodeURIComponent(routine.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeZone: LOCAL_TIME_ZONE }),
      });
      setStatus(`Rotina “${routine.title}” agora segue o seu fuso.${updated.enabled ? ` Próxima: ${whenLabel(updated.nextRunAt)}.` : ""}`);
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível mudar o fuso da rotina."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (routine: Routine) => {
    if (!window.confirm(`Excluir a rotina “${routine.title}”?`)) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api(`/api/routines/${encodeURIComponent(routine.id)}`, { method: "DELETE" });
      setStatus(`Rotina “${routine.title}” excluída.`);
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível excluir a rotina."));
    } finally {
      setBusy(false);
    }
  };

  const canSave = Boolean(repository && title.trim() && cronExpression.trim() && prompt.trim()) && !busy;
  const activeCount = routines.filter(routine => routine.enabled).length;
  const repositoryChoices = repositories.choices.map(choice => ({
    value: choice.value,
    label: choice.repo.fullName,
    description: `${choice.provider === "github" ? "GitHub" : "GitLab"}${choice.repo.private ? " · privado" : ""}`,
  }));

  return (
    <section id="routines-settings" className="settings-card">
      <div className="quota-header">
        <h2>Rotinas agendadas</h2>
        <button id="refresh-routines" type="button" className="button ghost small" disabled={busy || loading} onClick={() => void load()}>
          <Icon name="refresh-cw" />Atualizar
        </button>
      </div>
      <p>Execute prompts recorrentes em um repositório no horário definido por uma expressão cron de cinco campos. Cada disparo cria uma sessão nova; personalize as receitas de manutenção antes de salvar.</p>
      <p id="routines-status" className="provider-status" role={error ? "alert" : "status"}>
        {error || status || (loading ? "Carregando rotinas…" : `${plural(routines.length, "rotina cadastrada", "rotinas cadastradas")} · ${plural(activeCount, "ativa", "ativas")}.`)}
      </p>

      <h3>Suas rotinas</h3>
      <div id="routines-list" className="catalog-list" aria-label="Rotinas cadastradas">
        {!loading && routines.length === 0 && <p className="provider-status">Nenhuma rotina cadastrada. Use uma receita ou preencha o formulário abaixo.</p>}
        {routines.map(routine => (
          <article key={routine.id} className="catalog-item" data-routine-id={routine.id}>
            <div>
              <strong>{routine.title}</strong>
              <small>{repoLabel(routine.repositoryUrl)} · cron <code>{routine.cronExpression}</code> no fuso {routine.timeZone ?? "do servidor"} · {routine.openPr ? "abre PR ao final" : "sem PR"} · prioridade {PRIORITY_LABEL[routine.priority]} · {limitsSummary(routine)}</small>
              <small className="catalog-meta">
                <span className={`routine-status${routine.enabled ? "" : " is-paused"}`}>{routine.enabled ? "Ativa" : "Pausada"}</span>
                {` · Próxima: ${routine.enabled ? whenLabel(routine.nextRunAt) : "—"} · Última: ${routine.lastRunAt ? whenLabel(routine.lastRunAt) : "nunca"}`}
                {routine.enabled && routine.consecutiveFailures > 0 && ` · ${plural(routine.consecutiveFailures, "falha seguida", "falhas seguidas")}`}
              </small>
              {routine.timeZone !== LOCAL_TIME_ZONE && (
                <button type="button" className="quiet routine-time-zone" disabled={busy} onClick={() => void applyLocalTimeZone(routine)}>Usar o meu fuso ({LOCAL_TIME_ZONE})</button>
              )}
              {!routine.enabled && routine.disabledReason && <small className="routine-error">{routine.disabledReason}</small>}
            </div>
            <div className="catalog-actions">
              <button type="button" className="quiet" disabled={busy} onClick={() => void runNow(routine)}>Rodar agora</button>
              <button type="button" className="quiet" disabled={busy} onClick={() => void toggle(routine)}>{routine.enabled ? "Pausar" : "Ativar"}</button>
              <button type="button" className="quiet" disabled={busy} aria-expanded={editingLimits === routine.id} onClick={() => setEditingLimits(current => current === routine.id ? "" : routine.id)}>Limites</button>
              <button type="button" className="quiet" disabled={busy} onClick={() => void remove(routine)}>Excluir</button>
            </div>
            {editingLimits === routine.id && (
              <RoutineLimitsEditor
                routine={routine}
                onCancel={() => setEditingLimits("")}
                onSaved={() => { setEditingLimits(""); setStatus(`Limites de “${routine.title}” salvos.`); void load(); }}
              />
            )}
          </article>
        ))}
      </div>

      <h3>Receitas de manutenção</h3>
      <p>Receitas embutidas e editáveis para começar rápido. O botão “Usar receita” preenche o formulário abaixo; nada é salvo até você confirmar.</p>
      <div id="routine-templates-list" className="catalog-list" aria-label="Receitas de rotina">
        {templates.map(template => (
          <article key={template.slug} className="catalog-item catalog-builtin">
            <div>
              <strong>{template.name}</strong>
              <small>{template.description}</small>
              <small className="catalog-meta">{`${template.category} · cron ${template.scheduleCron} · ${template.openPr ? "abre PR" : "sem PR"} · prioridade ${PRIORITY_LABEL[template.priority]}`}</small>
            </div>
            <div className="catalog-actions">
              <button type="button" className="quiet" disabled={busy} onClick={() => useTemplate(template)}>Usar receita</button>
            </div>
          </article>
        ))}
      </div>

      <h3 id="routine-form-title">Nova rotina</h3>
      <div id="routine-form" className="routine-form">
        <ChoiceSelect id="routine-repository" label="Repositório" value={repository} onChange={setRepository} groups={[{ choices: repositoryChoices }]}
          placeholder="Buscar repositório" hint={repositories.status} />
        <div className="editor-grid">
          <label className="editor-field" htmlFor="routine-title">Título
            <input id="routine-title" maxLength={100} placeholder="Ex.: Higiene de dependências" value={title} onChange={event => setTitle(event.target.value)} />
          </label>
          <label className="editor-field" htmlFor="routine-cron">Agendamento (cron de 5 campos)
            <input id="routine-cron" maxLength={120} placeholder="0 9 * * 1-5" value={cronExpression} onChange={event => setCronExpression(event.target.value)} />
          </label>
        </div>
        <ChoiceSelect id="routine-priority" label="Prioridade" value={priority} onChange={value => setPriority((PRIORITIES as string[]).includes(value) ? value as RoutinePriority : "none")}
          groups={[{ choices: PRIORITIES.map(value => ({ value, label: PRIORITY_LABEL[value] })) }]} />
        <label htmlFor="routine-prompt">Prompt</label>
        <textarea id="routine-prompt" rows={5} maxLength={3000} placeholder="Descreva o que o agente deve fazer a cada execução" value={prompt} onChange={event => setPrompt(event.target.value)} />
        <label className="check-row">
          <input id="routine-open-pr" type="checkbox" checked={openPr} onChange={event => setOpenPr(event.target.checked)} />
          Abrir pull request ao final
        </label>
        <RoutineLimitFields idPrefix="routine" draft={limits} onChange={setLimits} />
        <small>Ao atingir um limite, a sessão para sem publicar e a execução conta como falha. Depois de falhas seguidas a rotina é pausada e você é avisado.</small>
        <small>Sem PR, a branch fica preservada na sessão sem push. Use crons como <code>0 9 * * 1-5</code> (dias úteis às 9h); o horário é o do seu fuso ({LOCAL_TIME_ZONE}).</small>
        <div className="catalog-search">
          <button id="routine-save" type="button" className="button primary small" disabled={!canSave} onClick={() => void create()}>
            <Icon name="check" />Salvar rotina
          </button>
          <button id="routine-clear" type="button" className="button ghost small" disabled={busy} onClick={resetForm}>Limpar formulário</button>
        </div>
      </div>

      <h3>Execuções recentes</h3>
      <p>Últimos disparos e como cada um terminou, do mais recente para o mais antigo.</p>
      <RoutineHistory runs={runs} />
    </section>
  );
}
