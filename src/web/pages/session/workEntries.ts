import type { Part } from "./types";

export type WorkKind = "read" | "edit" | "command" | "search" | "web" | "other" | "todo";

export type WorkEntry = {
  kind: WorkKind;
  label: string;
  detail?: string;
  result?: string;
  failed?: boolean;
  running?: boolean;
  toolName?: string;
  input?: Record<string, unknown>;
  output?: string;
  durationMs?: number;
  exitCode?: number | null;
};

const TODO_TOOL = /^(todo(write|_write|read|_read)?)$/i;

export function isTodoTool(part: Part): boolean {
  const name = String(part.name ?? part.tool ?? "");
  return TODO_TOOL.test(name.trim());
}

const KIND_BY_TOOL: Array<[RegExp, WorkKind, string]> = [
  [/^(bash|shell|command|exec|terminal|run)$/i, "command", "Comando"],
  [/^(read|view|cat|open_file|read_file)$/i, "read", "Leitura"],
  [/^(edit|write|create|patch|apply_patch|multiedit|write_file|edit_file)$/i, "edit", "Edição"],
  [/^(grep|glob|search|find|list|ls)$/i, "search", "Busca"],
  [/^(webfetch|websearch|web_fetch|web_search|fetch)$/i, "web", "Web"],
  [/^todo/i, "todo", "Plano"],
];

export function classifyTool(name: string): { kind: WorkKind; label: string } {
  for (const [pattern, kind, label] of KIND_BY_TOOL) {
    if (pattern.test(name)) return { kind, label };
  }
  return { kind: "other", label: name || "Ferramenta" };
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function detailFromInput(kind: WorkKind, input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  if (kind === "command") return pick("command", "cmd");
  if (kind === "web") return pick("url", "query");
  if (kind === "search") return pick("pattern", "query", "path");
  return pick("filePath", "file_path", "path", "filename", "file");
}

export function formatToolInput(input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  const keys = Object.keys(input);
  if (!keys.length) return null;
  if (keys.length === 1 && (keys[0] === "command" || keys[0] === "cmd")) {
    const value = input[keys[0]!];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  try { return JSON.stringify(input, null, 2); } catch { return null; }
}

function durationOf(part: Part): number | undefined {
  const state = part.state as Record<string, unknown> | undefined;
  const time = objectValue(state?.time) ?? objectValue((part as Record<string, unknown>).time);
  if (!time) return undefined;
  const start = time.start ?? time.startedAt ?? time.created;
  const end = time.end ?? time.completedAt ?? time.completed;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return Math.max(0, end - start);
}

export function workEntryFromPart(part: Part): WorkEntry {
  const toolName = String(part.name ?? part.tool ?? "tool");
  const { kind, label } = classifyTool(toolName);
  const state = part.state;
  const input = objectValue(state?.input);
  const status = String(state?.status ?? "");
  const rawOutput = state?.output;
  const content = Array.isArray(state?.content)
    ? state.content.map(item => typeof item?.text === "string" ? item.text : "").join("")
    : "";
  const output = typeof rawOutput === "string" && rawOutput
    ? rawOutput
    : content || (rawOutput !== undefined && rawOutput !== null ? (() => { try { return JSON.stringify(rawOutput, null, 2); } catch { return String(rawOutput); } })() : undefined);
  const title = typeof state?.title === "string" && state.title.trim() ? state.title.trim() : undefined;
  const entry: WorkEntry = {
    kind,
    label,
    toolName,
    running: status === "running" || status === "pending",
    failed: status === "error" || status === "failed",
  };
  const detail = detailFromInput(kind, input);
  if (detail) entry.detail = detail;
  else if (title && title.toLowerCase() !== (part.name ?? part.tool ?? "").toLowerCase()) entry.detail = title;
  if (input) entry.input = input;
  if (output) entry.output = output.length > 16_000 ? `${output.slice(0, 16_000)}\n…` : output;
  if (title) entry.result = title;
  const durationMs = durationOf(part);
  if (durationMs !== undefined) entry.durationMs = durationMs;
  const stateRecord = objectValue(state);
  const exit = stateRecord?.exitCode ?? objectValue(stateRecord?.metadata)?.exitCode;
  if (typeof exit === "number") entry.exitCode = exit;
  return entry;
}

const NAMES: Record<WorkKind, [string, string]> = {
  edit: ["edição", "edições"],
  command: ["comando", "comandos"],
  read: ["leitura", "leituras"],
  search: ["busca", "buscas"],
  web: ["acesso web", "acessos web"],
  other: ["ferramenta", "ferramentas"],
  todo: ["plano", "planos"],
};

/** "3 comandos · 2 leituras · 1 edição" style summary for the collapsed work log. */
export function summarizeWork(entries: readonly WorkEntry[]): string {
  const counts = new Map<WorkKind, number>();
  for (const entry of entries) {
    if (entry.kind === "todo") continue;
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  }
  const order: WorkKind[] = ["edit", "command", "read", "search", "web", "other"];
  return order
    .filter(kind => counts.has(kind))
    .map(kind => {
      const count = counts.get(kind) ?? 0;
      return `${count} ${NAMES[kind][count === 1 ? 0 : 1]}`;
    })
    .join(" · ");
}

export function formatDurationMs(ms: number | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1).replace(/\.0$/, "") : String(Math.round(seconds))}s`;
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

export function totalDurationMs(entries: readonly WorkEntry[]): number {
  return entries.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
}
