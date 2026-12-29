import { plural } from "../app/format";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { InboxItem } from "../../server/inbox";
import { api, errorMessage } from "../app/api";
import { Icon, type IconName } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { pollWhileVisible } from "../app/poll";
import { Link } from "../app/router";
import { Shell } from "../app/Shell";
import {
  APPROVAL_OPTIONS,
  PERMISSION_REPLY_ERROR,
  replyToPermission,
  type PermissionReply,
} from "./approvalOptions";
import {
  INBOX_SEVERITY_FILTERS,
  hiddenDismissedCount,
  inboxSeverityCounts,
  inboxTypeLabel,
  isBlockingInboxRequest,
  loadDismissed,
  presentDismissedCount,
  saveDismissed,
  toggleDismissedSet,
  visibleInboxItems,
  type InboxSeverityFilter,
} from "./inboxView";

const TYPE_ICON: Record<InboxItem["type"], IconName> = {
  session_error: "alert-triangle",
  session_waiting: "clock",
  session_running: "activity",
  pr_review: "git-pull-request",
  lane_sync: "columns",
  permission: "key",
  question: "message-square",
  secret_request: "key",
  delegation_result: "check",
  delegation_failed: "alert-triangle",
};

const TONE_CLASS = { primary: "primary", secondary: "ghost", danger: "danger" } as const;

function target(item: InboxItem): string {
  if (item.type === "lane_sync") return "/settings#lanes-settings";
  if (item.sessionId) return `/session?id=${encodeURIComponent(item.sessionId)}`;
  return "/";
}

/** Unified attention inbox derived from real session state, PRs, lane sync failures and pending approvals. */
export function Inbox() {
  const [items, setItems] = useState<InboxItem[]>();
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState("");
  const [query, setQuery] = useState("");
  const [severity, setSeverity] = useState<InboxSeverityFilter>("all");
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => loadDismissed());
  const [showDismissed, setShowDismissed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [replying, setReplying] = useState<{ itemId: string; reply: PermissionReply }>();

  const refresh = useCallback(async (options?: { keepError?: boolean }) => {
    setRefreshing(true);
    try {
      const next = await api<InboxItem[]>("/api/inbox");
      setItems(next);
      setUpdatedAt(new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
      if (!options?.keepError) setError("");
    } catch (failure) {
      if (!options?.keepError) setError(errorMessage(failure, "Não foi possível carregar o inbox."));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const stop = pollWhileVisible(refresh, 5_000);
    return stop;
  }, [refresh]);

  const allItems = useMemo(() => items ?? [], [items]);
  const counts = useMemo(() => inboxSeverityCounts(allItems, dismissed, showDismissed), [allItems, dismissed, showDismissed]);
  const hiddenCount = hiddenDismissedCount(allItems, dismissed, showDismissed);
  const dismissedPresent = presentDismissedCount(allItems, dismissed);
  const visible = useMemo(
    () => visibleInboxItems(allItems, { severity, query, dismissed, showDismissed }),
    [allItems, severity, query, dismissed, showDismissed],
  );
  const allHidden = !showDismissed && allItems.length > 0 && counts.all === 0;

  const updateDismissed = useCallback((id: string) => {
    setDismissed(current => {
      const next = toggleDismissedSet(current, id);
      saveDismissed(next);
      setFeedback(current.has(id) ? "Sinal restaurado." : "Sinal dispensado. Ele reaparece se o problema mudar.");
      return next;
    });
  }, []);

  const reply = useCallback(async (item: InboxItem, value: PermissionReply) => {
    if (item.type !== "permission" || !item.permission || !item.sessionId) return;
    setReplying({ itemId: item.id, reply: value });
    setError("");
    try {
      await replyToPermission(item.sessionId, item.permission.id, value);
      // Drop the card immediately; the refresh confirms the pod state and picks up any other changes.
      setItems(current => current?.filter(entry => entry.id !== item.id));
      setFeedback(value === "reject" ? "Autorização recusada." : "Autorização respondida.");
      await refresh();
    } catch (failure) {
      // A 409 means the permission was already answered elsewhere; refresh removes the stale card.
      const message = errorMessage(failure, PERMISSION_REPLY_ERROR);
      setError(message);
      await refresh({ keepError: true });
    } finally {
      setReplying(undefined);
    }
  }, [refresh]);

  const status = items === undefined
    ? "Carregando…"
    : [
      plural(visible.length, "sinal", "sinais"),
      hiddenCount ? plural(hiddenCount, "dispensado oculto", "dispensados ocultos") : "",
      feedback,
      updatedAt ? `atualizado ${updatedAt}` : "",
    ].filter(Boolean).join(" · ");

  return (
    <Shell active="inbox" eyebrow="Atenção" title="Inbox" actions={
      <button id="inbox-refresh" type="button" className="button ghost small" disabled={refreshing} onClick={() => void refresh()}>
        <Icon name={refreshing ? "loader" : "refresh-cw"} className={refreshing ? "icon spin" : "icon"} />Atualizar
      </button>
    }>
      <div className="page-stack inbox-shell">
        <PageHeader title="Inbox" description="Falhas de sessão, aprovações, perguntas e segredos pendentes, PRs e erros do sync de labels reunidos em um só lugar." />
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <div className="board-filters inbox-toolbar">
          <label className="board-search">
            <Icon name="search" />
            <input
              id="inbox-search"
              type="search"
              aria-label="Buscar no inbox"
              placeholder="Buscar título, descrição, repositório ou tipo"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </label>
          <div id="inbox-filters" className="board-chips" role="group" aria-label="Filtrar por gravidade">
            {INBOX_SEVERITY_FILTERS.map(filter => (
              <button
                key={filter.key}
                type="button"
                className={`board-chip${severity === filter.key ? " is-on" : ""}`}
                aria-pressed={severity === filter.key}
                onClick={() => setSeverity(filter.key)}
              >
                {filter.label} <span className="board-chip-count">{counts[filter.key]}</span>
              </button>
            ))}
          </div>
          {dismissedPresent > 0 && (
            <button
              id="inbox-show-dismissed"
              type="button"
              className={`button ghost small${showDismissed ? " is-active" : ""}`}
              aria-pressed={showDismissed}
              onClick={() => setShowDismissed(current => !current)}
            >
              <Icon name={showDismissed ? "x" : "archive"} />
              <span className="button-label">{showDismissed ? "Ocultar dispensados" : `Mostrar dispensados (${dismissedPresent})`}</span>
            </button>
          )}
        </div>
        <p id="inbox-status" className="board-status" role="status">{status}</p>
        <ul id="inbox-list" className="inbox-list" aria-label="Sinais de atenção">
          {visible.map((item) => {
            const isDismissed = dismissed.has(item.id);
            const isPermission = item.type === "permission" && Boolean(item.permission) && Boolean(item.sessionId);
            const blockingRequest = isBlockingInboxRequest(item);
            const showSessionLink = (isPermission || blockingRequest) && Boolean(item.sessionTitle);
            const pendingReply = replying?.itemId === item.id;
            const dismiss = (
              <button
                type="button"
                className="button ghost small inbox-dismiss"
                aria-label={`${isDismissed ? "Restaurar" : "Dispensar"} ${item.title}`}
                title={isDismissed ? "Voltar a mostrar este sinal" : "Ocultar até o estado mudar"}
                onClick={() => updateDismissed(item.id)}
              >
                <Icon name={isDismissed ? "undo" : "x"} />
                <span className="button-label">{isDismissed ? "Restaurar" : "Dispensar"}</span>
              </button>
            );
            return (
              <li
                key={item.id}
                className={`inbox-item severity-${item.severity}${isDismissed ? " is-dismissed" : ""}${isPermission ? " is-permission" : ""}${blockingRequest ? " is-request" : ""}`}
                data-type={item.type}
                data-dismissed={isDismissed ? "true" : undefined}
              >
                <span className={`inbox-icon tone-${item.severity}`} aria-hidden="true"><Icon name={TYPE_ICON[item.type]} /></span>
                <div className="inbox-copy">
                  <span className="inbox-meta">
                    <span className={`inbox-severity severity-${item.severity}`}>
                      {inboxTypeLabel(item)}
                    </span>
                    {isDismissed && <span className="inbox-dismissed-badge">Dispensado</span>}
                    {showSessionLink && item.sessionTitle && (
                      <Link className="inbox-session-link" href={target(item)}>{item.sessionTitle}</Link>
                    )}
                    {item.repository && <small>{item.repository.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "")}</small>}
                  </span>
                  <strong>{item.title}</strong>
                  <p>{item.description}</p>
                  {isPermission && item.permission && item.permission.resources.length > 0 && (
                    <pre className="inbox-permission-detail">{item.permission.resources.join("\n")}</pre>
                  )}
                </div>
                <div className="inbox-actions">
                  {isPermission && item.permission ? (
                    <>
                      <div className="inbox-approval-actions" role="group" aria-label={`Responder autorização ${item.permission.action}`}>
                        {APPROVAL_OPTIONS.map(option => {
                          const busy = pendingReply && replying?.reply === option.reply;
                          return (
                            <button
                              key={option.reply}
                              type="button"
                              className={`button small ${TONE_CLASS[option.tone]}`}
                              disabled={pendingReply}
                              aria-busy={busy ? "true" : undefined}
                              onClick={() => void reply(item, option.reply)}
                            >
                              <Icon name={busy ? "loader" : option.icon} className={busy ? "icon spin" : "icon"} />
                              <span className="button-label">{option.label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="inbox-approval-links">
                        <Link className="button ghost small" href={target(item)}>{item.actionLabel}</Link>
                        {dismiss}
                      </div>
                    </>
                  ) : (
                    <>
                      <Link className="button ghost small" href={target(item)}>{item.actionLabel}</Link>
                      {!blockingRequest && dismiss}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {items && visible.length === 0 && (
          <div id="inbox-empty" className="empty-state">
            <span className="empty-icon" aria-hidden="true"><Icon name="inbox" /></span>
            {allHidden ? (
              <>
                <h3>Tudo dispensado por aqui</h3>
                <p className="muted">{plural(dismissedPresent, "sinal dispensado", "sinais dispensados")} neste navegador. Use “Mostrar dispensados” para restaurar algum.</p>
              </>
            ) : allItems.length === 0 ? (
              <>
                <h3>Nada pedindo atenção</h3>
                <p className="muted">Falhas de sessão, aprovações, perguntas e pedidos de segredo, sessões paradas, PRs e erros do sync de labels aparecem aqui.</p>
              </>
            ) : (
              <>
                <h3>Nenhum sinal combina com os filtros</h3>
                <p className="muted">Ajuste a busca ou escolha outra gravidade para ver os sinais.</p>
              </>
            )}
          </div>
        )}
      </div>
    </Shell>
  );
}
