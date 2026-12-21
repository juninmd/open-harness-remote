import type { Message } from "./types";
import { PLACEHOLDER_TITLE } from "../../app/session-title";

const FOOTER = "\n\n---\nCriado pelo Harness Remote.";
const MAX_SUMMARY = 6000;

/** PR description: the agent's last text answer (what it says it did), or a plain footer. */
export function prBodyFrom(rows: Message[]): string {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.info?.role !== "assistant") continue;
    const text = (row.parts ?? []).flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text.trim()] : []).filter(Boolean).join("\n\n");
    if (text) return `${text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text}${FOOTER}`;
  }
  return FOOTER.trim();
}

const MAX_TITLE = 72;

/** Real session titles win; the placeholder is replaced by the first line of the user's first request. */
export function prTitleFrom(title: string, rows: Message[]): string {
  if (title !== PLACEHOLDER_TITLE) return title;
  for (const row of rows) {
    if (row.info?.role !== "user") continue;
    const line = (row.parts ?? []).flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n").trim().split("\n")[0]?.trim() ?? "";
    if (line) return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
  }
  return title;
}
