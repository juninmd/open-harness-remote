import { repoLabel } from "./format";

export type SearchableAction = { title: string; hint: string; keywords?: string[] };

export type SearchableSession = {
  id: string;
  title: string;
  state: string;
  repository_url?: string | null;
  default_branch?: string | null;
  work_branch?: string | null;
  last_activity_at?: string;
};

export type ShortcutEventLike = {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
};

const WORD_BOUNDARY = /[\s\-_/.,:]/;
const TOKEN_SPLITTER = /[\s\-_/.,:]+/;

export function normalizeText(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

function isBoundary(text: string, index: number): boolean {
  return index === 0 || WORD_BOUNDARY.test(text[index - 1] ?? "");
}

function subsequenceScore(token: string, text: string): number {
  let tokenIndex = 0;
  let streak = 0;
  let raw = 0;
  for (let index = 0; index < text.length && tokenIndex < token.length; index += 1) {
    if (text[index] !== token[tokenIndex]) {
      streak = 0;
      continue;
    }
    streak += 1;
    raw += 10 + streak * 4 + (isBoundary(text, index) ? 6 : 0);
    tokenIndex += 1;
  }
  if (tokenIndex < token.length) return 0;
  return Math.max(1, Math.min(70, raw - text.length * 0.15));
}

function tokenScore(token: string, text: string): number {
  if (!text) return 0;
  if (text === token) return 120;
  const index = text.indexOf(token);
  if (index >= 0) {
    const dense = 80 - Math.min(index, 24) + (isBoundary(text, index) ? 14 : 0);
    return dense + (text.split(TOKEN_SPLITTER).includes(token) ? 10 : 0);
  }
  return subsequenceScore(token, text);
}

function weightedScore(query: string, fields: { text: string; weight: number }[]): number {
  const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return 1;
  const normalized = fields.map(field => ({ text: normalizeText(field.text), weight: field.weight }));
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    for (const field of normalized) best = Math.max(best, tokenScore(token, field.text) * field.weight);
    if (!best) return 0;
    total += best;
  }
  const phrase = tokens.join(" ");
  const phraseWeight = Math.max(0, ...normalized.filter(field => field.text.includes(phrase)).map(field => field.weight));
  return total + phraseWeight * 20;
}

/** Subsequence/token score: 0 means the query does not match any field. */
export function fuzzyScore(query: string, fields: string[]): number {
  return weightedScore(query, fields.map(text => ({ text, weight: 1 })));
}

function ranked<T>(items: T[], query: string, score: (item: T, query: string) => number): T[] {
  if (!normalizeText(query).trim()) return items;
  return items
    .map((item, index) => ({ item, index, score: score(item, query) }))
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(entry => entry.item);
}

export function rankSessions<T extends SearchableSession>(sessions: T[], query: string): T[] {
  return ranked(sessions, query, (session, current) => weightedScore(current, [
    { text: session.title, weight: 1.15 },
    { text: repoLabel(session.repository_url), weight: 1 },
    { text: session.work_branch ?? "", weight: 0.95 },
    { text: session.default_branch ?? "", weight: 0.85 },
  ]));
}

export function rankActions<T extends SearchableAction>(actions: T[], query: string): T[] {
  return ranked(actions, query, (action, current) => weightedScore(current, [
    { text: action.title, weight: 1.15 },
    { text: action.hint, weight: 0.9 },
    { text: (action.keywords ?? []).join(" "), weight: 0.95 },
  ]));
}

export function sessionBranch(session: Pick<SearchableSession, "work_branch" | "default_branch">): string {
  return session.work_branch || session.default_branch || "";
}

export function formatSessionMeta(session: Pick<SearchableSession, "repository_url" | "work_branch" | "default_branch">): string {
  const parts = [repoLabel(session.repository_url), sessionBranch(session)].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Workspace efêmero";
}

export function formatShortcutCombo(key: string, mac: boolean): string {
  return mac ? `⌘${key}` : `Ctrl+${key}`;
}

function hasPrimaryModifier(event: ShortcutEventLike): boolean {
  return Boolean(event.metaKey || event.ctrlKey) && !event.altKey;
}

export function isPaletteShortcut(event: ShortcutEventLike): boolean {
  return hasPrimaryModifier(event) && event.key.toLowerCase() === "k";
}

export function isShortcutsShortcut(event: ShortcutEventLike): boolean {
  if (!hasPrimaryModifier(event)) return false;
  return event.key === "/" || event.key === "?" || event.code === "Slash";
}
