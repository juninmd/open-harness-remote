type CacheEntry<T> = {
  at: number;
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
};

const abortError = () => new Error("Peek aborted");

/**
 * Short-lived single-flight cache for expensive pod probes. Concurrent readers share one
 * in-flight probe and a successful result is reused for `ttlMs`. A failed probe is not
 * cached. Aborting one reader only cancels the shared probe when no other reader waits.
 */
export class PeekCache<T = unknown> {
  private readonly entries = new Map<string, CacheEntry<T>>();

  constructor(private readonly ttlMs = 2_000, private readonly maxEntries = 256) {}

  peek(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached?.settled && now - cached.at >= this.ttlMs) this.entries.delete(key);
    let entry = this.entries.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created: CacheEntry<T> = {
        at: now,
        controller,
        waiters: 0,
        settled: false,
        promise: Promise.resolve().then(() => {
          if (controller.signal.aborted) throw abortError();
          return load(controller.signal);
        }).then(
          value => {
            created.at = Date.now();
            created.settled = true;
            return value;
          },
          error => {
            created.settled = true;
            if (this.entries.get(key) === created) this.entries.delete(key);
            throw error;
          },
        ),
      };
      // Quiet observer: aborted waiters must not leave an unhandled rejection behind.
      void created.promise.catch(() => {});
      this.entries.set(key, created);
      if (this.entries.size > this.maxEntries) this.evict();
      entry = created;
    }
    const current = entry;
    current.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const release = () => {
        if (done) return false;
        done = true;
        current.waiters -= 1;
        signal?.removeEventListener("abort", onAbort);
        return true;
      };
      const onAbort = () => {
        if (!release()) return;
        if (current.waiters <= 0 && !current.settled) {
          if (this.entries.get(key) === current) this.entries.delete(key);
          current.controller.abort();
        }
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      current.promise.then(
        value => { if (release()) resolve(value); },
        error => { if (release()) reject(error); },
      );
    });
  }

  /** Drops cached probes for a session after a mutation so the next read sees fresh pod state. */
  invalidate(sessionId: string) {
    const prefix = `${sessionId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  private evict() {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) return;
      if (entry.settled) this.entries.delete(key);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      const entry = this.entries.get(oldest);
      this.entries.delete(oldest);
      if (!entry?.settled) entry?.controller.abort();
    }
  }
}
