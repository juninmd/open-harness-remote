import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type AgentTemplateSkillRef = {
  source_url: string;
  cached_name: string;
  cached_description: string;
};

export type AgentTemplate = {
  slug: string;
  name: string;
  description: string;
  category?: string;
  icon?: string;
  accent?: string;
  instructions: string;
  skills: AgentTemplateSkillRef[];
};

export type AgentTemplateInput = {
  description?: string;
  mode?: string;
  prompt?: string;
  [key: string]: unknown;
};

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_TEMPLATE_BYTES = 128 * 1024;

function validate(template: AgentTemplate, filename: string): void {
  if (!template || typeof template !== "object" || Array.isArray(template)) throw new Error(`${filename}: template must be an object`);
  if (typeof template.slug !== "string" || !template.slug) throw new Error(`${filename}: missing slug`);
  if (!SLUG_PATTERN.test(template.slug)) throw new Error(`${filename}: slug "${template.slug}" must be lowercase kebab-case`);
  if (filename !== `${template.slug}.json`) throw new Error(`${filename}: slug "${template.slug}" does not match filename`);
  if (typeof template.name !== "string" || !template.name.trim()) throw new Error(`${filename}: missing name`);
  if (typeof template.instructions !== "string" || !template.instructions.trim()) throw new Error(`${filename}: missing instructions`);
  if (!Array.isArray(template.skills ?? [])) throw new Error(`${filename}: skills must be a list`);
  for (const [index, skill] of (template.skills ?? []).entries()) {
    if (typeof skill?.source_url !== "string" || !skill.source_url.trim()) throw new Error(`${filename}: skill[${index}] missing source_url`);
  }
}

/** Curated agent prompts bundled with the manager; no database is needed to list them. */
export class AgentTemplateRegistry {
  private readonly bySlug = new Map<string, AgentTemplate>();
  private readonly order: string[] = [];

  constructor(templatesDir: string = join(import.meta.dir, "templates")) {
    const files = readdirSync(templatesDir).filter(file => file.endsWith(".json")).sort();
    for (const file of files) {
      const raw = readFileSync(join(templatesDir, file), "utf8");
      if (Buffer.byteLength(raw) > MAX_TEMPLATE_BYTES) throw new Error(`${file}: template exceeds ${MAX_TEMPLATE_BYTES} bytes`);
      const template = JSON.parse(raw) as AgentTemplate;
      validate(template, file);
      if (this.bySlug.has(template.slug)) throw new Error(`duplicate slug: ${template.slug}`);
      this.bySlug.set(template.slug, template);
      this.order.push(template.slug);
    }
  }

  list(): AgentTemplate[] {
    return this.order.map(slug => this.bySlug.get(slug)!);
  }

  get(slug: string): AgentTemplate | undefined {
    return this.bySlug.get(slug);
  }

  size(): number {
    return this.order.length;
  }
}

/** OpenCode agent definition derived from a template, preserving the user's existing overrides. */
export function applyAgentTemplate(existing: AgentTemplateInput | undefined, template: AgentTemplate): AgentTemplateInput {
  return {
    ...existing,
    description: template.description,
    mode: typeof existing?.mode === "string" && existing.mode ? existing.mode : "subagent",
    prompt: template.instructions,
  };
}
