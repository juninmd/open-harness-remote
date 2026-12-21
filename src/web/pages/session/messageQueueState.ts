import { useCallback, useEffect, useRef, useState } from "react";

export type QueuedMessage = { id: string; text: string };

export const QUEUE_LIMIT = 20;
export const queueKey = (sessionId: string) => `harness.message-queue.${sessionId}`;

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function storage<T extends ReadStore | WriteStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

export function enqueue(queue: QueuedMessage[], text: string, id: string): QueuedMessage[] {
  const clean = text.trim();
  return clean ? [...queue, { id, text: clean }].slice(-QUEUE_LIMIT) : queue;
}

export const removeAt = (queue: QueuedMessage[], id: string) => queue.filter(message => message.id !== id);

/** Moves one card by `delta` places (negative = earlier); stays put at the edges. */
export function move(queue: QueuedMessage[], id: string, delta: number): QueuedMessage[] {
  const from = queue.findIndex(message => message.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= queue.length) return queue;
  const next = [...queue];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

export function toFront(queue: QueuedMessage[], id: string): QueuedMessage[] {
  const item = queue.find(message => message.id === id);
  return item ? [item, ...removeAt(queue, id)] : queue;
}

export function updateMessage(queue: QueuedMessage[], id: string, text: string): QueuedMessage[] {
  const clean = text.trim();
  return clean ? queue.map(message => message.id === id ? { ...message, text: clean } : message) : removeAt(queue, id);
}

export function parseQueue(raw: string | null): QueuedMessage[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value)
      ? value.filter((message): message is QueuedMessage =>
        Boolean(message) && typeof message === "object" &&
        typeof (message as QueuedMessage).id === "string" &&
        typeof (message as QueuedMessage).text === "string" &&
        (message as QueuedMessage).text.trim() !== "")
        .slice(-QUEUE_LIMIT)
      : [];
  } catch { return []; }
}

export function loadQueue(sessionId: string, store?: ReadStore): QueuedMessage[] {
  if (!sessionId) return [];
  const target = store ?? storage<ReadStore>();
  if (!target) return [];
  try { return parseQueue(target.getItem(queueKey(sessionId))); } catch { return []; }
}

export function saveQueue(sessionId: string, queue: QueuedMessage[], store?: WriteStore): void {
  if (!sessionId) return;
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(queueKey(sessionId), JSON.stringify(queue.slice(-QUEUE_LIMIT))); } catch { /* The queue then lives until this page closes. */ }
}

/** Messages typed while the agent works; kept per session in this browser and sent in order. */
export function useMessageQueue(sessionId: string | undefined) {
  const [queue, setQueueState] = useState<QueuedMessage[]>(() => sessionId ? loadQueue(sessionId) : []);
  const latest = useRef(queue);
  latest.current = queue;

  const apply = useCallback((next: QueuedMessage[]) => {
    latest.current = next;
    setQueueState(next);
    if (sessionId) saveQueue(sessionId, next);
  }, [sessionId]);

  useEffect(() => {
    const loaded = sessionId ? loadQueue(sessionId) : [];
    latest.current = loaded;
    setQueueState(loaded);
  }, [sessionId]);

  const update = useCallback((change: (current: QueuedMessage[]) => QueuedMessage[]) => {
    apply(change(latest.current));
  }, [apply]);

  return { queue, update };
}
