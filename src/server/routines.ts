import type { SQL } from "bun";
import { computeNextRun, isValidCron } from "./cron";
import { SessionError } from "./sessions";

export const ROUTINE_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type RoutinePriority = (typeof ROUTINE_PRIORITIES)[number];

export type Routine = {
  id: string;
  environmentId: string;
  ownerId: string;
  title: string;
  prompt: string;
  repositoryUrl: string;
  defaultBranch: string;
  cronExpression: string;
  openPr: boolean;
  priority: RoutinePriority;
  enabled: boolean;
  deadlineAt: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type RoutinePatch = {
  title?: string;
  prompt?: string;
  cronExpression?: string;
  openPr?: boolean;
  priority?: RoutinePriority;
  enabled?: boolean;
  deadlineAt?: string | null;
};

type RoutineRow = {
  id: string;
  environment_id: string;
  owner_id: string;
  title: string;
  prompt: string;
  repository_url: string;
  default_branch: string;
  cron_expression: string;
  open_pr: boolean;
  priority: RoutinePriority;
  enabled: boolean;
  deadline_at: string | Date | null;
  last_run_at: string | Date | null;
  next_run_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const iso = (value: string | Date | null): string | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : value;
};

function mapRoutine(row: RoutineRow): Routine {
  return {
    id: row.id,
    environmentId: row.environment_id,
    ownerId: row.owner_id,
    title: row.title,
    prompt: row.prompt,
    repositoryUrl: row.repository_url,
    defaultBranch: row.default_branch,
    cronExpression: row.cron_expression,
    openPr: Boolean(row.open_pr),
    priority: row.priority,
    enabled: Boolean(row.enabled),
    deadlineAt: iso(row.deadline_at),
    lastRunAt: iso(row.last_run_at),
    nextRunAt: iso(row.next_run_at),
    createdAt: iso(row.created_at) ?? undefined,
    updatedAt: iso(row.updated_at) ?? undefined,
  };
}

export function parseCronField(value: unknown, label = "cronExpression"): string {
  if (typeof value !== "string") throw new SessionError(400, "Informe uma expressão cron de cinco campos.");
  const expression = value.trim().replace(/\s+/g, " ");
  if (!expression || expression.length > 120 || !isValidCron(expression)) {
    throw new SessionError(400, "Expressão cron inválida. Use cinco campos, por exemplo `0 9 * * 1-5`.");
  }
  void label;
  return expression;
}

function parseDeadlineField(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new SessionError(400, "Informe um prazo ISO válido ou null.");
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new SessionError(400, "Informe um prazo ISO válido ou null.");
  return new Date(timestamp).toISOString();
}

function parseRepositoryField(value: unknown): string {
  if (typeof value !== "string") throw new SessionError(400, "Selecione um repositório GitHub ou GitLab para a rotina.");
  const repository = value.trim();
  if (!/^https:\/\/[^\s]{1,2000}$/.test(repository)) throw new SessionError(400, "Selecione um repositório GitHub ou GitLab para a rotina.");
  return repository;
}

function parseBranchField(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(value)
    || value.includes("..") || value.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))
    || value.endsWith(".")) {
    throw new SessionError(400, "Informe uma branch padrão válida para a rotina.");
  }
  return value;
}

function parsePromptField(value: unknown): string {
  if (typeof value !== "string") throw new SessionError(400, "Informe o prompt da rotina (até 3000 caracteres).");
  const prompt = value.trim();
  if (!prompt || prompt.length > 3000) throw new SessionError(400, "Informe o prompt da rotina (até 3000 caracteres).");
  return prompt;
}

function parseTitleField(value: unknown): string {
  if (typeof value !== "string") throw new SessionError(400, "Informe o título da rotina (até 100 caracteres).");
  const title = value.trim();
  if (!title || title.length > 100) throw new SessionError(400, "Informe o título da rotina (até 100 caracteres).");
  return title;
}

function parsePriorityField(value: unknown): RoutinePriority {
  if (!(ROUTINE_PRIORITIES as readonly string[]).includes(String(value))) {
    throw new SessionError(400, "Escolha uma prioridade válida para a rotina.");
  }
  return value as RoutinePriority;
}

function parseBooleanField(value: unknown, message: string): boolean {
  if (typeof value !== "boolean") throw new SessionError(400, message);
  return value;
}

/** Validates the schedule update shape; omitted openPr preserves the stored value. */
export function parseRoutinePatch(input: unknown, options: { requireCron?: boolean } = {}): RoutinePatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SessionError(400, "Dados da rotina inválidos.");
  const value = input as Record<string, unknown>;
  const patch: RoutinePatch = {};
  if (options.requireCron || value.cronExpression !== undefined) patch.cronExpression = parseCronField(value.cronExpression);
  if (value.title !== undefined) patch.title = parseTitleField(value.title);
  if (value.prompt !== undefined) patch.prompt = parsePromptField(value.prompt);
  if (value.openPr !== undefined) patch.openPr = parseBooleanField(value.openPr, "A opção de abrir PR ao final deve ser booleana.");
  if (value.enabled !== undefined) patch.enabled = parseBooleanField(value.enabled, "A opção de ativar a rotina deve ser booleana.");
  if (value.priority !== undefined) patch.priority = parsePriorityField(value.priority);
  if (value.deadlineAt !== undefined) patch.deadlineAt = parseDeadlineField(value.deadlineAt);
  return patch;
}

export type RoutineCreateInput = {
  title: string;
  prompt: string;
  repositoryUrl: string;
  defaultBranch: string;
  cronExpression: string;
  openPr: boolean;
  priority: RoutinePriority;
  enabled: boolean;
  deadlineAt: string | null;
};

export function parseRoutineCreate(input: {
  title?: unknown;
  prompt?: unknown;
  repositoryUrl: string;
  defaultBranch: string;
  cronExpression?: unknown;
  openPr?: unknown;
  priority?: unknown;
  enabled?: unknown;
  deadlineAt?: unknown;
  [key: string]: unknown;
}): RoutineCreateInput {
  return {
    title: parseTitleField(input.title),
    prompt: parsePromptField(input.prompt),
    repositoryUrl: parseRepositoryField(input.repositoryUrl),
    defaultBranch: parseBranchField(input.defaultBranch),
    cronExpression: parseCronField(input.cronExpression),
    openPr: input.openPr === undefined ? false : parseBooleanField(input.openPr, "A opção de abrir PR ao final deve ser booleana."),
    priority: input.priority === undefined ? "none" : parsePriorityField(input.priority),
    enabled: input.enabled === undefined ? true : parseBooleanField(input.enabled, "A opção de ativar a rotina deve ser booleana."),
    deadlineAt: parseDeadlineField(input.deadlineAt),
  };
}

export class Routines {
  constructor(
    private readonly db: SQL,
    private readonly environment: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(owner: string): Promise<Routine[]> {
    const rows = await this.db<RoutineRow[]>`SELECT id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at FROM harness_routines
      WHERE environment_id = ${this.environment} AND owner_id = ${owner} ORDER BY created_at DESC`;
    return rows.map(mapRoutine);
  }

  async get(id: string, owner: string): Promise<Routine | null> {
    const [row] = await this.db<RoutineRow[]>`SELECT id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at FROM harness_routines
      WHERE environment_id = ${this.environment} AND owner_id = ${owner} AND id = ${id}`;
    return row ? mapRoutine(row) : null;
  }

  async create(owner: string, input: RoutineCreateInput): Promise<Routine> {
    const id = crypto.randomUUID();
    const now = this.now();
    const nextRunAt = input.enabled ? computeNextRun(input.cronExpression, now) : null;
    const [row] = await this.db<RoutineRow[]>`INSERT INTO harness_routines
      (id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, next_run_at, created_at, updated_at)
      VALUES (${id}, ${this.environment}, ${owner}, ${input.title}, ${input.prompt}, ${input.repositoryUrl}, ${input.defaultBranch}, ${input.cronExpression}, ${input.openPr}, ${input.priority}, ${input.enabled}, ${input.deadlineAt}::timestamptz, ${nextRunAt}::timestamptz, ${now}::timestamptz, ${now}::timestamptz)
      RETURNING id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at`;
    return mapRoutine(row!);
  }

  async update(id: string, owner: string, patch: RoutinePatch): Promise<Routine | null> {
    return this.db.begin(async tx => {
      const [existing] = await tx<RoutineRow[]>`SELECT id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at FROM harness_routines
        WHERE environment_id = ${this.environment} AND owner_id = ${owner} AND id = ${id} FOR UPDATE`;
      if (!existing) return null;
      const current = mapRoutine(existing);
      const title = patch.title ?? current.title;
      const prompt = patch.prompt ?? current.prompt;
      const cronExpression = patch.cronExpression ?? current.cronExpression;
      const openPr = patch.openPr ?? current.openPr;
      const priority = patch.priority ?? current.priority;
      const enabled = patch.enabled ?? current.enabled;
      const deadlineAt = patch.deadlineAt !== undefined ? patch.deadlineAt : current.deadlineAt;
      const now = this.now();
      const scheduleChanged = patch.cronExpression !== undefined || (patch.enabled !== undefined && patch.enabled !== current.enabled);
      const nextRunAt = !enabled ? current.nextRunAt : scheduleChanged ? computeNextRun(cronExpression, now) : current.nextRunAt;
      const [row] = await tx<RoutineRow[]>`UPDATE harness_routines SET
        title = ${title}, prompt = ${prompt}, cron_expression = ${cronExpression}, open_pr = ${openPr},
        priority = ${priority}, enabled = ${enabled}, deadline_at = ${deadlineAt}::timestamptz, next_run_at = ${nextRunAt}::timestamptz, updated_at = ${now}::timestamptz
        WHERE environment_id = ${this.environment} AND id = ${id}
        RETURNING id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at`;
      return row ? mapRoutine(row) : null;
    });
  }

  async remove(id: string, owner: string): Promise<boolean> {
    const [row] = await this.db<{ id: string }[]>`DELETE FROM harness_routines
      WHERE environment_id = ${this.environment} AND owner_id = ${owner} AND id = ${id} RETURNING id`;
    return Boolean(row);
  }

  async listDue(now: Date = this.now()): Promise<Routine[]> {
    const rows = await this.db<RoutineRow[]>`SELECT id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, deadline_at, last_run_at, next_run_at, created_at, updated_at FROM harness_routines
      WHERE environment_id = ${this.environment} AND enabled = true AND next_run_at IS NOT NULL
        AND next_run_at <= ${now}::timestamptz AND (deadline_at IS NULL OR deadline_at > ${now}::timestamptz)
      ORDER BY next_run_at, created_at`;
    return rows.map(mapRoutine);
  }

  async disableExpired(now: Date = this.now()): Promise<void> {
    await this.db`UPDATE harness_routines SET enabled = false, updated_at = ${now}::timestamptz
      WHERE environment_id = ${this.environment} AND enabled = true AND deadline_at IS NOT NULL AND deadline_at <= ${now}::timestamptz`;
  }

  async updateAfterRun(id: string, nextRunAt: string | null, now: Date = this.now()): Promise<void> {
    await this.db`UPDATE harness_routines SET last_run_at = ${now}::timestamptz, next_run_at = ${nextRunAt}::timestamptz, updated_at = ${now}::timestamptz
      WHERE environment_id = ${this.environment} AND id = ${id}`;
  }
}
