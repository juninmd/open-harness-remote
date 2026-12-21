/**
 * Service worker registration with controlled updates: a new build waits until
 * the person presses "Atualizar", which posts SKIP_WAITING to the waiting worker.
 * Safe to call unconditionally; dev mode never registers a worker.
 */
type UpdateListener = () => void;

const updateListeners = new Set<UpdateListener>();
let current: ServiceWorkerRegistration | null = null;

/** Calls the listener when a new build is installed and waiting to take over. */
export function onServiceWorkerUpdate(listener: UpdateListener): () => void {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

/** Lets the waiting worker take over and reloads this page on the new build. */
export function applyServiceWorkerUpdate(): void {
  current?.waiting?.postMessage({ type: "SKIP_WAITING" });
  window.location.reload();
}

function announceUpdate(): void {
  for (const listener of updateListeners) {
    try { listener(); }
    catch { /* A broken listener must not stop the others. */ }
  }
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  if (!import.meta.env.PROD) return;

  const register = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(registration => {
        current = registration;
        if (registration.waiting && navigator.serviceWorker.controller) announceUpdate();
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) announceUpdate();
          });
        });
      })
      .catch(error => {
        console.warn("[pwa] Service worker registration failed:", error);
      });
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
