import { useCallback, useEffect, useState, type ClipboardEvent, type FormEvent } from "react";
import type { SecretRequestView } from "../../../server/secret-requests";
import { Icon } from "../../app/Icon";
import { api, errorMessage, postJson } from "../../app/api";
import { pollWhileVisible } from "../../app/poll";

/** Secrets the agent is waiting for in this session. */
export function useSecretRequests(sessionId: string, enabled: boolean) {
  const [requests, setRequests] = useState<SecretRequestView[]>([]);
  const refresh = useCallback(async () => {
    try {
      const next = (await api<{ requests: SecretRequestView[] }>(`/api/sessions/${sessionId}/secret-requests`)).requests;
      // Same list, same reference: a re-render every few seconds would scroll the conversation.
      setRequests(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    } catch { /* The next poll tries again; the conversation shows connection problems. */ }
  }, [sessionId]);
  useEffect(() => {
    setRequests([]);
    if (!enabled) return;
    void refresh();
    return pollWhileVisible(refresh, 5000);
  }, [enabled, refresh]);
  return { requests, refresh };
}

function SecretRequestCard({ request, sessionId, onDone, onError }: { request: SecretRequestView; sessionId: string; onDone: (notice: string) => Promise<void>; onError: (message: string) => void }) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<"save" | "dismiss" | null>(null);
  const lines = value.split("\n").length;
  const field = `secret-${request.id}`;

  async function send(body: { value: string } | { dismiss: true }) {
    setPending("dismiss" in body ? "dismiss" : "save");
    try {
      const result = await postJson<{ state: "saved" | "dismissed"; delivered: boolean }>(`/api/sessions/${sessionId}/secret-requests/${request.id}`, body);
      setValue("");
      await onDone(result.state === "dismissed" ? `Pedido de ${request.name} recusado.`
        : result.delivered ? `${request.name} salva e entregue ao agente.`
          : `${request.name} salva. O agente só a recebe quando a sessão for retomada.`);
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível responder ao pedido."));
      setPending(null);
    }
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text").replace(/\r\n?/g, "\n").trim();
    // A one-line field silently joins the lines, which breaks a private key.
    if (!text.includes("\n")) return;
    event.preventDefault();
    setValue(text);
  }

  return (
    <article className="approval-card question-card secret-card" aria-labelledby={`${field}-title`} aria-busy={pending !== null || undefined}>
      <strong><Icon name="key" /><span id={`${field}-title`}>O agente precisa de um segredo: <code>{request.name}</code></span></strong>
      <p className="question-subtitle">Motivo informado pelo agente: {request.reason}</p>
      <form
        className="secret-form"
        onSubmit={(event: FormEvent) => { event.preventDefault(); if (value.trim() && !pending) void send({ value }); }}
      >
        {lines > 1 ? (
          <p className="secret-multiline">
            <span role="status">Valor de {lines} linhas colado.</span>
            <button type="button" className="button ghost small" disabled={pending !== null} onClick={() => setValue("")}>Limpar</button>
          </p>
        ) : (
          <>
            <label htmlFor={field}>Valor</label>
            <input id={field} type="password" className="question-text" autoComplete="off" spellCheck={false} maxLength={4096} aria-describedby={`${field}-help`} disabled={pending !== null} value={value} onPaste={paste} onChange={event => setValue(event.target.value)} />
          </>
        )}
        <small id={`${field}-help`}>
          O valor não entra na conversa, mas o agente poderá usá-lo nos comandos. Fica salvo em Ambiente e vale também para as próximas sessões.
          {request.replaces && <span className="secret-replaces"> Já existe uma variável com este nome; o valor atual será substituído.</span>}
        </small>
        <div className="approval-actions">
          <button type="submit" className="button primary small" disabled={pending !== null || !value.trim()}>
            <Icon name="check" /><span className="button-label">{pending === "save" ? "Salvando…" : "Salvar segredo"}</span>
          </button>
          <button type="button" className="button danger small" disabled={pending !== null} onClick={() => void send({ dismiss: true })}>
            <span className="button-label">Recusar</span>
          </button>
        </div>
      </form>
    </article>
  );
}

export function SecretRequestCards({ requests, sessionId, refresh, onError }: { requests: SecretRequestView[]; sessionId: string; refresh: () => Promise<void>; onError: (message: string) => void }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!requests.length && !notice) return null;
  return (
    <div className="approvals-stack">
      <section id="secret-requests" className="approvals questions" aria-label="Segredos pedidos pelo agente">
        {requests.map(request => (
          <SecretRequestCard key={request.id} request={request} sessionId={sessionId} onError={onError} onDone={async text => { setNotice(text); onError(""); await refresh(); }} />
        ))}
        <p className="secret-notice" role="status" hidden={!notice}>{notice}</p>
      </section>
    </div>
  );
}
