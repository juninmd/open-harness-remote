export type LlmFn = (prompt: string, system?: string) => Promise<string | undefined>;

/** Extracts the first JSON object containing `key` (tolerates fences and surrounding prose). */
export function extractJsonObject<T = Record<string, unknown>>(text: string, key: string): T | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fenced = new RegExp(`\`\`\`(?:json)?\\s*(\\{[\\s\\S]*"${escaped}"[\\s\\S]*\\})\\s*\`\`\``).exec(text);
  const loose = new RegExp(`\\{[\\s\\S]*"${escaped}"[\\s\\S]*\\}`).exec(text);
  for (const candidate of [fenced?.[1], loose?.[0]]) {
    if (!candidate) continue;
    try { return JSON.parse(candidate) as T; } catch { /* Try the next candidate. */ }
  }
  return null;
}

/** OpenAI-compatible chat completions call against an account's LiteLLM gateway. */
export function createOpenAiCompatibleLlm(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  request?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
}): LlmFn {
  const base = options.baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
  const request = options.request ?? fetch;
  return async (prompt, system) => {
    try {
      const response = await request(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          model: options.model,
          messages: [
            ...(system ? [{ role: "system", content: system }] : []),
            { role: "user", content: prompt },
          ],
          max_tokens: options.maxTokens ?? 1024,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        redirect: "error",
      });
      if (!response.ok) return undefined;
      const payload = await response.json().catch(() => null) as { choices?: { message?: { content?: unknown } }[] } | null;
      const content = payload?.choices?.[0]?.message?.content;
      return typeof content === "string" ? content : undefined;
    } catch {
      return undefined;
    }
  };
}
