import { useState } from "react";
import type { Session, SessionList } from "../../../server/sessions";
import { api, errorMessage } from "../../app/api";
import type { PrRequest } from "../sessions/PrDialog";
import { prBodyFrom, prTitleFrom } from "./pr-body";
import type { Message } from "./types";

const STOP_TIMEOUT_MS = 120_000;
const POLL_MS = 2000;

const fetchSession = async (id: string) => (await api<SessionList>("/api/sessions")).sessions.find(item => item.id === id);

/** The workspace volume is only pushed from a stopped session, so a running one is stopped first. */
async function waitUntilStopped(id: string) {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const current = await fetchSession(id);
    if (current?.state === "stopped" && !current.pod_uid) return;
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  throw new Error("A sessão demorou a parar. Tente abrir o PR novamente em instantes.");
}

export function usePullRequest(session: Session | undefined, rows: Message[], onSession: (session: Session) => void, onError: (message: string) => void) {
  const [request, setRequest] = useState<PrRequest>();
  const [busy, setBusy] = useState(false);
  const canOpen = Boolean(session?.repository_url && !session.github_pr_url && (session.state === "running" || session.state === "stopped"));

  async function open() {
    if (!session || busy) return;
    const running = session.state === "running";
    const input = await new Promise<{ title: string; body: string } | undefined>(resolve => {
      setRequest({
        title: prTitleFrom(session.title, rows), body: prBodyFrom(rows),
        note: running ? "O executor será parado para enviar a branch; o workspace é preservado e você pode retomar a sessão depois." : undefined,
        resolve: value => { setRequest(undefined); resolve(value); },
      });
    });
    if (!input) return;
    setBusy(true);
    onError("");
    try {
      if (running) {
        await api(`/api/sessions/${session.id}/stop`, { method: "POST" });
        await waitUntilStopped(session.id);
      }
      await api(`/api/sessions/${session.id}/pull-request`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      const updated = await fetchSession(session.id);
      if (updated) onSession(updated);
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível abrir o pull request."));
    } finally {
      setBusy(false);
    }
  }

  return { request, busy, canOpen, open };
}
