import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canAutoArchiveSession } from "../../shared/session-retention";
import type { SessionList } from "../../server/sessions";
import { pollWhileVisible } from "../app/poll";
import { api, errorMessage } from "../app/api";
import { playAlertSound } from "../app/browser-alerts";
import { formatNumber, plural } from "../app/format";
import { Icon } from "../app/Icon";
import { changedSessions, loadUnseenSessions, sameSessionSet, saveUnseenSessions } from "../app/session-attention";
import { useAuth } from "../app/auth";
import { PageHeader } from "../app/PageHeader";
import { Shell } from "../app/Shell";
import { titleWithUnseen } from "../app/unseen";
import { CreateForm } from "./sessions/CreateForm";
import { PrDialog, type PrRequest } from "./sessions/PrDialog";
import { SessionCard, type SessionHandlers, type SessionItem } from "./sessions/SessionCard";
import {
  ALL_REPOS,
  filterSessionsByRepository,
  groupSessionsByRepository,
  loadCollapsedProjects,
  loadGroupByRepo,
  loadPinned,
  loadRepoFilter,
  matchesSessionQuery,
  orderSessions,
  repositoryLabel,
  repositoryOptions,
  saveCollapsedProjects,
  saveGroupByRepo,
  savePinned,
  saveRepoFilter,
  setAllProjectsCollapsed,
  setPinnedMany,
  summarizeProjectGroup,
  toggleCollapsedProject,
  togglePinnedSet,
} from "./sessions/sessionList";

type Filter = "all" | "active" | "stopped";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "Todas" },
  { key: "active", label: "Ativas" },
  { key: "stopped", label: "Paradas" },
];
const FALLBACK = "Falha ao acessar o gerenciador.";
const isActive = (session: SessionItem) => ["starting", "running", "stopping"].includes(session.state);

const EMPTY_COPY: Record<Filter, { title: string; text: string }> = {
  all: { title: "Nenhuma sessão por aqui", text: "Crie a primeira sessão para iniciar uma conversa com o OpenCode em um workspace isolado." },
  active: { title: "Nenhuma sessão ativa", text: "Retome uma sessão parada ou crie uma nova para começar." },
  stopped: { title: "Nenhuma sessão parada", text: "Quando você parar uma sessão, ela aparece aqui com o workspace preservado." },
};

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {children}
      </dd>
    </div>
  );
}

export function Sessions() {
  const { auth } = useAuth();
  const [snapshot, setSnapshot] = useState<SessionList>();
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [repoFilter, setRepoFilter] = useState(() => loadRepoFilter());
  const [groupByRepo, setGroupByRepo] = useState(() => loadGroupByRepo());
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => loadCollapsedProjects());
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => loadPinned());
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [prRequest, setPrRequest] = useState<PrRequest>();
  const [unseen, setUnseen] = useState<ReadonlySet<string>>(() => loadUnseenSessions());
  const previousSignals = useRef<Map<string, string>>(new Map());
  const refreshVersion = useRef(0);
  const hasSnapshot = useRef(false);

  useEffect(() => {
    document.title = titleWithUnseen("Harness Remote", unseen.size);
  }, [unseen]);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    const next = await api<SessionList>("/api/sessions");
    if (version !== refreshVersion.current) return;
    hasSnapshot.current = true;
    setSnapshot(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      try {
        await refresh();
      } catch (failure) {
        if (!cancelled && !hasSnapshot.current) setError(errorMessage(failure, FALLBACK));
      }
    }
    void poll();
    const stop = pollWhileVisible(poll, 2500);
    return () => { cancelled = true; stop(); };
  }, [refresh]);

  useEffect(() => {
    if (!snapshot) return;
    const hadSnapshot = previousSignals.current.size > 0;
    const result = changedSessions(previousSignals.current, snapshot.sessions, null, unseen);
    const added = hadSnapshot && [...result.unseen].some(id => !unseen.has(id));
    previousSignals.current = result.snapshot;
    if (added) playAlertSound("finished");
    if (!sameSessionSet(result.unseen, unseen)) {
      setUnseen(result.unseen);
      saveUnseenSessions(result.unseen);
    }
  }, [snapshot, unseen]);

  const runAction = useCallback(async (sessionId: string, request: () => Promise<unknown>) => {
    setBusy(current => new Set(current).add(sessionId));
    setError("");
    try {
      await request();
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure, FALLBACK));
    } finally {
      setBusy(current => { const next = new Set(current); next.delete(sessionId); return next; });
    }
  }, [refresh]);

  const askPullRequest = useCallback((title: string, body: string) => new Promise<{ title: string; body: string } | undefined>(resolve => {
    setPrRequest({ title, body, resolve: value => { setPrRequest(undefined); resolve(value); } });
  }), []);

  const handlers = useMemo<SessionHandlers>(() => ({
    resume: session => void runAction(session.id, () => api(`/api/sessions/${session.id}/resume`, { method: "POST" })),
    stop: session => void runAction(session.id, () => api(`/api/sessions/${session.id}/stop`, { method: "POST" })),
    archive: session => {
      if (!window.confirm("Arquivar esta sessão apagará permanentemente o PVC e os arquivos do workspace. A transcrição ficará disponível em modo somente leitura. Continuar?")) return;
      void runAction(session.id, () => api(`/api/sessions/${session.id}/archive`, { method: "POST" }));
    },
    createPullRequest: session => {
      void (async () => {
        const input = await askPullRequest(`Trabalho: ${session.title}`, "Criado pelo Harness Remote.");
        if (!input) return;
        await runAction(session.id, () => api(`/api/sessions/${session.id}/pull-request`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: input.title, body: input.body }),
        }));
      })();
    },
    rename: (session, title) => void runAction(session.id, () => api(`/api/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    })),
  }), [runAction, askPullRequest]);

  const chooseRepo = useCallback((key: string) => {
    setRepoFilter(key);
    saveRepoFilter(key);
  }, []);
  const toggleGrouping = useCallback(() => {
    setGroupByRepo(current => {
      const next = !current;
      saveGroupByRepo(next);
      return next;
    });
  }, []);
  const toggleProject = useCallback((key: string) => {
    setCollapsedProjects(current => {
      const next = toggleCollapsedProject(current, key);
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

  const updatePinned = useCallback((updater: (current: ReadonlySet<string>) => Set<string>) => {
    setPinned(current => {
      const next = updater(current);
      savePinned(next);
      return next;
    });
  }, []);
  const togglePin = useCallback((session: SessionItem) => {
    updatePinned(current => togglePinnedSet(current, session.id));
  }, [updatePinned]);
  const toggleSelected = useCallback((session: SessionItem) => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(session.id)) next.delete(session.id);
      else next.add(session.id);
      return next;
    });
  }, []);

  const sessions = snapshot?.sessions ?? [];
  const maximum = snapshot?.capacity ?? 0;
  const occupied = snapshot?.occupied ?? 0;
  const full = snapshot ? occupied >= maximum : false;
  const active = sessions.filter(isActive);
  const stopped = sessions.filter(session => session.state === "stopped").length;
  const archived = sessions.filter(session => session.state === "archived").length;
  const pullRequestSessions = sessions.filter(session => session.github_pr_number && session.state !== "archived");
  const percent = maximum ? Math.min(100, Math.round((occupied / maximum) * 100)) : 0;

  const reminders: string[] = [];
  const stoppedWithoutPr = sessions.filter(session => session.state === "stopped" && !session.github_pr_number).length;
  const retainedAfterResume = pullRequestSessions.filter(session => Date.parse(session.last_resumed_at ?? "") >= Date.parse(session.pull_request_created_at ?? "")).length;
  const autoArchiveEligible = pullRequestSessions.filter(canAutoArchiveSession).length;
  if (stoppedWithoutPr) reminders.push(`${plural(stoppedWithoutPr, "sessão parada mantém", "sessões paradas mantêm")} os arquivos no PVC. A transcrição fica salva para consultar depois de arquivar.`);
  if (autoArchiveEligible) reminders.push(`${plural(autoArchiveEligible, "sessão parada com PR poderá ser arquivada", "sessões paradas com PR poderão ser arquivadas")} automaticamente após 24 h sem atividade, com transcrição preservada.`);
  if (retainedAfterResume) reminders.push(`${plural(retainedAfterResume, "sessão com PR foi retomada depois do PR e ficará preservada", "sessões com PR foram retomadas depois do PR e ficarão preservadas")} até arquivamento manual.`);

  const repositories = repositoryOptions(sessions);
  const selectedRepo = repositories.some(option => option.key === repoFilter) ? repoFilter : ALL_REPOS;
  const filtered = filter === "all" ? sessions : filter === "active" ? active : sessions.filter(session => session.state === "stopped");
  const searched = filtered.filter(session => matchesSessionQuery(session, search));
  const inRepo = filterSessionsByRepository(searched, selectedRepo);
  const visible = orderSessions(inRepo, pinned);
  const grouped = groupByRepo && repositories.length >= 2 ? groupSessionsByRepository(visible, pinned) : [];
  const allProjectsCollapsed = grouped.length > 0 && grouped.every(group => collapsedProjects.has(group.key));
  const toggleAllProjects = () => {
    const keys = grouped.map(group => group.key);
    setCollapsedProjects(current => {
      const shouldExpand = keys.length > 0 && keys.every(key => current.has(key));
      const next = setAllProjectsCollapsed(keys, !shouldExpand);
      saveCollapsedProjects(next);
      return next;
    });
  };
  const selectedIds = [...selected].filter(id => sessions.some(session => session.id === id));
  const capacityText = !snapshot
    ? "Consultando vagas…"
    : full ? `${occupied} de ${maximum} vagas · ambiente cheio` : `${occupied} de ${maximum} vagas em uso`;
  const summary = !snapshot
    ? "Carregando…"
    : sessions.length
      ? `${plural(sessions.length, "sessão", "sessões")} · ${plural(active.length, "ativa", "ativas")} · ${plural(stopped, "parada", "paradas")}`
      : "Nenhuma sessão criada ainda";
  const empty = search.trim()
    ? { title: "Nenhuma sessão encontrada", text: `Nenhuma sessão combina com “${search.trim()}”. Tente outro título, repositório, branch ou estado.` }
    : selectedRepo !== ALL_REPOS
      ? { title: "Nenhuma sessão neste repositório", text: `Nenhuma sessão em ${repositoryLabel(selectedRepo)} para o filtro selecionado.` }
      : EMPTY_COPY[filter];

  const renderSession = (session: SessionItem) => (
    <SessionCard
      key={session.id}
      session={session}
      full={full}
      busy={busy.has(session.id) || creating}
      unseen={unseen.has(session.id)}
      terminalEnabled={auth.terminalEnabled}
      pinned={pinned.has(session.id)}
      selectMode={selectMode}
      selected={selected.has(session.id)}
      onTogglePin={togglePin}
      onToggleSelect={toggleSelected}
      handlers={handlers}
    />
  );

  async function bulkStop() {
    const targets = sessions.filter(session => selected.has(session.id) && (session.state === "starting" || session.state === "running"));
    if (!targets.length) { setError("Selecione ao menos uma sessão em execução para parar."); return; }
    setError("");
    setBusy(current => new Set([...current, ...targets.map(session => session.id)]));
    try {
      for (const session of targets) await api(`/api/sessions/${session.id}/stop`, { method: "POST" });
      await refresh();
      setSelected(new Set());
    } catch (failure) {
      setError(errorMessage(failure, FALLBACK));
    } finally {
      setBusy(current => { const next = new Set(current); for (const session of targets) next.delete(session.id); return next; });
    }
  }

  async function bulkArchive() {
    const targets = sessions.filter(session => selected.has(session.id) && session.state !== "archived");
    if (!targets.length) { setError("Selecione ao menos uma sessão para arquivar."); return; }
    if (!window.confirm(`Arquivar ${plural(targets.length, "sessão", "sessões")} apagará o workspace das paradas. A transcrição será preservada. Continuar?`)) return;
    setError("");
    setBusy(current => new Set([...current, ...targets.map(session => session.id)]));
    let failureMessage = "";
    try {
      for (const session of targets) {
        try {
          await api(`/api/sessions/${session.id}/archive`, { method: "POST" });
        } catch (failure) {
          failureMessage = errorMessage(failure, FALLBACK);
          break;
        }
      }
      await refresh();
      setSelected(new Set());
      if (failureMessage) setError(failureMessage);
    } finally {
      setBusy(current => { const next = new Set(current); for (const session of targets) next.delete(session.id); return next; });
    }
  }

  return (
    <Shell
      active="sessions"
      eyebrow="Harness Remote"
      title="Visão geral"
      actions={
        <p id="capacity" className={`capacity-pill${full ? " is-full" : ""}`} role="status">{capacityText}</p>
      }
    >
      <div id="app-content" className="page-stack overview">
        <p id="error" role="alert" hidden={!error}>{error}</p>
        <PageHeader
          title="Visão geral"
          description="Sessões OpenCode isoladas em Kubernetes. Escolha um repositório para abrir um workspace ou retome uma sessão existente."
        />

        <div className="overview-top">
          <CreateForm full={full} creating={creating} onCreating={setCreating} onError={setError} sessions={sessions} />
          <section className="overview-panel" aria-label="Resumo do ambiente">
            <dl className="overview-stats" aria-label="Resumo do ambiente">
              <Stat label="Ativas" value={formatNumber(active.length)} />
              <Stat label="Capacidade" value={`${percent}%`}>
                <span className="stat-meter" aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
              </Stat>
              <Stat label="Pull requests" value={formatNumber(pullRequestSessions.length)} />
              <Stat label="Arquivadas" value={formatNumber(archived)} />
            </dl>
          </section>
        </div>

        <p id="stopped-reminder" role="status" className="home-reminder" hidden={reminders.length === 0}>{reminders.join(" ")}</p>

        <section aria-labelledby="sessions-title" className="sessions-section">
          <header className="section-head">
            <div>
              <h2 id="sessions-title">Suas sessões</h2>
              <p id="session-summary">{summary}</p>
            </div>
            <div id="sessions-filter" className="segmented" role="group" aria-label="Filtrar sessões">
              {FILTERS.map(item => (
                <button key={item.key} type="button" data-filter={item.key} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>{item.label}</button>
              ))}
            </div>
          </header>
          <div className="sessions-toolbar">
            <label className="sessions-search" htmlFor="session-search">
              <Icon name="search" />
              <input
                id="session-search"
                type="search"
                value={search}
                placeholder="Buscar título, repo, branch ou estado"
                aria-label="Buscar sessões"
                onChange={event => setSearch(event.target.value)}
              />
              {search && (
                <button type="button" className="sessions-search-clear" aria-label="Limpar busca" onClick={() => setSearch("")}>
                  <Icon name="x" />
                </button>
              )}
            </label>
            <button
              id="select-mode"
              type="button"
              className={`button ghost small${selectMode ? " is-active" : ""}`}
              aria-pressed={selectMode}
              onClick={() => {
                if (selectMode) { setSelectMode(false); setSelected(new Set()); }
                else setSelectMode(true);
              }}
            >
              <Icon name="list-checks" />
              <span className="button-label">{selectMode ? "Concluir seleção" : "Selecionar"}</span>
            </button>
          </div>
          {repositories.length >= 2 && (
            <div className="sessions-repo-bar">
              <div id="repo-filter" className="repo-chips" role="group" aria-label="Filtrar por repositório">
                <button
                  type="button"
                  className={`repo-chip${selectedRepo === ALL_REPOS ? " is-on" : ""}`}
                  aria-pressed={selectedRepo === ALL_REPOS}
                  onClick={() => chooseRepo(ALL_REPOS)}
                >
                  <span className="repo-chip-label">Todos os repos</span>
                  <span className="repo-chip-count">{formatNumber(sessions.length)}</span>
                </button>
                {repositories.map(repo => (
                  <button
                    key={repo.key || "none"}
                    type="button"
                    className={`repo-chip${selectedRepo === repo.key ? " is-on" : ""}`}
                    aria-pressed={selectedRepo === repo.key}
                    onClick={() => chooseRepo(repo.key)}
                  >
                    <span className="repo-chip-label">{repo.label}</span>
                    <span className="repo-chip-count">{formatNumber(repo.count)}</span>
                  </button>
                ))}
              </div>
              <div className="sessions-repo-actions">
                <button
                  id="group-by-repo"
                  type="button"
                  className={`button ghost small${groupByRepo ? " is-active" : ""}`}
                  aria-pressed={groupByRepo}
                  onClick={toggleGrouping}
                >
                  <Icon name="columns" />
                  <span className="button-label">Agrupar por projeto</span>
                </button>
                {groupByRepo && grouped.length > 0 && (
                  <button id="toggle-projects" type="button" className="button ghost small" onClick={toggleAllProjects}>
                    <Icon name={allProjectsCollapsed ? "chevron-down" : "chevron-up"} />
                    <span className="button-label">{allProjectsCollapsed ? "Expandir tudo" : "Recolher tudo"}</span>
                  </button>
                )}
              </div>
            </div>
          )}
          {selectMode && (
            <div id="bulk-actions" className="bulk-bar" role="toolbar" aria-label="Ações em lote">
              <span className="bulk-count">{plural(selectedIds.length, "selecionada", "selecionadas")}</span>
              <button type="button" className="button ghost small" onClick={() => setSelected(new Set(visible.map(session => session.id)))}>
                <span className="button-label">Selecionar visíveis</span>
              </button>
              <button type="button" className="button ghost small" disabled={!selectedIds.length} onClick={() => setSelected(new Set())}>
                <span className="button-label">Limpar</span>
              </button>
              {selectedIds.length > 0 && (
                <>
                  <button type="button" className="button ghost small" onClick={() => { updatePinned(current => setPinnedMany(current, selectedIds, true)); setSelected(new Set()); }}>
                    <Icon name="pin" /><span className="button-label">Fixar</span>
                  </button>
                  <button type="button" className="button ghost small" disabled={busy.size > 0 || creating} onClick={() => void bulkStop()}>
                    <Icon name="stop" /><span className="button-label">Parar selecionadas</span>
                  </button>
                  <button type="button" className="button danger small" disabled={busy.size > 0 || creating} onClick={() => void bulkArchive()}>
                    <Icon name="archive" /><span className="button-label">Arquivar selecionadas</span>
                  </button>
                </>
              )}
            </div>
          )}
          {grouped.length > 0 ? (
            <ul id="sessions" className="sessions-grouped" aria-label="Sessões">
              {grouped.map((group, index) => {
                const collapsed = collapsedProjects.has(group.key);
                const projectSummary = summarizeProjectGroup(group.sessions);
                const bodyId = `project-group-${index}`;
                return (
                  <li
                    key={group.key || "none"}
                    className={`session-group${collapsed ? " is-collapsed" : ""}`}
                    data-project-key={group.key || "none"}
                    data-collapsed={collapsed ? "true" : undefined}
                  >
                    <header className="session-group-head">
                      <h3 className="session-group-title">
                        <button
                          type="button"
                          className="session-group-toggle"
                          aria-expanded={!collapsed}
                          aria-controls={bodyId}
                          onClick={() => toggleProject(group.key)}
                        >
                          <Icon name="chevron-down" />
                          <span className="session-group-name">{group.label}</span>
                        </button>
                      </h3>
                      <span className="session-group-meta">
                        {projectSummary.attention > 0 && (
                          <span className="session-group-attention">
                            <Icon name="alert-triangle" />
                            <span>{plural(projectSummary.attention, "em atenção", "em atenção")}</span>
                          </span>
                        )}
                        {projectSummary.active > 0 && <span className="session-group-active">{plural(projectSummary.active, "ativa", "ativas")}</span>}
                        <span>{plural(group.sessions.length, "sessão", "sessões")}</span>
                      </span>
                    </header>
                    <ul id={bodyId} className="sessions-grid" hidden={collapsed}>
                      {group.sessions.map(renderSession)}
                    </ul>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul id="sessions" className="sessions-grid" aria-label="Sessões">
              {visible.map(renderSession)}
            </ul>
          )}
          <div id="sessions-empty" className="empty-state" hidden={!snapshot || visible.length > 0}>
            <span className="empty-icon" aria-hidden="true"><Icon name="sparkles" /></span>
            <h3>{empty.title}</h3>
            <p className="muted">{empty.text}</p>
          </div>
        </section>
      </div>
      <PrDialog request={prRequest} />
    </Shell>
  );
}
