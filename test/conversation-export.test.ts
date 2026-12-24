import { describe, expect, test } from "bun:test";
import { conversationFileName, conversationToMarkdown, exportedMessageCount } from "../src/web/pages/session/conversation-export";
import { PLACEHOLDER_TITLE } from "../src/web/app/session-title";
import type { Message } from "../src/web/pages/session/types";

const at = (ms: number) => ({ created: ms });
const exportedAt = new Date("2026-12-24T18:30:00.000Z");

const rows: Message[] = [
  {
    info: { id: "u1", role: "user", time: at(Date.UTC(2026, 11, 24, 18, 0)) },
    parts: [{ type: "text", text: "  O login falha depois de recarregar a página.  " }, { type: "image" }],
  },
  {
    info: { id: "a1", role: "assistant", time: at(Date.UTC(2026, 11, 24, 18, 1)) },
    parts: [
      { type: "text", text: "Vou investigar." },
      { type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, output: "12 pass" } },
      { type: "tool", name: "todowrite", state: { status: "completed", input: { todos: [{ content: "Abrir PR", status: "pending" }] } } },
      { type: "tool", name: "edit", state: { status: "error", input: { filePath: "src/session.ts" } } },
    ],
  },
  {
    info: { id: "sys", role: "system", time: at(Date.UTC(2026, 11, 24, 18, 2)) },
    parts: [{ type: "text", text: "Mensagem interna" }],
  },
  {
    info: { id: "empty", role: "assistant", time: at(Date.UTC(2026, 11, 24, 18, 3)) },
    parts: [{ type: "text", text: "   " }, { type: "tool", name: "todo", state: { status: "completed", input: {} } }],
  },
];

const session = {
  title: "Corrigir bug de login",
  repository_url: "https://github.com/acme/site.git",
  work_branch: "harness/11111111",
  github_pr_number: 42,
  github_pr_url: "https://github.com/acme/site/pull/42",
};

describe("conversationToMarkdown", () => {
  test("writes header, metadata and user/assistant text without tool noise by default", () => {
    const markdown = conversationToMarkdown(session, rows, { now: exportedAt });
    expect(markdown).toContain("# Corrigir bug de login\n\n- Repositório: acme/site\n- Branch: `harness/11111111`\n- Pull request: [#42](https://github.com/acme/site/pull/42)\n- Exportado em: 2026-12-24T18:30:00.000Z");
    expect(markdown).toContain("## Você · 2026-12-24 18:00 UTC\n\nO login falha depois de recarregar a página.\n\n_1 imagem anexada_");
    expect(markdown).toContain("## Agente · 2026-12-24 18:01 UTC\n\nVou investigar.");
    expect(markdown).not.toContain("Atividade de ferramentas");
    expect(markdown).not.toContain("Mensagem interna");
    expect(markdown.endsWith("\n")).toBe(true);
    expect(markdown.endsWith("\n\n")).toBe(false);
  });

  test("includes condensed tool activity only when requested, skipping plans", () => {
    const markdown = conversationToMarkdown(session, rows, { includeTools: true, now: exportedAt });
    expect(markdown).toContain("### Atividade de ferramentas\n- **Comando**: `bun test`\n- **Edição**: `src/session.ts` (falhou)");
    expect(markdown).not.toContain("Abrir PR");
    expect(markdown).not.toContain("todowrite");
  });

  test("handles untitled sessions, missing part fields and empty conversations", () => {
    const markdown = conversationToMarkdown({ title: PLACEHOLDER_TITLE }, [], { now: exportedAt });
    expect(markdown).toStartWith("# Conversa sem título\n\n- Exportado em: 2026-12-24T18:30:00.000Z");
    expect(markdown).toContain("_Nenhuma mensagem de texto nesta conversa._");
    const weird: Message[] = [{ info: { role: "user" }, parts: [{ type: "text" }, { type: "tool" }] }];
    expect(conversationToMarkdown(undefined, weird, { now: exportedAt })).toContain("_Nenhuma mensagem de texto nesta conversa._");
  });

  test("keeps one-line headings and strips backticks from inline tool details", () => {
    const markdown = conversationToMarkdown(
      { title: "Linha 1\nLinha 2", work_branch: "feat/`x`\nnext" },
      [{ info: { role: "assistant" }, parts: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "echo `hi`\nnext" } } }] }],
      { includeTools: true, now: exportedAt },
    );
    expect(markdown).toStartWith("# Linha 1 Linha 2\n");
    expect(markdown).toContain("- Branch: `feat/'x' next`");
    expect(markdown).toContain("- **Comando**: `echo 'hi' next`");
  });

  test("counts exported messages respecting the tools option", () => {
    expect(exportedMessageCount(rows)).toBe(2);
    expect(exportedMessageCount(rows, true)).toBe(2);
    expect(exportedMessageCount([{ info: { role: "assistant" }, parts: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "ls" } } }] }])).toBe(0);
    expect(exportedMessageCount([{ info: { role: "assistant" }, parts: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "ls" } } }] }], true)).toBe(1);
  });
});

describe("conversationFileName", () => {
  test.each([
    [session, "corrigir-bug-de-login.md"],
    [{ title: "Ação & Revisão nº 2!" }, "acao-revisao-n-2.md"],
    [{ title: "../../etc/passwd" }, "etc-passwd.md"],
    [{ title: PLACEHOLDER_TITLE }, "conversa.md"],
    [undefined, "conversa.md"],
    [{ title: "   " }, "conversa.md"],
  ] as const)("slugifies %j", (input, expected) => {
    expect(conversationFileName(input)).toBe(expected);
  });

  test("caps long names and never leaves a trailing dash before the extension", () => {
    const name = conversationFileName({ title: `${"a".repeat(59)}ção final` });
    expect(name.length).toBeLessThanOrEqual(63);
    expect(name).toMatch(/^[a-z0-9-]+\.md$/);
    expect(name).not.toContain("--.md");
  });
});
