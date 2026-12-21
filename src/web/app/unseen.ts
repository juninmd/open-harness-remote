import { useEffect, useState } from "react";

export const UNSEEN_STORAGE_KEY = "harness-unseen-sessions";
export type UnseenStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const listeners = new Set<() => void>();

function defaultStorage(): UnseenStorage | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; }
  catch { return undefined; }
}

function notify() { for (const listener of listeners) listener(); }

export function subscribeUnseen(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readUnseen(storage: UnseenStorage | undefined = defaultStorage()): ReadonlySet<string> {
  if (!storage) return new Set();
  try {
    const parsed: unknown = JSON.parse(storage.getItem(UNSEEN_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128));
  } catch { return new Set(); }
}

function writeUnseen(ids: ReadonlySet<string>, storage: UnseenStorage | undefined) {
  try { storage?.setItem(UNSEEN_STORAGE_KEY, JSON.stringify([...ids])); } catch { /* Private mode may refuse storage. */ }
  notify();
}

export function markUnseen(id: string, storage: UnseenStorage | undefined = defaultStorage()): ReadonlySet<string> {
  if (!id) return readUnseen(storage);
  const current = readUnseen(storage);
  if (current.has(id)) return current;
  const next = new Set(current).add(id);
  writeUnseen(next, storage);
  return next;
}

export function clearUnseen(id: string, storage: UnseenStorage | undefined = defaultStorage()): ReadonlySet<string> {
  const current = readUnseen(storage);
  if (!current.has(id)) return current;
  const next = new Set(current);
  next.delete(id);
  writeUnseen(next, storage);
  return next;
}

/** Drops unseen ids that left the session list (archived/deleted), so the title counter cannot stick. */
export function retainUnseen(knownIds: ReadonlySet<string>, storage: UnseenStorage | undefined = defaultStorage()): ReadonlySet<string> {
  const current = readUnseen(storage);
  const next = new Set([...current].filter(id => knownIds.has(id)));
  if (next.size === current.size) return current;
  writeUnseen(next, storage);
  return next;
}

export function titleWithUnseen(base: string, count: number): string {
  return count > 0 ? `(${count}) ${base}` : base;
}

export function useUnseen(): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => readUnseen());
  useEffect(() => {
    const update = () => setIds(readUnseen());
    const off = subscribeUnseen(update);
    const onStorage = (event: StorageEvent) => { if (event.key === UNSEEN_STORAGE_KEY) update(); };
    window.addEventListener("storage", onStorage);
    return () => { off(); window.removeEventListener("storage", onStorage); };
  }, []);
  return ids;
}
