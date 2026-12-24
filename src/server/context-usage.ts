export type ContextTokenBreakdown = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  turns: number;
};

type TokenMessage = {
  info?: { role?: string; tokens?: Record<string, unknown> };
};

const numeric = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Sums token counters from the messages already fetched by the context endpoint. */
export function contextTokenBreakdown(messages: readonly TokenMessage[]): ContextTokenBreakdown | undefined {
  let input = 0;
  let output = 0;
  let reasoning = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let turns = 0;
  for (const message of messages) {
    if (message?.info?.role !== "assistant") continue;
    const tokens = message.info.tokens;
    if (!tokens || typeof tokens !== "object") continue;
    const cache = tokens.cache && typeof tokens.cache === "object" ? tokens.cache as Record<string, unknown> : {};
    input += numeric(tokens.input);
    output += numeric(tokens.output);
    reasoning += numeric(tokens.reasoning);
    cacheRead += numeric(cache.read ?? tokens.cacheRead);
    cacheWrite += numeric(cache.write ?? tokens.cacheWrite);
    turns += 1;
  }
  if (!turns) return undefined;
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: input + output + reasoning + cacheRead + cacheWrite,
    turns,
  };
}
