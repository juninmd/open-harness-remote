import type { AgentMemory } from "./memories";
import { memoryBudgetChars } from "./context-budget";
import { redactSecrets } from "./utils/secret-redactor";

export type MemorySessionContext = {
  repository?: string;
  prompt?: string;
  maxChars?: number;
};

export type MemoryInstructionSummary = {
  selectedCount: number;
  skippedCount: number;
  usedChars: number;
  budgetChars: number;
};

export type MemoryInstructionsResult = {
  instructions: string;
  summary: MemoryInstructionSummary;
};

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "da", "das", "de", "do", "dos", "e", "em",
  "for", "from", "in", "into", "is", "it", "na", "nas", "no", "nos", "o", "of", "on", "os",
  "para", "por", "que", "se", "the", "to", "um", "uma", "umas", "uns", "with", "ao", "aos",
]);

function tokensOf(value: string): string[] {
  const normalized = value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return (normalized.match(/[\p{L}\p{N}]+/gu) ?? []).filter(token => token.length >= 2 && !STOPWORDS.has(token));
}

function repositoryName(repositoryUrl: string | undefined): string {
  if (!repositoryUrl) return "";
  const path = repositoryUrl.split(/[?#]/, 1)[0] ?? "";
  const segment = path.split(/[/\\:]+/).filter(Boolean).pop() ?? "";
  return segment.replace(/\.git$/i, "");
}

function memoryTokens(memory: AgentMemory): Set<string> {
  return new Set(tokensOf([memory.title, memory.content, ...(memory.tags ?? [])].join(" ")));
}

type RankedMemory = { memory: AgentMemory; tier: number; score: number; index: number };

/** Ranks applicable memories: active repo matches first, relevant globals next, generic globals last. */
export function rankMemoriesForSession(
  memories: readonly AgentMemory[],
  context: { repository?: string; prompt?: string; normalizeRepository: (value: string) => string },
): AgentMemory[] {
  const normalizedRepo = context.repository ? context.normalizeRepository(context.repository) : undefined;
  const contextTokens = new Set([...tokensOf(repositoryName(context.repository)), ...tokensOf(context.prompt ?? "")]);
  const ranked: RankedMemory[] = [];
  memories.forEach((memory, index) => {
    if (!memory.active) return;
    const repoMatch = memory.scope === "repository"
      ? Boolean(normalizedRepo && memory.repository_url && context.normalizeRepository(memory.repository_url) === normalizedRepo)
      : false;
    if (memory.scope === "repository" && !repoMatch) return;
    const tokens = memoryTokens(memory);
    let score = 0;
    for (const token of contextTokens) if (tokens.has(token)) score += 1;
    const tier = memory.scope === "repository" ? 3 : score > 0 ? 2 : 1;
    ranked.push({ memory, tier, score, index });
  });
  ranked.sort((left, right) => right.tier - left.tier || right.score - left.score || left.index - right.index);
  return ranked.map(item => item.memory);
}

function resolveContext(
  repositoryOrContext: string | MemorySessionContext | undefined,
  limit: number | undefined,
): MemorySessionContext {
  if (typeof repositoryOrContext === "string" || repositoryOrContext === undefined) {
    return { repository: repositoryOrContext, maxChars: limit };
  }
  return { ...repositoryOrContext, maxChars: limit ?? repositoryOrContext.maxChars };
}

/** Bounded instruction block plus counts/used chars for observability and tests. */
export function buildMemoryInstructionsWithSummaryCore(
  memories: readonly AgentMemory[],
  normalizeRepository: (value: string) => string,
  repositoryOrContext?: string | MemorySessionContext,
  limit?: number,
): MemoryInstructionsResult {
  const context = resolveContext(repositoryOrContext, limit);
  const budgetChars = memoryBudgetChars(context.maxChars);
  const ranked = rankMemoriesForSession(memories, {
    repository: context.repository,
    prompt: context.prompt,
    normalizeRepository,
  });
  const header = "## Memória do agente\nUse estas memórias persistidas pelo usuário quando forem relevantes ao trabalho atual.";
  if (budgetChars < header.length) {
    return { instructions: "", summary: { selectedCount: 0, skippedCount: memories.length, usedChars: 0, budgetChars } };
  }
  const chunks: string[] = [header];
  let used = header.length;
  let selectedCount = 0;
  for (const memory of ranked) {
    const scopeLabel = memory.scope === "repository" && memory.repository_url ? ` (repositório ${memory.repository_url})` : "";
    const chunk = redactSecrets(`### ${memory.title}${scopeLabel}\n${memory.content}`);
    if (used + 2 + chunk.length > budgetChars) continue;
    chunks.push(chunk);
    used += 2 + chunk.length;
    selectedCount += 1;
  }
  if (!selectedCount) {
    return { instructions: "", summary: { selectedCount: 0, skippedCount: memories.length, usedChars: 0, budgetChars } };
  }
  const instructions = redactSecrets(chunks.join("\n\n"));
  return {
    instructions,
    summary: {
      selectedCount,
      skippedCount: memories.length - selectedCount,
      usedChars: instructions.length,
      budgetChars,
    },
  };
}
