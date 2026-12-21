import { Icon } from "../../app/Icon";
import { Link } from "../../app/router";
import type { PendingApproval, PermissionReply } from "./types";

const OPTIONS: [PermissionReply, string, string][] = [
  ["once", "Permitir uma vez", "primary"],
  ["always", "Permitir sempre", "ghost"],
  ["reject", "Recusar", "danger"],
];

export function Approval({ approval, busy, onReply }: {
  approval: PendingApproval;
  busy: boolean;
  onReply: (approval: PendingApproval, reply: PermissionReply) => void;
}) {
  const { session, item } = approval;
  const resources = item.patterns ?? item.resources ?? [];
  return (
    <article className="approval-card mobile-approval">
      <strong>
        <Icon name="alert-triangle" />
        <span>{`${session.title} · ${item.permission ?? item.action ?? "ação do agente"}`}</span>
      </strong>
      {resources.length > 0 && <p>{resources.join(" · ")}</p>}
      <div className="approval-actions mobile-approval-actions">
        {OPTIONS.map(([value, label, variant]) => (
          <button key={value} type="button" className={`button ${variant}`} disabled={busy} onClick={() => onReply(approval, value)}>
            <span className="button-label">{label}</span>
          </button>
        ))}
        <Link className="button ghost" href={`/session?id=${session.id}`}>Abrir sessão</Link>
      </div>
    </article>
  );
}
