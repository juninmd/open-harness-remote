import { Icon } from "../../app/Icon";
import { Link } from "../../app/router";
import { APPROVAL_OPTIONS, type ApprovalTone } from "../approvalOptions";
import type { PendingApproval, PermissionReply } from "./types";

const TONE: Record<ApprovalTone, string> = {
  primary: "primary",
  secondary: "ghost",
  danger: "danger",
};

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
        {APPROVAL_OPTIONS.map(option => (
          <button key={option.reply} type="button" className={`button ${TONE[option.tone]}`} disabled={busy} onClick={() => onReply(approval, option.reply)}>
            <span className="button-label">{option.label}</span>
          </button>
        ))}
        <Link className="button ghost" href={`/session?id=${session.id}`}>Abrir sessão</Link>
      </div>
    </article>
  );
}
