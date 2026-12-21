import { useCallback, useEffect, useRef, useState } from "react";
import type { Session, SessionList } from "../../../server/sessions";
import { api, errorMessage } from "../../app/api";
import { isUntitled } from "../../app/session-title";
import type { SessionSuggestions } from "./types";
import { pollWhileVisible } from "../../app/poll";

export type Phase = "loading" | "ready" | "failed" | "invalid";

const EMPTY_SUGGESTIONS: SessionSuggestions = { commands: [], agents: [], skills: [] };
const VALID_ID = /^[0-9a-f-]{36}$/i;
const TRANSIENT = new Set(["starting", "stopping", "archiving"]);
const POLL_MS = 2500;

export const isValidSessionId = (id: string) => VALID_ID.test(id);

/** One place that owns the session row: loads it, then follows transient states (starting/stopping) without a page reload. */
export function useSessionRecord(id: string) {
  const [phase, setPhase] = useState<Phase>(isValidSessionId(id) ? "loading" : "invalid");
  const [session, setSession] = useState<Session>();
  const [suggestions, setSuggestions] = useState<SessionSuggestions>(EMPTY_SUGGESTIONS);
  const [error, setError] = useState(isValidSessionId(id) ? "" : "O endereço não contém um identificador de sessão válido.");
  const latest = useRef(session);
  latest.current = session;

  const fetchRecord = useCallback(async () => {
    const found = (await api<SessionList>("/api/sessions")).sessions.find(item => item.id === id);
    if (!found) throw new Error("Sessão não encontrada ou sem autorização.");
    return found;
  }, [id]);

  const apply = useCallback(async (found: Session, isCurrent: () => boolean) => {
    const next = found.state === "running" && latest.current?.state !== "running"
      ? await api<SessionSuggestions>(`/api/sessions/${id}/suggestions`).catch(() => EMPTY_SUGGESTIONS)
      : undefined;
    if (!isCurrent()) return;
    document.title = isUntitled(found.title) ? "Harness Remote" : `${found.title} · Harness Remote`;
    setSession(found);
    if (next) setSuggestions(next);
  }, [id]);

  useEffect(() => {
    if (!isValidSessionId(id)) { setPhase("invalid"); setError("O endereço não contém um identificador de sessão válido."); return; }
    let cancelled = false;
    setPhase("loading");
    setError("");
    setSession(undefined);
    setSuggestions(EMPTY_SUGGESTIONS);
    void (async () => {
      try {
        await apply(await fetchRecord(), () => !cancelled);
        if (!cancelled) setPhase("ready");
      } catch (failure) {
        if (cancelled) return;
        setError(errorMessage(failure, "Não foi possível abrir a sessão."));
        setPhase("failed");
      }
    })();
    return () => { cancelled = true; };
  }, [id, fetchRecord, apply]);

  // The title only exists after the first prompt: keep reading the row until OpenCode has named the conversation.
  const transient = Boolean(session && (TRANSIENT.has(session.state) || (session.state === "running" && isUntitled(session.title))));
  useEffect(() => {
    if (!transient) return;
    let cancelled = false;
    const stop = pollWhileVisible(() => fetchRecord().then(found => apply(found, () => !cancelled)).catch(() => { /* retry on the next tick */ }), POLL_MS);
    return () => { cancelled = true; stop(); };
  }, [transient, fetchRecord, apply]);

  /** Re-reads the row on demand (after resume, after the agent's PR lands). */
  const reload = useCallback(async () => { await apply(await fetchRecord(), () => true); }, [fetchRecord, apply]);

  return { phase, session, setSession, suggestions, error, setError, reload };
}
