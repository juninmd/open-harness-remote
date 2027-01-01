import { useEffect, useState } from "react";
import { failureCodeMeta } from "../../../shared/failure-codes";
import { canAutoArchiveSession } from "../../../shared/session-retention";
import type { SessionList } from "../../../server/sessions";
import { Icon, type IconName } from "../../app/Icon";
import { relativeTime, repoLabel, stateMeta, plural } from "../../app/format";
import { Link } from "../../app/router";
import { StatusChip } from "../../app/StatusChip";

export type SessionItem = SessionList["sessions"][number];

export function pullRequestArchiveCountdown(session: SessionItem): string | undefined {
  if (!canAutoArchiveSession(session)) return undefined;
  const lastActivity = Date.parse(session.last_activity_at ?? "");
  const pullRequestCreated = Date.parse(session.pull_request_created_at ?? "");
  if (!Number.isFinite(lastActivity) || !Number.isFinite(pullRequestCreated)) return undefined;
  const remaining = Math.max(0, Math.max(lastActivity, pullRequestCreated) + 24 * 60 * 60 * 1000 - Date.now());
  if (remaining < 60_000) return "em menos de 1 min";
  const hours = Math.ceil(remaining / (60 * 60 * 1000));
  return hours >= 24 ? `em ${plural(Math.ceil(hours / 24), "dia", "dias")}` : `em ${hours} h`;
}

function ActionButton({ label, icon, variant = "ghost", disabled, onClick, session }: {
  label: string;
  icon: IconName;
  variant?: "primary" | "ghost" | "danger";
  disabled?: boolean;
  onClick: () => void;
  session?: string;
}) {
  return (
    <button type="button" className={`button ${variant} small action`} disabled={disabled} data-session={session} onClick={onClick}>
      <Icon name={icon} />
      <span className="button-label">{label}</span>
    </button>
  );
}

export type SessionHandlers = {
  resume: (session: SessionItem) => void;
  stop: (session: SessionItem) => void;
  archive: (session: SessionItem) => void;
  createPullRequest: (session: SessionItem) => void;
  rename: (session: SessionItem, title: string) => void;
};

export function SessionCard({ session, full, busy, unseen = false, terminalEnabled, pinned = false, selectMode = false, selected = false, onTogglePin, onToggleSelect, handlers }: {
  session: SessionItem;
  full: boolean;
  busy: boolean;
  unseen?: boolean;
  terminalEnabled: boolean;
  pinned?: boolean;
  selectMode?: boolean;
  selected?: boolean;
  onTogglePin?: (session: SessionItem) => void;
  onToggleSelect?: (session: SessionItem) => void;
  handlers: SessionHandlers;
}) {
  const meta = stateMeta(session.state);
  const failure = failureCodeMeta(session.failure_code);
  const countdown = session.github_pr_number ? pullRequestArchiveCountdown(session) : undefined;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(session.title);
  // Phones list one line per session; the row's actions open on demand.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!renaming) setDraft(session.title);
  }, [session.title, renaming]);

  const cancelRename = () => {
    setRenaming(false);
    setDraft(session.title);
  };
  const commitRename = () => {
    const title = draft.trim();
    setRenaming(false);
    if (!title || title === session.title) return;
    handlers.rename(session, title);
  };

  return (
    <li
      className={`session-card${session.state === "archived" ? " is-archived" : ""}${expanded ? " is-open" : ""}${pinned ? " is-pinned" : ""}${selected ? " is-selected" : ""}`}
      data-state={session.state}
      data-session-state={meta.tone}
      data-unseen={unseen ? "true" : undefined}
      data-pinned={pinned ? "true" : undefined}
    >
      <div className="session-card-tools">
        {selectMode && (
          <label className="session-card-select">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect?.(session)}
              aria-label={`Selecionar ${session.title}`}
            />
          </label>
        )}
        <button type="button" className="icon-button session-more" aria-label={`Ações de ${session.title}`} aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
          <Icon name="more-horizontal" />
        </button>
        {pinned && <span className="session-pin-badge"><Icon name="pin" /><span>Fixada</span></span>}
        <button
          type="button"
          className={`icon-button session-pin-button${pinned ? " is-on" : ""}`}
          aria-label={`${pinned ? "Desafixar" : "Fixar"} ${session.title}`}
          aria-pressed={pinned}
          title={pinned ? "Desafixar" : "Fixar no topo"}
          onClick={() => onTogglePin?.(session)}
        >
          <Icon name="pin" />
        </button>
        <button
          type="button"
          className="icon-button session-rename-button"
          aria-label={`Renomear ${session.title}`}
          title="Renomear sessão"
          onClick={() => { setDraft(session.title); setRenaming(true); }}
        >
          <Icon name="pencil" />
        </button>
      </div>
      {renaming ? (
        <form
          className="session-rename-form"
          onSubmit={event => { event.preventDefault(); commitRename(); }}
        >
          <label className="sr-only" htmlFor={`rename-${session.id}`}>Novo título da sessão</label>
          <input
            id={`rename-${session.id}`}
            aria-label={`Novo título para ${session.title}`}
            value={draft}
            maxLength={100}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => { if (event.key === "Escape") cancelRename(); }}
            autoFocus
          />
          <button type="submit" className="button primary small" disabled={!draft.trim()}>
            <span className="button-label">Salvar</span>
          </button>
          <button type="button" className="button ghost small" onClick={cancelRename}>
            <span className="button-label">Cancelar</span>
          </button>
        </form>
      ) : (
        <Link className="session-card-main" href={`/session?id=${encodeURIComponent(session.id)}`}>
          <div className="session-card-top">
            <span className="session-card-status">
              <StatusChip state={session.state} />
              {unseen && <span className="session-unseen-dot" role="img" aria-label="Novidade não vista" title="Novidade não vista" />}
            </span>
            <time dateTime={session.last_activity_at ?? undefined} title={session.last_activity_at ? new Date(session.last_activity_at).toLocaleString("pt-BR") : ""}>{relativeTime(session.last_activity_at)}</time>
          </div>
          <h3>{session.title}</h3>
          <div className="session-card-meta">
            {session.repository_url ? (
              <>
                <span className="meta-item"><Icon name="git-branch" /><span>{repoLabel(session.repository_url)}</span></span>
                {session.default_branch && <span className="meta-item meta-mono"><span className="meta-label">base</span><span>{session.default_branch}</span></span>}
                {session.work_branch && <span className="meta-item meta-mono"><span className="meta-label">work</span><span>{session.work_branch}</span></span>}
              </>
            ) : (
              <span className="meta-item"><Icon name="server" /><span>Workspace efêmero sem repositório</span></span>
            )}
          </div>
          {(session.last_error || failure) && (
            <p className="session-card-note is-warn" data-failure-code={session.failure_code ?? undefined} title={failure?.hint}>
              <Icon name="alert-triangle" />
              <span>
                {failure && <strong className="failure-code">{failure.label}</strong>}
                {failure && session.last_error ? ": " : null}
                {session.last_error}
              </span>
            </p>
          )}
          {countdown && <p className="session-card-note"><Icon name="clock" /><span>{`Arquivamento automático ${countdown}`}</span></p>}
        </Link>
      )}
      <div className="session-card-actions">
        {session.github_pr_url && (
          <a className="button ghost small action" href={session.github_pr_url} target="_blank" rel="noopener noreferrer">
            <Icon name="git-pull-request" />
            <span className="button-label">{`PR #${session.github_pr_number}`}</span>
            <Icon name="external-link" className="icon tiny" />
          </a>
        )}
        {session.state === "stopped" && (
          <>
            <ActionButton label="Retomar" icon="play" variant="primary" session={session.id} disabled={busy || full} onClick={() => handlers.resume(session)} />
            {session.repository_url && !session.github_pr_url && (
              <ActionButton label="Criar PR/MR" icon="git-pull-request" disabled={busy} onClick={() => handlers.createPullRequest(session)} />
            )}
            <ActionButton label="Arquivar" icon="archive" variant="danger" disabled={busy} onClick={() => handlers.archive(session)} />
          </>
        )}
        {(session.state === "starting" || session.state === "running") && (
          <ActionButton label="Parar" icon="stop" session={session.id} disabled={busy} onClick={() => handlers.stop(session)} />
        )}
        {terminalEnabled && session.state === "running" && (
          <Link className="button ghost small action" href={`/terminal?id=${encodeURIComponent(session.id)}`}>
            <Icon name="terminal" />
            <span className="button-label">TUI</span>
          </Link>
        )}
      </div>
    </li>
  );
}
