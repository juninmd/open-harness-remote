/** Interval that skips hidden tabs (locked phone), never overlaps its own ticks, and catches up when the tab is visible again. Returns the cleanup. */
export function pollWhileVisible(tick: () => unknown, ms: number): () => void {
  let running = false;
  const run = () => {
    if (document.hidden || running) return;
    running = true;
    void Promise.resolve().then(tick).catch(() => {}).finally(() => { running = false; });
  };
  const timer = setInterval(run, ms);
  document.addEventListener("visibilitychange", run);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", run);
  };
}
