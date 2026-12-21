// Prompt recall and per-session drafts, kept on the device so a phone reload never loses a message.
export const HISTORY_KEY = "harness.prompt-history";
export const DRAFTS_KEY = "harness.composer-drafts";
export const HISTORY_LIMIT = 50;
export const DRAFT_LIMIT = 30;

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;
type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage<T extends ReadStore | WriteStore | DraftStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

function read(key: string, store?: ReadStore): unknown {
  const target = store ?? storage<ReadStore>();
  if (!target) return undefined;
  try {
    const raw = target.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch { return undefined; }
}

function write(key: string, value: unknown, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(key, JSON.stringify(value)); } catch { /* Private mode or full storage: recall and drafts are conveniences, not data. */ }
}

/** Newest first, without duplicates or blanks. */
export function recordPrompt(history: string[], prompt: string, limit = HISTORY_LIMIT): string[] {
  const text = prompt.trim();
  if (!text) return history;
  return [text, ...history.filter(item => item !== text)].slice(0, limit);
}

/** Moves through history: -1 is the live draft, 0 the newest prompt. Returns null at either end. */
export function stepHistory(
  history: string[],
  position: number,
  direction: "older" | "newer",
  liveDraft: string,
): { position: number; text: string } | null {
  const next = direction === "older" ? position + 1 : position - 1;
  if (next < -1 || next >= history.length) return null;
  return { position: next, text: next === -1 ? liveDraft : history[next]! };
}

/** Only recall when the caret sits on the first/last line, so multi-line editing keeps arrows. */
export function caretAtEdge(value: string, selectionStart: number, selectionEnd: number, direction: "older" | "newer"): boolean {
  if (selectionStart !== selectionEnd) return false;
  return direction === "older"
    ? !value.slice(0, selectionStart).includes("\n")
    : !value.slice(selectionEnd).includes("\n");
}

export const promptHistory = {
  load: (store?: ReadStore): string[] => {
    const stored = read(HISTORY_KEY, store);
    return Array.isArray(stored)
      ? stored.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, HISTORY_LIMIT)
      : [];
  },
  save: (history: string[], store?: WriteStore) => write(HISTORY_KEY, history.slice(0, HISTORY_LIMIT), store),
};

/** Keeps the most recently edited drafts so storage stays bounded. */
export function pruneDrafts(drafts: Record<string, string>, limit = DRAFT_LIMIT): Record<string, string> {
  const entries = Object.entries(drafts).filter(([, text]) => typeof text === "string" && text.trim() !== "");
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - limit)));
}

export const draftStore = {
  load: (store?: ReadStore): Record<string, string> => {
    const stored = read(DRAFTS_KEY, store);
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return pruneDrafts(Object.fromEntries(
      Object.entries(stored).filter(([, text]) => typeof text === "string"),
    ));
  },
  save: (drafts: Record<string, string>, store?: WriteStore) => write(DRAFTS_KEY, pruneDrafts(drafts), store),
};

export function loadDraft(sessionId: string, store?: ReadStore): string {
  if (!sessionId) return "";
  return draftStore.load(store)[sessionId] ?? "";
}

/** Re-inserts the key so pruning keeps the drafts edited most recently. */
export function saveDraft(sessionId: string, text: string, store?: DraftStore): void {
  if (!sessionId) return;
  const drafts = draftStore.load(store);
  delete drafts[sessionId];
  if (text.trim()) drafts[sessionId] = text;
  draftStore.save(drafts, store);
}
