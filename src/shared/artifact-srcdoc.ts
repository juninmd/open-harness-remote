import type { ArtifactKind } from "./artifacts";
import { ARTIFACT_CSP_META } from "./artifacts";
import { renderChartSvg, renderMermaidSvg } from "./artifact-visuals";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeArtifactHtml = (value: string) => value.replace(/[&<>"']/g, character => ESCAPES[character]!);

const BASE_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { padding: 20px; background: #fbfaf6; color: #1f1e1b; font: 14px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4 { margin: 0 0 .65rem; line-height: 1.25; letter-spacing: -.015em; color: #171613; }
h1 { font-size: 1.4rem; } h2 { font-size: 1.15rem; margin-top: 1.3rem; } h3 { font-size: 1rem; margin-top: 1rem; }
p { margin: 0 0 .8rem; } ul, ol { margin: 0 0 .9rem; padding-left: 1.35rem; }
a { color: #b8502d; text-decoration-thickness: 1px; text-underline-offset: 2px; }
code, pre { font-family: ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace; }
pre { margin: 0; padding: 14px; border: 1px solid #e6e3d8; border-radius: 10px; background: #f0eee5; color: #2b2924; font-size: 12.5px; line-height: 1.55; overflow: auto; white-space: pre-wrap; }
:not(pre) > code { padding: .1rem .35rem; border-radius: 5px; background: #f0eee5; font-size: .9em; }
blockquote { margin: 0 0 .9rem; padding: .2rem 0 .2rem .9rem; border-left: 3px solid #c25d3a; color: #5f5b52; }
table { width: 100%; border-collapse: collapse; margin: 0 0 1rem; font-size: 13px; }
th, td { padding: .4rem .55rem; border: 1px solid #e6e3d8; text-align: left; }
th { background: #f0eee5; }
img, svg { max-width: 100%; height: auto; }
body.kind-svg { display: flex; align-items: center; justify-content: center; }
body.kind-svg svg { display: block; max-width: 100%; max-height: calc(100vh - 40px); }
body.kind-chart svg, body.kind-mermaid svg { display: block; width: 100%; max-width: 720px; height: auto; margin: 0 auto; }
.artifact-empty { color: #6b685f; font-style: italic; }
.artifact-note { margin: 0 0 10px; color: #6b685f; font-size: 12px; }
`;

function safeLink(value: string): string | null {
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function inlineMarkdown(source: string): string {
  const codeSpans: string[] = [];
  let text = escapeArtifactHtml(source).replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const index = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000C${index}\u0000`;
  });
  text = text
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, raw: string) => {
      const url = safeLink(raw.replace(/&amp;/g, "&"));
      return url ? `<a href="${escapeArtifactHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : match;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__([^_]+)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return text.replace(/\u0000C(\d+)\u0000/g, (_match, index: string) => codeSpans[Number(index)] ?? "");
}

/** Escapes raw HTML first, then emits only a small safe Markdown vocabulary. */
export function renderArtifactMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").split("\n");
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.startsWith("```")) {
      const language = escapeArtifactHtml(line.slice(3).trim());
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index]!.startsWith("```")) {
        code.push(lines[index]!);
        index++;
      }
      index++;
      out.push(`<pre data-language="${language}"><code>${escapeArtifactHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${inlineMarkdown(heading[2]!)}</h${level}>`);
      index++;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index]!)) {
        items.push(`<li>${inlineMarkdown(lines[index]!.replace(/^\s*[-*+]\s+/, ""))}</li>`);
        index++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index]!)) {
        items.push(`<li>${inlineMarkdown(lines[index]!.replace(/^\s*\d+[.)]\s+/, ""))}</li>`);
        index++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index]!)) {
        quote.push(inlineMarkdown(lines[index]!.replace(/^\s*>\s?/, "")));
        index++;
      }
      out.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
      continue;
    }
    if (line.includes("|") && index + 1 < lines.length && /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[index + 1]!)) {
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map(cell => inlineMarkdown(cell.trim()));
      const header = cells(line);
      index += 2;
      const rows: string[] = [];
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) {
        rows.push(`<tr>${cells(lines[index]!).map(cell => `<td>${cell}</td>`).join("")}</tr>`);
        index++;
      }
      out.push(`<table><thead><tr>${header.map(cell => `<th>${cell}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`);
      continue;
    }
    if (!line.trim()) {
      index++;
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !/^(#{1,4}\s+|```|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*>\s?)/.test(lines[index]!)) {
      paragraph.push(inlineMarkdown(lines[index]!));
      index++;
    }
    out.push(`<p>${paragraph.join("<br>")}</p>`);
  }
  return out.join("");
}

function renderText(kind: "react" | "code", content: string): string {
  const note = kind === "react" ? "Prévia de código — o snippet não é executado na página principal." : "";
  return `${note ? `<p class="artifact-note">${escapeArtifactHtml(note)}</p>` : ""}<pre><code>${escapeArtifactHtml(content)}</code></pre>`;
}

function renderStructured(content: string): string {
  try {
    return `<pre><code>${escapeArtifactHtml(JSON.stringify(JSON.parse(content), null, 2))}</code></pre>`;
  } catch {
    return `<p class="artifact-note">JSON inválido — exibindo o conteúdo bruto com segurança.</p><pre><code>${escapeArtifactHtml(content)}</code></pre>`;
  }
}

function bodyFor(kind: ArtifactKind, content: string): string {
  switch (kind) {
    case "html":
      return content;
    case "svg":
      return content;
    case "markdown":
      return renderArtifactMarkdown(content);
    case "mermaid":
      return renderMermaidSvg(content) ?? `<p class="artifact-note">Diagrama Mermaid em formato estruturado.</p><pre><code>${escapeArtifactHtml(content)}</code></pre>`;
    case "chart": {
      try {
        return renderChartSvg(JSON.parse(content)) ?? `${renderStructured(content)}`;
      } catch {
        return `${renderStructured(content)}`;
      }
    }
    case "json":
      return renderStructured(content);
    case "react":
    case "code":
      return renderText(kind, content);
  }
}

/** Complete srcdoc document for the artifact iframe: strict CSP meta first, zero external URLs. */
export function buildArtifactSrcdoc(kind: ArtifactKind, content: string, title = ""): string {
  const safeTitle = escapeArtifactHtml(title || "Artefato");
  const body = bodyFor(kind, content);
  return [
    "<!doctype html>",
    '<html lang="pt-BR">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP_META}">`,
    `<title>${safeTitle}</title>`,
    `<style>${BASE_CSS}</style>`,
    "</head>",
    `<body class="kind-${kind}">`,
    body,
    "</body>",
    "</html>",
  ].join("");
}
