import { useState } from "react";

/** Enter or Ctrl/Cmd+Enter saves, Shift+Enter breaks the line, Escape cancels. */
export function NoteEditor({ onSave, onCancel }: { onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const save = () => text.trim() && onSave(text.trim());
  return (
    <div className="diff-dl-editor">
      <textarea
        aria-label="Nota de revisão"
        autoFocus
        rows={2}
        maxLength={1000}
        value={text}
        placeholder="Comente esta linha para o agente…"
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <div className="diff-dl-editor-actions">
        <button type="button" className="button primary small" disabled={!text.trim()} onClick={save}>Salvar nota</button>
        <button type="button" className="button ghost small" onClick={onCancel}>Cancelar</button>
        <span>Enter salva · Shift+Enter nova linha · Esc cancela</span>
      </div>
    </div>
  );
}
