export type LlmCallOptions = { maxTokens?: number; timeoutMs?: number };
export type LlmFn = (prompt: string, system?: string, options?: LlmCallOptions) => Promise<string | undefined>;

/** Tokens the gateway reported; estimated from the text length when it reports none, so usage is never invisible. */
function usedTokens(usage: unknown, sent: string, received: string): number {
  const row = usage && typeof usage === "object" ? usage as Record<string, unknown> : {};
  const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  return count(row.total_tokens) || count(row.prompt_tokens) + count(row.completion_tokens)
    || Math.ceil((sent.length + received.length) / 4);
}

/** Extracts the first JSON object containing `key` (tolerates fences and surrounding prose). */
export function extractJsonObject<T = Record<string, unknown>>(text: string, key: string): T | null {
  const fenced = /```(?:json)?\s*(\{[\s\S]*\})\s*```/.exec(text)?.[1];
  const loose = text.slice(Math.max(text.indexOf("{"), 0), text.lastIndexOf("}") + 1);
  for (const candidate of [fenced, loose]) {
    if (!candidate?.includes(`"${key}"`)) continue;
    try { return JSON.parse(candidate) as T; } catch { /* Try the next candidate. */ }
  }
  return null;
}

/** OpenAI-compatible chat completions call against the account's own provider. */
export function createOpenAiCompatibleLlm(options: {
  baseUrl: string;
  headers: Record<string, string>;
  model: string;
  request?: typeof fetch;
  onUsage?: (tokens: number) => void;
}): LlmFn {
  const base = options.baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
  const request = options.request ?? fetch;
  return async (prompt, system, call = {}) => {
    try {
      const response = await request(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...options.headers },
        body: JSON.stringify({
          model: options.model,
          messages: [
            ...(system ? [{ role: "system", content: system }] : []),
            { role: "user", content: prompt },
          ],
          max_tokens: call.maxTokens ?? 1024,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(call.timeoutMs ?? 30_000),
        redirect: "error",
      });
      if (!response.ok) return undefined;
      const payload = await response.json().catch(() => null) as { choices?: { message?: { content?: unknown } }[]; usage?: unknown } | null;
      const content = payload?.choices?.[0]?.message?.content;
      options.onUsage?.(usedTokens(payload?.usage, `${system ?? ""}${prompt}`, typeof content === "string" ? content : ""));
      return typeof content === "string" ? content : undefined;
    } catch {
      return undefined;
    }
  };
}
