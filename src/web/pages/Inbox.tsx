import { plural } from "../app/format";
import { useCallback, useEffect, useState } from "react";
import type { InboxItem } from "../../server/inbox";
import { api, errorMessage } from "../app/api";
import { Icon, type IconName } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { pollWhileVisible } from "../app/poll";
import { Link } from "../app/router";
import { Shell } from "../app/Shell";

const TYPE_ICON: Record<InboxItem["type"], IconName> = {
  session_error: "alert-triangle",
  session_waiting: "clock",
  session_running: "activity",
  pr_review: "git-pull-request",
  lane_sync: "columns",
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

  return (
    <Shell active="inbox" eyebrow="Atenção" title="Inbox" actions={
      <button id="inbox-refresh" type="button" className="button ghost small" disabled={refreshing} onClick={() => void refresh()}>
        <Icon name={refreshing ? "loader" : "refresh-cw"} className={refreshing ? "icon spin" : "icon"} />Atualizar
      </button>
    }>
      <div className="page-stack inbox-shell">
        <PageHeader title="Inbox" description="Falhas de sessão, aprovações pendentes, PRs e erros do sync de labels reunidos em um só lugar." />
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <p id="inbox-status" className="board-status" role="status">
          {items === undefined ? "Carregando…" : `${plural(items.length, "sinal", "sinais")}${updatedAt ? ` · atualizado ${updatedAt}` : ""}`}
        </p>
        <ul id="inbox-list" className="inbox-list" aria-label="Sinais de atenção">
          {(items ?? []).map((item) => (
            <li key={item.id} className={`inbox-item severity-${item.severity}`}>
              <span className={`inbox-icon tone-${item.severity}`} aria-hidden="true"><Icon name={TYPE_ICON[item.type]} /></span>
              <div className="inbox-copy">
                <span className="inbox-meta"><span className={`inbox-severity severity-${item.severity}`}>{SEVERITY_LABEL[item.severity]}</span>{item.repository && <small>{item.repository.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "")}</small>}</span>
                <strong>{item.title}</strong>
                <p>{item.description}</p>
              </div>
              <Link className="button ghost small" href={target(item)}>{item.actionLabel}</Link>
            </li>
          ))}
        </ul>
        {items && items.length === 0 && (
          <div id="inbox-empty" className="empty-state">
            <span className="empty-icon" aria-hidden="true"><Icon name="inbox" /></span>
            <h3>Nada pedindo atenção</h3>
            <p className="muted">Falhas de sessão, sessões paradas, PRs e erros do sync de labels aparecem aqui.</p>
          </div>
        )}
      </div>
    </Shell>
  );
}
