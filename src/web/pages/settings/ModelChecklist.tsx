import { useState } from "react";
import { filterChoices } from "../../app/choices";
import { Icon } from "../../app/Icon";

export const MAX_MODELS = 100;
const MODEL_ID = /^[a-zA-Z0-9._:/-]{1,200}$/;
const FILTER_FROM = 12;

export const toLines = (models: string[]) => models.join("\n");
export const fromLines = (text: string) => [...new Set(text.split(/[\n,]+/).map(value => value.trim()).filter(Boolean))];

/** Checklist of models: discovered ones plus any already selected; free typing stays available for ids discovery misses. */
export function ModelChecklist({ value, onChange, discovered }: { value: string; onChange: (value: string) => void; discovered: string[] }) {
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState("");
  const [problem, setProblem] = useState("");
  const selected = fromLines(value);
  const chosen = new Set(selected);
  const candidates = [...new Set([...selected, ...discovered])].sort();
  const shown = filterChoices(candidates.map(id => ({ value: id })), query).map(choice => choice.value);
  const set = (next: string[]) => onChange(toLines(next));
  const toggle = (id: string, on: boolean) => set(on ? [...selected, id] : selected.filter(item => item !== id));
  const add = () => {
    const id = manual.trim();
    if (!id) return;
    if (!MODEL_ID.test(id)) { setProblem("Use apenas letras, números e . _ : / -"); return; }
    if (selected.length >= MAX_MODELS && !chosen.has(id)) { setProblem(`Máximo de ${MAX_MODELS} modelos.`); return; }
    setProblem("");
    setManual("");
    if (!chosen.has(id)) set([...selected, id]);
  };
  return (
    <div id="litellm-models" className="grid gap-2">
      {candidates.length >= FILTER_FROM && (
        <input id="litellm-model-filter" type="search" aria-label="Filtrar modelos" placeholder="Filtrar modelos" value={query} onChange={event => setQuery(event.target.value)} />
      )}
      {candidates.length > 0
        ? (
          <ul className="m-0 grid max-h-72 list-none gap-1 overflow-y-auto p-0" aria-label="Modelos LiteLLM">
            {shown.map(id => (
              <li key={id}>
                <label className="check-row">
                  <input type="checkbox" checked={chosen.has(id)} disabled={!chosen.has(id) && selected.length >= MAX_MODELS} onChange={event => toggle(id, event.target.checked)} /> {id}
                </label>
              </li>
            ))}
            {!shown.length && <li className="muted">Nenhum modelo corresponde a “{query}”.</li>}
          </ul>
        )
        : <p className="muted">Nenhum modelo ainda. Use “Buscar no LiteLLM” ou adicione um ID abaixo.</p>}
      <small id="litellm-model-count">{selected.length} de {MAX_MODELS} modelos marcados.</small>
      <div className="flex flex-wrap gap-2">
        <button id="models-all" type="button" className="button ghost small" disabled={!shown.length} onClick={() => { const all = [...new Set([...selected, ...shown])]; setProblem(all.length > MAX_MODELS ? `Marcados os primeiros ${MAX_MODELS}; o servidor aceita no máximo ${MAX_MODELS}.` : ""); set(all.slice(0, MAX_MODELS)); }}>Marcar {query ? "filtrados" : "todos"}</button>
        <button id="models-none" type="button" className="button ghost small" disabled={!selected.length} onClick={() => set(selected.filter(id => !shown.includes(id)))}>Desmarcar {query ? "filtrados" : "todos"}</button>
      </div>
      <div className="flex gap-2">
        <input id="litellm-model-add" className="flex-1" aria-label="Adicionar ID de modelo" placeholder="openai/gpt-4o-mini" maxLength={200} autoComplete="off" value={manual}
          onChange={event => setManual(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
        <button id="add-model" type="button" className="button ghost small" onClick={add}><Icon name="plus" />Adicionar</button>
      </div>
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}
