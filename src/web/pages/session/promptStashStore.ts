import { useCallback, useRef, useState } from "react";

export const STASH_STORAGE_KEY = "harness.prompt-stash";
export const STASH_LIMIT = 20;
const SNIPPET_MAX_CHARS = 88;

export type StashedPrompt = { id: string; text: string; createdAt: string; sessionId?: string };

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function storage<T extends ReadStore | WriteStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

/** Single-line preview truncated cleanly to fit a drawer row. */
export function stashSnippet(text: string, maxChars = SNIPPET_MAX_CHARS): string {
  const compact = text.trim().replace(/\s+/g, " ");
  if (!compact) return "(vazio)";
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function parseStash(raw: string | null): StashedPrompt[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is StashedPrompt =>
        typeof item === "object" && item !== null &&
        typeof (item as StashedPrompt).id === "string" &&
        typeof (item as StashedPrompt).text === "string" &&
        typeof (item as StashedPrompt).createdAt === "string")
      .slice(0, STASH_LIMIT);
  } catch { return []; }
}

export function loadStash(store?: ReadStore): StashedPrompt[] {
  const target = store ?? storage<ReadStore>();
  if (!target) return [];
  try { return parseStash(target.getItem(STASH_STORAGE_KEY)); } catch { return []; }
}

export function saveStash(entries: readonly StashedPrompt[], store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(STASH_STORAGE_KEY, JSON.stringify(entries.slice(0, STASH_LIMIT))); } catch { /* Storage unavailable or full: stash stays in memory. */ }
}

/** Prepends a non-blank prompt, deduplicating identical text and capping at STASH_LIMIT. */
export function addStashEntry(entries: readonly StashedPrompt[], text: string, id: string, createdAt: string, sessionId?: string): StashedPrompt[] {
  const trimmed = text.trim();
  if (!trimmed) return [...entries];
  const filtered = entries.filter(entry => entry.text.trim() !== trimmed);
  const next: StashedPrompt = { id, text, createdAt, ...(sessionId ? { sessionId } : {}) };
  return [next, ...filtered].slice(0, STASH_LIMIT);
}

export function removeStashEntry(entries: readonly StashedPrompt[], id: string): StashedPrompt[] {
  return entries.filter(entry => entry.id !== id);
}

/** Restores a stashed entry into the composer. If the current draft is non-empty and different, swaps it into the stash. */
export function restoreStashEntry(
  entries: readonly StashedPrompt[],
  id: string,
  currentDraft: string,
  swapId: string,
  nowIso: string,
  sessionId?: string,
): { entries: StashedPrompt[]; restoredText: string | null } {
  const target = entries.find(entry => entry.id === id);
  if (!target) return { entries: [...entries], restoredText: null };
  let next = removeStashEntry(entries, id);
  if (currentDraft.trim() && currentDraft.trim() !== target.text.trim()) {
    next = addStashEntry(next, currentDraft, swapId, nowIso, sessionId);
  }
  return { entries: next, restoredText: target.text };
}

function newId(prefix: string) {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${prefix}-${Date.now()}`;
}

/** Reactive localStorage-backed prompt stash hook. */
export function usePromptStash() {
  const [entries, setEntries] = useState<StashedPrompt[]>(() => loadStash());
  const latest = useRef(entries);

  const commit = useCallback((updater: (current: StashedPrompt[]) => StashedPrompt[]) => {
    const next = updater(latest.current);
    latest.current = next;
    setEntries(next);
    saveStash(next);
  }, []);

  const stash = useCallback((text: string, sessionId?: string): boolean => {
    if (!text.trim()) return false;
    commit(current => addStashEntry(current, text, newId("stash"), new Date().toISOString(), sessionId));
    return true;
  }, [commit]);

  const remove = useCallback((id: string) => {
    commit(current => removeStashEntry(current, id));
  }, [commit]);

  const restore = useCallback((id: string, currentDraft: string, sessionId?: string): string | null => {
    const target = latest.current.find(entry => entry.id === id);
    if (!target) return null;
    commit(current => restoreStashEntry(current, id, currentDraft, newId("swap"), new Date().toISOString(), sessionId).entries);
    return target.text;
  }, [commit]);

  return { entries, stash, remove, restore };
}
