import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Session as SessionRecord } from "../../server/sessions";
import { Icon, type IconName } from "../app/Icon";
import { api, errorMessage, postJson } from "../app/api";
import { repoLabel } from "../app/format";
import { useAuth } from "../app/auth";
import { usePaletteActions, type PaletteAction } from "../app/palette";
import { useKeyboardInset } from "../app/keyboardInset";
import { useMediaQuery } from "../app/useMediaQuery";
import { Link, useLocation } from "../app/router";
import { AppSidebar } from "../app/Shell";
import { ApprovalCards } from "./session/ApprovalCards";
import { QuestionCards } from "./session/QuestionCard";
import { SecretRequestCards, useSecretRequests } from "./session/SecretRequestCards";
import { dropTask, peekTask } from "../app/pending-task";
import { Composer, type ComposerHandle } from "./session/Composer";
import { ConversationFind } from "./session/ConversationFind";
import { ExportConversationDialog } from "./session/ExportConversationDialog";
import { QuoteSelection } from "./session/QuoteSelection";
import { TurnMinimap } from "./session/TurnMinimap";
import {
  INITIAL_ATTENTION,
  attentionAfterContent,
  attentionAfterScroll,
  conversationContentSize,
  extractTurnMinimapEntries,
  isAtBottom,
  keepsFollowing,
  prefersReducedMotion,
  type TurnMinimapEntry,
} from "./session/chatView";
import { SessionContextMeter } from "./session/ContextMeter";
import { DiffPane } from "./session/DiffPane";
import { ArtifactPane } from "./session/ArtifactPane";
import { useSessionArtifacts } from "./session/useSessionArtifacts";
import { InactiveNotice } from "./session/InactiveNotice";
import { Inspector } from "./session/Inspector";
import { PreviewPane } from "./session/PreviewPane";
import { TerminalPane } from "./session/TerminalPane";
import { PaneResizeHandle, usePaneResize } from "./session/PaneResizeHandle";
import { VsCodeButton } from "./session/VsCodeButton";
import { shortModel } from "./session/ModelChip";
import { SessionMenu } from "./session/SessionMenu";
import { QueuedNotice } from "./session/QueuedNotice";
import { DelegationPanel } from "./session/DelegationPanel";
import { useSessionDelegations } from "./session/useSessionDelegations";
import { isActiveDelegation } from "../../shared/delegation";
import { Timeline } from "./session/Timeline";
import { CONVERSATION_VIEW_MODES, readConversationViewMode, writeConversationViewMode, type ConversationViewMode } from "./session/conversationViewMode";
import { TodoPanel } from "./session/TodoPanel";
import { extractTodos } from "./session/todos";
import { PrDialog } from "./sessions/PrDialog";
import { stateMetaLabel, type Tone, type ViewName } from "./session/types";
import { usePendingTask } from "./session/usePendingTask";
import { useSessionModel } from "./session/useSessionModel";
import { usePermissionMode } from "./session/usePermissionMode";
import { usePullRequest } from "./session/usePullRequest";
import { useContextUsage, useSessionPolling } from "./session/useSessionPolling";
import { PullRequestNotice } from "./session/PullRequestNotice";
import { useAgentPullRequest } from "./session/useAgentPullRequest";
import { useSessionRecord } from "./session/useSessionRecord";
import { useSessionTurns } from "./session/useSessionTurns";
import { turnScopes } from "./session/turnScope";
import { useSessionAttention } from "./session/useAttention";
import { isUntitled } from "../app/session-title";
import { clearUnseenSession } from "../app/session-attention";
import { titleWithUnseen } from "../app/unseen";

const VIEWS: { view: ViewName; label: string; aria: string; icon: IconName; title: string; hint: string }[] = [
  { view: "chat", label: "Conversa", aria: "Chat", icon: "message-square", title: "Chat", hint: "Conversa com o agente" },
  { view: "terminal", label: "Terminal", aria: "TUI do OpenCode", icon: "terminal", title: "TUI do OpenCode", hint: "Terminal real da sessão" },
  { view: "both", label: "Ambos", aria: "Chat e TUI", icon: "panel", title: "Ambos", hint: "Chat e TUI lado a lado" },
  { view: "split", label: "Split", aria: "Split com chat, TUI e browser", icon: "panel", title: "Split", hint: "Chat, TUI e browser" },
  { view: "preview", label: "Browser", aria: "Browser", icon: "globe", title: "Browser", hint: "Prévia do frontend" },
  { view: "diff", label: "Alterações", aria: "Diff do workspace", icon: "list", title: "Diff", hint: "Mudanças do workspace" },
  { view: "artifacts", label: "Artefatos", aria: "Artefatos da sessão (Artifacts)", icon: "sparkles", title: "Artefatos", hint: "Artefatos publicados pelo agente" },
];

function SessionMeta({ session }: { session: SessionRecord }) {
  return (
    <div id="session-meta" className="conversation-meta">
      {session.repository_url ? (
        <>
          <span className="meta-item"><Icon name="git-branch" /><span>{repoLabel(session.repository_url)}</span></span>
          {session.work_branch && <span className="meta-item meta-mono meta-optional"><span className="meta-label">work</span><span>{session.work_branch}</span></span>}
          {session.github_pr_url && (
            <a className="meta-item meta-pr" href={session.github_pr_url} target="_blank" rel="noopener noreferrer">
              <Icon name="git-pull-request" /><span>{`PR #${session.github_pr_number}`}</span><Icon name="external-link" className="icon tiny" />
            </a>
          )}
        </>
      ) : (
        <span className="meta-item"><Icon name="server" /><span>Workspace efêmero</span></span>
      )}
    </div>
  );
}

export function Session() {
  const { params } = useLocation();
  const id = params.get("id") ?? "";
  const { auth } = useAuth();
  const { phase, session, setSession, suggestions, error, setError, reload } = useSessionRecord(id);
  const [view, setView] = useState<ViewName>("chat");
  const [conversationViewMode, setConversationViewMode] = useState<ConversationViewMode>(() => readConversationViewMode());
  const [inspectorOpen, setInspectorOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches);
  const [navOpen, setNavOpen] = useState(false);
  const [design, setDesign] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [diffCount, setDiffCount] = useState<number | null>(null);
  const [diffToken, setDiffToken] = useState(0);
  const [interrupting, setInterrupting] = useState(false);
  const [finding, setFinding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [activeTurnIndex, setActiveTurnIndex] = useState(0);
  const [conversationAttention, setConversationAttention] = useState(INITIAL_ATTENTION);
  const compactLayout = useMediaQuery("(max-width: 900px)");
  const desktopLayout = useMediaQuery("(min-width: 1024px)");
  const phoneLayout = useMediaQuery("(max-width: 767px)");
  const panesRef = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const stick = useRef(true);
  const previousTop = useRef(0);
  const previousSize = useRef(0);
  const sidePaneView = view === "diff" || view === "preview" || view === "terminal" || view === "artifacts";
  const panesResizable = desktopLayout && sidePaneView;
  const paneResize = usePaneResize(panesRef, panesResizable);

  useKeyboardInset(root);
  useEffect(() => {
    document.body.classList.add("conversation-page");
    return () => document.body.classList.remove("conversation-page");
  }, []);
  useEffect(() => { clearUnseenSession(id); }, [id]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    document.body.classList.add("nav-open");
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.classList.remove("nav-open");
      window.removeEventListener("keydown", onKey);
    };
  }, [navOpen]);

  const archived = session?.state === "archived";
  const running = phase === "ready" && session?.state === "running";
  const inactive = phase === "ready" && !archived && !running;
  const showError = useCallback((message: string) => setError(message), []);

  const { rows, permissions, questions, working, awaiting, loaded, refresh } = useSessionPolling(id, running ? "live" : archived && phase === "ready" ? "once" : "off", showError);
  const secrets = useSecretRequests(id, running);
  const delegations = useSessionDelegations(id, phase === "ready" && !archived);
  const activeDelegations = delegations.view?.children.filter(child => isActiveDelegation(child.delegation_status)).length ?? 0;
  const attention = useSessionAttention({ sessionId: id, title: session?.title ?? "", loaded, working, awaiting: awaiting || secrets.requests.length > 0 });
  useEffect(() => {
    if (!session) return;
    const base = isUntitled(session.title) ? "Harness Remote" : `${session.title} · Harness Remote`;
    document.title = titleWithUnseen(base, 0);
  }, [session?.title]);
  const { usage, refresh: refreshContext } = useContextUsage(id, running);
  useEffect(() => { if (usage?.model) setModel(usage.model); }, [usage?.model]);
  const { turns, refresh: refreshTurns } = useSessionTurns(id, running);
  const artifactsAvailable = phase === "ready" && Boolean(session);
  const artifactState = useSessionArtifacts(id, artifactsAvailable, `${rows.length}:${turns.length}`);
  const openArtifact = useCallback((slug: string) => {
    artifactState.selectArtifact(slug);
    setView("artifacts");
    setInspectorOpen(false);
  }, [artifactState.selectArtifact]);
  const scopes = useMemo(
    () => turnScopes(turns, iso => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })),
    [turns],
  );
  const queueing = phase === "ready" && session?.state === "starting";
  const [queued, setQueued] = useState("");
  useEffect(() => { setQueued(peekTask(id)?.prompt ?? ""); }, [id]);
  const picker = useSessionModel(id, running, model, showError);
  const permissionsMode = usePermissionMode(Boolean(id) && !archived, showError);
  usePendingTask(id, running, chosen => { setQueued(""); if (chosen) setModel(chosen); void refresh(); void refreshContext(); void refreshTurns(); }, showError);
  const pullRequest = usePullRequest(session, rows, setSession, showError);
  const agentPr = useAgentPullRequest(session, () => { void reload(); void refresh(); void refreshTurns(); });
  const rewindTurn = useCallback(async (turnId: string) => {
    try {
      await postJson(`/api/sessions/${id}/rewind`, { turnId });
      setError("");
      setDiffToken(token => token + 1);
      await Promise.all([refresh(), refreshTurns(), refreshContext()]);
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível voltar o turno."));
    }
  }, [id, refresh, refreshTurns, refreshContext, setError]);
  const minimapEntries = useMemo(() => extractTurnMinimapEntries(rows), [rows]);
  const contentSize = useMemo(() => conversationContentSize(rows), [rows]);
  const todos = useMemo(() => extractTodos(rows), [rows]);
  const composerHidden = phase !== "ready" || archived || (inactive && !queueing);

  // Stick to the bottom while the user is near it.
  useLayoutEffect(() => {
    const box = messages.current;
    if (box && stick.current) box.scrollTop = box.scrollHeight;
    if (stick.current && minimapEntries.length) setActiveTurnIndex(minimapEntries.length - 1);
  }, [rows, permissions, questions, secrets.requests, awaiting, minimapEntries.length]);

  // Late growth (highlighting, images) and a shrinking viewport (approvals, keyboard) keep the end in view.
  useEffect(() => {
    const box = messages.current;
    const lane = box?.firstElementChild;
    if (!box || !lane) return;
    const observer = new ResizeObserver(() => { if (stick.current) box.scrollTop = box.scrollHeight; });
    observer.observe(box);
    observer.observe(lane);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    stick.current = true;
    previousTop.current = 0;
    previousSize.current = contentSize;
    setConversationAttention(INITIAL_ATTENTION);
    setActiveTurnIndex(0);
    setFinding(false);
    setExporting(false);
  }, [id]);

  useEffect(() => {
    const grew = contentSize > previousSize.current;
    previousSize.current = contentSize;
    setConversationAttention(state => attentionAfterContent(state, grew));
  }, [contentSize]);

  useEffect(() => {
    if (view !== "chat") { setFinding(false); return; }
    if (phase !== "ready") return;
    const listener = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFinding(true);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [view, phase]);

  function updateActiveTurnFromScroll(container: HTMLElement) {
    const nodes = container.querySelectorAll<HTMLElement>("[data-turn-key]");
    if (!nodes.length) return;
    const threshold = container.getBoundingClientRect().top + container.clientHeight * 0.35;
    let active = 0;
    nodes.forEach((node, index) => { if (node.getBoundingClientRect().top <= threshold) active = index; });
    setActiveTurnIndex(active);
  }

  function jumpToLatest() {
    const box = messages.current;
    if (!box) return;
    box.scrollTo({ top: box.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    stick.current = true;
    setConversationAttention(INITIAL_ATTENTION);
    if (minimapEntries.length) setActiveTurnIndex(minimapEntries.length - 1);
  }

  function jumpToTurn(entry: TurnMinimapEntry) {
    const box = messages.current;
    if (!box) return;
    const target = Array.from(box.querySelectorAll<HTMLElement>("[data-turn-key]")).find(node => node.dataset.turnKey === entry.key);
    stick.current = false;
    setActiveTurnIndex(entry.index);
    setConversationAttention(state => attentionAfterScroll(state, false));
    target?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  const selectView = useCallback((next: ViewName) => {
    setView(next);
    if (next !== "chat") setInspectorOpen(false);
    if (next === "diff") setDiffToken(token => token + 1);
  }, []);

  const toggleInspector = useCallback(() => setInspectorOpen(open => !open), []);
  const toggleDesign = useCallback(() => setDesign(enabled => !enabled), []);
  const selectConversationViewMode = useCallback((next: ConversationViewMode) => {
    setConversationViewMode(next);
    writeConversationViewMode(next);
  }, []);

  const terminalAvailable = auth.terminalEnabled && running;
  const toggleVisible = phase !== "invalid" && !archived && !inactive;
  const viewVisible = (name: ViewName) => {
    if (name === "artifacts") return artifactsAvailable;
    if (!toggleVisible) return false;
    // Stacked panes do not fit a phone; a view already open stays reachable after rotating.
    if (phoneLayout && (name === "both" || name === "split") && view !== name) return false;
    if (name === "terminal" || name === "both" || name === "split") return terminalAvailable;
    if (name === "diff") return running;
    return true;
  };
  const navVisible = toggleVisible || artifactsAvailable;

  const paletteActions: PaletteAction[] = [
    { title: "Inspector da sessão", hint: "Branch, PR, modelo e atividade", run: toggleInspector },
    ...(pullRequest.canOpen ? [{ title: "Abrir PR manualmente", hint: "O agente também pode abrir sozinho pela tool create_pull_request", run: () => void pullRequest.open() }] : []),
    ...(toggleVisible ? [{ title: "Design mode da prévia", hint: "Inspecionar posição do clique no preview", run: toggleDesign }] : []),
    ...(toggleVisible ? VIEWS.filter(item => viewVisible(item.view)).map(item => ({ title: `Ver: ${item.title}`, hint: item.hint, run: () => selectView(item.view) })) : []),
    ...CONVERSATION_VIEW_MODES.map(item => ({ title: `Modo da conversa: ${item.label}`, hint: item.hint, run: () => selectConversationViewMode(item.value) })),
    ...(phase === "ready" ? [{ title: "Exportar conversa em Markdown", hint: "Copiar ou baixar a transcrição", run: () => setExporting(true) }] : []),
  ];
  usePaletteActions(paletteActions);

  let tone: Tone;
  let stateText: string;
  if (phase === "invalid") { tone = "error"; stateText = "Endereço inválido"; }
  else if (phase === "failed") { tone = "error"; stateText = "Falha ao abrir"; }
  else if (phase === "loading") { tone = "busy"; stateText = "Sincronizando"; }
  else if (inactive && session) { tone = session.state === "stopped" ? "paused" : "busy"; stateText = stateMetaLabel(session.state); }
  else if (!loaded) { tone = archived ? "archived" : "busy"; stateText = archived ? "Transcrição somente leitura" : "Sincronizando"; }
  else if (archived) { tone = "archived"; stateText = "Transcrição somente leitura"; }
  else if (awaiting) { tone = "paused"; stateText = questions.length ? "Aguardando sua resposta" : "Aguardando sua autorização"; }
  else if (secrets.requests.length) { tone = "paused"; stateText = "Aguardando um segredo"; }
  else if (activeDelegations > 0) { tone = "delegating"; stateText = working ? "Delegando tarefas" : "Aguardando delegado"; }
  else if (working) { tone = "live"; stateText = "Agente trabalhando"; }
  else { tone = "busy"; stateText = "Agente ocioso"; }

  const title = phase === "invalid" ? "Sessão inválida" : session?.title ?? "Carregando sessão…";

  async function interrupt() {
    setInterrupting(true);
    try {
      await api(`/api/sessions/${id}/interrupt`, { method: "POST" });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível interromper o agente."));
    } finally {
      setInterrupting(false);
    }
  }

  const viewModeControl = (
    <div id="conversation-view-mode" className="segmented view-mode-control" role="group" aria-label="Modo de visualização da conversa">
      {CONVERSATION_VIEW_MODES.map(item => (
        <button
          key={item.value}
          type="button"
          data-view-mode={item.value}
          aria-pressed={conversationViewMode === item.value}
          title={item.hint}
          onClick={() => selectConversationViewMode(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  const interruptButton = (
    <button id="interrupt" type="button" className="button ghost small" hidden={!working || archived || inactive} disabled={interrupting} onClick={() => void interrupt()}><Icon name="stop" /><span>Interromper</span></button>
  );

  const viewNav = (
    <nav id="view-toggle" className="session-tabs" aria-label="Visualização da sessão" hidden={!navVisible}>
      {VIEWS.map(item => (
        <button key={item.view} type="button" data-view={item.view} id={item.view === "chat" ? undefined : item.view === "terminal" ? "terminal-mode" : item.view === "artifacts" ? "artifacts-mode" : `${item.view}-mode`} aria-label={item.aria} aria-pressed={view === item.view} hidden={!viewVisible(item.view)} onClick={() => selectView(item.view)}>
          <Icon name={item.icon} /><span>{item.label}</span>
          {item.view === "artifacts" && artifactState.artifacts.length > 0 && <span className="artifact-count">{artifactState.artifacts.length}</span>}
        </button>
      ))}
    </nav>
  );

  const conversationActions = (
    <div className="conversation-actions">
      <button id="model-chip" type="button" className="button ghost small model-chip" title="Modelo atual — clique para trocar no inspector" aria-label="Modelo atual da conversa" onClick={() => setInspectorOpen(true)}>{picker.model ? shortModel(picker.model) : "Modelo padrão"}</button>
      {auth.vscodeEnabled && running && <VsCodeButton sessionId={id} onError={showError} />}
      <button id="open-pr" type="button" className="button ghost small" hidden={!pullRequest.canOpen || agentPr.enabled} disabled={pullRequest.busy} aria-busy={pullRequest.busy || undefined} onClick={() => void pullRequest.open()}>
        <Icon name={pullRequest.busy ? "loader" : "git-pull-request"} className={pullRequest.busy ? "icon spin" : "icon"} /><span>{pullRequest.busy ? "Abrindo PR…" : "Abrir PR"}</span>
      </button>
      {!phoneLayout && (
        <button id="artifacts-toggle" type="button" className={`button ghost small artifacts-toggle${view === "artifacts" ? " is-active" : ""}`} aria-pressed={view === "artifacts"} aria-controls="artifact-pane" aria-label="Artefatos (Artifacts)" hidden={!artifactsAvailable} onClick={() => selectView(view === "artifacts" ? "chat" : "artifacts")}>
          <Icon name="sparkles" /><span>Artefatos</span>
          {artifactState.artifacts.length > 0 && <b className="artifact-count">{artifactState.artifacts.length}</b>}
        </button>
      )}
      {!phoneLayout && interruptButton}
      <button id="inspector-toggle" type="button" className="button ghost small inspector-toggle" aria-pressed={inspectorOpen} aria-controls="inspector" onClick={toggleInspector}>
        <Icon name="panel" /><span>Inspector</span>
      </button>
    </div>
  );

  const exportButton = (
    <button id="export-conversation" type="button" className={phoneLayout ? "button ghost small" : "icon-button"} hidden={phase !== "ready"} disabled={!loaded} aria-label="Exportar conversa em Markdown" title="Exportar conversa em Markdown" onClick={() => setExporting(true)}><Icon name="download" />{phoneLayout && <span>Exportar conversa</span>}</button>
  );
  const findButton = (
    <button id="find-messages" type="button" className={phoneLayout ? "button ghost small" : "icon-button"} hidden={view !== "chat" || phase !== "ready"} aria-pressed={finding} aria-label="Buscar na conversa" title="Buscar na conversa (Ctrl+F)" onClick={() => setFinding(open => !open)}><Icon name="search" />{phoneLayout && <span>Buscar na conversa</span>}</button>
  );

  return (
    <div className="app-shell conversation-app">
      {navOpen && <button type="button" className="sidebar-backdrop" aria-label="Fechar navegação" onClick={() => setNavOpen(false)} />}
      <AppSidebar active="sessions" open={navOpen} onClose={() => setNavOpen(false)} />
      <div className="app-workspace conversation-workspace">
    <main ref={root} className="conversation-shell">
      <a className="skip-link" href="#messages" onClick={event => { event.preventDefault(); messages.current?.focus(); }}>Pular para a conversa</a>
      <header className="conversation-topbar">
        <button type="button" className="icon-button topbar-menu" aria-label="Abrir navegação" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>
          <Icon name="menu" />
        </button>
        {phoneLayout && view !== "chat" ? (
          <button type="button" id="back-to-chat" className="icon-button" aria-label="Voltar para a conversa" onClick={() => selectView("chat")}><Icon name="chevron-left" /></button>
        ) : (
          <Link id="back-link" className="icon-button" href="/" aria-label="Voltar para sessões"><Icon name="chevron-left" /></Link>
        )}
        <div className="conversation-heading">
          <div className="conversation-title-row">
            <h1 id="title">{session && isUntitled(session.title) ? <span className="sr-only">Nova conversa</span> : title}</h1>
            <p id="state" className={`status-chip tone-${tone}`} role="status">
              <span className="status-dot" /><span id="state-text">{stateText}</span>
            </p>
          </div>
          {session ? <SessionMeta session={session} /> : <div id="session-meta" className="conversation-meta" />}
        </div>
        {!compactLayout && conversationActions}
        {compactLayout && !phoneLayout && viewModeControl}
        {phoneLayout && (
          <div className="conversation-phone-actions">
            {usage && <SessionContextMeter usage={usage} model={model} />}
            {interruptButton}
            <SessionMenu>
              {viewNav}
              {viewModeControl}
              {conversationActions}
              {findButton}
              {exportButton}
              <button type="button" className="button ghost small" onClick={() => setNavOpen(true)}><Icon name="menu" /><span>Navegação</span></button>
            </SessionMenu>
          </div>
        )}
      </header>
      {!phoneLayout && (<div className="session-toolbar">
        {viewNav}
        {compactLayout && conversationActions}
        {!compactLayout && viewModeControl}
        <div className="session-toolbar-meta">
          {(running || usage) && <SessionContextMeter usage={usage} model={model} />}
          {exportButton}
          {findButton}
        </div>
      </div>)}
      <p id="error" role="alert" hidden={!error}>{error}</p>
      {attention.notice && (
        <p id="attention-notice" role="status" className="mx-4 mt-2 mb-0 flex items-center justify-between gap-2 rounded-[0.8rem] border border-line bg-surface-2 px-3 py-2 text-caption">
          <span>{attention.notice.text}</span>
          <button type="button" className="button ghost small" onClick={attention.dismiss}>Fechar</button>
        </p>
      )}

      <div className="conversation-body">
      <div id="panes" ref={panesRef} className="session-panes" data-view={view} data-resizable={panesResizable ? "true" : undefined} data-resizing={paneResize.resizing ? "true" : undefined} style={panesResizable ? ({ "--side-pane-width": `${paneResize.width}px` } as CSSProperties) : undefined}>
        <section id="chat-pane" className="chat-pane" aria-label="Conversa">
          {compactLayout && <TodoPanel todos={todos} />}
          <div className="messages-wrap">
            {finding && phase === "ready" && view === "chat" && (
              <ConversationFind root={messages} refreshKey={contentSize} onClose={() => setFinding(false)} />
            )}
            {!composerHidden && view === "chat" && (
              <QuoteSelection container={messages.current} onQuote={quote => composerRef.current?.insertQuote(quote)} />
            )}
            <div
              id="messages"
              ref={messages}
              className="messages"
              tabIndex={-1}
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
              onScroll={event => {
                const box = event.currentTarget;
                const atBottom = isAtBottom({ scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight });
                const following = keepsFollowing(stick.current, atBottom, box.scrollTop, previousTop.current);
                stick.current = following;
                previousTop.current = box.scrollTop;
                setConversationAttention(state => attentionAfterScroll(state, following));
                updateActiveTurnFromScroll(box);
              }}
            >
              <div id="chat-lane" className="chat-lane">
                {inactive && session ? <InactiveNotice session={session} onReload={reload} onError={showError} /> : loaded ? <Timeline
                  rows={rows}
                  turns={turns}
                  working={working}
                  onRewind={running && !archived ? rewindTurn : undefined}
                  artifacts={artifactState.artifacts}
                  onOpenArtifact={openArtifact}
                  activeArtifactSlug={view === "artifacts" ? artifactState.selectedSlug : undefined}
                  viewMode={conversationViewMode}
                /> : null}
              </div>
            </div>
            <TurnMinimap entries={minimapEntries} activeIndex={activeTurnIndex} onSelect={jumpToTurn} />
            {conversationAttention.behind && loaded && !inactive && (
              <button id="jump-latest" type="button" className={`jump-latest${conversationAttention.unseen ? " has-new" : ""}`} onClick={jumpToLatest}>
                <Icon name="arrow-up" />
                <span>{conversationAttention.unseen ? "Novo conteúdo" : "Ir para o fim"}</span>
                {conversationAttention.unseen && <span className="jump-dot" aria-hidden="true" />}
              </button>
            )}
            <span className="sr-only" role="status" aria-live="polite">{conversationAttention.unseen ? "Novo conteúdo na conversa" : ""}</span>
          </div>
          {(permissions.some(item => typeof item.id === "string") || questions.some(item => typeof item.id === "string")) && !archived && !inactive && (
            <div className="approvals-stack">
              <ApprovalCards permissions={permissions} sessionId={id} hidden={archived || inactive} refresh={refresh} onError={showError} />
              <QuestionCards questions={questions} sessionId={id} hidden={archived || inactive} refresh={refresh} onError={showError} />
            </div>
          )}
          {running && (
            <SecretRequestCards requests={secrets.requests} sessionId={id} refresh={secrets.refresh} onError={showError} />
          )}
          <DelegationPanel
            view={delegations.view}
            error={delegations.error}
            cancelling={delegations.cancelling}
            onCancel={childId => void delegations.cancel(childId)}
          />
          {agentPr.request && <PullRequestNotice request={agentPr.request} onRetry={() => void pullRequest.open()} />}
          {queued && !running && <QueuedNotice text={queued} onCancel={() => { dropTask(id); setQueued(""); }} />}
          {phoneLayout && view === "chat" && (running || (artifactsAvailable && artifactState.artifacts.length > 0)) && (
            <div className="session-chips">
              {running && !archived && <button type="button" id="diff-chip" onClick={() => selectView("diff")}><Icon name="list" />Alterações{diffCount ? ` ${diffCount}` : ""}</button>}
              {artifactsAvailable && artifactState.artifacts.length > 0 && <button type="button" id="artifacts-chip" onClick={() => selectView("artifacts")}><Icon name="sparkles" />Artefatos {artifactState.artifacts.length}</button>}
            </div>
          )}
          <Composer
            key={id}
            ref={composerRef}
            sessionId={id}
            hidden={composerHidden}
            model={picker.model}
            onPickModel={model => void picker.choose(model)}
            permissionMode={permissionsMode.mode}
            autoPermissionModel={permissionsMode.autoModel}
            permissionSaving={permissionsMode.saving}
            permissionLoaded={permissionsMode.loaded}
            onPickPermissionMode={mode => void permissionsMode.choose(mode)}
            queueing={queueing}
            onQueued={setQueued}
            working={working}
            canAttach={running && !archived}
            onInterrupt={interrupt}
            suggestions={suggestions}
            onError={showError}
            onSent={async () => { await Promise.all([refresh(), refreshTurns()]); void refreshContext(); }}
          />
        </section>

        {panesResizable && (
          <PaneResizeHandle
            value={paneResize.width}
            bounds={paneResize.bounds}
            dragging={paneResize.resizing}
            onResize={paneResize.resize}
            onDraggingChange={paneResize.setResizing}
          />
        )}

        <TerminalPane sessionId={id} wanted={view === "terminal" || view === "both" || view === "split"} />
        <PreviewPane sessionId={id} hidden={archived} view={view} design={design} onToggleDesign={toggleDesign} onError={showError} />
        <DiffPane
          sessionId={id}
          archived={archived}
          shown={view === "diff"}
          refreshToken={diffToken}
          turns={scopes}
          working={working}
          onLoaded={setDiffCount}
          onError={showError}
          onCommentSent={async () => { selectView("chat"); await Promise.all([refresh(), refreshTurns()]); }}
        />
        <ArtifactPane
          sessionId={id}
          hidden={view !== "artifacts"}
          artifacts={artifactState.artifacts}
          loading={artifactState.loading}
          error={artifactState.error}
          selectedSlug={artifactState.selectedSlug}
          detail={artifactState.detail}
          detailLoading={artifactState.detailLoading}
          detailError={artifactState.detailError}
          onSelectArtifact={artifactState.selectArtifact}
          onSelectVersion={artifactState.selectVersion}
          onRefresh={() => void artifactState.refresh()}
          onClose={() => selectView("chat")}
        />
      </div>
      <Inspector
        open={inspectorOpen}
        session={session}
        sessionId={id}
        model={model}
        permissionMode={permissionsMode.mode}
        context={usage}
        diffCount={diffCount}
        todos={compactLayout ? [] : todos}
        onClose={() => setInspectorOpen(false)}
        onModelChanged={value => { setModel(value); void refreshContext(); }}
        onError={showError}
      />
      </div>

      <PrDialog request={pullRequest.request} />
      {exporting && <ExportConversationDialog session={session} rows={rows} onClose={() => setExporting(false)} />}
    </main>
      </div>
    </div>
  );
}
