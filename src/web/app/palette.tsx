import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionList } from "../../server/sessions";
import { api, errorMessage } from "./api";
import { plural, stateMeta } from "./format";
import { Icon } from "./Icon";
import { isModalOpen, isTypingTarget } from "./keyboard";
import { formatSessionMeta, isPaletteShortcut, isShortcutsShortcut, rankActions, rankSessions } from "./palette-search";
import { navigate, useLocation } from "./router";
import { ShortcutsDialog } from "./ShortcutsDialog";

export type PaletteAction = { title: string; hint: string; shortcut?: string; keywords?: string[]; run: () => void };
type PaletteSession = SessionList["sessions"][number];

type PaletteContextValue = { open: () => void; register: (actions: PaletteAction[]) => () => void };
const PaletteContext = createContext<PaletteContextValue | undefined>(undefined);

// Last successful list makes reopening the palette instant; every open still refreshes in the background.
let cachedSessions: PaletteSession[] | undefined;

export function usePalette() {
  const value = useContext(PaletteContext);
  if (!value) throw new Error("usePalette must be used inside <PaletteProvider>");
  return value;
}

/** Registers page-specific palette actions while the calling component is mounted. */
export function usePaletteActions(actions: PaletteAction[]) {
  const { register } = usePalette();
  const latest = useRef(actions);
  latest.current = actions;
  const signature = actions.map(item => item.title).join("|");
  useEffect(() => register(latest.current.map(item => ({ ...item, run: () => latest.current.find(candidate => candidate.title === item.title)?.run() }))), [register, signature]);
}

const NAVIGATION: PaletteAction[] = [
  { title: "Sessões", hint: "Visão geral e frota", keywords: ["inicio", "overview", "frota", "workspaces"], run: () => navigate("/") },
  { title: "Nova sessão", hint: "Criar workspace isolado", keywords: ["criar", "workspace", "novo"], run: () => navigate("/?new=1") },
  { title: "Pull requests", hint: "PRs das sessões", keywords: ["pr", "merge", "github", "revisao"], run: () => navigate("/pull-requests") },
  { title: "Companion mobile", hint: "Aprovações em um toque", keywords: ["celular", "aprovacoes", "mobile"], run: () => navigate("/mobile") },
  { title: "Providers e marketplace", hint: "MCPs, plugins, hooks e skills", keywords: ["provedores", "configuracoes", "settings"], run: () => navigate("/settings") },
  { title: "Marketplace de MCPs", hint: "Servidores MCP recomendados e registro oficial", keywords: ["mcp", "servidores", "marketplace"], run: () => navigate("/settings#mcp-settings") },
  { title: "Plugins e hooks", hint: "Pacotes npm e plugin de hooks", keywords: ["extensoes", "npm", "hooks"], run: () => navigate("/settings#extensions-settings") },
  { title: "Skills", hint: "Fontes de skills do OpenCode", keywords: ["habilidades", "fontes", "opencode"], run: () => navigate("/settings#skills-settings") },
  { title: "Instruções globais", hint: "Aplicadas a todas as sessões", keywords: ["regras", "prompt", "workspace"], run: () => navigate("/settings#workspace-settings") },
];

export function PaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [extra, setExtra] = useState<PaletteAction[][]>([]);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const value = useMemo<PaletteContextValue>(() => ({
    open: () => setIsOpen(true),
    register(actions) {
      setExtra(current => [...current, actions]);
      return () => setExtra(current => current.filter(group => group !== actions));
    },
  }), []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (isPaletteShortcut(event)) {
        event.preventDefault();
        setShortcutsOpen(false);
        setIsOpen(open => !open);
      } else if (isShortcutsShortcut(event)) {
        event.preventDefault();
        setIsOpen(false);
        setShortcutsOpen(open => !open);
      } else if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target) && !isModalOpen()) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (event.key === "Escape") {
        setIsOpen(false);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const close = useCallback(() => setIsOpen(false), []);
  const actions = useMemo<PaletteAction[]>(() => [
    ...extra.flat().reverse(),
    ...NAVIGATION,
    {
      title: "Atalhos de teclado",
      hint: "Ajuda com os atalhos do workspace",
      shortcut: "?",
      keywords: ["ajuda", "shortcuts", "teclado", "comandos"],
      run: () => { setIsOpen(false); setShortcutsOpen(true); },
    },
  ], [extra]);

  return (
    <PaletteContext.Provider value={value}>
      {children}
      {isOpen && <Palette actions={actions} close={close} />}
      {shortcutsOpen && <ShortcutsDialog onClose={closeShortcuts} />}
    </PaletteContext.Provider>
  );
}

function Palette({ actions, close }: { actions: PaletteAction[]; close: () => void }) {
  const { pathname, params } = useLocation();
  const currentSessionId = pathname === "/session" ? params.get("id") ?? undefined : undefined;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [sessions, setSessions] = useState<PaletteSession[]>(() => cachedSessions ?? []);
  const [loading, setLoading] = useState(() => !cachedSessions);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const root = dialog.current;
      if (!root) return;
      const focusable = Array.from(root.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'))
        .filter(element => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const focused = document.activeElement;
      if (event.shiftKey) {
        if (focused === first || !root.contains(focused)) {
          event.preventDefault();
          last.focus();
        }
      } else if (focused === last || !root.contains(focused)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [close]);

  useEffect(() => {
    let cancelled = false;
    if (cachedSessions) {
      setSessions(cachedSessions);
      setLoading(false);
    }
    setError("");
    api<SessionList>("/api/sessions", { cache: "no-store" })
      .then(next => {
        if (cancelled) return;
        cachedSessions = next.sessions;
        setSessions(next.sessions);
        setLoading(false);
      })
      .catch(failure => {
        if (cancelled) return;
        setError(errorMessage(failure, "Não foi possível carregar as sessões."));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const sessionResults = useMemo(() => rankSessions(sessions, query), [sessions, query]);
  const actionResults = useMemo(() => rankActions(actions, query), [actions, query]);
  const entries = useMemo(() => [
    ...sessionResults.map(session => ({
      kind: "session" as const,
      id: session.id,
      run: () => navigate(`/session?id=${encodeURIComponent(session.id)}`),
    })),
    ...actionResults.map((action, index) => ({
      kind: "action" as const,
      id: `${action.title}-${index}`,
      run: action.run,
    })),
  ], [sessionResults, actionResults]);
  const current = Math.min(active, Math.max(0, entries.length - 1));
  const trimmed = query.trim();
  const showSessions = sessionResults.length > 0 || !trimmed;
  const showActions = actionResults.length > 0 || !trimmed;

  function choose(entry: (typeof entries)[number] | undefined) {
    if (!entry) return;
    close();
    entry.run();
  }

  return (
    <div id="command-palette" className="palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <div ref={dialog} className="palette" role="dialog" aria-modal="true" aria-label="Paleta de comandos" tabIndex={-1}>
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            type="search"
            placeholder="Buscar sessões ou ações…"
            aria-label="Buscar na paleta de comandos"
            value={query}
            onChange={event => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={event => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setActive(entries.length ? (current + delta + entries.length) % entries.length : 0);
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(entries[current]);
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" role="listbox" aria-label="Resultados da paleta">
          {showSessions && (
            <div className="palette-section" role="group" aria-labelledby="palette-sessions-heading">
              <div className="palette-section-head" id="palette-sessions-heading">
                <span>Sessões</span>
                {sessions.length > 0 && <span className="palette-section-count">{plural(sessionResults.length, "sessão", "sessões")}</span>}
              </div>
              {loading && !sessions.length && <p className="palette-note" role="status">Carregando sessões…</p>}
              {error && !sessions.length && <p className="palette-note is-error" role="status">{error}</p>}
              {!loading && !error && !sessions.length && <p className="palette-note">Nenhuma sessão disponível.</p>}
              {sessionResults.map((session, index) => {
                const meta = stateMeta(session.state);
                const isCurrent = session.id === currentSessionId;
                return (
                  <button
                    key={session.id}
                    id={`palette-option-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === current}
                    className={`palette-item palette-session${index === current ? " is-active" : ""}`}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(entries[index])}
                  >
                    <span className={`palette-session-dot tone-${meta.tone}`} aria-hidden="true"><span className="status-dot" /></span>
                    <span className="palette-item-copy">
                      <span className="palette-session-title">
                        <strong>{session.title}</strong>
                        {isCurrent && <span className="palette-current-tag">Atual</span>}
                      </span>
                      <span className="palette-session-meta">
                        <Icon name="git-branch" />
                        <span>{formatSessionMeta(session)}</span>
                      </span>
                    </span>
                    <span className="palette-session-state">{meta.label}</span>
                  </button>
                );
              })}
            </div>
          )}
          {showActions && (
            <div className="palette-section" role="group" aria-labelledby="palette-actions-heading">
              <div className="palette-section-head" id="palette-actions-heading">
                <span>Ações</span>
                {actionResults.length > 0 && <span className="palette-section-count">{plural(actionResults.length, "ação", "ações")}</span>}
              </div>
              {actionResults.map((item, offset) => {
                const index = sessionResults.length + offset;
                return (
                  <button
                    key={`${item.title}-${offset}`}
                    id={`palette-option-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === current}
                    className={`palette-item palette-action${index === current ? " is-active" : ""}`}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(entries[index])}
                  >
                    <span className="palette-item-copy"><strong>{item.title}</strong><span>{item.hint}</span></span>
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                  </button>
                );
              })}
            </div>
          )}
          {!entries.length && trimmed && <p className="palette-empty">Nenhum comando encontrado.</p>}
        </div>
        <footer className="palette-foot">
          <span className="palette-foot-hints" aria-hidden="true">
            <span className="palette-foot-hint"><kbd>↑</kbd><kbd>↓</kbd> navegar</span>
            <span className="palette-foot-hint"><kbd>Enter</kbd> abrir</span>
            <span className="palette-foot-hint"><kbd>Esc</kbd> fechar</span>
          </span>
          <span className="palette-foot-hint" aria-hidden="true"><kbd>Ctrl/⌘</kbd><kbd>K</kbd> alternar</span>
        </footer>
      </div>
    </div>
  );
}
