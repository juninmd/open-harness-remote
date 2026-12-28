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
  INBOX_SEVERITY_FILTERS,
  hiddenDismissedCount,
  inboxSeverityCounts,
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
  delegation_result: "check",
  delegation_failed: "alert-triangle",
};

const SEVERITY_LABEL: Record<InboxItem["severity"], string> = {
  critical: "Crítico",
  warning: "Atenção",
  success: "Revisão",
  info: "Atividade",
};

function target(item: InboxItem): string {
  if (item.type === "lane_sync") return "/settings#lanes-settings";
  if (item.sessionId) return `/session?id=${encodeURIComponent(item.sessionId)}`;
  return "/";
}

/** Unified attention inbox derived from real session state, PRs and lane sync failures. */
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

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const next = await api<InboxItem[]>("/api/inbox");
      setItems(next);
      setUpdatedAt(new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
      setError("");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar o inbox."));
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
    const isDismissed = dismissed.has(id);
    setDismissed(current => {
      const next = toggleDismissedSet(current, id);
      saveDismissed(next);
      return next;
    });
    setFeedback(isDismissed ? "Sinal restaurado." : "Sinal dispensado. Ele reaparece se o problema mudar.");
  }, [dismissed]);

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
        <PageHeader title="Inbox" description="Falhas de sessão, aprovações pendentes, PRs e erros do sync de labels reunidos em um só lugar." />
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
            return (
              <li key={item.id} className={`inbox-item severity-${item.severity}${isDismissed ? " is-dismissed" : ""}`} data-dismissed={isDismissed ? "true" : undefined}>
                <span className={`inbox-icon tone-${item.severity}`} aria-hidden="true"><Icon name={TYPE_ICON[item.type]} /></span>
                <div className="inbox-copy">
                  <span className="inbox-meta">
                    <span className={`inbox-severity severity-${item.severity}`}>{SEVERITY_LABEL[item.severity]}</span>
                    {isDismissed && <span className="inbox-dismissed-badge">Dispensado</span>}
                    {item.repository && <small>{item.repository.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "")}</small>}
                  </span>
                  <strong>{item.title}</strong>
                  <p>{item.description}</p>
                </div>
                <div className="inbox-actions">
                  <Link className="button ghost small" href={target(item)}>{item.actionLabel}</Link>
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
                <p className="muted">Falhas de sessão, sessões paradas, PRs e erros do sync de labels aparecem aqui.</p>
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
