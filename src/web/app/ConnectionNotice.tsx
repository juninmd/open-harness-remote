import { useEffect, useState, useSyncExternalStore } from "react";
import { connectionMessage, isServerConnected, subscribeConnection } from "./connection";

/** Browser connectivity, so "offline" can be told apart from a server that stopped answering. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

export function ConnectionNotice({ connected }: { connected?: boolean }) {
  const stored = useSyncExternalStore(subscribeConnection, isServerConnected, () => true);
  const reachable = connected ?? stored;
  const online = useOnline();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (reachable) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), 2_000);
    return () => clearTimeout(timer);
  }, [reachable]);
  const text = connectionMessage({ online, connected: reachable, late });
  if (!text) return null;
  return (
    <div id="connection-notice" className="fixed top-[calc(0.65rem+env(safe-area-inset-top))] left-1/2 z-50 w-[min(92vw,34rem)] -translate-x-1/2 rounded-[0.75rem] border border-warn bg-surface px-4 py-2 text-center text-[0.8125rem] text-fg shadow-(--card-hover-shadow)" role="status">
      {text}
    </div>
  );
}
