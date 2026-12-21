import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, postJson } from "../app/api";
import { relativeTime, repoLabel, plural } from "../app/format";
import { Icon } from "../app/Icon";
import { Link } from "../app/router";
import { PageHeader } from "../app/PageHeader";
import { Shell } from "../app/Shell";
import { StatusChip } from "../app/StatusChip";
import { Approval } from "./mobile/Approval";
import { Question } from "./mobile/Question";
import type { MobileQuestion, MobileSession, PendingApproval, Permission, PermissionReply } from "./mobile/types";
import type { PendingQuestion } from "../../shared/questions";
import { pollWhileVisible } from "../app/poll";

const NO_STORE: RequestInit = { headers: { Accept: "application/json" }, cache: "no-store" };

export function Mobile() {
  const [running, setRunning] = useState<MobileSession[]>([]);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [questions, setQuestions] = useState<MobileQuestion[]>([]);
  const [status, setStatus] = useState("Carregando sessões…");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const polling = useRef(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const { sessions } = await api<{ sessions: MobileSession[] }>("/api/sessions", NO_STORE);
      const active = sessions.filter(session => session.state === "running");
      const pending: PendingApproval[] = [];
      const pendingQuestions: MobileQuestion[] = [];
      for (const session of active) {
        const [{ data }, { data: questionData }] = await Promise.all([
          api<{ data?: Permission[] }>(`/api/sessions/${session.id}/permissions`, NO_STORE).catch(() => ({ data: [] as Permission[] })),
          api<{ data?: PendingQuestion[] }>(`/api/sessions/${session.id}/questions`, NO_STORE).catch(() => ({ data: [] as PendingQuestion[] })),
        ]);
        for (const item of data ?? []) {
          if (typeof item.id === "string") pending.push({ session, item: { ...item, id: item.id } });
        }
        for (const item of questionData ?? []) {
          if (typeof item.id === "string" && item.questions.length) pendingQuestions.push({ session, item });
        }
      }
      if (!alive.current) return;
      setRunning(active);
      setApprovals(pending);
      setQuestions(pendingQuestions);
      setStatus(pending.length || pendingQuestions.length
        ? `${plural(pending.length + pendingQuestions.length, "pedido pendente", "pedidos pendentes")} — toque para responder.`
        : active.length ? "Sem aprovações ou perguntas pendentes. Sessões atualizam automaticamente." : "Nenhuma sessão em execução.");
      setError("");
    } catch (failure) {
      if (alive.current) setError(errorMessage(failure, "Falha ao carregar o companion."));
    } finally {
      polling.current = false;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const stop = pollWhileVisible(refresh, 5000);
    return () => {
      alive.current = false;
      stop();
    };
  }, [refresh]);

  async function reply({ session, item }: PendingApproval, value: PermissionReply) {
    const key = `${session.id}:${item.id}`;
    setBusy(prev => new Set(prev).add(key));
    try {
      await postJson(`/api/sessions/${session.id}/permissions/${encodeURIComponent(item.id)}`, { reply: value });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível responder à autorização."));
    } finally {
      if (alive.current) setBusy(prev => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  return (
    <Shell
      active="mobile"
      eyebrow="Companion"
      title="Mobile"
      actions={
        <Link className="button ghost max-sm:hidden" href="/">
          <Icon name="chevron-left" />
          <span className="button-label">Voltar às sessões</span>
        </Link>
      }
    >
      <div className="page-stack mobile-shell">
        <PageHeader title="Companion mobile" description="Responda aprovações pendentes e acompanhe as sessões em execução em uma tela feita para o toque." />
        <p id="mobile-status" className="muted" role="status">{status}</p>
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <section id="mobile-approvals" className="mobile-approvals" aria-label="Aprovações pendentes">
          {approvals.map(approval => (
            <Approval key={`${approval.session.id}:${approval.item.id}`} approval={approval} busy={busy.has(`${approval.session.id}:${approval.item.id}`)} onReply={(a, r) => void reply(a, r)} />
          ))}
        </section>
        <section id="mobile-questions" className="mobile-approvals" aria-label="Perguntas do agente">
          {questions.map(pending => (
            <Question
              key={`${pending.session.id}:${pending.item.id}`}
              pending={pending}
              busy={busy.has(`${pending.session.id}:${pending.item.id}`)}
              onDone={refresh}
              onError={setError}
            />
          ))}
        </section>
        <section aria-label="Sessões em execução">
          <h2 className="mobile-sessions-title">Sessões em execução</h2>
          <ul id="mobile-sessions" className="mobile-sessions">
            {running.map(session => (
              <li key={session.id} className="mobile-session">
                <Link className="mobile-session-link" href={`/session?id=${session.id}`}>
                  <span className="mobile-session-copy">
                    <strong>{session.title}</strong>
                    <small>{[repoLabel(session.repository_url), session.work_branch, relativeTime(session.last_activity_at)].filter(Boolean).join(" · ")}</small>
                  </span>
                  <StatusChip state={session.state} />
                </Link>
              </li>
            ))}
            {running.length === 0 && <li className="muted mobile-empty">Nenhuma sessão em execução.</li>}
          </ul>
        </section>
      </div>
    </Shell>
  );
}
