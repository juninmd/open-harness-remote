import { plural } from "../app/format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BOARD_COLUMNS,
  elapsed,
  filterBoard,
  firstColumnWithCards,
  groupBoard,
  hasFilters,
  noFilters,
  PR_FILTERS,
  type BoardCard,
  type BoardColumn,
  type BoardPr,
  type PrFilter,
} from "../../shared/board";
import type { GithubPullRequestStatus } from "../../server/providers";
import type { SessionList } from "../../server/sessions";
import type { LaneSettings } from "../../server/lanes";
import { api, errorMessage } from "../app/api";
import { Icon } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { navigate } from "../app/router";
import { pollWhileVisible } from "../app/poll";
import { Shell } from "../app/Shell";
import { BoardCardView } from "./board/BoardCard";

function toBoardPr(status: GithubPullRequestStatus): BoardPr {
  return { state: status.state, checks: status.checks, passed: status.passed, total: status.total };
}

/** Kanban of sessions: columns follow execution, attention, PR checks and stored lanes. */
export function Board() {
  const [snapshot, setSnapshot] = useState<SessionList>();
  const [lanes, setLanes] = useState<LaneSettings>();
  const [prs, setPrs] = useState<Record<string, BoardPr | null>>({});
  const [filters, setFilters] = useState(noFilters);
  const [error, setError] = useState("");
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [list, settings] = await Promise.all([
        api<SessionList>("/api/sessions"),
        api<LaneSettings>("/api/lanes"),
      ]);
      setSnapshot(list);
      setLanes(settings);
      const withPr = list.sessions
        .filter((session) => session.github_pr_url && session.state !== "archived")
        .slice(0, 60)
        .map((session) => session.id);
      if (withPr.length > 0) {
        try {
          const statuses = await api<Record<string, GithubPullRequestStatus | null>>(
            `/api/pull-requests/statuses?ids=${encodeURIComponent(withPr.join(","))}`,
          );
          setPrs(Object.fromEntries(Object.entries(statuses).map(([id, status]) => [id, status ? toBoardPr(status) : null])));
        } catch {
          // The board still works without live PR checks.
        }
      } else setPrs({});
      setLastRefresh(new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
      setError("");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar o quadro."));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const stop = pollWhileVisible(refresh, 5_000);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => { stop(); clearInterval(clock); };
  }, [refresh]);

  const move = useCallback(async (id: string, lane: BoardColumn) => {
    const session = snapshot?.sessions.find((item) => item.id === id);
    if (!session || session.board_lane === lane) return;
    setMoving((current) => new Set(current).add(id));
    setError("");
    try {
      await api(`/api/sessions/${id}/lane`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lane }),
      });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível mover o card."));
    } finally {
      setMoving((current) => { const next = new Set(current); next.delete(id); return next; });
    }
  }, [snapshot, refresh]);

  const all = useMemo(() => groupBoard(snapshot?.sessions ?? [], prs), [snapshot, prs]);
  const columns = useMemo(() => filterBoard(all, filters), [all, filters]);
  const delegationMeta = useMemo(() => {
    const titles = new Map((snapshot?.sessions ?? []).map(session => [session.id, session.title]));
    const childCounts = new Map<string, number>();
    for (const session of snapshot?.sessions ?? []) {
      if (!session.parent_session_id || session.state === "archived" || session.state === "archiving") continue;
      childCounts.set(session.parent_session_id, (childCounts.get(session.parent_session_id) ?? 0) + 1);
    }
    return { titles, childCounts };
  }, [snapshot]);
  const total = BOARD_COLUMNS.reduce((sum, column) => sum + columns[column.id].length, 0);
  const boardRef = useRef<HTMLElement>(null);
  const scrolledToColumn = useRef(false);
  // On a phone one column fills the screen: scroll once to the first column with cards instead of an empty one.
  useEffect(() => {
    if (scrolledToColumn.current || !snapshot || !window.matchMedia("(max-width: 767px)").matches) return;
    const first = firstColumnWithCards(columns);
    const board = boardRef.current;
    if (!first || !board) return;
    const target = board.querySelector<HTMLElement>(`.board-column.is-${first}`);
    if (!target) return;
    scrolledToColumn.current = true;
    board.scrollLeft = target.offsetLeft - board.offsetLeft;
  }, [columns, snapshot]);
  const togglePr = (id: PrFilter) => {
    setFilters((current) => {
      const pr = new Set(current.pr);
      if (pr.has(id)) pr.delete(id);
      else pr.add(id);
      return { ...current, pr };
    });
  };
  const onDrop = (lane: BoardColumn, event: React.DragEvent) => {
    event.preventDefault();
    const id = event.dataTransfer.getData("text/session-id");
    if (id) void move(id, lane);
  };
  const laneSync = lanes?.enabled
    ? lanes.status.repos.length
      ? lanes.status.repos.every((repo) => repo.ok)
        ? `Sync de labels ativo · último ${lanes.status.lastSyncAt ? new Date(lanes.status.lastSyncAt).toLocaleTimeString("pt-BR") : "pendente"}`
        : `Sync de labels com falha em ${lanes.status.repos.filter((repo) => !repo.ok).map((repo) => repo.name).join(", ")}`
      : "Sync de labels ativo"
    : "Sync de labels desativado";

  return (
    <Shell active="board" eyebrow="Fluxo" title="Quadro" actions={
      <>
        <span id="board-sync" className={`board-sync-pill${lanes?.enabled ? " is-on" : ""}`}>{laneSync}</span>
        <button id="board-refresh" type="button" className="button ghost small" disabled={refreshing} onClick={() => void refresh()}>
          <Icon name={refreshing ? "loader" : "refresh-cw"} className={refreshing ? "icon spin" : "icon"} />Atualizar
        </button>
      </>
    }>
      <div className="page-stack board-shell">
        <PageHeader
          title="Quadro"
          meta={<span className="page-count">{total}</span>}
          description="Colunas seguem o estado real: execução, atenção, CI e revisões do PR."
        />
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <div className="board-filters">
          <label className="board-search">
            <Icon name="search" />
            <input
              type="search"
              id="board-search"
              aria-label="Buscar no quadro"
              placeholder="Buscar sessão, repositório, branch ou issue"
              value={filters.query}
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            />
          </label>
          <div className="board-chips">
            {PR_FILTERS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className={`board-chip${filters.pr.has(id) ? " is-on" : ""}`}
                aria-pressed={filters.pr.has(id)}
                onClick={() => togglePr(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {hasFilters(filters) && (
            <button type="button" className="button ghost small" onClick={() => setFilters(noFilters())}>Limpar filtros</button>
          )}
          <span id="board-status" role="status" className="board-status">
            {plural(total, "card", "cards")}{lastRefresh ? ` · atualizado ${lastRefresh}` : ""}
            {lanes?.enabled ? "" : " · ative o sync em Providers → Quadro e issues"}
          </span>
        </div>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be focusable (WCAG 2.1.1) */}
        <section id="board-columns" ref={boardRef} className="board-columns" aria-label="Colunas do quadro" tabIndex={0}>
          {BOARD_COLUMNS.map(({ id, label, hint }) => (
            <section
              key={id}
              className={`board-column is-${id}`}
              aria-label={`${label}, ${columns[id].length}`}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => onDrop(id, event)}
            >
              <header>
                <span className={`board-column-dot tone-${id}`} aria-hidden="true" />
                <h2>{label}</h2>
                <span className="board-column-count">{columns[id].length}</span>
              </header>
              <p className="board-column-hint">{hint}</p>
              <div className="board-column-cards">
                {columns[id].map((card) => (
                  <BoardCardView
                    key={card.session.id}
                    card={card}
                    now={now}
                    parentTitle={card.session.parent_session_id ? delegationMeta.titles.get(card.session.parent_session_id) : undefined}
                    delegatedCount={delegationMeta.childCounts.get(card.session.id) ?? 0}
                    onOpen={(sessionId) => navigate(`/session?id=${encodeURIComponent(sessionId)}`)}
                    onMove={(sessionId, lane) => void move(sessionId, lane)}
                  />
                ))}
                {columns[id].length === 0 && <p className="board-column-empty">Nenhum card aqui.</p>}
              </div>
            </section>
          ))}
        </section>
        <p className="board-help">Arraste um card parado ou use o seletor “Mover para” para trocar a coluna. Com o sync ativo, a coluna vira o label da issue no GitHub/GitLab (e o contrário também).</p>
      </div>
    </Shell>
  );
}
