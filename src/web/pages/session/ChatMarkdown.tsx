import { memo, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../../app/Icon";
import {
  parseMarkdown,
  serializeTableCells,
  type MarkdownBlock,
  type TableCopyFormat,
} from "../../markdown";

export const CODE_FOLD_LINE_THRESHOLD = 18;
export const CODE_FOLD_PREVIEW_LINES = 12;

function useCopied() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
      return true;
    } catch {
      return false;
    }
  }
  return { copied, copy };
}

function CodeBlock({ language, code, lineCount }: { language: string; code: string; lineCount: number }) {
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useCopied();
  const lines = code.length ? code.split("\n") : [];
  const canFold = lineCount > CODE_FOLD_LINE_THRESHOLD;
  const folded = canFold && !expanded;
  const visible = folded ? lines.slice(0, CODE_FOLD_PREVIEW_LINES).join("\n") : code;
  return (
    <div className="md-code" data-language={language || undefined}>
      <div className="md-code-head">
        <span className="md-code-meta">
          {language ? <span className="md-code-language">{language}</span> : <span className="md-code-language">código</span>}
          {lineCount > 1 && <span className="md-code-lines">{`${lineCount} linhas`}</span>}
        </span>
        <button
          type="button"
          className={`md-code-copy${copied ? " is-copied" : ""}`}
          aria-label={copied ? "Código copiado" : "Copiar código"}
          onClick={() => void copy(code)}
        >
          <Icon name={copied ? "check" : "copy"} />
          <span>{copied ? "Copiado" : "Copiar"}</span>
        </button>
      </div>
      <pre className={folded ? "is-folded" : undefined}><code>{visible}</code></pre>
      {canFold && (
        <div className="md-code-fold-bar">
          <button
            type="button"
            className="md-code-fold-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(open => !open)}
          >
            {expanded ? "Recolher" : `Expandir código (${lineCount} linhas)`}
          </button>
        </div>
      )}
    </div>
  );
}

const TABLE_FORMATS: ReadonlyArray<{ id: TableCopyFormat; label: string }> = [
  { id: "markdown", label: "Markdown" },
  { id: "tsv", label: "TSV" },
  { id: "csv", label: "CSV" },
];

function TableBlock({ header, rows, headerHtml, rowsHtml }: Extract<MarkdownBlock, { kind: "table" }>) {
  const [format, setFormat] = useState<TableCopyFormat>("markdown");
  const { copied, copy } = useCopied();
  const tableId = useId();
  const serialized = () => serializeTableCells(header, rows, format);
  function download() {
    const blob = new Blob([serializeTableCells(header, rows, "csv") + "\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "tabela.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="md-table-wrap">
      <div className="md-table" tabIndex={0} role="region" aria-label="Tabela">
        <table aria-describedby={tableId}>
          <thead><tr>{headerHtml.map((cell, index) => <th key={index} dangerouslySetInnerHTML={{ __html: cell }} />)}</tr></thead>
          <tbody>
            {rowsHtml.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => <td key={cellIndex} dangerouslySetInnerHTML={{ __html: cell }} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span id={tableId} className="sr-only">Tabela exportável em Markdown, TSV ou CSV</span>
      <div className="md-table-toolbar" role="toolbar" aria-label="Exportar tabela">
        <fieldset className="md-table-formats">
          <legend className="sr-only">Formato para cópia da tabela</legend>
          {TABLE_FORMATS.map(option => (
            <button
              key={option.id}
              type="button"
              className={`md-table-format${format === option.id ? " is-active" : ""}`}
              aria-pressed={format === option.id}
              onClick={() => setFormat(option.id)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
        <div className="md-table-actions">
          <button type="button" className={`md-table-copy${copied ? " is-copied" : ""}`} onClick={() => void copy(serialized())}>
            <Icon name={copied ? "check" : "copy"} />
            <span>{copied ? "Copiado" : "Copiar tabela"}</span>
          </button>
          <button type="button" className="md-table-download" aria-label="Baixar tabela como CSV" title="Baixar CSV" onClick={download}>
            <Icon name="download" />
            <span>CSV</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** Agent prose: safe escaped Markdown with rich fenced-code and table actions. */
export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <>
      {blocks.map((block, index) => {
        if (block.kind === "code") {
          return <CodeBlock key={index} language={block.language} code={block.code} lineCount={block.lineCount} />;
        }
        if (block.kind === "table") {
          return <TableBlock key={index} {...block} />;
        }
        return <div key={index} className="md-html-block" dangerouslySetInnerHTML={{ __html: block.html }} />;
      })}
    </>
  );
});
