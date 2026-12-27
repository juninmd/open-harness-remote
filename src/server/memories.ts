import type { SQL } from "bun";
import { redactSecrets } from "./utils/secret-redactor";
import { buildMemoryInstructionsWithSummaryCore, type MemoryInstructionSummary, type MemoryInstructionsResult, type MemorySessionContext } from "./memory-relevance";

export { DEFAULT_MEMORY_BUDGET_CHARS } from "./context-budget";
export type { MemoryInstructionSummary, MemoryInstructionsResult, MemorySessionContext } from "./memory-relevance";

export type MemoryScope = "global" | "repository";

export type AgentMemory = {
  id: string;
  scope: MemoryScope;
  repository_url: string | null;
  title: string;
  content: string;
  tags?: string[];
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type MemoryInput = {
  scope: MemoryScope;
  repositoryUrl?: string | null;
  title: string;
  content: string;
  active?: boolean;
};

export type MemoryPatch = Partial<MemoryInput>;

export type MemoryFilters = { scope?: MemoryScope; repository?: string; query?: string };

export class MemoryError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const MAX_MEMORIES_PER_OWNER = 200;
const MAX_TITLE = 120;
const MAX_CONTENT = 8_000;
const MAX_REPO_URL = 512;

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function normalizeRepositoryUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new MemoryError(400, "Informe a URL do repositório desta memória.");
  const value = raw.trim();
  if (!value || value.length > MAX_REPO_URL || /\s|\0/.test(value)) {
    throw new MemoryError(400, "Informe uma URL de repositório válida.");
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new MemoryError(400, "Informe uma URL de repositório válida."); }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) {
    throw new MemoryError(400, "Use uma URL HTTP(S) de repositório sem credenciais, query ou fragmento.");
  }
  if (!url.hostname || url.pathname.replace(/\/+$/, "").split("/").filter(Boolean).length < 2) {
    throw new MemoryError(400, "Informe a URL do repositório, por exemplo https://github.com/org/repo.git.");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function validateText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || value.includes("\0")) throw new MemoryError(400, `${label} é inválido.`);
  const trimmed = value.trim();
  if (!trimmed) throw new MemoryError(400, `${label} é obrigatório.`);
  if (trimmed.length > max) throw new MemoryError(400, `${label} deve ter no máximo ${max} caracteres.`);
  return trimmed;
}

/** Validates and redacts a full memory input (create) or a partial one (update). */
export function validateMemoryInput(input: unknown, partial = false): MemoryPatch {
  const value = objectValue(input);
  if (!value) throw new MemoryError(400, "Informe os dados da memória em JSON.");
  const update: MemoryPatch = {};
  if (value.scope !== undefined || !partial) {
    if (value.scope !== "global" && value.scope !== "repository") {
      throw new MemoryError(400, "Escolha o escopo global ou de repositório.");
    }
    update.scope = value.scope;
  }
  if (value.repositoryUrl !== undefined || value.repository_url !== undefined || !partial) {
    const raw = value.repositoryUrl !== undefined ? value.repositoryUrl : value.repository_url;
    const scope = update.scope;
    if (raw === null || raw === undefined || raw === "") {
      if (scope === "repository") throw new MemoryError(400, "Informe o repositório da memória.");
      update.repositoryUrl = null;
    } else {
      update.repositoryUrl = normalizeRepositoryUrl(raw);
    }
  }
  if (value.title !== undefined || !partial) {
    update.title = redactSecrets(validateText(value.title, "Título", MAX_TITLE));
  }
  if (value.content !== undefined || !partial) {
    update.content = redactSecrets(validateText(value.content, "Conteúdo", MAX_CONTENT));
  }
  if (value.active !== undefined) {
    if (typeof value.active !== "boolean") throw new MemoryError(400, "A opção de memória ativa precisa ser booleana.");
    update.active = value.active;
  } else if (!partial) {
    update.active = true;
  }
  if (partial && !Object.keys(update).length) throw new MemoryError(400, "Informe ao menos um campo para atualizar.");
  return update;
}

function mergeMemory(current: AgentMemory, patch: MemoryPatch): Omit<AgentMemory, "id" | "created_at" | "updated_at"> {
  const scope = patch.scope ?? current.scope;
  const repository = patch.repositoryUrl !== undefined ? patch.repositoryUrl : current.repository_url;
  if (scope === "repository") {
    if (!repository) throw new MemoryError(400, "Informe o repositório da memória.");
  }
  const repositoryUrl = scope === "global" ? null : normalizeRepositoryUrl(repository);
  const title = patch.title !== undefined ? redactSecrets(validateText(patch.title, "Título", MAX_TITLE)) : current.title;
  const content = patch.content !== undefined ? redactSecrets(validateText(patch.content, "Conteúdo", MAX_CONTENT)) : current.content;
  return {
    scope,
    repository_url: repositoryUrl,
    title,
    content,
    active: patch.active ?? current.active,
  };
}

export interface MemoryStore {
  list(owner: string): Promise<AgentMemory[]>;
  create(owner: string, input: MemoryInput): Promise<AgentMemory>;
  update(owner: string, id: string, patch: MemoryPatch): Promise<AgentMemory | undefined>;
  remove(owner: string, id: string): Promise<boolean>;
}

/** Local/in-memory store for tests and single-process use; same owner isolation as SQL. */
export class InMemoryMemoryStore implements MemoryStore {
  private readonly rows = new Map<string, AgentMemory>();
  private readonly owners = new Map<string, string>();
  private readonly clock: () => Date;

  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
  }

  async list(owner: string): Promise<AgentMemory[]> {
    return [...this.rows.values()]
      .filter(row => this.owners.get(row.id) === owner)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id));
  }

  async create(owner: string, input: MemoryInput): Promise<AgentMemory> {
    const now = this.clock().toISOString();
    const memory: AgentMemory = {
      id: crypto.randomUUID(),
      scope: input.scope,
      repository_url: input.scope === "global" ? null : normalizeRepositoryUrl(input.repositoryUrl),
      title: redactSecrets(input.title),
      content: redactSecrets(input.content),
      active: input.active ?? true,
      created_at: now,
      updated_at: now,
    };
    this.rows.set(memory.id, memory);
    this.owners.set(memory.id, owner);
    return { ...memory };
  }

  async update(owner: string, id: string, patch: MemoryPatch): Promise<AgentMemory | undefined> {
    const current = this.rows.get(id);
    if (!current || this.owners.get(id) !== owner) return undefined;
    const merged = mergeMemory(current, patch);
    const updated: AgentMemory = { ...current, ...merged, updated_at: this.clock().toISOString() };
    this.rows.set(id, updated);
    return { ...updated };
  }

  async remove(owner: string, id: string): Promise<boolean> {
    if (!this.rows.has(id) || this.owners.get(id) !== owner) return false;
    this.rows.delete(id);
    this.owners.delete(id);
    return true;
  }
}

type Row = {
  id: string;
  scope: string;
  repository_url: string | null;
  title: string;
  content: string;
  active: boolean;
  created_at: string;
  updated_at: string;
};

function toMemory(row: Row, owner: string): AgentMemory {
  return {
    id: row.id,
    scope: row.scope === "repository" ? "repository" : "global",
    repository_url: row.repository_url,
    title: redactSecrets(row.title, owner),
    content: redactSecrets(row.content, owner),
    active: row.active,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class SqlMemoryStore implements MemoryStore {
  constructor(private readonly db: SQL) {}

  async list(owner: string): Promise<AgentMemory[]> {
    const rows = await this.db<Row[]>`SELECT id::text AS id, scope, repository_url, title, content, active, created_at, updated_at FROM harness_agent_memories
      WHERE owner_id = ${owner} ORDER BY updated_at DESC, id DESC`;
    return rows.map(row => toMemory(row, owner));
  }

  async create(owner: string, input: MemoryInput): Promise<AgentMemory> {
    const repositoryUrl = input.scope === "global" ? null : normalizeRepositoryUrl(input.repositoryUrl);
    const [row] = await this.db<Row[]>`INSERT INTO harness_agent_memories
      (owner_id, scope, repository_url, title, content, active)
      VALUES (${owner}, ${input.scope}, ${repositoryUrl}, ${redactSecrets(input.title)}, ${redactSecrets(input.content)}, ${input.active ?? true})
      RETURNING id::text AS id, scope, repository_url, title, content, active, created_at, updated_at`;
    return toMemory(row!, owner);
  }

  async update(owner: string, id: string, patch: MemoryPatch): Promise<AgentMemory | undefined> {
    const [current] = await this.db<Row[]>`SELECT id::text AS id, scope, repository_url, title, content, active, created_at, updated_at FROM harness_agent_memories
      WHERE owner_id = ${owner} AND id::text = ${id}`;
    if (!current) return undefined;
    const merged = mergeMemory(toMemory(current, owner), patch);
    const [row] = await this.db<Row[]>`UPDATE harness_agent_memories SET
        scope = ${merged.scope}, repository_url = ${merged.repository_url}, title = ${merged.title},
        content = ${merged.content}, active = ${merged.active}, updated_at = now()
      WHERE owner_id = ${owner} AND id::text = ${id}
      RETURNING id::text AS id, scope, repository_url, title, content, active, created_at, updated_at`;
    return row ? toMemory(row, owner) : undefined;
  }

  async remove(owner: string, id: string): Promise<boolean> {
    const rows = await this.db<{ id: string }[]>`DELETE FROM harness_agent_memories
      WHERE owner_id = ${owner} AND id::text = ${id} RETURNING id::text AS id`;
    return rows.length > 0;
  }
}

function matchesQuery(memory: AgentMemory, query: string): boolean {
  const normalized = query.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const haystack = `${memory.title} ${memory.content} ${memory.repository_url ?? ""}`.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return normalized.split(/\s+/).filter(Boolean).every(token => haystack.includes(token));
}

/** Owner-scoped CRUD plus the bounded instruction block injected into new or resumed sessions. */
export class Memories {
  constructor(private readonly store: MemoryStore, private readonly maxPerOwner = MAX_MEMORIES_PER_OWNER) {}

  async list(owner: string, filters: MemoryFilters = {}): Promise<AgentMemory[]> {
    const rows = await this.store.list(owner);
    return rows.filter(memory =>
      (!filters.scope || memory.scope === filters.scope)
      && (!filters.repository || (memory.scope === "repository" && memory.repository_url === normalizeRepositoryUrl(filters.repository)))
      && (!filters.query || matchesQuery(memory, filters.query)));
  }

  async create(owner: string, input: unknown): Promise<AgentMemory> {
    const validated = validateMemoryInput(input) as Required<Pick<MemoryInput, "scope" | "title" | "content">> & MemoryInput;
    const existing = await this.store.list(owner);
    if (existing.length >= this.maxPerOwner) throw new MemoryError(409, `Você pode salvar até ${this.maxPerOwner} memórias.`);
    return this.store.create(owner, {
      scope: validated.scope,
      repositoryUrl: validated.repositoryUrl ?? null,
      title: validated.title,
      content: validated.content,
      active: validated.active ?? true,
    });
  }

  async update(owner: string, id: string, input: unknown): Promise<AgentMemory | undefined> {
    if (!id.trim()) throw new MemoryError(400, "Memória inválida.");
    const patch = validateMemoryInput(input, true);
    return this.store.update(owner, id, patch);
  }

  async remove(owner: string, id: string): Promise<boolean> {
    return this.store.remove(owner, id);
  }

  async instructionsFor(owner: string, repositoryUrl?: string, context?: Omit<MemorySessionContext, "repository">): Promise<string> {
    const rows = await this.store.list(owner);
    return buildMemoryInstructions(rows, { repository: repositoryUrl, prompt: context?.prompt, maxChars: context?.maxChars });
  }
}

export function selectMemoriesForSession(memories: readonly AgentMemory[], repositoryUrl?: string): AgentMemory[] {
  const normalizedRepo = repositoryUrl ? normalizeRepositoryUrl(repositoryUrl) : undefined;
  return memories.filter(memory => {
    if (!memory.active) return false;
    if (memory.scope === "global") return true;
    return Boolean(normalizedRepo && memory.repository_url && normalizeRepositoryUrl(memory.repository_url) === normalizedRepo);
  });
}

/** Bounded Markdown block plus counts/used chars for observability and tests. */
export function buildMemoryInstructionsWithSummary(
  memories: readonly AgentMemory[],
  repositoryOrContext?: string | MemorySessionContext,
  limit?: number,
): MemoryInstructionsResult {
  return buildMemoryInstructionsWithSummaryCore(memories, normalizeRepositoryUrl, repositoryOrContext, limit);
}

/** Bounded Markdown block for the session's instructions file; empty when nothing applies. */
export function buildMemoryInstructions(
  memories: readonly AgentMemory[],
  repositoryOrContext?: string | MemorySessionContext,
  limit?: number,
): string {
  return buildMemoryInstructionsWithSummary(memories, repositoryOrContext, limit).instructions;
}
