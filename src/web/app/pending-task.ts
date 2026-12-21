/** First prompt (and model) chosen on the create screen, delivered once the executor is running. */
export type PendingTask = { prompt: string; model: string };

export const MAX_PROMPT = 3000;
const key = (sessionId: string) => `harness.pending-task.${sessionId}`;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function stashTask(sessionId: string, task: PendingTask, store: Store = sessionStorage) {
  const prompt = task.prompt.trim();
  if (!prompt || prompt.length > MAX_PROMPT) return;
  store.setItem(key(sessionId), JSON.stringify({ prompt, model: MODEL.test(task.model) ? task.model : "" }));
}

/** Reads and removes the task, so a re-render or a second tab never sends the prompt twice. */
export function takeTask(sessionId: string, store: Store = sessionStorage): PendingTask | undefined {
  const raw = store.getItem(key(sessionId));
  if (raw === null) return undefined;
  store.removeItem(key(sessionId));
  try {
    const value = JSON.parse(raw) as Partial<PendingTask>;
    if (typeof value.prompt !== "string" || !value.prompt.trim() || value.prompt.length > MAX_PROMPT) return undefined;
    return { prompt: value.prompt, model: typeof value.model === "string" && MODEL.test(value.model) ? value.model : "" };
  } catch { return undefined; }
}

/** Reads the queued task without consuming it (to show it while the executor starts). */
export function peekTask(sessionId: string, store: Store = sessionStorage): PendingTask | undefined {
  const raw = store.getItem(key(sessionId));
  if (raw === null) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<PendingTask>;
    return typeof value.prompt === "string" && value.prompt.trim() ? { prompt: value.prompt, model: typeof value.model === "string" ? value.model : "" } : undefined;
  } catch { return undefined; }
}

export function dropTask(sessionId: string, store: Store = sessionStorage) { store.removeItem(key(sessionId)); }
