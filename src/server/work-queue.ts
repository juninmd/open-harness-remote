/** Bounded priority queue with backpressure for background work such as scheduled routines. */

export type QueuePriority = "none" | "low" | "medium" | "high" | "urgent";

const PRIORITY: Record<QueuePriority, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 4 };

export interface QueuedWork<T> {
  id: string;
  item: T;
  priority: number;
  addedAt: number;
}

export class WorkQueue<T> {
  private pending: QueuedWork<T>[] = [];

  constructor(
    private readonly maxSize = 10,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(maxSize) || maxSize < 1) throw new Error("Queue size must be a positive integer.");
  }

  /** Returns false when the queue is full; callers surface backpressure instead of growing without bound. */
  enqueue(id: string, item: T, priority: string = "none"): boolean {
    if (this.pending.length >= this.maxSize) return false;
    if (this.pending.some(entry => entry.id === id)) return true;
    const rank = PRIORITY[priority.toLowerCase() as QueuePriority] ?? 0;
    this.pending.push({ id, item, priority: rank, addedAt: this.now() });
    this.pending.sort((a, b) => b.priority - a.priority || a.addedAt - b.addedAt);
    return true;
  }

  dequeue(): QueuedWork<T> | undefined {
    return this.pending.shift();
  }

  peek(): QueuedWork<T> | undefined {
    return this.pending[0];
  }

  has(id: string): boolean {
    return this.pending.some(entry => entry.id === id);
  }

  size(): number {
    return this.pending.length;
  }

  /**
   * Keeps only entries `fresh` still returns an item for, replacing each with that item and its current
   * priority (the place in line among equals is kept); returns how many were dropped.
   */
  retain(fresh: (id: string) => { item: T; priority?: string } | undefined): number {
    const before = this.pending.length;
    this.pending = this.pending.flatMap(entry => {
      const next = fresh(entry.id);
      if (!next) return [];
      const priority = next.priority === undefined ? entry.priority : PRIORITY[next.priority.toLowerCase() as QueuePriority] ?? 0;
      return [{ ...entry, item: next.item, priority }];
    });
    this.pending.sort((a, b) => b.priority - a.priority || a.addedAt - b.addedAt);
    return before - this.pending.length;
  }

  clear(): number {
    const dropped = this.pending.length;
    this.pending = [];
    return dropped;
  }

  stats() {
    const oldest = this.pending[0];
    return {
      depth: this.pending.length,
      max: this.maxSize,
      isFull: this.pending.length >= this.maxSize,
      percentFull: (this.pending.length / this.maxSize) * 100,
      oldestAgeMs: oldest ? Math.max(0, this.now() - oldest.addedAt) : 0,
    };
  }
}

/** Exponential backoff with 10% jitter; -1 signals that the attempt budget is exhausted. */
export function calculateBackoffMs(attemptNumber: number, maxAttempts = 5, random: () => number = Math.random): number {
  if (attemptNumber >= maxAttempts) return -1;
  const baseMs = 1000;
  const expBackoff = baseMs * 2 ** Math.max(0, attemptNumber);
  const maxBackoff = 60_000;
  const jittered = expBackoff + random() * (expBackoff * 0.1);
  return Math.min(jittered, maxBackoff);
}
