import { plural } from "../../app/format";
import { useMediaQuery } from "../../app/useMediaQuery";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Icon } from "../../app/Icon";
import { api, errorMessage, postJson } from "../../app/api";
import { isModalOpen, isTypingTarget } from "../../app/keyboard";
import { changeKind } from "./changeStats";
import { DiffFile, type ComposeTarget, type DiffSearchMatch } from "./DiffFile";
import { formatNotes, useDiffReview } from "./diffNotes";
import { lineAnchor, parsePatch } from "./diffParse";
import {
  areAllDirectoriesCollapsed,
  buildDiffTree,
  collectDirectoryPaths,
  type DiffTreeFile,
  type DiffTreeNode,
  flattenTreeFilePaths,
  toggleAllDirectories,
} from "./diffTree";
import { nextUnviewed } from "./reviewProgress";
import type { TurnScope } from "./turnScope";
import type { SessionValidation, ValidationRecord, WorkspaceDiff } from "./types";

/** A phone cannot paint tens of thousands of rows; the rest stays reachable in the TUI/git. */
const MAX_DIFF_LINES = 2000;

const LAYOUT_KEY = "harness.diffLayout";
const WRAP_KEY = "harness.diffWordWrap";
const FILE_VIEW_KEY = "harness.diffFileView";
const HIDE_TESTS_KEY = "harness.diffHideTests";
const HIDE_GENERATED_KEY = "harness.diffHideGenerated";

type DiffFileView = DiffTreeFile & { diff?: string; untracked?: boolean };

const STATUS_BADGE: Record<NonNullable<DiffTreeFile["status"]>, { glyph: string; label: string }> = {
  added: { glyph: "A", label: "Adicionado" },
  modified: { glyph: "M", label: "Modificado" },
  deleted: { glyph: "D", label: "Removido" },
  renamed: { glyph: "R", label: "Renomeado" },
};

function readPref(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePref(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Private browsing keeps the preference for this session. */ }
}

function toFiles(data: WorkspaceDiff): DiffFileView[] {
  return [
    ...data.files.map(file => ({ ...file, untracked: false })),
    ...data.untracked.map(file => ({
      path: file.path,
      additions: file.content ? file.content.replace(/\n$/, "").split("\n").length : 0,
      deletions: 0,
      diff: file.content ? file.content.replace(/\n$/, "").split("\n").map(line => `+${line}`).join("\n") : "",
      untracked: true,
      status: "added" as const,
    })),
  ];
}

function durationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0.0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function ValidationResults({ record }: { record: ValidationRecord }) {
  if (record.skipped || !record.results.length) return null;
  return (
    <ul className="validation-list">
      {record.results.map((item, index) => (
        <li key={`${item.name}-${index}`} className={item.passed ? "validation-item passed" : "validation-item failed"}>
          <span aria-hidden="true">{item.passed ? "✓" : "✗"}</span>
          <span className="validation-name">{item.name}</span>
          <code>{item.command}</code>
          <span className="muted">{item.passed ? durationLabel(item.durationMs) : `exit ${item.exitCode} · ${durationLabel(item.durationMs)}`}</span>
          {!item.passed && <small className="validation-reason">{item.reason}</small>}
        </li>
      ))}
    </ul>
  );
}

type Props = {
  sessionId: string;
  archived: boolean;
  /** The Diff view is the one currently on screen; review shortcuts only fire then. */
  shown?: boolean;
  /** Incremented every time the user opens the Diff view. */
  refreshToken: number;
  turns?: readonly TurnScope[];
  working?: boolean;
  onLoaded: (fileCount: number) => void;
  onError: (message: string) => void;
  onCommentSent: () => Promise<void>;
};

export function DiffPane({ sessionId, archived, shown = false, refreshToken, turns = [], working = false, onLoaded, onError, onCommentSent }: Props) {
  const [data, setData] = useState<WorkspaceDiff>();
  const [status, setStatus] = useState("Selecione Diff para carregar as mudanças do workspace.");
  const [selectedPath, setSelectedPath] = useState("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [sendingNotes, setSendingNotes] = useState(false);
  const [sendError, setSendError] = useState("");
  const [turnId, setTurnId] = useState("");
  const [filter, setFilter] = useState("");
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(new Set());
  const [compose, setCompose] = useState<ComposeTarget | null>(null);
  const [diffFindOpen, setDiffFindOpen] = useState(false);
  const [diffFindQuery, setDiffFindQuery] = useState("");
  const [diffMatchIndex, setDiffMatchIndex] = useState(0);
  const [layout, setLayoutState] = useState<"unified" | "split">(() => readPref(LAYOUT_KEY) === "split" ? "split" : "unified");
  const [wordWrap, setWordWrapState] = useState<boolean>(() => {
    const saved = readPref(WRAP_KEY);
    // A phone screen is narrower than most diff lines; wrapping is the readable default there.
    if (saved !== null) return saved === "1";
    return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 767px)").matches;
  });
  const [fileView, setFileViewState] = useState<"tree" | "list">(() => readPref(FILE_VIEW_KEY) === "list" ? "list" : "tree");
  const [hideTests, setHideTestsState] = useState<boolean>(() => readPref(HIDE_TESTS_KEY) === "1");
  const [hideGenerated, setHideGeneratedState] = useState<boolean>(() => readPref(HIDE_GENERATED_KEY) === "1");

  const [validation, setValidation] = useState<SessionValidation>();
  const [validationBusy, setValidationBusy] = useState(false);
  const callbacks = useRef({ onLoaded, onError });
  callbacks.current = { onLoaded, onError };
  const findInputRef = useRef<HTMLInputElement>(null);
  const phone = useMediaQuery("(max-width: 767px)");
  const review = useDiffReview(sessionId);
  const activeTurn = turns.some(option => option.id === turnId) ? turnId : "";

  const setLayout = (next: "unified" | "split") => { setLayoutState(next); writePref(LAYOUT_KEY, next); };
  const setFileView = (next: "tree" | "list") => { setFileViewState(next); writePref(FILE_VIEW_KEY, next); };
  const toggleWordWrap = () => setWordWrapState(current => {
    const next = !current;
    writePref(WRAP_KEY, next ? "1" : "0");
    return next;
  });
  const toggleHideTests = () => setHideTestsState(current => {
    const next = !current;
    writePref(HIDE_TESTS_KEY, next ? "1" : "0");
    return next;
  });
  const toggleHideGenerated = () => setHideGeneratedState(current => {
    const next = !current;
    writePref(HIDE_GENERATED_KEY, next ? "1" : "0");
    return next;
  });

  const refresh = useCallback(async () => {
    if (!sessionId || archived) return;
    setStatus("Carregando diff do workspace…");
    try {
      const query = activeTurn ? `?turn=${encodeURIComponent(activeTurn)}` : "";
      const next = await api<WorkspaceDiff>(`/api/sessions/${sessionId}/diff${query}`);
      setData(next);
      callbacks.current.onLoaded(next.files.length + next.untracked.length);
      callbacks.current.onError("");
    } catch (failure) {
      setStatus("Diff indisponível para esta sessão.");
      callbacks.current.onError(errorMessage(failure, "Não foi possível carregar o diff."));
    }
  }, [sessionId, archived, activeTurn]);

  const loadValidation = useCallback(async () => {
    if (!sessionId) return;
    try {
      setValidation(await api<SessionValidation>(`/api/sessions/${sessionId}/validation`));
    } catch { /* Validation results remain optional if the API is unavailable. */ }
  }, [sessionId]);

  useEffect(() => {
    if (refreshToken > 0) {
      void refresh();
      void loadValidation();
    }
  }, [refreshToken, refresh, loadValidation]);


  useEffect(() => {
    if (diffFindOpen) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [diffFindOpen]);

  async function runValidation() {
    if (!sessionId || archived || validationBusy) return;
    setValidationBusy(true);
    callbacks.current.onError("");
    try {
      setValidation(await api<SessionValidation>(`/api/sessions/${sessionId}/validation`, { method: "POST" }));
    } catch (failure) {
      callbacks.current.onError(errorMessage(failure, "Não foi possível validar o workspace."));
    } finally {
      setValidationBusy(false);
    }
  }

  const files = useMemo(() => (data ? toFiles(data) : []), [data]);
  const testFileCount = useMemo(() => files.filter(file => changeKind(file.path) === "test").length, [files]);
  const generatedFileCount = useMemo(() => files.filter(file => changeKind(file.path) === "generated").length, [files]);
  const visible = useMemo(() => files.filter(file => {
    const kind = changeKind(file.path);
    if (hideTests && kind === "test") return false;
    if (hideGenerated && kind === "generated") return false;
    if (filter && !file.path.toLowerCase().includes(filter.toLowerCase())) return false;
    return true;
  }), [files, hideTests, hideGenerated, filter]);

  const treeNodes = useMemo(() => (fileView === "tree" ? buildDiffTree(visible) : []), [fileView, visible]);
  const directoryPaths = useMemo(() => collectDirectoryPaths(treeNodes), [treeNodes]);
  const allDirsCollapsed = areAllDirectoriesCollapsed(directoryPaths, collapsedDirs);
  const orderedVisiblePaths = useMemo(
    () => fileView === "tree" ? flattenTreeFilePaths(treeNodes) : visible.map(file => file.path),
    [fileView, treeNodes, visible],
  );

  const active = visible.some(file => file.path === selectedPath)
    ? selectedPath
    : orderedVisiblePaths[0] ?? visible[0]?.path ?? "";
  const selected = files.find(file => file.path === active);
  const parsed = useMemo(() => parsePatch(selected?.diff ?? ""), [selected]);
  const diffMatches = useMemo<DiffSearchMatch[]>(() => {
    const needle = diffFindQuery.trim().toLowerCase();
    if (!needle) return [];
    const hits: DiffSearchMatch[] = [];
    parsed.hunks.forEach((hunk, hunkIndex) => {
      hunk.lines.forEach((line, lineIndex) => {
        if (line.text.toLowerCase().includes(needle)) hits.push({ hunkIndex, lineIndex });
      });
    });
    return hits;
  }, [parsed, diffFindQuery]);
  const safeMatchIndex = diffMatches.length === 0
    ? -1
    : ((diffMatchIndex % diffMatches.length) + diffMatches.length) % diffMatches.length;
  const activeMatch = safeMatchIndex >= 0 ? diffMatches[safeMatchIndex]! : null;
  const openNotes = review.notes.filter(note => !note.resolved);
  const viewed = useMemo(() => new Set(review.viewed), [review.viewed]);
  const viewedCount = files.filter(file => viewed.has(file.path)).length;
  const summary = data
    ? files.length
      ? plural(files.length, "arquivo alterado", "arquivos alterados")
      : "Nenhuma mudança no workspace."
    : status;
  const current = validation?.validation;

  const select = (next: string) => {
    setSelectedPath(next);
    setCompose(null);
    setDiffMatchIndex(0);
  };

  const toggleViewed = (file: string) => {
    review.updateViewed(list => list.includes(file) ? list.filter(path => path !== file) : [...list, file]);
  };

  const markViewedAndNext = (file: string) => {
    review.updateViewed(list => list.includes(file) ? list : [...list, file]);
    const next = nextUnviewed(orderedVisiblePaths, file, new Set([...viewed, file]));
    if (next) select(next);
  };

  const shortcutState = useRef({ paths: orderedVisiblePaths, file: selected, parsed, viewed, select, toggleViewed });
  shortcutState.current = { paths: orderedVisiblePaths, file: selected, parsed, viewed, select, toggleViewed };
  // Review shortcuts follow T3 Code/vibe-code: j/k files, v mark+next, u next unviewed, c comment, Ctrl/Cmd+F find.
  useEffect(() => {
    if (!shown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || isModalOpen()) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setDiffFindOpen(true);
        findInputRef.current?.focus();
        findInputRef.current?.select();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const { paths, file, parsed: patch, viewed: viewedNow, select: pickFile, toggleViewed: flipViewed } = shortcutState.current;
      const index = file ? paths.indexOf(file.path) : -1;
      if (event.key === "j" && paths[index + 1]) {
        event.preventDefault();
        pickFile(paths[index + 1]!);
      } else if (event.key === "k" && index > 0) {
        event.preventDefault();
        pickFile(paths[index - 1]!);
      } else if (event.key === "v" && file) {
        event.preventDefault();
        flipViewed(file.path);
        const next = viewedNow.has(file.path) ? null : nextUnviewed(paths, file.path, new Set([...viewedNow, file.path]));
        if (next) pickFile(next);
      } else if (event.key === "u") {
        event.preventDefault();
        const next = nextUnviewed(paths, file?.path, viewedNow);
        if (next) pickFile(next);
      } else if (event.key === "c" && file) {
        const lines = patch.hunks[0]?.lines ?? [];
        const line = lines.find(item => item.kind === "add" || item.kind === "del") ?? lines[0];
        const anchor = line ? lineAnchor(line) : null;
        if (line && anchor) {
          event.preventDefault();
          setCompose({ path: file.path, side: anchor.side, line: anchor.no, snippet: line.text });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shown]);

  const stepMatch = (delta: 1 | -1) => {
    if (diffMatches.length === 0) return;
    setDiffMatchIndex(current => (current + delta + diffMatches.length) % diffMatches.length);
  };

  const resetFilters = () => {
    setFilter("");
    setHideTestsState(false);
    setHideGeneratedState(false);
    writePref(HIDE_TESTS_KEY, "0");
    writePref(HIDE_GENERATED_KEY, "0");
  };

  async function sendComment(event: FormEvent) {
    event.preventDefault();
    const text = comment.trim();
    if (!text || !sessionId || archived || sending) return;
    setSending(true);
    setSendError("");
    const where = active ? ` no arquivo ${active}` : "";
    try {
      await postJson(`/api/sessions/${sessionId}/prompt`, { text: `Sobre o diff do workspace${where}: ${text}` });
      setComment("");
      callbacks.current.onError("");
      await onCommentSent();
    } catch (failure) {
      const message = errorMessage(failure, "Não foi possível enviar o comentário ao agente.");
      setSendError(message);
      onError(message);
    } finally {
      setSending(false);
    }
  }

  async function sendNotes() {
    if (!openNotes.length || working || sendingNotes || !sessionId) return;
    setSendingNotes(true);
    setSendError("");
    try {
      await postJson(`/api/sessions/${sessionId}/prompt`, { text: formatNotes(openNotes) });
      const ids = new Set(openNotes.map(note => note.id));
      review.updateNotes(list => list.filter(note => !ids.has(note.id)));
      callbacks.current.onError("");
      await onCommentSent();
    } catch (failure) {
      const message = errorMessage(failure, "Não foi possível enviar as notas. Elas continuam salvas.");
      setSendError(message);
      onError(message);
    } finally {
      setSendingNotes(false);
    }
  }

  const renderFileButton = (file: DiffTreeFile, label: string) => {
    const badge = file.status ? STATUS_BADGE[file.status] : null;
    return (
      <button
        type="button"
        key={file.path}
        className={`diff-file${file.path === active ? " is-active" : ""}${viewed.has(file.path) ? " is-viewed" : ""}`}
        aria-current={file.path === active || undefined}
        data-path={file.path}
        onClick={() => select(file.path)}
      >
        {badge ? <span className={`diff-file-status is-${file.status}`} title={badge.label} aria-hidden="true">{badge.glyph}</span> : null}
        <span className="diff-file-name" title={file.path}>{label}</span>
        {viewed.has(file.path) && <Icon name="check" className="icon tiny" />}
        <span className="diff-file-stats">
          <span className="add">+{file.additions}</span>
          {file.deletions > 0 && <span className="del">−{file.deletions}</span>}
        </span>
      </button>
    );
  };

  const renderTreeNodes = (nodes: readonly DiffTreeNode[]) => nodes.map(node => {
    if (node.kind === "file") return renderFileButton(node.file, node.name);
    const expanded = !collapsedDirs.has(node.path);
    return (
      <div key={node.path} className="diff-tree-branch">
        <button
          type="button"
          className="diff-tree-dir"
          aria-expanded={expanded}
          onClick={() => {
            const next = new Set(collapsedDirs);
            if (expanded) next.add(node.path); else next.delete(node.path);
            setCollapsedDirs(next);
          }}
        >
          <span aria-hidden="true" className="diff-tree-caret" />
          <span className="diff-tree-dir-name" title={node.path}>{node.name}</span>
          <span className="diff-file-stats">
            <span className="add">+{node.stat.additions}</span>
            {node.stat.deletions > 0 && <span className="del">−{node.stat.deletions}</span>}
          </span>
        </button>
        {expanded && <div className="diff-tree-children">{renderTreeNodes(node.children)}</div>}
      </div>
    );
  });

  const hasActiveFilters = Boolean(filter || hideTests || hideGenerated);
  const totalAdd = files.reduce((sum, file) => sum + file.additions, 0);
  const totalDel = files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <section id="diff-pane" className="diff-pane" aria-label="Mudanças do workspace">
      <header className="diff-toolbar">
        <strong>Mudanças</strong>
        <span id="diff-branch" className="muted">{data?.branch ? `branch ${data.branch}` : ""}</span>
        {turns.length > 1 && (
          <label className="diff-scope">
            <span>Escopo</span>
            <select aria-label="Escopo do diff" value={activeTurn} onChange={event => { setTurnId(event.target.value); setCompose(null); }}>
              <option value="">Toda a sessão</option>
              {[...turns].reverse().map(turn => <option key={turn.id} value={turn.id}>{turn.label}</option>)}
            </select>
          </label>
        )}
        <span className="diff-totals" aria-label="Total de linhas alteradas">
          <span className="add">+{totalAdd}</span>
          <span className="del">−{totalDel}</span>
        </span>
        {openNotes.length > 0 && (
          <button type="button" className="button ghost small" disabled={working || sendingNotes} title={working ? "Aguarde o turno terminar" : "Enviar as notas abertas ao agente"} onClick={() => void sendNotes()}>
            Enviar notas{openNotes.length ? ` (${openNotes.length})` : ""}
          </button>
        )}
        <button id="refresh-diff" type="button" className="button ghost small" onClick={() => void refresh()}><Icon name="refresh-cw" />Atualizar</button>
      </header>
      <p id="diff-status" className="diff-status" role="status" title={summary}>{summary}</p>
      {data && files.length > 0 && (
        <p className="diff-shortcuts" aria-label="Atalhos de revisão">
          <kbd>j</kbd>/<kbd>k</kbd> arquivo · <kbd>v</kbd> visto e próximo · <kbd>u</kbd> próximo não visto · <kbd>c</kbd> comentar · <kbd>Ctrl/⌘+F</kbd> buscar
        </p>
      )}
      <section id="validation-panel" className="validation-panel" aria-label="Validação determinística">
        <header className="validation-head">
          <strong>Validação</strong>
          {!archived && (
            <button id="validation-run" type="button" className="button ghost small" disabled={validationBusy} aria-busy={validationBusy || undefined} onClick={() => void runValidation()}>
              {validationBusy ? "Validando…" : "Validar agora"}
            </button>
          )}
        </header>
        <p id="validation-status" className="muted" role="status">
          {current
            ? current.skipped
              ? `Não executada — ${current.summary}`
              : `${current.passed ? "Validação aprovada" : "Validação falhou"} · ${current.summary}`
            : validationBusy ? "Executando comandos de validação do repositório…" : "Nenhuma validação registrada ainda."}
        </p>
        {current && <div id="validation-commands"><ValidationResults record={current} /></div>}
        {validation?.baseline && (
          <p id="validation-baseline" className="muted">
            {`Baseline antes do agente: ${validation.baseline.skipped ? "ignorado" : validation.baseline.passed ? "aprovado" : "falhou"} · ${validation.baseline.summary}`}
          </p>
        )}
      </section>
      {data && files.length > 0 && (
        <div className="diff-toolbar diff-review-toolbar" role="toolbar" aria-label="Opções de revisão do diff">
          <fieldset className="diff-toggle-group" aria-label="Organização dos arquivos">
            <button type="button" className="diff-toggle" aria-pressed={fileView === "tree"} onClick={() => setFileView("tree")}>Árvore</button>
            <button type="button" className="diff-toggle" aria-pressed={fileView === "list"} onClick={() => setFileView("list")}>Lista</button>
          </fieldset>
          <fieldset className="diff-toggle-group" aria-label="Layout do diff">
            <button type="button" className="diff-toggle" aria-pressed={layout === "unified"} onClick={() => setLayout("unified")}>Unificado</button>
            <button type="button" className="diff-toggle" aria-pressed={layout === "split"} onClick={() => setLayout("split")}>Lado a lado</button>
          </fieldset>
          <button type="button" className="diff-toggle" aria-pressed={wordWrap} onClick={toggleWordWrap}>Quebrar linhas</button>
          {testFileCount > 0 && (
            <button type="button" className="diff-toggle" aria-pressed={hideTests} onClick={toggleHideTests}>Ocultar testes <span>({testFileCount})</span></button>
          )}
          {generatedFileCount > 0 && (
            <button type="button" className="diff-toggle" aria-pressed={hideGenerated} onClick={toggleHideGenerated}>Ocultar gerados <span>({generatedFileCount})</span></button>
          )}
          {viewedCount > 0 && (
            <span className="diff-progress" role="status">{`${viewedCount} de ${files.length} vistos`}</span>
          )}
        </div>
      )}
      {sendError && <p className="diff-inline-error" role="alert">{sendError}</p>}
      {files.length === 0 ? (
        <>
          <div id="diff-files" className="diff-files" aria-label="Arquivos alterados" hidden />
          <div id="diff-body" className="diff-body diff-body-empty" aria-label="Diff do arquivo">
            <p id="diff-empty" className="muted diff-empty">{data ? "Nenhuma mudança no workspace." : status}</p>
          </div>
        </>
      ) : (
        <div className="diff-layout">
          <nav id="diff-files" className="diff-sidebar" aria-label="Arquivos alterados">
            <label className="diff-filter">
              <Icon name="search" className="icon tiny" />
              <input aria-label="Filtrar arquivos" placeholder="Filtrar arquivos…" value={filter} onChange={event => setFilter(event.target.value)} />
            </label>
            {fileView === "tree" && directoryPaths.length > 0 && (
              <div className="diff-nav-head">
                <span>{plural(visible.length, "arquivo", "arquivos")}</span>
                <button type="button" className="diff-link" onClick={() => setCollapsedDirs(current => toggleAllDirectories(directoryPaths, current))}>
                  {allDirsCollapsed ? "Expandir pastas" : "Recolher pastas"}
                </button>
              </div>
            )}
            {visible.length === 0 ? (
              <div className="diff-nav-empty">
                <p className="muted">Nenhum arquivo com esses filtros.</p>
                {hasActiveFilters && <button type="button" className="diff-link" onClick={resetFilters}>Mostrar todos</button>}
              </div>
            ) : fileView === "tree" ? renderTreeNodes(treeNodes) : visible.map(file => renderFileButton(file, file.path.split("/").pop() ?? file.path))}
          </nav>
          <div id="diff-body" className="diff-main" aria-label="Diff do arquivo">
            <div className="diff-file-header">
              <span className="diff-file-path" title={active}>{active || "Nenhum arquivo selecionado"}</span>
              <div className="diff-file-actions">
                {selected && (
                  <label className="diff-viewed">
                    <input type="checkbox" checked={viewed.has(selected.path)} onChange={() => toggleViewed(selected.path)} />
                    <span>Visto</span>
                  </label>
                )}
                {selected && (
                  <button type="button" className="button ghost small" title="Marcar como visto e ir para o próximo" onClick={() => markViewedAndNext(selected.path)}>
                    Próximo não visto
                  </button>
                )}
                {selected && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Copiar caminho"
                    title="Copiar caminho do arquivo"
                    onClick={() => void navigator.clipboard?.writeText(selected.path).catch(() => {})}
                  >
                    <Icon name="copy" />
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-button${diffFindOpen ? " is-active" : ""}`}
                  aria-label="Buscar no diff"
                  aria-expanded={diffFindOpen}
                  title="Buscar no diff"
                  disabled={!selected}
                  onClick={() => setDiffFindOpen(open => !open)}
                >
                  <Icon name="search" />
                </button>
              </div>
            </div>
            {diffFindOpen && selected && (
              <search className="diff-find" aria-label="Buscar no diff">
                <Icon name="search" className="icon tiny" />
                <input
                  ref={findInputRef}
                  type="search"
                  aria-label="Buscar texto no diff"
                  placeholder="Buscar no diff…"
                  value={diffFindQuery}
                  onChange={event => { setDiffFindQuery(event.target.value); setDiffMatchIndex(0); }}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      stepMatch(event.shiftKey ? -1 : 1);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setDiffFindOpen(false);
                      setDiffFindQuery("");
                    }
                  }}
                />
                <span className="diff-find-count" aria-live="polite">
                  {diffFindQuery.trim() ? diffMatches.length > 0 ? `${safeMatchIndex + 1} de ${diffMatches.length}` : "0 resultados" : ""}
                </span>
                <button type="button" className="icon-button" aria-label="Ocorrência anterior" disabled={diffMatches.length === 0} onClick={() => stepMatch(-1)}>
                  <Icon name="chevron-left" />
                </button>
                <button type="button" className="icon-button" aria-label="Próxima ocorrência" disabled={diffMatches.length === 0} onClick={() => stepMatch(1)}>
                  <Icon name="chevron-down" />
                </button>
                <button type="button" className="icon-button" aria-label="Fechar busca no diff" onClick={() => { setDiffFindOpen(false); setDiffFindQuery(""); }}>
                  <Icon name="x" />
                </button>
              </search>
            )}
            {selected ? (
              <DiffFile
                path={selected.path}
                parsed={parsed}
                notes={review.notes.filter(note => note.path === selected.path)}
                compose={compose}
                onCompose={setCompose}
                onSave={(target, text) => {
                  review.updateNotes(list => [...list, { id: crypto.randomUUID(), ...target, text, resolved: false }]);
                  setCompose(null);
                }}
                onToggleResolved={id => review.updateNotes(list => list.map(note => note.id === id ? { ...note, resolved: !note.resolved } : note))}
                onDelete={id => review.updateNotes(list => list.filter(note => note.id !== id))}
                layout={phone ? "unified" : layout}
                wordWrap={wordWrap}
                searchQuery={diffFindOpen ? diffFindQuery : ""}
                activeMatch={diffFindOpen ? activeMatch : null}
                maxLines={MAX_DIFF_LINES}
              />
            ) : (
              <p className="muted diff-empty">Selecione um arquivo para revisar o diff.</p>
            )}
          </div>
        </div>
      )}
      <form id="diff-comment-form" className="diff-comment" onSubmit={event => void sendComment(event)}>
        <label htmlFor="diff-comment">Comentário para o agente sobre o arquivo selecionado</label>
        <textarea id="diff-comment" rows={2} maxLength={3000} placeholder="Ex.: rever o tratamento de erro nesta mudança" value={comment} onChange={event => setComment(event.target.value)} />
        <button id="send-diff-comment" type="submit" className="button primary small" disabled={sending}><Icon name="send" />Enviar comentário ao agente</button>
      </form>
    </section>
  );
}
