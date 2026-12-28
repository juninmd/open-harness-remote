import { computeNextRun as defaultComputeNextRun } from "./cron";
import type { Routine } from "./routines";
import { SessionError } from "./sessions";
import { WorkQueue } from "./work-queue";

export interface RoutineRunnerDeps {
  listDue(now: Date): Promise<Routine[]>;
  disableExpired(now: Date): Promise<unknown>;
  updateAfterRun(id: string, nextRunAt: string | null, now?: Date): Promise<unknown>;
  trigger(routine: Routine): Promise<unknown>;
  computeNextRun?: (expression: string, from?: Date, timeZone?: string | null) => string | null;
  now?: () => number;
  onError?: (routine: Routine, error: unknown) => void;
}

export function isCapacityError(error: unknown): boolean {
  if (!(error instanceof SessionError)) return false;
  return error.capacityExceeded === true || (error.status === 409 && /vagas|limite de sessões ativas/i.test(error.message));
}

/**
 * Turns due routines into sessions. Capacity errors keep the occurrence queued
 * without advancing next_run_at so it runs as soon as a slot frees up; other
 * errors advance the schedule so a broken routine is not hammered every minute.
 */
export class RoutineRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private readonly queue: WorkQueue<Routine>;
  private active = new Set<string>();

  private readonly timerIntervalMs: number;

  constructor(
    private readonly deps: RoutineRunnerDeps,
    intervalMs = 60_000,
    queueSize = 10,
  ) {
    this.queue = new WorkQueue<Routine>(queueSize, deps.now);
    this.timerIntervalMs = intervalMs;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private nextRun(routine: Routine, from: Date): string | null {
    const compute = this.deps.computeNextRun ?? defaultComputeNextRun;
    try { return compute(routine.cronExpression, from, routine.timeZone); } catch { return null; }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.timerIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  queueStats() {
    return { ...this.queue.stats(), active: this.active.size };
  }

  async runNow(routine: Routine): Promise<unknown> {
    const result = await this.deps.trigger(routine);
    const now = new Date(this.now());
    await this.deps.updateAfterRun(routine.id, this.nextRun(routine, now), now);
    return result;
  }

  async tick(nowMs = this.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date(nowMs);
      await this.deps.disableExpired(now);
      const due = await this.deps.listDue(now);
      // A routine waiting for a free slot stays due (its next run is not advanced), so one that is no longer
      // due was disabled, deleted or expired meanwhile; the rest take their latest prompt and settings.
      const fresh = new Map(due.map(routine => [routine.id, routine]));
      this.queue.retain(id => {
        const routine = fresh.get(id);
        return routine && { item: routine, priority: routine.priority };
      });
      for (const routine of due) {
        if (!this.queue.has(routine.id) && !this.active.has(routine.id)) {
          this.queue.enqueue(routine.id, routine, routine.priority);
        }
      }
      while (this.queue.size() > 0) {
        const head = this.queue.peek();
        if (!head) break;
        const routine = head.item;
        if (routine.enabled === false) {
          this.queue.dequeue();
          continue;
        }
        this.active.add(routine.id);
        try {
          await this.deps.trigger(routine);
          this.queue.dequeue();
          await this.deps.updateAfterRun(routine.id, this.nextRun(routine, now), now);
        } catch (failure) {
          if (isCapacityError(failure)) {
            // Keep the head queued; retry on the next tick when a slot is free.
            break;
          }
          this.queue.dequeue();
          await this.deps.updateAfterRun(routine.id, this.nextRun(routine, now), now).catch(() => {});
          this.deps.onError?.(routine, failure);
        } finally {
          this.active.delete(routine.id);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
