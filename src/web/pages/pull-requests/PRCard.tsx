import { Icon, type IconName } from "../../app/Icon";
import { repoLabel } from "../../app/format";
import type { PRStatus, SessionPR } from "./types";

const STATE_META: Record<PRStatus["state"], { label: string; tone: string; icon: IconName }> = {
  open: { label: "Aberto", tone: "pending", icon: "git-pull-request" },
  merged: { label: "Integrado", tone: "merged", icon: "check" },
  closed: { label: "Fechado", tone: "failure", icon: "x" },
};
const CHECKS_META: Record<PRStatus["checks"], { label: string; tone: string; icon: IconName }> = {
  success: { label: "Checks aprovados", tone: "success", icon: "check" },
  failure: { label: "Checks com falha", tone: "failure", icon: "alert-triangle" },
  pending: { label: "Pipeline em execução", tone: "pending", icon: "loader" },
  none: { label: "Sem checks configurados", tone: "", icon: "clock" },
  unavailable: { label: "Checks indisponíveis", tone: "", icon: "alert-triangle" },
};

function Badge({ label, tone, icon, detail }: { label: string; tone: string; icon: IconName; detail?: string }) {
  return (
    <span className={`pr-badge ${tone}`.trim()}>
      <Icon name={icon} />
      <span>{detail ? `${label} · ${detail}` : label}</span>
    </span>
  );
}

export function PRCard({ session, status, loading, onRefresh }: {
  session: SessionPR;
  status: PRStatus | undefined;
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <li className="pr-card">
      <div className="pr-copy">
        <h3>{session.title}</h3>
        <div className="pr-repo">
          <Icon name="git-branch" />
          <span>{repoLabel(session.repository_url)}</span>
          {session.work_branch && <code>{session.work_branch}</code>}
        </div>
        <div className="pr-status">
          {status ? (
            <>
              <Badge {...STATE_META[status.state]} />
              <Badge {...CHECKS_META[status.checks]} detail={status.total ? `${status.passed}/${status.total}` : undefined} />
            </>
          ) : (
            <Badge label={loading ? "Consultando status" : "Status ainda não consultado"} tone="" icon="clock" />
          )}
        </div>
      </div>
      <div className="pr-actions">
        <button type="button" className="button ghost small icon-only" disabled={loading} onClick={onRefresh}>
          <Icon name="refresh-cw" />
          <span className="button-label">{loading ? "Atualizando…" : "Atualizar"}</span>
        </button>
        <a className="button ghost small" href={session.github_pr_url} target="_blank" rel="noopener noreferrer">
          <Icon name="external-link" />
          <span className="button-label">{`PR #${session.github_pr_number}`}</span>
        </a>
      </div>
    </li>
  );
}
