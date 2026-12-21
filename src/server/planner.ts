import type { LlmFn } from "./llm";

export const PLANNER_MIN_CHARS = 200;

/**
 * Expands a short goal/description into a product/feature spec using an injected
 * LLM. Returns null when the description is already long enough, the LLM is
 * unavailable, or the response is empty; planning is always best-effort.
 */
export async function expandShortDescription(
  title: string,
  description: string,
  llm: LlmFn | undefined,
  options: { minChars?: number; timeoutMs?: number } = {},
): Promise<string | null> {
  if (!llm) return null;
  const minChars = options.minChars ?? PLANNER_MIN_CHARS;
  if (description.trim().length >= minChars) return null;
  const systemPrompt = [
    "You are a product specification writer for an autonomous AI coding agent.",
    "Given a short task title and optional description, expand it into a clear, actionable product spec.",
    "",
    "Focus on:",
    "- What should be built (deliverables)",
    "- Acceptance criteria (how to verify success)",
    "- High-level technical approach",
    "- Edge cases to handle",
    "",
    "Keep the spec under 600 words. Be concrete. Do NOT include implementation code.",
    "Output only the spec document (Markdown). No preamble.",
  ].join("\n");
  const userPrompt = description.trim()
    ? `Task: ${title}\n\nContext: ${description}`
    : `Task: ${title}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = options.timeoutMs ?? 30_000;
    const result = await Promise.race([
      llm(userPrompt, systemPrompt),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), timeout); }),
    ]);
    const trimmed = result?.trim();
    return trimmed || null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
