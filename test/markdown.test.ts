import { describe, expect, test } from "bun:test";
import { escapeHtml, parseMarkdown, renderMarkdown, serializeTableCells } from "../src/web/markdown";

describe("markdown renderer", () => {
  test("escapes raw HTML instead of executing it", () => {
    const html = renderMarkdown(`<img src=x onerror="alert(1)"> <script>alert(2)</script>`);
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
  });

  test("renders paragraphs, line breaks and inline formatting", () => {
    const html = renderMarkdown("Olá **mundo**\ncom *ênfase* e `código`.\n\nOutro parágrafo ~~antigo~~.");
    expect(html).toContain("<p>Olá <strong>mundo</strong><br>com <em>ênfase</em> e <code>código</code>.</p>");
    expect(html).toContain("<p>Outro parágrafo <del>antigo</del>.</p>");
  });

  test("renders fenced code blocks literally", () => {
    const html = renderMarkdown("```ts\nconst value = `<b>`;\n```");
    expect(html).toContain('<span class="md-code-language">ts</span>');
    expect(html).toContain("const value = `&lt;b&gt;`;");
    expect(html).not.toContain("<b>");
  });

  test("keeps formatting markers inside code spans literal", () => {
    const html = renderMarkdown("Use `**não negrito**` aqui.");
    expect(html).toContain("<code>**não negrito**</code>");
    expect(html).not.toContain("<strong>não negrito</strong>");
  });

  test("only links absolute HTTP(S) and mailto URLs", () => {
    expect(renderMarkdown("[docs](https://example.com/a?b=1)"))
      .toContain('<a href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">docs</a>');
    expect(renderMarkdown("[click](javascript:alert(1))"))
      .not.toContain("href=\"javascript");
    expect(renderMarkdown("[click](data:text/html,x)"))
      .not.toContain("href=\"data:");
  });

  test("never nests anchors when a link label contains a URL", () => {
    const html = renderMarkdown("[veja https://exemplo.com](https://docs.exemplo.com)");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://docs.exemplo.com/"');
  });

  test("linkifies bare URLs but not code spans", () => {
    const html = renderMarkdown("Acesse https://example.com e `https://code.example`.");
    expect(html).toContain('<a href="https://example.com/"');
    expect(html).toContain("<code>https://code.example</code>");
  });

  test("link anchors never leak into emphasis parsing", () => {
    const html = renderMarkdown("https://example.com and _ênfase_ and _outra_");
    expect(html).toContain('target="_blank"');
    expect(html).toContain("<em>ênfase</em>");
    expect(html).not.toContain("<em>blank");
  });

  test("renders lists, headings, quotes, tables and rules", () => {
    const html = renderMarkdown([
      "# Título",
      "",
      "- um",
      "- dois",
      "",
      "1. primeiro",
      "2. segundo",
      "",
      "> citado",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "---",
    ].join("\n"));
    expect(html).toContain("<h1>Título</h1>");
    expect(html).toContain("<ul><li>um</li><li>dois</li></ul>");
    expect(html).toContain("<ol><li>primeiro</li><li>segundo</li></ol>");
    expect(html).toContain("<blockquote>citado</blockquote>");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>2</td>");
    expect(html).toContain('<div class="md-table" tabindex="0" role="region" aria-label="Tabela">');
    expect(html).toContain("<hr>");
  });

  test("trims null bytes and keeps unknown markup inert", () => {
    const html = renderMarkdown("a\u0000b <iframe src=x></iframe>");
    expect(html).not.toContain("\u0000");
    expect(html).toContain("&lt;iframe");
  });

  test("exposes escapeHtml for metadata rendering", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  test("keeps snake_case and spaced asterisks literal", () => {
    const html = renderMarkdown("use my_var_name e 2 * 3 * 4 com _ênfase_ e __forte__");
    expect(html).toContain("my_var_name");
    expect(html).toContain("2 * 3 * 4");
    expect(html).toContain("<em>ênfase</em>");
    expect(html).toContain("<strong>forte</strong>");
  });

  test("linkifies bare URLs without trailing punctuation and without double escaping", () => {
    const html = renderMarkdown("Veja https://example.com/a?x=1&y=2.");
    expect(html).toContain('href="https://example.com/a?x=1&amp;y=2"');
    expect(html).toContain("</a>.</p>");
    expect(html).not.toContain("&amp;amp;");
  });

  test("parses structured code and table blocks without trusting raw HTML", () => {
    const source = [
      "```ts",
      "const a = 1;",
      "const b = 2;",
      "```",
      "",
      "| Nome | Nota |",
      "| --- | --- |",
      "| Ana | <b>10</b> |",
    ].join("\n");
    const blocks = parseMarkdown(source);
    expect(blocks).toEqual([
      { kind: "code", language: "ts", code: "const a = 1;\nconst b = 2;", lineCount: 2 },
      {
        kind: "table",
        header: ["Nome", "Nota"],
        rows: [["Ana", "<b>10</b>"]],
        headerHtml: ["Nome", "Nota"],
        rowsHtml: [["Ana", "&lt;b&gt;10&lt;/b&gt;"]],
      },
    ]);
  });

  test("serializes tables as Markdown, TSV and CSV safely", () => {
    const header = ["Nome", "Nota"];
    const rows = [["Ana", '10, "alta"'], ["Bia", "| ok"]];
    expect(serializeTableCells(header, rows, "tsv")).toBe('Nome\tNota\nAna\t10, "alta"\nBia\t| ok');
    expect(serializeTableCells(header, rows, "csv")).toBe('Nome,Nota\nAna,"10, ""alta"""\nBia,| ok');
    expect(serializeTableCells(header, rows, "markdown")).toBe("| Nome | Nota |\n| --- | --- |\n| Ana | 10, \"alta\" |\n| Bia | \\| ok |");
  });
});
