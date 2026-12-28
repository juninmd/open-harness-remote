export type {
  AgentQuestion,
  PendingQuestion,
  QuestionAnswers,
  QuestionOption,
} from "../../../shared/questions";

export type Part = {
  type?: string;
  text?: string;
  tool?: string;
  name?: string;
  state?: {
    status?: string;
    output?: unknown;
    title?: unknown;
    input?: unknown;
    content?: { type?: string; text?: string }[];
    time?: { start?: number; end?: number; startedAt?: number; completedAt?: number; created?: number; completed?: number };
    exitCode?: number | null;
    metadata?: Record<string, unknown>;
  };
  [key: string]: unknown;
};
export type Message = {
  info?: { id?: string; role?: string; time?: { created?: number; completed?: number }; tokens?: Record<string, unknown> };
  parts?: Part[];
};
export type Permission = {
  id?: string;
  // OpenCode v1 fields
  permission?: string;
  patterns?: string[];
  // OpenCode v2 fields
  action?: string;
  resources?: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
};
export type ContextBreakdown = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total?: number;
  turns?: number;
};
export type ContextUsage = {
  used: number;
  limit: number | null;
  remaining: number | null;
  model: string | null;
  compaction?: { auto: boolean; remaining: number | null } | null;
  breakdown?: ContextBreakdown | null;
};
export type Completion = { kind: "command" | "agent" | "skill" | "file"; name: string; id?: string; description: string };
export type SessionSuggestions = {
  commands: Omit<Completion, "kind">[];
  agents: Omit<Completion, "kind">[];
  skills: (Omit<Completion, "kind"> & { id: string })[];
};
export type WorkspaceDiff = {
  branch: string;
  status: string;
  stat: string;
  files: { path: string; additions: number; deletions: number; diff: string; status?: "added" | "modified" | "deleted" | "renamed" }[];
  untracked: { path: string; content: string }[];
};
export type ValidationCommandItem = {
  name: string;
  command: string;
  source: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  passed: boolean;
  reason: string;
  durationMs: number;
};
export type ValidationRun = {
  passed: boolean;
  skipped: boolean;
  summary: string;
  commands: string[];
  results: ValidationCommandItem[];
  durationMs: number;
  ranAt: string;
};
export type ValidationRecord = ValidationRun & {
  id: string;
  session_id: string;
  phase: "baseline" | "validation";
  created_at: string;
};
export type SessionValidation = {
  baseline: ValidationRecord | null;
  validation: ValidationRecord | null;
};
export type ViewName = "chat" | "terminal" | "both" | "split" | "preview" | "diff" | "artifacts";
export type Tone = "live" | "busy" | "paused" | "archived" | "error" | "delegating";

/** Local copy of the legacy session-state labels used by the inspector and inactive notice. */
export function stateMetaLabel(value: string): string {
  return ({ starting: "Iniciando", running: "Em execução", stopping: "Parando", stopped: "Sessão parada", archiving: "Arquivando", archived: "Arquivada" } as Record<string, string>)[value] ?? value;
}
