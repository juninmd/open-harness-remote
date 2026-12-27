import { useState } from "react";
import type { Routine } from "../../../server/routines";
import { api, errorMessage } from "../../app/api";

export type LimitDraft = { minutes: string; tokens: string };

export const DEFAULT_LIMITS: LimitDraft = { minutes: "60", tokens: "" };
const formatted = (value: number | null) => value === null ? "" : value.toLocaleString("pt-BR");

/** Blank means no limit. Anything that is not a number goes as typed, so the server refuses it instead of dropping the limit. */
function limitValue(text: string): number | string | null {
  const digits = text.replace(/[.\s]/g, "");
  if (!digits) return null;
  return /^\d+$/.test(digits) ? Number(digits) : text;
}

export const limitsPayload = (draft: LimitDraft) => ({ maxMinutes: limitValue(draft.minutes), maxTokens: limitValue(draft.tokens) });

export function limitsSummary(routine: Pick<Routine, "maxMinutes" | "maxTokens">): string {
  const parts = [
    routine.maxMinutes !== null && `até ${formatted(routine.maxMinutes)} min`,
    routine.maxTokens !== null && `até ${formatted(routine.maxTokens)} tokens`,
  ].filter(Boolean);
  return parts.length ? `cada execução ${parts.join(" e ")}` : "sem limite por execução";
}

export function RoutineLimitFields({ idPrefix, draft, onChange }: { idPrefix: string; draft: LimitDraft; onChange: (draft: LimitDraft) => void }) {
  return (
    <div className="editor-grid">
      <label className="editor-field" htmlFor={`${idPrefix}-max-minutes`}>Tempo máximo (minutos)
        <input id={`${idPrefix}-max-minutes`} type="text" inputMode="numeric" maxLength={6} placeholder="Sem limite" value={draft.minutes} onChange={event => onChange({ ...draft, minutes: event.target.value })} />
      </label>
      <label className="editor-field" htmlFor={`${idPrefix}-max-tokens`}>Limite de tokens
        <input id={`${idPrefix}-max-tokens`} type="text" inputMode="numeric" maxLength={20} placeholder="Sem limite" value={draft.tokens} onChange={event => onChange({ ...draft, tokens: event.target.value })} />
      </label>
    </div>
  );
}

/** Changes the limits of a routine that already exists. */
export function RoutineLimitsEditor({ routine, onSaved, onCancel }: { routine: Routine; onSaved: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<LimitDraft>({ minutes: formatted(routine.maxMinutes), tokens: formatted(routine.maxTokens) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/routines/${encodeURIComponent(routine.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(limitsPayload(draft)),
      });
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível salvar os limites."));
      setBusy(false);
    }
  };
  return (
    <div
      className="routine-limits"
      role="group"
      aria-label={`Limites de ${routine.title}`}
      onKeyDown={event => {
        // The page has one outer form; Enter here must save only these limits.
        if (event.key !== "Enter" || (event.target as HTMLElement).tagName !== "INPUT") return;
        event.preventDefault();
        void save();
      }}
    >
      <RoutineLimitFields idPrefix={`routine-${routine.id}`} draft={draft} onChange={setDraft} />
      {error && <p className="provider-status" role="alert">{error}</p>}
      <div className="catalog-actions">
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancelar</button>
        <button type="button" className="button primary small" disabled={busy} onClick={() => void save()}>Salvar limites</button>
      </div>
    </div>
  );
}
