import { useEffect, useRef } from "react";
import { Icon } from "./Icon";
import { SHORTCUTS } from "./shortcuts";

/** Accessible shortcut help: `?`, Cmd/Ctrl+/, palette entry and Escape close it. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      // The close button is the only control, so Tab must not reach the page behind the dialog.
      if (event.key === "Tab") {
        event.preventDefault();
        closeButton.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onClose]);
  return (
    <div id="shortcuts-dialog" className="shortcuts-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="shortcuts-dialog" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <header className="shortcuts-head">
          <div>
            <h2 id="shortcuts-title">Atalhos de teclado</h2>
            <p className="muted">Funcionam no workspace remoto neste aparelho. Use Ctrl/⌘+K para buscar sessões e ações, ou Ctrl/⌘+/ e ? para abrir esta ajuda.</p>
          </div>
          <button ref={closeButton} type="button" className="icon-button" aria-label="Fechar atalhos" onClick={onClose}>
            <Icon name="x" />
          </button>
        </header>
        <div className="shortcuts-groups">
          {SHORTCUTS.map((group, groupIndex) => (
            <section key={group.title} className="shortcuts-group" aria-labelledby={`shortcuts-group-${groupIndex}`}>
              <h3 id={`shortcuts-group-${groupIndex}`}>{group.title}</h3>
              <dl className="shortcuts-list">
                {group.items.map(item => (
                  <div key={item.label}>
                    <dt>
                      {item.label}
                      {item.hint && <span className="shortcuts-hint">{item.hint}</span>}
                    </dt>
                    <dd>
                      {item.keys.map((key, index) => (
                        <span key={key}>
                          {index > 0 && <span aria-hidden="true"> + </span>}
                          <kbd>{key}</kbd>
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
