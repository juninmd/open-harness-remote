import { useState } from "react";
import type { Routine, RoutinePriority } from "../../../server/routines";
import { api, errorMessage } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { limitsDraft, limitsPayload, RoutineLimitFields } from "./RoutineLimits";

export const PRIORITIES: RoutinePriority[] = ["none", "low", "medium", "high", "urgent"];
export const PRIORITY_LABEL: Record<RoutinePriority, string> = {
  none: "Nenhuma",
  low: "Baixa",
  medium: "Média",
  high: "Alta",
  urgent: "Urgente",
};

/** Changes a routine that already exists. Repository and branch stay: another repository is another routine. */
export function RoutineEditor({ routine, onSaved, onCancel }: { routine: Routine; onSaved: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(routine.title);
  const [cronExpression, setCronExpression] = useState(routine.cronExpression);
  const [prompt, setPrompt] = useState(routine.prompt);
  const [openPr, setOpenPr] = useState(routine.openPr);
  const [priority, setPriority] = useState(routine.priority);
  const [limits, setLimits] = useState(() => limitsDraft(routine));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = `routine-${routine.id}`;
  const canSave = Boolean(title.trim() && cronExpression.trim() && prompt.trim()) && !busy;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError("");
    // Sending the schedule recalculates the next run, which would skip one that is due and waiting for a slot.
    const rescheduled = cronExpression.trim() !== routine.cronExpression;
    try {
      await api(`/api/routines/${encodeURIComponent(routine.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          prompt: prompt.trim(),
          openPr,
          priority,
          ...limitsPayload(limits),
          ...(rescheduled && { cronExpression: cronExpression.trim(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        }),
      });
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível salvar a rotina."));
      setBusy(false);
    }
  };

  return (
    <div
      className="routine-limits"
      role="group"
      aria-label={`Editar ${routine.title}`}
      onKeyDown={event => {
        // The page has one outer form; Enter here must save only this routine.
        const target = event.target as HTMLInputElement;
        if (event.key !== "Enter" || target.tagName !== "INPUT" || target.type === "checkbox") return;
        event.preventDefault();
        void save();
      }}
    >
      <div className="editor-grid">
        <label className="editor-field" htmlFor={`${id}-title`}>Título
          <input id={`${id}-title`} maxLength={100} value={title} onChange={event => setTitle(event.target.value)} />
        </label>
        <label className="editor-field" htmlFor={`${id}-cron`}>Agendamento (cron de 5 campos)
          <input id={`${id}-cron`} maxLength={120} value={cronExpression} onChange={event => setCronExpression(event.target.value)} />
        </label>
      </div>
      <label className="editor-field" htmlFor={`${id}-prompt`}>Prompt
        <textarea id={`${id}-prompt`} rows={5} maxLength={3000} value={prompt} onChange={event => setPrompt(event.target.value)} />
      </label>
      <ChoiceSelect id={`${id}-priority`} label="Prioridade" value={priority} onChange={value => setPriority((PRIORITIES as string[]).includes(value) ? value as RoutinePriority : "none")}
        groups={[{ choices: PRIORITIES.map(value => ({ value, label: PRIORITY_LABEL[value] })) }]} />
      <label className="check-row">
        <input id={`${id}-open-pr`} type="checkbox" checked={openPr} onChange={event => setOpenPr(event.target.checked)} />
        Abrir pull request ao final
      </label>
      <RoutineLimitFields idPrefix={id} draft={limits} onChange={setLimits} />
      {error && <p className="provider-status" role="alert">{error}</p>}
      <div className="catalog-actions">
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancelar</button>
        <button type="button" className="button primary small" disabled={!canSave} onClick={() => void save()}>Salvar alterações</button>
      </div>
    </div>
  );
}
