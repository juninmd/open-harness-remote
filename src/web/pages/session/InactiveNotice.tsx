import { useEffect, useState } from "react";
import type { Session } from "../../../server/sessions";
import { failureCodeMeta } from "../../../shared/failure-codes";
import { Icon } from "../../app/Icon";
import { api, errorMessage } from "../../app/api";

const COPY: Record<string, string> = {
  starting: "O executor está sendo preparado — a primeira inicialização baixa a imagem do runner e pode levar alguns minutos. A conversa abre sozinha quando ele estiver pronto.",
  stopping: "O executor está sendo encerrado e a transcrição está sendo salva. A tela atualiza sozinha quando a sessão parar.",
  stopped: "O workspace está preservado no PVC. Retome a sessão para continuar a conversa com o agente.",
  archiving: "O workspace está sendo apagado. A tela atualiza quando o arquivamento terminar.",
};

function StartSteps({ session }: { session: Session }) {
  const hasPod = Boolean(session.pod_uid);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const startedAt = session.last_activity_at ? Date.parse(session.last_activity_at) : Date.now();
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    const stop = setTimeout(() => clearInterval(timer), 10 * 60_000);
    return () => { clearInterval(timer); clearTimeout(stop); };
  }, [session.last_activity_at]);
  const step = (label: string, done: boolean, current: boolean) => (
    <li className={`${done ? "is-done" : ""}${current ? " is-current" : ""}`}>
      <Icon name={done ? "check" : current ? "loader" : "clock"} className={current && !done ? "icon spin" : "icon"} />
      <span>{label}</span>
    </li>
  );
  return (
    <ol className="start-steps">
      {step("Workspace provisionado", hasPod, !hasPod)}
      {step("Executor do OpenCode iniciando", hasPod, hasPod)}
      {step("Pronto para conversar", false, false)}
      <p className="start-elapsed muted">
        {seconds >= 5
          ? `Preparando há ${seconds}s — o workspace já está ${hasPod ? "com executor subindo" : "sendo provisionado"}.`
          : "A primeira inicialização baixa a imagem do runner e pode levar alguns minutos."}
      </p>
    </ol>
  );
}

/** Shown instead of the conversation when the session is not running; reloads once the state settles. */
export function InactiveNotice({ session, onReload, onError }: { session: Session; onReload: () => Promise<void>; onError: (message: string) => void }) {
  const stopped = session.state === "stopped";
  const failure = failureCodeMeta(session.failure_code);
  const [resuming, setResuming] = useState(false);

  async function resume() {
    setResuming(true);
    try {
      await api(`/api/sessions/${session.id}/resume`, { method: "POST" });
      await onReload();
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível retomar a sessão."));
    } finally {
      setResuming(false);
    }
  }

  return (
    <div className="chat-empty">
      <span className="empty-icon"><Icon name={stopped ? "pause" : "loader"} /></span>
      <h3>{stopped ? "Sessão parada" : session.state === "archiving" ? "Arquivando sessão" : "Preparando sessão"}</h3>
      <p>{COPY[session.state] ?? "A sessão não está disponível para conversar agora."}</p>
      {(session.last_error || failure) && (
        <div className="session-error-detail" role="alert" data-failure-code={session.failure_code ?? undefined}>
          {failure && <strong className="failure-code">{failure.label}</strong>}
          {session.last_error && <p>{session.last_error}</p>}
          {failure?.hint && <small>{failure.hint}</small>}
        </div>
      )}
      {session.state === "starting" && <StartSteps session={session} />}
      <div className="chat-empty-actions">
        {stopped ? (
          <button type="button" className="button primary small" disabled={resuming} onClick={() => void resume()}>
            <Icon name="play" /><span className="button-label">Retomar sessão</span>
          </button>
        ) : (
          <button type="button" className="button ghost small" onClick={() => void onReload().catch(failure => onError(errorMessage(failure, "Não foi possível atualizar.")))}>
            <Icon name="refresh-cw" /><span className="button-label">Atualizar</span>
          </button>
        )}
      </div>
    </div>
  );
}
