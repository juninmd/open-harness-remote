/** OpenCode prompt endpoint accepts at most 3000 characters. */
export const MAX_SESSION_PROMPT = 3000;

/** Trims and bounds generated recovery prompts so queued automation prompts are always deliverable. */
export function fitSessionPrompt(prompt: string, limit = MAX_SESSION_PROMPT): string {
  const normalized = prompt.trim();
  if (normalized.length <= limit) return normalized;
  const marker = "\n\n[resumo truncado para caber no limite de 3000 caracteres]";
  if (limit <= marker.length) return normalized.slice(0, limit);
  return `${normalized.slice(0, limit - marker.length).trimEnd()}${marker}`;
}
