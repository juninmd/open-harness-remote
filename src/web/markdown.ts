/**
 * Small, dependency-free Markdown renderer for agent messages.
 *
 * The renderer never trusts the source: it escapes every character first and
 * then only emits the small HTML vocabulary produced below. Raw HTML in a
 * message is therefore displayed as text, which keeps provider output from
 * injecting markup into the chat surface.
 */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => HTML_ESCAPES[character]!);
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function renderInline(value: string): string {
  // Code spans are extracted first so formatting markers inside them stay
  // literal. The placeholders use a private-use range that escaped text cannot
  // contain because those characters are not emitted by agents in practice and
  // are stripped below if they are.
  const codeSpans: string[] = [];
  const withPlaceholders = value.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const index = codeSpans.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `\u0000CODE${index}\u0000`;
  });
  let html = escapeHtml(withPlaceholders);
  // Markdown links are extracted as placeholders too so a URL in the label
  // cannot produce a nested anchor when bare URLs are linkified below.
  const linkSpans: string[] = [];
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, target: string) => {
    const url = safeUrl(target.replace(/&amp;/g, "&"));
    if (!url) return match;
    const index = linkSpans.push(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`) - 1;
    return `\u0000LINK${index}\u0000`;
  });
  html = html.replace(/\*\*([^*\s](?:[^*\n]*[^*\s])?)\*\*/g, "<strong>$1</strong>");
  // Underscore markers only count at word edges so snake_case identifiers stay literal.
  html = html.replace(/(^|[^\w])__([^_\s](?:[^_\n]*[^_\s])?)__(?!\w)/g, "$1<strong>$2</strong>");
  html = html.replace(/(^|[^*])\*([^*\s](?:[^*\n]*[^*\s])?)\*/g, "$1<em>$2</em>");
  html = html.replace(/(^|[^\w])_([^_\s](?:[^_\n]*[^_\s])?)_(?!\w)/g, "$1<em>$2</em>");
  html = html.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  // Bare URLs are linkified after formatting so the generated anchor markup
  // (for example target="_blank") can never be reinterpreted as emphasis.
  html = html.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (match, prefix: string, found: string) => {
    // Sentence punctuation after a URL is not part of it.
    const trailing = /[.,;:!?]+$/.exec(found)?.[0] ?? "";
    const target = trailing ? found.slice(0, -trailing.length) : found;
    const url = safeUrl(target.replace(/&amp;/g, "&"));
    return url ? `${prefix}<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${target}</a>${trailing}` : match;
  });
  // Restore code spans and links last so formatting markers inside them stay
  // literal and no replacement can inject markup into their text.
  html = html.replace(/\u0000(CODE|LINK)(\d+)\u0000/g, (_match, kind: string, index: string) => {
    const output = kind === "CODE" ? codeSpans[Number(index)] : linkSpans[Number(index)];
    return output ?? "";
  });
  return html;
}

function isTableDivider(line: string) {
  return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}

export type TableCopyFormat = "markdown" | "csv" | "tsv";

function escapeCsvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|");
}

/** Serializes table cells into Markdown, CSV, or TSV for clipboard/download export. */
export function serializeTableCells(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  format: TableCopyFormat,
): string {
  const all = [header, ...rows];
  if (!all.length) return "";
  if (format === "tsv") return all.map(cells => cells.join("\t")).join("\n");
  if (format === "csv") return all.map(cells => cells.map(escapeCsvCell).join(",")).join("\n");
  const columnCount = Math.max(...all.map(cells => cells.length));
  const pad = (cells: readonly string[]) =>
    Array.from({ length: columnCount }, (_, index) => escapeMarkdownCell(cells[index] ?? ""));
  const [head, ...body] = all;
  const headerLine = `| ${pad(head!).join(" | ")} |`;
  const dividerLine = `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`;
  return [headerLine, dividerLine, ...body.map(cells => `| ${pad(cells).join(" | ")} |`)].join("\n");
}

export type MarkdownBlock =
  | { kind: "html"; html: string }
  | { kind: "code"; language: string; code: string; lineCount: number }
  | { kind: "table"; header: string[]; rows: string[][]; headerHtml: string[]; rowsHtml: string[][] };

/** Parses Markdown into safe HTML blocks plus structured code/table blocks for rich rendering. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const normalized = source.replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  const lines = normalized.split("\n");
  const output: MarkdownBlock[] = [];
  let index = 0;

  const pushHtml = (html: string) => output.push({ kind: "html", html });
  const flushParagraph = (paragraph: string[]) => {
    if (!paragraph.length) return;
    pushHtml(`<p>${paragraph.map(renderInline).join("<br>")}</p>`);
    paragraph.length = 0;
  };
  const paragraph: string[] = [];

  while (index < lines.length) {
    const line = lines[index]!;

    const fence = /^\s*```([\w.+-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph(paragraph);
      const language = fence[1] ?? "";
      const code: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index]!)) {
        code.push(lines[index]!);
        index++;
      }
      index++; // closing fence (or end of message)
      output.push({ kind: "code", language, code: code.join("\n"), lineCount: code.length });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph(paragraph);
      const level = heading[1]!.length;
      pushHtml(`<h${level}>${renderInline(heading[2]!)}</h${level}>`);
      index++;
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      flushParagraph(paragraph);
      pushHtml("<hr>");
      index++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      flushParagraph(paragraph);
      const quote: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index]!)) {
        quote.push(lines[index]!.replace(/^\s*>\s?/, ""));
        index++;
      }
      pushHtml(`<blockquote>${quote.map(renderInline).join("<br>")}</blockquote>`);
      continue;
    }

    // Pipe tables with a divider row.
    if (line.includes("|") && index + 1 < lines.length && isTableDivider(lines[index + 1]!)) {
      flushParagraph(paragraph);
      const header = tableCells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) {
        rows.push(tableCells(lines[index]!));
        index++;
      }
      output.push({
        kind: "table",
        header,
        rows,
        headerHtml: header.map(cell => renderInline(cell)),
        rowsHtml: rows.map(row => row.map(cell => renderInline(cell))),
      });
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index]!)) {
        items.push(`<li>${renderInline(lines[index]!.replace(/^\s*[-*+]\s+/, ""))}</li>`);
        index++;
      }
      pushHtml(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index]!)) {
        items.push(`<li>${renderInline(lines[index]!.replace(/^\s*\d+[.)]\s+/, ""))}</li>`);
        index++;
      }
      pushHtml(`<ol>${items.join("")}</ol>`);
      continue;
    }

    if (!line.trim()) {
      flushParagraph(paragraph);
      index++;
      continue;
    }

    paragraph.push(line);
    index++;
  }
  flushParagraph(paragraph);
  return output;
}

function blockHtml(block: MarkdownBlock): string {
  if (block.kind === "html") return block.html;
  if (block.kind === "code") {
    const label = block.language
      ? `<span class="md-code-language">${escapeHtml(block.language)}</span>`
      : "";
    return `<div class="md-code">${label}<pre><code>${escapeHtml(block.code)}</code></pre></div>`;
  }
  const head = block.headerHtml.map(cell => `<th>${cell}</th>`).join("");
  const body = block.rowsHtml.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("");
  return `<div class="md-table" tabindex="0" role="region" aria-label="Tabela"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Renders a Markdown message to safe HTML. */
export function renderMarkdown(source: string): string {
  return parseMarkdown(source).map(blockHtml).join("");
}
