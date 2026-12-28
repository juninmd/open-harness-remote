import type { DelegationView } from "../../../server/delegations";
import { delegationStatusLabel, isActiveDelegation, type DelegationStatus } from "../../../shared/delegation";
import { Icon } from "../../app/Icon";
import { Link } from "../../app/router";
import { plural } from "../../app/format";

function statusTone(status: DelegationStatus | null | undefined): string {
  return status === "completed" ? "ok" : status === "failed" ? "alert" : status === "cancelled" ? "muted" : "live";
}

function preview(child: DelegationView["children"][number]): string {
  if (child.delegation_status === "completed") return child.delegation_result?.trim() || "Resultado pronto.";
  if (child.delegation_status === "failed") return child.delegation_error?.trim() || child.last_error || "A subtarefa falhou.";
  return child.delegation_task?.trim() || "";
}

/** Chips for the parent session: each child's state, link to open it and delivered result preview. */
export function DelegationPanel({
  view,
  error,
  cancelling,
  onCancel,
}: {
  view?: DelegationView;
  error?: string;
  cancelling?: ReadonlySet<string>;
  onCancel?: (childId: string) => void;
}) {
  const children = view?.children ?? [];
  if (!children.length && !error) return null;
  const active = children.filter(child => isActiveDelegation(child.delegation_status)).length;
  return (
    <section id="delegation-panel" className="delegation-panel" aria-label="Sessões delegadas">
      <header className="delegation-head">
        <span className="delegation-title"><Icon name="git-branch" /> Delegado</span>
        <span id="delegation-status" className="delegation-status" role="status">
          {plural(active, "ativa", "ativas")} · {plural(children.length, "subtarefa", "subtarefas")}
          {view ? ` · limite ${view.maxConcurrentChildren}` : ""}
        </span>
      </header>
      {error && <p className="delegation-error" role="alert">{error}</p>}
      <ul id="delegation-list" className="delegation-list">
        {children.map(child => {
          const status = child.delegation_status ?? "running";
          const content = preview(child);
          const isActive = isActiveDelegation(status);
          return (
            <li
              key={child.id}
              className={`delegation-chip tone-${statusTone(status)}`}
              data-delegation-id={child.id}
              data-delegation-status={status}
            >
              <div className="delegation-chip-main">
                <div className="delegation-chip-head">
                  <strong>{child.title}</strong>
                  <span className={`delegation-badge is-${status}`}>{delegationStatusLabel(status)}</span>
                </div>
                {content && (
                  <p className={`delegation-preview${status === "completed" ? " is-result" : ""}`}>
                    {status === "completed" ? "Resultado: " : status === "failed" ? "Erro: " : ""}{content.slice(0, 240)}
                  </p>
                )}
              </div>
              <div className="delegation-actions">
                <Link className="button ghost small" href={`/session?id=${encodeURIComponent(child.id)}`}>
                  <Icon name="message-square" /><span className="button-label">Abrir sessão</span>
                </Link>
                {isActive && onCancel && (
                  <button
                    type="button"
                    className="button ghost small"
                    disabled={cancelling?.has(child.id)}
                    aria-label={`Cancelar subtarefa ${child.title}`}
                    onClick={() => onCancel(child.id)}
                  >
                    <Icon name="x" /><span className="button-label">{cancelling?.has(child.id) ? "Cancelando…" : "Cancelar"}</span>
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
