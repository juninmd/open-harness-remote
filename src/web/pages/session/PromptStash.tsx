import { useEffect, useRef, useState } from "react";
import { relativeTime } from "../../app/format";
import { Icon } from "../../app/Icon";
import { type StashedPrompt, stashSnippet } from "./promptStashStore";

function absoluteTime(iso: string): string {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? "" : new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/** Compact composer-toolbar buttons: stash the current draft or toggle the stash drawer. */
export function PromptStashControls({ count, open, canStash, onStash, onToggle }: {
  count: number;
  open: boolean;
  canStash: boolean;
  onStash: () => void;
  onToggle: () => void;
}) {
  return (
    <span className="stash-controls">
      <button
        id="prompt-stash-save"
        type="button"
        className="icon-button stash-save"
        disabled={!canStash}
        title="Guardar rascunho no stash (Alt+S)"
        aria-label="Guardar rascunho no stash"
        onMouseDown={event => event.preventDefault()}
        onClick={onStash}
      >
        <Icon name="archive" />
      </button>
      {(count > 0 || open) && (
        <button
          id="prompt-stash-toggle"
          type="button"
          className={`stash-badge${open ? " is-open" : ""}`}
          data-prompt-stash-badge="true"
          aria-expanded={open}
          aria-label={`Abrir stash de prompts (${count})`}
          title="Rascunhos guardados no stash"
          onMouseDown={event => event.preventDefault()}
          onClick={onToggle}
        >
          <span>Stash</span>
          <span className="stash-count">{count}</span>
        </button>
      )}
    </span>
  );
}

/** Collapsible drawer above the composer for restoring or deleting stashed drafts. */
export function PromptStashDrawer({ entries, onRestore, onDelete, onClose }: {
  entries: readonly StashedPrompt[];
  onRestore: (entry: StashedPrompt) => void;
  onDelete: (entry: StashedPrompt) => void;
  onClose: () => void;
}) {
  const [highlightedId, setHighlightedId] = useState<string | null>(entries[0]?.id ?? null);
  const drawerRef = useRef<HTMLElement>(null);
  const highlighted = entries.find(entry => entry.id === highlightedId) ?? entries[0] ?? null;

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (drawerRef.current?.contains(target)) return;
      if (target.closest('[data-prompt-stash-badge="true"]') || target.closest("#prompt-stash-save")) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (entries.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = entries.findIndex(entry => entry.id === highlighted?.id);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = entries[(index + delta + entries.length) % entries.length];
      if (next) {
        setHighlightedId(next.id);
        const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(next.id) : next.id;
        drawerRef.current?.querySelector<HTMLButtonElement>(`[data-stash-restore="${escaped}"]`)?.focus();
      }
      return;
    }
    if (event.key === "Enter" && highlighted) {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-stash-delete]")) return;
      event.preventDefault();
      onRestore(highlighted);
    }
  };

  return (
    <section
      id="prompt-stash"
      ref={drawerRef}
      className="stash-drawer"
      aria-label="Stash de prompts"
      data-prompt-stash-drawer="true"
      onKeyDown={onKeyDown}
    >
      <header className="stash-header">
        <span className="stash-title">
          <Icon name="archive" />
          <span>Stash</span>
          <span className="stash-count">{entries.length}</span>
        </span>
        <button type="button" className="icon-button" aria-label="Fechar stash" onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      {entries.length === 0 ? (
        <p className="stash-empty">Nenhum rascunho guardado ainda. Pressione Alt+S para guardar o rascunho atual.</p>
      ) : (
        <ul className="stash-list">
          {entries.map(entry => {
            const snippet = stashSnippet(entry.text);
            const active = highlighted?.id === entry.id;
            return (
              <li key={entry.id} className={`stash-row${active ? " is-active" : ""}`} onMouseEnter={() => setHighlightedId(entry.id)}>
                <button
                  type="button"
                  className="stash-restore"
                  data-stash-restore={entry.id}
                  aria-label={`Restaurar rascunho: ${snippet}`}
                  onFocus={() => setHighlightedId(entry.id)}
                  onClick={() => onRestore(entry)}
                >
                  <span className="stash-snippet">{snippet}</span>
                  <time className="stash-time" dateTime={entry.createdAt} title={absoluteTime(entry.createdAt)}>{relativeTime(entry.createdAt)}</time>
                </button>
                <button
                  type="button"
                  className="stash-delete"
                  data-stash-delete={entry.id}
                  aria-label={`Apagar do stash: ${snippet}`}
                  onClick={() => onDelete(entry)}
                >
                  <Icon name="x" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
