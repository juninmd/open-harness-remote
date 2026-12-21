import type { Message, Part } from "./types";

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type Todo = { content: string; status: TodoStatus };

const STATUSES: Record<string, TodoStatus> = {
  pending: "pending",
  todo: "pending",
  in_progress: "in_progress",
  "in-progress": "in_progress",
  running: "in_progress",
  active: "in_progress",
  completed: "completed",
  complete: "completed",
  done: "completed",
  cancelled: "cancelled",
  canceled: "cancelled",
};

const MAX_TODOS = 50;

export function parseTodos(raw: unknown): Todo[] {
  if (!Array.isArray(raw)) return [];
  const todos: Todo[] = [];
  for (const entry of raw.slice(0, MAX_TODOS)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const value = entry as Record<string, unknown>;
    const content = typeof value.content === "string" ? value.content.trim()
      : typeof value.title === "string" ? value.title.trim()
        : typeof value.text === "string" ? value.text.trim() : "";
    if (!content) continue;
    const status = typeof value.status === "string" && STATUSES[value.status.toLowerCase()]
      ? STATUSES[value.status.toLowerCase()]! : "pending";
    todos.push({ content, status });
  }
  return todos;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function todosFromPart(part: Part): Todo[] | undefined {
  const direct = objectValue(part);
  if (!direct) return undefined;
  const state = objectValue(direct.state);
  const candidates: unknown[] = [
    direct.todos,
    state?.todos,
    objectValue(direct.metadata)?.todos,
    objectValue(direct.plan)?.todos,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return parseTodos(candidate);
  }
  const input = state?.input ?? direct.input;
  const objectInput = objectValue(input);
  if (objectInput && Array.isArray(objectInput.todos)) return parseTodos(objectInput.todos);
  if (typeof input === "string") {
    try {
      const parsed = objectValue(JSON.parse(input));
      if (parsed && Array.isArray(parsed.todos)) return parseTodos(parsed.todos);
    } catch { /* Not JSON: ignore. */ }
  }
  return undefined;
}

/** Latest todo list written by the agent (a `todowrite` call or plan metadata). */
export function extractTodos(rows: readonly Message[]): Todo[] {
  let latest: Todo[] = [];
  for (const message of rows) {
    for (const part of message.parts ?? []) {
      const name = String(part.name ?? part.tool ?? "").toLowerCase();
      const type = String(part.type ?? "").toLowerCase();
      const isTodo = /^todo(write|_write)?$/.test(name) || /^(todo|plan)$/.test(type);
      if (!isTodo || /^todoread$/.test(name)) continue;
      const todos = todosFromPart(part);
      if (todos && todos.length) latest = todos;
    }
  }
  return latest;
}

export function todoProgress(todos: readonly Todo[]): { done: number; total: number; percent: number } {
  const total = todos.length;
  const done = todos.filter(todo => todo.status === "completed").length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}
