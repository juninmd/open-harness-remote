import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../app/api";
import { Icon } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { Shell } from "../app/Shell";
import { PRCard } from "./pull-requests/PRCard";
import type { PRStatus, SessionPR } from "./pull-requests/types";

const NO_STORE: RequestInit = { headers: { Accept: "application/json" }, cache: "no-store" };

export function PullRequests() {
  const [sessions, setSessions] = useState<SessionPR[]>([]);
  const [statuses, setStatuses] = useState<Record<string, PRStatus>>({});
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState("Carregando…");
  const [error, setError] = useState("");
  const alive = useRef(true);

  const refreshStatus = useCallback(async (session: SessionPR) => {
    setLoading(prev => new Set(prev).add(session.id));
    try {
      const status = await api<PRStatus>(`/api/sessions/${session.id}/pull-request/status`, NO_STORE);
      if (alive.current) setStatuses(prev => ({ ...prev, [session.id]: status }));
    } catch (failure) {
      if (alive.current) setError(errorMessage(failure, "Não foi possível atualizar o pipeline."));
    } finally {
      if (alive.current) setLoading(prev => { const next = new Set(prev); next.delete(session.id); return next; });
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const list = await api<SessionPR[]>("/api/pull-requests", NO_STORE);
      if (!alive.current) return;
      setSessions(list);
      setError("");
      const visible = document.visibilityState === "visible" ? list.slice(0, 10) : [];
      await Promise.all(visible.map(session => refreshStatus(session)));
      if (alive.current) setMessage(`Atualizado às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · checks dos 10 mais recentes a cada minuto`);
    } catch (failure) {
      if (!alive.current) return;
      setMessage("Não foi possível carregar os pull requests.");
      setError(errorMessage(failure, "Falha ao acessar o gerenciador."));
    }
  }, [refreshStatus]);

  useEffect(() => {
    alive.current = true;
    void refreshAll();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshAll();
    }, 60_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refreshAll]);

  return (
    <Shell active="pull-requests" eyebrow="Git" title="Pull requests">
      <div className="page-stack pull-requests-shell">
        <PageHeader title="Pull requests" description="Acompanhe PRs e MRs abertos pelas sessões e o estado dos checks do pipeline." />
        <h2 className="sr-only">PRs das sessões</h2>
        <p id="refresh-status" className="refresh-status" role="status">{message}</p>
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <ul id="pull-requests" className="pull-request-list" aria-label="Pull requests">
          {sessions.length === 0 ? (
            <li className="empty-state">
              <span className="empty-icon"><Icon name="git-pull-request" /></span>
              <h3>Nenhum pull request ainda</h3>
              <p>Crie um PR/MR a partir de uma sessão parada para acompanhar o estado e os checks aqui.</p>
            </li>
          ) : sessions.map(session => (
            <PRCard key={session.id} session={session} status={statuses[session.id]} loading={loading.has(session.id)} onRefresh={() => void refreshStatus(session)} />
          ))}
        </ul>
      </div>
    </Shell>
  );
}
