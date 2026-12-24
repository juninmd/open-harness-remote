import { useEffect, useRef, useState } from "react";
import { playAlertSound } from "../../app/browser-alerts";
import { clearUnseen, markUnseen } from "../../app/unseen";
import { attentionChannel, attentionMessage, type AttentionEvent } from "./attention";

export type AttentionNotice = { sessionId: string; title: string; text: string };

const NOTICE_MS = 8_000;

/** Notifies when the open session finishes or asks for approval, respecting tab visibility/focus. */
export function useSessionAttention(input: {
  sessionId: string;
  title: string;
  loaded: boolean;
  working: boolean;
  awaiting: boolean;
}) {
  const { sessionId, title, loaded, working, awaiting } = input;
  const [notice, setNotice] = useState<AttentionNotice | null>(null);
  const previous = useRef<"working" | "idle" | "approval" | undefined>(undefined);
  const latestTitle = useRef(title);
  latestTitle.current = title;

  const alert = (status: AttentionEvent["status"]) => {
    const systemAllowed = typeof Notification !== "undefined" && Notification.permission === "granted";
    const channel = attentionChannel({
      sessionId,
      viewingSessionId: sessionId,
      visible: document.visibilityState === "visible",
      focused: typeof document.hasFocus === "function" ? document.hasFocus() : true,
      systemAllowed,
    });
    if (channel === "none") return;
    markUnseen(sessionId);
    playAlertSound(status === "approval" ? "approval" : "finished");
    const text = `A sessão ${attentionMessage(status)}.`;
    if (channel === "in-app") {
      setNotice({ sessionId, title: latestTitle.current, text });
      return;
    }
    try {
      const notification = new Notification(latestTitle.current || "Harness Remote", { body: text, tag: sessionId });
      notification.onclick = () => { window.focus(); notification.close(); };
    } catch { /* Some mobile browsers only notify from a service worker; the unseen mark still shows. */ }
  };

  useEffect(() => {
    if (!loaded) return;
    const next = awaiting ? "approval" : working ? "working" : "idle";
    const prev = previous.current;
    previous.current = next;
    if (!prev) return;
    if (prev === "working" && next !== "working") alert(next === "approval" ? "approval" : "idle");
    else if (next === "approval" && prev !== "approval") alert("approval");
  }, [loaded, sessionId, working, awaiting]);

  // While looking at the session in a visible, focused tab it is no longer unseen.
  useEffect(() => {
    const clear = () => {
      if (document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus())) clearUnseen(sessionId);
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    window.addEventListener("focus", clear);
    return () => {
      document.removeEventListener("visibilitychange", clear);
      window.removeEventListener("focus", clear);
    };
  }, [sessionId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return { notice, dismiss: () => setNotice(null) };
}
