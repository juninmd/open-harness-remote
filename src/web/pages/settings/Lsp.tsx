import { useEffect, useState } from "react";
import { ChoiceSelect } from "../../app/ChoiceSelect";

const isJsonValue = (value: string) => value !== "" && value !== "true" && value !== "false";
const MODES = [{ choices: [{ value: "false", label: "Desativado" }, { value: "true", label: "Ativado (padrões do OpenCode)" }, { value: "json", label: "Personalizado (JSON)…" }] }];

/** LSP is "" (OpenCode default), true/false, or a JSON object of named servers. */
export function LspSection({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(isJsonValue(value) ? value : "");
  // The draft survives a detour through another mode, and follows imports from the advanced JSON.
  useEffect(() => { if (isJsonValue(value)) setDraft(value); }, [value]);
  const json = editing || isJsonValue(value);
  return (
    <section id="lsp-settings" className="settings-card">
      <h2>Servidores de linguagem</h2>
      <p>Mantenha o padrão, desative o LSP ou descreva servidores por nome com <code>command</code> e, opcionalmente, <code>extensions</code>. O OpenCode 2 preserva esta configuração, mas ainda não executa servidores de linguagem.</p>
      <ChoiceSelect id="lsp-mode" label="Servidores de linguagem" value={json ? "json" : value} emptyLabel="Padrão do OpenCode" groups={MODES}
        onChange={next => { setEditing(next === "json"); onChange(next === "json" ? draft : next); }} />
      {json && (
        <>
          <label htmlFor="lsp-config">Servidores (JSON)</label>
          <textarea id="lsp-config" rows={6} spellCheck={false} placeholder={'{\n  "typescript": { "command": ["typescript-language-server", "--stdio"] }\n}'} value={draft}
            onChange={event => { setEditing(true); setDraft(event.target.value); onChange(event.target.value); }} />
        </>
      )}
    </section>
  );
}
