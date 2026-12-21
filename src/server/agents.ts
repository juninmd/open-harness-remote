import type { Session } from "./sessions";

export type AgentMode = "primary" | "subagent" | "all";
export type AgentInfo = { name: string; description: string; mode: AgentMode; builtin: boolean };
/** `unreachable`: a session is running but none of the tried executors answered. */
export type AgentList = { live: boolean; unreachable: boolean; agents: AgentInfo[] };

/** OpenCode 2.x visible built-ins; shown when no executor is running to ask. */
export const BUILTIN_AGENTS: readonly AgentInfo[] = [
  { name: "build", description: "Agente padrão de código: edita arquivos e roda comandos.", mode: "primary", builtin: true },
  { name: "plan", description: "Explora e planeja sem editar os arquivos do projeto.", mode: "primary", builtin: true },
  { name: "general", description: "Pesquisa e tarefas de vários passos com acesso amplo às ferramentas.", mode: "subagent", builtin: true },
  { name: "explore", description: "Busca e lê código ou fontes web sem editar arquivos.", mode: "subagent", builtin: true },
];

const BUILTIN_NAMES = new Set(BUILTIN_AGENTS.map(agent => agent.name));
// Maintenance agents OpenCode runs by itself; they cannot be picked or configured by users.
const INTERNAL_NAMES = new Set(["compaction", "title", "summary"]);
const MAX_ROWS = 200;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const MODE_ORDER: Record<AgentMode, number> = { primary: 0, all: 1, subagent: 2 };

/** Normalizes the executor's `/api/agent` payload; prompts and other fields are never forwarded. */
export function parseAgents(body: string): AgentInfo[] | undefined {
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return undefined; }
  const rows = Array.isArray(payload) ? payload
    : payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : undefined;
  if (!rows) return undefined;
  const seen = new Set<string>();
  const agents = rows.slice(0, MAX_ROWS).flatMap((value): AgentInfo[] => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name : typeof row.id === "string" ? row.id : "";
    if (!NAME.test(name) || INTERNAL_NAMES.has(name) || row.hidden === true || seen.has(name)) return [];
    seen.add(name);
    const mode: AgentMode = row.mode === "primary" || row.mode === "subagent" ? row.mode : "all";
    return [{
      name, mode,
      description: typeof row.description === "string" ? row.description.slice(0, 240) : "",
      builtin: row.native === true || BUILTIN_NAMES.has(name),
    }];
  });
  return agents.sort((left, right) => MODE_ORDER[left.mode] - MODE_ORDER[right.mode] || left.name.localeCompare(right.name));
}

const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 8_000;

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("executor timeout")), ATTEMPT_TIMEOUT_MS); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Reads the agent list from a running executor; falls back to the built-ins when none answers. */
export async function discoverAgents(deps: {
  running: () => Promise<Session[]>;
  agents: (session: Session) => Promise<AgentInfo[] | undefined>;
}): Promise<AgentList> {
  const candidates = (await deps.running()).slice(0, MAX_ATTEMPTS);
  for (const session of candidates) {
    try {
      const agents = await withTimeout(deps.agents(session));
      if (agents?.length) return { live: true, unreachable: false, agents };
    } catch { /* An unreachable executor falls through to the next one, then to the built-ins. */ }
  }
  return { live: false, unreachable: candidates.length > 0, agents: [...BUILTIN_AGENTS] };
}
