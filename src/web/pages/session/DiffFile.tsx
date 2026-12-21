import { Fragment, useEffect, useMemo, useRef, type ReactNode } from "react";
import { noteKey, type ReviewNote } from "./diffNotes";
import { lineAnchor, type DiffHunk, type DiffLine, type ParsedPatch } from "./diffParse";
import { buildSplitRows } from "./diffSplit";
import { NoteEditor } from "./NoteEditor";

export interface ComposeTarget {
  path: string;
  side: "new" | "old";
  line: number;
  snippet: string;
}

export interface DiffSearchMatch {
  hunkIndex: number;
  lineIndex: number;
}

interface DiffFileProps {
  path: string;
  parsed: ParsedPatch;
  notes: ReviewNote[];
  compose: ComposeTarget | null;
  focusedHunk?: number;
  onCompose: (target: ComposeTarget | null) => void;
  onSave: (target: ComposeTarget, text: string) => void;
  onToggleResolved: (id: string) => void;
  onDelete: (id: string) => void;
  layout?: "unified" | "split";
  wordWrap?: boolean;
  searchQuery?: string;
  activeMatch?: DiffSearchMatch | null;
  maxLines?: number;
}

const SIGN: Record<DiffLine["kind"], string> = { add: "+", del: "-", ctx: " ", meta: "" };

function renderHighlightedText(text: string, query: string, active: boolean): ReactNode {
  const display = text || " ";
  const needle = query.trim().toLowerCase();
  if (!needle) return display;
  const haystack = display.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let found = haystack.indexOf(needle, cursor);
  if (found === -1) return display;
  let matchIdx = 0;
  while (found !== -1) {
    if (found > cursor) parts.push(display.slice(cursor, found));
    const end = found + needle.length;
    parts.push(
      <mark key={`${found}-${matchIdx}`} className={`diff-dl-mark${active && matchIdx === 0 ? " is-active" : ""}`}>
        {display.slice(found, end)}
      </mark>,
    );
    matchIdx += 1;
    cursor = end;
    found = haystack.indexOf(needle, cursor);
  }
  if (cursor < display.length) parts.push(display.slice(cursor));
  return parts;
}

function limitHunks(hunks: DiffHunk[], maxLines: number) {
  let remaining = maxLines;
  let total = 0;
  const limited: DiffHunk[] = [];
  for (const hunk of hunks) {
    total += hunk.lines.length;
    if (remaining <= 0) continue;
    const lines = hunk.lines.slice(0, remaining);
    remaining -= lines.length;
    limited.push({ ...hunk, lines });
  }
  return { hunks: limited, truncated: total > maxLines, total };
}

/** One file's hunks, with a "+" on every line to comment and the notes shown under their line. */
export function DiffFile(props: DiffFileProps) {
  const {
    path, parsed, notes, compose, focusedHunk = 0, layout = "unified", wordWrap = false,
    searchQuery = "", activeMatch = null, maxLines = 2000,
  } = props;

  const byKey = useMemo(() => {
    const map = new Map<string, ReviewNote[]>();
    for (const note of notes) {
      const key = noteKey(note.path, note.side, note.line);
      map.set(key, [...(map.get(key) ?? []), note]);
    }
    return map;
  }, [notes]);

  const view = useMemo(() => limitHunks(parsed.hunks, maxLines), [parsed.hunks, maxLines]);

  const splitHunks = useMemo(
    () => (layout === "split" ? view.hunks.map(hunk => buildSplitRows(hunk)) : []),
    [layout, view.hunks],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const hunkRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    hunkRefs.current[focusedHunk]?.scrollIntoView?.({ block: "nearest" });
  }, [focusedHunk, path]);

  useEffect(() => {
    const active = rootRef.current?.querySelector('[data-match-active="true"]');
    active?.scrollIntoView?.({ block: "center" });
  }, [activeMatch, path]);

  const renderNotesAndEditor = (line: DiffLine | null) => {
    if (!line) return null;
    const anchor = lineAnchor(line);
    if (!anchor) return null;
    const key = noteKey(path, anchor.side, anchor.no);
    const lineNotes = byKey.get(key) ?? [];
    const composing = compose && compose.path === path && compose.side === anchor.side && compose.line === anchor.no;
    if (lineNotes.length === 0 && !composing) return null;
    return (
      <Fragment key={key}>
        {lineNotes.map(note => (
          <div key={note.id} className={`diff-dl-note${note.resolved ? " is-resolved" : ""}`}>
            <span className="diff-dl-note-text">{note.text}</span>
            <button type="button" className="button ghost small" onClick={() => props.onToggleResolved(note.id)}>
              {note.resolved ? "Reabrir" : "Resolver"}
            </button>
            <button type="button" className="button ghost small" aria-label="Apagar nota" onClick={() => props.onDelete(note.id)}>
              Apagar
            </button>
          </div>
        ))}
        {composing && compose && (
          <NoteEditor onSave={text => props.onSave(compose, text)} onCancel={() => props.onCompose(null)} />
        )}
      </Fragment>
    );
  };

  const renderSplitCell = (line: DiffLine | null, side: "left" | "right", isActiveLine: boolean) => {
    if (!line) return <div className="diff-dl-split-cell is-empty" aria-hidden="true" />;
    const anchor = lineAnchor(line);
    const lineNo = side === "left" ? line.oldNo : line.newNo;
    return (
      <div
        className={`diff-dl-split-cell is-${line.kind}${isActiveLine ? " is-match-active" : ""}`}
        data-match-active={isActiveLine ? "true" : undefined}
      >
        {anchor && line.kind !== "meta" ? (
          <button
            type="button"
            className="diff-dl-add"
            aria-label={`Comentar a linha ${anchor.no}`}
            title="Comentar esta linha"
            onClick={() => props.onCompose({ path, side: anchor.side, line: anchor.no, snippet: line.text })}
          >
            +
          </button>
        ) : (
          <span className="diff-dl-add" />
        )}
        <span className="diff-dl-no">{lineNo ?? ""}</span>
        <code className="diff-dl-text">
          {SIGN[line.kind]}
          {renderHighlightedText(line.text, searchQuery, isActiveLine)}
        </code>
      </div>
    );
  };

  return (
    <div ref={rootRef} className={`diff-dl${wordWrap ? " is-wrap" : ""}${layout === "split" ? " is-split" : ""}`}>
      {view.hunks.map((hunk, hunkIndex) => (
        <div
          key={hunkIndex}
          ref={element => { hunkRefs.current[hunkIndex] = element; }}
          className={`diff-dl-hunk${hunkIndex === focusedHunk ? " is-focus" : ""}`}
        >
          <div className="diff-dl-hunk-head">{hunk.header}</div>
          {layout === "split"
            ? (splitHunks[hunkIndex] ?? []).map((row, rowIndex) => {
              const activeLine = activeMatch && activeMatch.hunkIndex === hunkIndex ? hunk.lines[activeMatch.lineIndex] : null;
              const leftActive = Boolean(activeLine && row.left === activeLine);
              const rightActive = Boolean(activeLine && row.right === activeLine);
              const leftAnchor = row.left ? lineAnchor(row.left) : null;
              const rightAnchor = row.right ? lineAnchor(row.right) : null;
              const leftKey = leftAnchor ? noteKey(path, leftAnchor.side, leftAnchor.no) : null;
              const rightKey = rightAnchor ? noteKey(path, rightAnchor.side, rightAnchor.no) : null;
              const showRightNotes = rightKey !== null && rightKey !== leftKey;
              return (
                <div key={rowIndex} className="diff-dl-split-row">
                  {renderSplitCell(row.left, "left", leftActive)}
                  {renderSplitCell(row.right, "right", rightActive)}
                  <div className="diff-dl-split-notes">
                    {renderNotesAndEditor(row.left)}
                    {showRightNotes ? renderNotesAndEditor(row.right) : null}
                  </div>
                </div>
              );
            })
            : hunk.lines.map((line, lineIndex) => {
              const anchor = lineAnchor(line);
              const isActiveLine = activeMatch?.hunkIndex === hunkIndex && activeMatch.lineIndex === lineIndex;
              return (
                <div key={lineIndex}>
                  <div
                    className={`diff-dl-line is-${line.kind}${isActiveLine ? " is-match-active" : ""}`}
                    data-match-active={isActiveLine ? "true" : undefined}
                  >
                    {anchor && line.kind !== "meta" ? (
                      <button
                        type="button"
                        className="diff-dl-add"
                        aria-label={`Comentar a linha ${anchor.no}`}
                        title="Comentar esta linha"
                        onClick={() => props.onCompose({ path, side: anchor.side, line: anchor.no, snippet: line.text })}
                      >
                        +
                      </button>
                    ) : (
                      <span className="diff-dl-add" />
                    )}
                    <span className="diff-dl-no">{line.oldNo ?? ""}</span>
                    <span className="diff-dl-no">{line.newNo ?? ""}</span>
                    <code className="diff-dl-text">
                      {SIGN[line.kind]}
                      {renderHighlightedText(line.text, searchQuery, isActiveLine)}
                    </code>
                  </div>
                  {renderNotesAndEditor(line)}
                </div>
              );
            })}
        </div>
      ))}
      {view.truncated && (
        <p className="muted diff-empty">{`Mostrando as primeiras ${maxLines} de ${view.total} linhas deste arquivo.`}</p>
      )}
    </div>
  );
}
