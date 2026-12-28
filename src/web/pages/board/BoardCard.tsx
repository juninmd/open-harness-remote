import { issueNumberFromUrl } from "../../../shared/lanes";
import type { BoardCard } from "../../../shared/board";
import { elapsed, prNumber } from "../../../shared/board";
import { Icon } from "../../app/Icon";
import { plural, repoLabel } from "../../app/format";
import { Link } from "../../app/router";

/** One kanban card: title, repository/branch, issue and PR links and the lane selector. */
export function BoardCardView({
  card,
  now,
  onOpen,
  onMove,
  parentTitle,
  delegatedCount = 0,
}: {
  card: BoardCard;
  now: number;
  onOpen: (id: string) => void;
  onMove: (id: string, lane: BoardCard["column"]) => void;
  parentTitle?: string;
  delegatedCount?: number;
}) {
  const { session, pr, activity, column } = card;
  const number = prNumber(session.github_pr_url) ?? session.github_pr_number ?? null;
  const issueNumber = issueNumberFromUrl(session.issue_url);
  const movable = session.state === "stopped";
  return (
    <article
      className={`board-card tone-${activity.tone}`}
      draggable={movable}
      onDragStart={(event) => {
        if (!movable) return;
        event.dataTransfer.setData("text/session-id", session.id);
        event.dataTransfer.effectAllowed = "move";
      }}
    >
      <button type="button" className="board-card-main" onClick={() => onOpen(session.id)} aria-label={`${session.title}, ${activity.text}`}>
        <strong>{session.title}</strong>
        {session.repository_url && (
          <span className="board-card-repo">
            <Icon name="git-branch" /> {repoLabel(session.repository_url)}
          </span>
        )}
        {session.work_branch && <code className="board-card-branch">{session.work_branch}</code>}
      </button>
      <div className="board-card-links">
        {session.parent_session_id && (
          <Link className="board-delegation-parent" href={`/session?id=${encodeURIComponent(session.parent_session_id)}`}>
            <Icon name="git-branch" /> Subtarefa de {parentTitle ?? "sessão pai"}
          </Link>
        )}
        {delegatedCount > 0 && (
          <span className="board-delegation-count">
            <Icon name="git-branch" /> {plural(delegatedCount, "delegado", "delegados")}
          </span>
        )}
        {issueNumber !== null && session.issue_url && (
          <a href={session.issue_url} target="_blank" rel="noopener noreferrer">
            <Icon name="list" /> #{issueNumber}
          </a>
        )}
        {number !== null && session.github_pr_url && (
          <a href={session.github_pr_url} target="_blank" rel="noopener noreferrer">
            <Icon name="git-pull-request" /> #{number}
          </a>
        )}
      </div>
      <footer className="board-card-foot">
        <span className={`board-activity tone-${activity.tone}`}>
          {(activity.tone === "live" || activity.tone === "pending") && <i className="board-spinner" aria-hidden="true" />}
          {activity.text}
        </span>
        <time dateTime={session.last_activity_at}>{elapsed(session.last_activity_at, now)}</time>
      </footer>
      <label className="board-card-move">
        <span className="sr-only">Mover {session.title} para a coluna</span>
        <select
          aria-label={`Mover ${session.title} para a coluna`}
          value={column}
          disabled={!movable}
          onChange={(event) => onMove(session.id, event.target.value as BoardCard["column"])}
        >
          {(["backlog", "in_progress", "blocked", "review", "done"] as const).map((lane) => (
            <option key={lane} value={lane}>
              Mover para: {lane === "backlog" ? "A fazer" : lane === "in_progress" ? "Em execução" : lane === "blocked" ? "Aguardando você" : lane === "review" ? "Em revisão" : "Concluído"}
            </option>
          ))}
        </select>
      </label>
    </article>
  );
}
