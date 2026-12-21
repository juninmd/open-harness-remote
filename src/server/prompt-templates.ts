import type { SQL } from "bun";

export type PromptTemplate = {
  id: string;
  title: string;
  description: string;
  content: string;
  category: string;
  builtin: boolean;
  created_at?: string;
  updated_at?: string;
};

export type PromptTemplateInput = {
  title: string;
  description?: string;
  content: string;
  category?: string;
};

export class PromptTemplateError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const MAX_CONTENT_BYTES = 20_000;

export const BUILTIN_PROMPT_TEMPLATES: readonly PromptTemplate[] = [
  {
    id: "builtin-fix-bug",
    title: "Corrigir bug com causa raiz",
    description: "Investiga a falha, aponta a causa raiz em uma frase e propõe a menor correção testada.",
    content: "Investigue este bug até a causa raiz antes de alterar código. Reproduza a falha, descreva a causa em uma frase e proponha a menor correção possível, com um teste que falha antes e passa depois.",
    category: "Engenharia",
    builtin: true,
  },
  {
    id: "builtin-review",
    title: "Revisar alterações",
    description: "Revisa o diff atual priorizando correção, segurança, tipos e testes.",
    content: "Revise as alterações atuais como um revisor rigoroso. Liste achados com severidade, arquivo:linha, problema e correção concreta; foque em correção, segurança, tipos e testes, sem comentários de estilo.",
    category: "Engenharia",
    builtin: true,
  },
  {
    id: "builtin-tests",
    title: "Escrever testes",
    description: "Cria testes focados no comportamento novo, cobrindo casos de erro e borda.",
    content: "Escreva testes para o comportamento descrito. Cubra o caminho feliz, entradas inválidas e pelo menos um caso de borda. Rode a suíte e ajuste falhas antes de concluir.",
    category: "Qualidade",
    builtin: true,
  },
  {
    id: "builtin-pr",
    title: "Descrição de PR",
    description: "Resume as mudanças em resumo, por quê, risco e plano de teste.",
    content: "Escreva a descrição do pull request em markdown com as seções Resumo, Por quê, Risco e Plano de teste. Seja específico sobre o que mudou para o usuário ou sistema e liste verificações executadas.",
    category: "Entrega",
    builtin: true,
  },
];

function validateText(value: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\0")) throw new PromptTemplateError(400, `${label} é inválido.`);
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) throw new PromptTemplateError(400, `${label} é obrigatório.`);
  if (trimmed.length > max) throw new PromptTemplateError(400, `${label} deve ter no máximo ${max} caracteres.`);
  return trimmed;
}

export function validatePromptInput(input: unknown, partial = false): Partial<PromptTemplateInput> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new PromptTemplateError(400, "Informe os dados do prompt em JSON.");
  const value = input as Record<string, unknown>;
  const update: Partial<PromptTemplateInput> = {};
  if (value.title !== undefined || !partial) update.title = validateText(value.title, "Título", 100);
  if (value.description !== undefined) update.description = validateText(value.description, "Descrição", 300, true);
  else if (!partial) update.description = "";
  if (value.content !== undefined || !partial) {
    const content = validateText(value.content, "Conteúdo", MAX_CONTENT_BYTES);
    if (Buffer.byteLength(content) > MAX_CONTENT_BYTES) throw new PromptTemplateError(400, "Conteúdo deve ter no máximo 20.000 bytes.");
    update.content = content;
  }
  if (value.category !== undefined) update.category = validateText(value.category, "Categoria", 50, true);
  else if (!partial) update.category = "";
  if (partial && !Object.keys(update).length) throw new PromptTemplateError(400, "Informe ao menos um campo para atualizar.");
  return update;
}

type Row = {
  id: string;
  title: string;
  description: string;
  content: string;
  category: string;
  created_at: string;
  updated_at: string;
};

const toTemplate = (row: Row): PromptTemplate => ({
  id: row.id,
  title: row.title,
  description: row.description,
  content: row.content,
  category: row.category,
  builtin: false,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** Built-in prompts plus the account's saved prompts in PostgreSQL. Built-ins are immutable. */
export class PromptTemplates {
  constructor(private readonly db: SQL, private readonly maxPerOwner = 100) {}

  async list(owner: string): Promise<PromptTemplate[]> {
    const rows = await this.db<Row[]>`SELECT id::text AS id, title, description, content, category, created_at, updated_at
      FROM harness_prompt_templates WHERE owner_id = ${owner} ORDER BY created_at DESC, id DESC`;
    return [...BUILTIN_PROMPT_TEMPLATES.map(item => ({ ...item })), ...rows.map(toTemplate)];
  }

  async create(owner: string, input: PromptTemplateInput): Promise<PromptTemplate> {
    const validated = validatePromptInput(input) as PromptTemplateInput;
    const [usage] = await this.db<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_prompt_templates WHERE owner_id = ${owner}`;
    if (usage.count >= this.maxPerOwner) throw new PromptTemplateError(409, `Você pode salvar até ${this.maxPerOwner} prompts.`);
    const [row] = await this.db<Row[]>`INSERT INTO harness_prompt_templates (owner_id, title, description, content, category)
      VALUES (${owner}, ${validated.title}, ${validated.description ?? ""}, ${validated.content}, ${validated.category ?? ""})
      RETURNING id::text AS id, title, description, content, category, created_at, updated_at`;
    return toTemplate(row!);
  }

  async update(owner: string, id: string, input: Partial<PromptTemplateInput>): Promise<PromptTemplate | undefined> {
    if (BUILTIN_PROMPT_TEMPLATES.some(item => item.id === id)) throw new PromptTemplateError(409, "Prompts embutidos são somente leitura.");
    const change = validatePromptInput(input, true);
    const [row] = await this.db<Row[]>`UPDATE harness_prompt_templates SET
        title = COALESCE(${change.title ?? null}, title),
        description = COALESCE(${change.description ?? null}, description),
        content = COALESCE(${change.content ?? null}, content),
        category = COALESCE(${change.category ?? null}, category),
        updated_at = now()
      WHERE owner_id = ${owner} AND id::text = ${id}
      RETURNING id::text AS id, title, description, content, category, created_at, updated_at`;
    return row ? toTemplate(row) : undefined;
  }

  async remove(owner: string, id: string): Promise<boolean> {
    if (BUILTIN_PROMPT_TEMPLATES.some(item => item.id === id)) throw new PromptTemplateError(409, "Prompts embutidos são somente leitura.");
    const rows = await this.db<{ id: string }[]>`DELETE FROM harness_prompt_templates WHERE owner_id = ${owner} AND id::text = ${id} RETURNING id::text AS id`;
    return rows.length > 0;
  }
}
