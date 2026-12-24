export const DEFAULT_MEMORY_BUDGET_CHARS = 4_000;
export const DEFAULT_CONTEXT_BUDGET_CHARS = 12_000;

function normalizeBudget(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : fallback;
}

function envBudget(name: string, fallback: number): number {
  return normalizeBudget(process.env[name], fallback);
}

export function memoryBudgetChars(explicit?: number): number {
  return explicit !== undefined ? normalizeBudget(explicit, DEFAULT_MEMORY_BUDGET_CHARS) : envBudget("HARNESS_MEMORY_BUDGET_CHARS", DEFAULT_MEMORY_BUDGET_CHARS);
}

export function contextBudgetChars(explicit?: number): number {
  return explicit !== undefined ? normalizeBudget(explicit, DEFAULT_CONTEXT_BUDGET_CHARS) : envBudget("HARNESS_CONTEXT_BUDGET_CHARS", DEFAULT_CONTEXT_BUDGET_CHARS);
}

/** Trims on a paragraph or line boundary and appends a concise marker; the result never exceeds the budget. */
export function truncateContextOnBoundary(text: string, budgetChars: number): { text: string; truncated: boolean } {
  const budget = normalizeBudget(budgetChars, DEFAULT_CONTEXT_BUDGET_CHARS);
  if (text.length <= budget) return { text, truncated: false };
  if (budget === 0) return { text: "", truncated: true };
  const marker = `\n\n[Contexto truncado para respeitar o orçamento de ${budget} caracteres.]`;
  if (marker.length >= budget) return { text: text.slice(0, budget), truncated: true };
  const limit = budget - marker.length;
  let cut = text.slice(0, limit);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const section = cut.lastIndexOf("\n\n");
  if (section > 0) cut = cut.slice(0, section);
  else {
    const line = cut.lastIndexOf("\n");
    if (line > 0) cut = cut.slice(0, line);
  }
  cut = cut.replace(/\s+$/u, "");
  return { text: `${cut}${marker}`, truncated: true };
}

export type SessionInstructionsSummary = {
  usedChars: number;
  budgetChars: number;
  truncated: boolean;
};

export type SessionInstructionsResult = {
  instructions: string;
  summary: SessionInstructionsSummary;
};

/** Combines global and memory instructions under one strict budget, keeping the higher-priority text first. */
export function composeSessionInstructions(
  globalInstructions: string | undefined,
  memoryInstructions: string | undefined,
  options: { maxChars?: number } = {},
): SessionInstructionsResult {
  const combined = [globalInstructions?.trim(), memoryInstructions?.trim()].filter(Boolean).join("\n\n");
  const budgetChars = contextBudgetChars(options.maxChars);
  const { text, truncated } = truncateContextOnBoundary(combined, budgetChars);
  return { instructions: text, summary: { usedChars: text.length, budgetChars, truncated } };
}
