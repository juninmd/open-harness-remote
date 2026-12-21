import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { isModalOpen, isTypingTarget } from "./keyboard";
import { navigate } from "./router";
import { ShortcutsDialog } from "./ShortcutsDialog";

export type PaletteAction = { title: string; hint: string; shortcut?: string; run: () => void };

type PaletteContextValue = { open: () => void; register: (actions: PaletteAction[]) => () => void };
const PaletteContext = createContext<PaletteContextValue | undefined>(undefined);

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
  { title: "Sessões", hint: "Visão geral e frota", run: () => navigate("/") },
  { title: "Nova sessão", hint: "Criar workspace isolado", run: () => navigate("/?new=1") },
  { title: "Pull requests", hint: "PRs das sessões", run: () => navigate("/pull-requests") },
  { title: "Companion mobile", hint: "Aprovações em um toque", run: () => navigate("/mobile") },
  { title: "Providers e marketplace", hint: "MCPs, plugins, hooks e skills", run: () => navigate("/settings") },
  { title: "Marketplace de MCPs", hint: "Servidores MCP recomendados e registro oficial", run: () => navigate("/settings#mcp-settings") },
  { title: "Plugins e hooks", hint: "Pacotes npm e plugin de hooks", run: () => navigate("/settings#extensions-settings") },
  { title: "Skills", hint: "Fontes de skills do OpenCode", run: () => navigate("/settings#skills-settings") },
  { title: "Instruções globais", hint: "Aplicadas a todas as sessões", run: () => navigate("/settings#workspace-settings") },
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
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setIsOpen(open => !open);
      } else if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target) && !isModalOpen()) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (event.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const close = useCallback(() => setIsOpen(false), []);
  const actions = useMemo<PaletteAction[]>(() => [
    ...extra.flat().reverse(),
    ...NAVIGATION,
    { title: "Atalhos de teclado", hint: "Ajuda com os atalhos do workspace", shortcut: "?", run: () => { setIsOpen(false); setShortcutsOpen(true); } },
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
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const needle = query.trim().toLowerCase();
  const visible = actions.filter(item => !needle || `${item.title} ${item.hint}`.toLowerCase().includes(needle));
  const current = Math.min(active, Math.max(0, visible.length - 1));

  function choose(item: PaletteAction | undefined) {
    if (!item) return;
    close();
    item.run();
  }

  return (
    <div id="command-palette" className="palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Paleta de comandos">
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            type="search"
            placeholder="Buscar ou executar…"
            aria-label="Buscar na paleta de comandos"
            value={query}
            onChange={event => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={event => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setActive(visible.length ? (current + delta + visible.length) % visible.length : 0);
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(visible[current]);
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" role="listbox">
          {visible.map((item, index) => (
            <button key={`${item.title}-${index}`} type="button" role="option" aria-selected={index === current} className={index === current ? "is-active" : ""} onMouseEnter={() => setActive(index)} onClick={() => choose(item)}>
              <span className="palette-item-copy"><strong>{item.title}</strong><span>{item.hint}</span></span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>
          ))}
          {!visible.length && <p className="palette-empty">Nenhum comando encontrado.</p>}
        </div>
      </div>
    </div>
  );
}
