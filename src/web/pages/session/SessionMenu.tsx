import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { Icon } from "../../app/Icon";

/** Sheet on phones, popover on wide screens: holds the secondary session actions; the content stays mounted while closed. */
export function SessionMenu({ children }: { children: ReactNode }) {
  const sheet = useRef<HTMLDialogElement>(null);
  const close = () => sheet.current?.close();
  useEffect(() => close, []);
  // Any action picked inside the sheet dismisses it; so does a tap on the backdrop.
  const onClick = (event: MouseEvent<HTMLDialogElement>) => {
    const target = event.target as HTMLElement;
    if (target === sheet.current || target.closest("button, a")) close();
  };
  return (
    <>
      <button id="session-menu-toggle" type="button" className="icon-button" aria-haspopup="dialog" aria-label="Mais ações da sessão" onClick={() => sheet.current?.showModal()}>
        <Icon name="more-horizontal" />
      </button>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a modal dialog natively */}
      <dialog ref={sheet} id="session-menu" className="session-menu" aria-label="Ações da sessão" onClick={onClick}>
        <div className="session-menu-body">
          <header>
            <h2>Ações da sessão</h2>
            <button type="button" className="icon-button" aria-label="Fechar ações"><Icon name="x" /></button>
          </header>
          {children}
        </div>
      </dialog>
    </>
  );
}
