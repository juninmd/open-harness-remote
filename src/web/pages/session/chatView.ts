// Turn grouping, minimap previews and scroll attention for the conversation view.
import type { Message, Part } from "./types";

export const FOLLOW_SLACK = 80;

export function messageText(message: Message): string {
  return (message.parts ?? [])
    .filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text!.trim())
    .filter(Boolean)
    .join("\n\n");
}

export function turnKeyFor(message: Message, index: number): string {
  return message.info?.id ?? `turn-${index}`;
}

function partSize(part: Part): number {
  let size = 1;
  if (typeof part.text === "string") size += part.text.length;
  const state = part.state;
  if (state && typeof state.output === "string") size += state.output.length;
  return size;
}

/** Size of the rendered content, including streaming text, so a growing message still counts as new. */
export function conversationContentSize(rows: readonly Message[]): number {
  return rows.reduce((total, row) => total + (row.parts ?? []).reduce((sum, part) => sum + partSize(part), 0), 0);
}

function summarizeSnippet(text: string, maxLength: number): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^\s*[#>*\-+]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1).trimEnd()}…` : cleaned;
}

export interface TurnMinimapEntry {
  key: string;
  index: number;
  promptPreview: string;
  replyPreview: string;
}

/** Extracts user turn anchors and concise previews for the timeline minimap. */
export function extractTurnMinimapEntries(rows: readonly Message[]): TurnMinimapEntry[] {
  const turns: { key: string; prompt: string; reply: string[] }[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    const role = row.info?.role === "user" ? "user" : "assistant";
    const text = messageText(row);
    if (role === "user") {
      turns.push({ key: turnKeyFor(row, index), prompt: text, reply: [] });
    } else if (turns.length) {
      const turn = turns[turns.length - 1]!;
      if (text) turn.reply.push(text);
    }
  }
  return turns.map((turn, index) => ({
    key: turn.key,
    index,
    promptPreview: summarizeSnippet(turn.prompt, 90) || "Mensagem do usuário",
    replyPreview: summarizeSnippet(turn.reply.join(" "), 140),
  }));
}

export function isAtBottom({ scrollTop, scrollHeight, clientHeight }: { scrollTop: number; scrollHeight: number; clientHeight: number }, slack = FOLLOW_SLACK): boolean {
  return scrollHeight - scrollTop - clientHeight <= slack;
}

/**
 * Content that grows after a render (highlighted code, images) moves the bottom away without the
 * reader touching anything. Only an upward move means they left.
 */
export function keepsFollowing(following: boolean, atBottom: boolean, scrollTop: number, previousTop: number): boolean {
  return atBottom || (following && scrollTop >= previousTop);
}

export type ConversationAttention = { behind: boolean; unseen: boolean };
export const INITIAL_ATTENTION: ConversationAttention = { behind: false, unseen: false };

/** Scrolling to the bottom clears both flags; leaving the bottom while behind marks the jump pill. */
export function attentionAfterScroll(state: ConversationAttention, atBottom: boolean): ConversationAttention {
  if (atBottom) return state.behind || state.unseen ? INITIAL_ATTENTION : state;
  return state.behind ? state : { behind: true, unseen: state.unseen };
}

/** New content only counts as unseen when the reader is away from the bottom. */
export function attentionAfterContent(state: ConversationAttention, grew: boolean): ConversationAttention {
  return grew && state.behind ? { behind: true, unseen: true } : state;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
