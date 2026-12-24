import { plural, repoLabel } from "../../app/format";
import { isUntitled } from "../../app/session-title";
import type { Message, Part } from "./types";
import { workEntryFromPart } from "./workEntries";

export type ExportableSession = {
  title?: string | null;
  repository_url?: string | null;
  work_branch?: string | null;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
};

export type ConversationExportOptions = {
  /** Include a condensed activity list for tool calls (off by default: the transcript stays readable). */
  includeTools?: boolean;
  now?: Date;
};

const INLINE_MAX = 160;

/** One-line value that cannot break the surrounding Markdown list or code span. */
function inline(value: string, max = INLINE_MAX): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function codeSpan(value: string): string {
  return `\`${inline(value).replace(/`/g, "'")}\``;
}

function timestamp(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function toolLines(parts: readonly Part[]): string[] {
  return parts.flatMap(part => {
    if (part.type !== "tool") return [];
    const entry = workEntryFromPart(part);
    if (entry.kind === "todo") return [];
    const detail = entry.detail ? `: ${codeSpan(entry.detail)}` : "";
    const status = entry.failed ? " (falhou)" : "";
    return [`- **${entry.label}**${detail}${status}`];
  });
}

function messageBlock(row: Message, includeTools: boolean): string | null {
  const role = row.info?.role;
  if (role !== "user" && role !== "assistant") return null;
  const parts = row.parts ?? [];
  const text = parts
    .filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => (part.text as string).trim())
    .filter(Boolean)
    .join("\n\n");
  const media = parts.filter(part => part.type === "image" || part.type === "file").length;
  const tools = includeTools ? toolLines(parts) : [];
  if (!text && !media && !tools.length) return null;

  const when = timestamp(row.info?.time?.created);
  const heading = `## ${role === "user" ? "Você" : "Agente"}${when ? ` · ${when}` : ""}`;
  const blocks = [heading];
  if (text) blocks.push(text);
  if (media) blocks.push(`_${plural(media, "imagem anexada", "imagens anexadas")}_`);
  if (tools.length) blocks.push(["### Atividade de ferramentas", ...tools].join("\n"));
  return blocks.join("\n\n");
}

/** Portable Markdown transcript of the visible conversation, with session context at the top. */
export function conversationToMarkdown(session: ExportableSession | undefined, rows: readonly Message[], options: ConversationExportOptions = {}): string {
  const title = inline(session?.title && !isUntitled(session.title) ? session.title : "Conversa sem título");
  const header = [`# ${title}`];
  const meta: string[] = [];
  const repo = repoLabel(session?.repository_url);
  if (repo) meta.push(`- Repositório: ${inline(repo)}`);
  if (session?.work_branch) meta.push(`- Branch: ${codeSpan(session.work_branch)}`);
  if (session?.github_pr_url) meta.push(`- Pull request: [#${session.github_pr_number ?? ""}](${session.github_pr_url})`);
  meta.push(`- Exportado em: ${(options.now ?? new Date()).toISOString()}`);
  header.push(meta.join("\n"));
  const body = rows.map(row => messageBlock(row, options.includeTools === true)).filter((block): block is string => Boolean(block));
  if (!body.length) body.push("_Nenhuma mensagem de texto nesta conversa._");
  return `${header.join("\n\n")}\n\n${body.join("\n\n")}\n`;
}

/** Download name derived from the title: ASCII slug, no path separators, always ending in .md. */
export function conversationFileName(session: ExportableSession | undefined): string {
  const raw = session?.title && !isUntitled(session.title) ? session.title : "";
  const slug = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${slug || "conversa"}.md`;
}

export function exportedMessageCount(rows: readonly Message[], includeTools = false): number {
  return rows.filter(row => messageBlock(row, includeTools) !== null).length;
}
