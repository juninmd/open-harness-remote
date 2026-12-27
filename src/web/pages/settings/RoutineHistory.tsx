import type { RoutineRun, RoutineRunStatus } from "../../../server/routine-runs";
import { Link } from "../../app/router";
import { whenLabel } from "./helpers";

const STATUS_LABEL: Record<RoutineRunStatus, string> = {
  running: "Em andamento",
  completed: "Concluída",
  failed: "Falhou",
  cancelled: "Cancelada",
};

function duration(run: RoutineRun): string {
  if (!run.finishedAt || !run.sessionId) return "";
  const minutes = Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 60_000);
  return ` · ${minutes < 1 ? "menos de 1 min" : `${minutes} min`}`;
}

/** What each trigger actually came to, including those that never got a session. */
export function RoutineHistory({ runs }: { runs: RoutineRun[] }) {
  return (
    <div id="routine-history" className="catalog-list" aria-label="Execuções recentes das rotinas">
      {runs.length === 0 && <p className="provider-status">Nenhuma execução registrada ainda.</p>}
      {runs.map(run => (
        <article key={run.id} className="catalog-item" data-run-status={run.status}>
          <div>
            <strong>{run.routineTitle}</strong>
            <small className="catalog-meta">
              <span className={`routine-status is-${run.status}`}>{STATUS_LABEL[run.status]}</span>
              {` · ${whenLabel(run.startedAt)}${duration(run)}${run.tokens ? ` · ${run.tokens.toLocaleString("pt-BR")} tokens` : ""}`}
            </small>
            {run.error && <small className="routine-error">{run.error}</small>}
          </div>
          {run.sessionId && (
            <div className="catalog-actions">
              <Link className="button ghost small" href={`/session?id=${encodeURIComponent(run.sessionId)}`} aria-label={`Abrir a sessão de ${run.routineTitle}`}>Abrir sessão</Link>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
