import { useEffect, useState } from "react";
import { Icon } from "../app/Icon";
import { dismissInstallPrompt, isInstallPromptDismissed } from "./install";
import { applyServiceWorkerUpdate, onServiceWorkerUpdate } from "./register";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * Two small dismissible bars: one offers to install the PWA when the browser
 * allows it, the other announces a new build and reloads only on demand.
 */
export function PwaPrompts() {
  const [install, setInstall] = useState<InstallPromptEvent | null>(null);
  const [update, setUpdate] = useState(false);
  const [dismissed, setDismissed] = useState(() => isInstallPromptDismissed());

  useEffect(() => {
    const onInstall = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onInstall);
    const stop = onServiceWorkerUpdate(() => setUpdate(true));
    return () => {
      window.removeEventListener("beforeinstallprompt", onInstall);
      stop();
    };
  }, []);

  if (update) {
    return (
      <div id="pwa-update-bar" className="fixed bottom-[calc(4.9rem+env(safe-area-inset-bottom))] left-1/2 z-50 flex w-[min(92vw,32rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-[0.75rem] border border-line bg-surface px-3 py-2 text-[0.82rem] text-fg shadow-(--card-hover-shadow) sm:bottom-4" role="status">
        <span className="min-w-0 flex-1">Nova versão disponível.</span>
        <button id="pwa-update" type="button" className="button primary small max-sm:min-h-11" onClick={applyServiceWorkerUpdate}>Atualizar</button>
        <button id="pwa-update-later" type="button" className="button ghost small max-sm:min-h-11" aria-label="Adiar atualização" onClick={() => setUpdate(false)}>Depois</button>
      </div>
    );
  }

  if (!install || dismissed) return null;

  return (
    <div id="pwa-install-bar" className="fixed bottom-[calc(4.9rem+env(safe-area-inset-bottom))] left-1/2 z-50 flex w-[min(92vw,32rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-[0.75rem] border border-line bg-surface px-3 py-2 text-[0.82rem] text-fg shadow-(--card-hover-shadow) sm:bottom-4" role="status">
      <span className="min-w-0 flex-1">Instale o Harness Remote para abrir em tela cheia.</span>
      <button
        id="pwa-install"
        type="button"
        className="button primary small max-sm:min-h-11"
        onClick={() => {
          void install.prompt()
            .then(() => install.userChoice)
            .finally(() => setInstall(null));
        }}
      >
        Instalar
      </button>
      <button
        id="pwa-install-dismiss"
        type="button"
        className="icon-button max-sm:min-h-11 max-sm:min-w-11"
        aria-label="Dispensar instalação"
        onClick={() => { setDismissed(true); dismissInstallPrompt(); }}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}
