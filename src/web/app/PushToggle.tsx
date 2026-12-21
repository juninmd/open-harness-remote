import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, postJson } from "./api";
import { Icon } from "./Icon";

type Support = "unsupported" | "denied" | "off" | "on" | "unavailable";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

/** Opt-in Web Push: asks the browser for permission, subscribes and registers the endpoint with the server. */
export function PushToggle() {
  const [support, setSupport] = useState<Support>("off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setSupport("unsupported");
    if (Notification.permission === "denied") return setSupport("denied");
    try {
      const info = await api<{ enabled: boolean }>("/api/push/key", { cache: "no-store" });
      if (!info.enabled) return setSupport("unavailable");
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      setSupport(subscription ? "on" : "off");
    } catch { setSupport("unavailable"); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function enable() {
    setBusy(true);
    setError("");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setSupport(permission === "denied" ? "denied" : "off");
      const info = await api<{ publicKey: string | null }>("/api/push/key", { cache: "no-store" });
      if (!info.publicKey) throw new Error("Notificações indisponíveis neste servidor.");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.publicKey) });
      await postJson("/api/push/subscribe", subscription.toJSON());
      await postJson("/api/push/test", {}).catch(() => undefined);
      setSupport("on");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível ativar as notificações."));
    } finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true);
    setError("");
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await postJson("/api/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setSupport("off");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally { setBusy(false); }
  }

  if (support === "unsupported" || support === "unavailable") return null;
  const label = support === "on" ? "Notificações ativas" : support === "denied" ? "Notificações bloqueadas" : "Ativar notificações";
  return (
    <div className="sidebar-push">
      <button type="button" className="sidebar-item" aria-label={label} disabled={busy || support === "denied"} aria-pressed={support === "on"} title={support === "denied" ? "Libere as notificações nas permissões do navegador." : undefined} onClick={support === "on" ? disable : enable}>
        <Icon name={support === "on" ? "check" : "zap"} /><span>{label}</span>
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
