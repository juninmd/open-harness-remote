import { clientCredentialsToken, requestHeaders } from "./custom-providers";
import type { ProviderProfile } from "./providers";

export type ModelEndpoint = { baseUrl: string; model: string; headers: Record<string, string> };

/** Resolves a `provider/model` reference to an OpenAI-compatible endpoint; undefined when the account cannot use it. */
export async function resolveModelEndpoint(
  profile: ProviderProfile,
  reference: string | null | undefined,
  request: typeof fetch = fetch,
): Promise<ModelEndpoint | undefined> {
  const value = reference?.trim() ?? "";
  const slash = value.indexOf("/");
  if (slash < 1 || slash === value.length - 1) return undefined;
  const providerId = value.slice(0, slash);
  const model = value.slice(slash + 1);
  if (providerId === "litellm") {
    if (!profile.litellmBaseUrl || !profile.litellmApiKey) return undefined;
    return { baseUrl: profile.litellmBaseUrl, model, headers: { Authorization: `Bearer ${profile.litellmApiKey}` } };
  }
  if (providerId === "opencode-go") {
    if (!profile.goApiKey) return undefined;
    return { baseUrl: "https://opencode.ai/inference/go", model, headers: { Authorization: `Bearer ${profile.goApiKey}` } };
  }
  const provider = (profile.customProviders ?? []).find(item => item.id === providerId && item.enabled);
  if (!provider || (provider.auth.type !== "none" && !provider.secret)) return undefined;
  let secret = provider.secret;
  if (provider.auth.type === "oauth2" && secret) {
    try { secret = await clientCredentialsToken(provider.auth, secret, request); }
    catch { return undefined; }
  }
  return { baseUrl: provider.baseUrl, model, headers: requestHeaders(provider, secret) };
}
