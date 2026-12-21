import { createHash } from "node:crypto";

/**
 * Account-defined OpenAI-compatible providers (LiteLLM, vLLM, Ollama, internal
 * gateways). Each enabled provider becomes a `@ai-sdk/openai-compatible` entry
 * in the session's OpenCode config; models are addressed as `<id>/<model>`.
 *
 * Secrets never enter the config: they travel in `HARNESS_PROVIDER_<ID>_SECRET`
 * and are referenced as `{env:...}`, so they stay out of argv and disk.
 */

export type CustomProviderAuth =
  | { type: "none" }
  | { type: "bearer" }
  | { type: "header"; headerName: string; prefix?: string }
  | { type: "oauth2"; tokenUrl: string; clientId: string; scope?: string };

export type CustomProvider = {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  auth: CustomProviderAuth;
  /** Non-secret headers sent with every request (e.g. a tenant id). */
  headers: Record<string, string>;
  /** Models declared up front; `/models` discovery can add more. */
  models: string[];
  /** API key, header value or OAuth2 client secret. Never returned by the API. */
  secret?: string;
};

export type CustomProviderView = Omit<CustomProvider, "secret"> & { secretSet: boolean };
export type CustomProviderInput = Omit<CustomProvider, "id" | "secret"> & { secret?: string | null };

export class CustomProviderInputError extends Error {}

/** Ids OpenCode or the harness already use; a custom provider must not shadow them. */
export const RESERVED_PROVIDER_IDS = new Set([
  "litellm",
  "opencode",
  "opencode-go",
  "anthropic",
  "openai",
  "google",
  "github-copilot",
  "amazon-bedrock",
  "azure",
  "openrouter",
  "vertex",
]);
export const CUSTOM_PROVIDER_ID = /^[a-z][a-z0-9-]{1,31}$/;
export const MAX_CUSTOM_PROVIDERS = 20;
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

export function customProviderSecretEnv(id: string): string {
  return `HARNESS_PROVIDER_${id.toUpperCase().replace(/-/g, "_")}_SECRET`;
}

export function validCustomProviderId(id: string): boolean {
  return CUSTOM_PROVIDER_ID.test(id) && !RESERVED_PROVIDER_IDS.has(id);
}

export function assertCustomProviderId(id: string): string {
  if (!validCustomProviderId(id)) {
    throw new CustomProviderInputError("Id do provedor deve usar minúsculas, números e hífen (2–32 caracteres) e não pode ser reservado.");
  }
  return id;
}

function cleanHttpUrl(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new CustomProviderInputError(`${label} precisa ser uma URL HTTP(S) válida.`);
  }
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new CustomProviderInputError(`${label} precisa ser uma URL HTTP(S) válida.`); }
  if (!/[a-zA-Z0-9]/.test(url.hostname) || !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash) {
    throw new CustomProviderInputError(`${label} precisa usar HTTP(S) e não pode conter credenciais, query ou fragmento.`);
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

function parseHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CustomProviderInputError("Os headers extras precisam ser um objeto de nome para valor.");
  }
  const entries = Object.entries(value);
  if (entries.length > 30) throw new CustomProviderInputError("Informe no máximo 30 headers extras.");
  const headers: Record<string, string> = {};
  for (const [name, headerValue] of entries) {
    if (!HEADER_NAME.test(name)) throw new CustomProviderInputError("Nome de header inválido.");
    if (typeof headerValue !== "string" || headerValue.length > 1024 || /[\r\n\0]/.test(headerValue)) {
      throw new CustomProviderInputError("Valor de header inválido.");
    }
    headers[name] = headerValue;
  }
  return headers;
}

function parseAuth(value: unknown): CustomProviderAuth {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CustomProviderInputError("Informe o tipo de autenticação do provedor.");
  }
  const auth = value as Record<string, unknown>;
  if (auth.type === "none") return { type: "none" };
  if (auth.type === "bearer") return { type: "bearer" };
  if (auth.type === "header") {
    if (typeof auth.headerName !== "string" || !HEADER_NAME.test(auth.headerName.trim())) {
      throw new CustomProviderInputError("Informe um nome de header válido para a autenticação.");
    }
    if (auth.prefix !== undefined && (typeof auth.prefix !== "string" || auth.prefix.length > 32 || /[\r\n\0]/.test(auth.prefix))) {
      throw new CustomProviderInputError("O prefixo do header deve ter até 32 caracteres.");
    }
    const prefix = typeof auth.prefix === "string" && auth.prefix ? auth.prefix : undefined;
    return { type: "header", headerName: auth.headerName.trim(), ...(prefix ? { prefix } : {}) };
  }
  if (auth.type === "oauth2") {
    if (typeof auth.clientId !== "string" || !auth.clientId.trim() || auth.clientId.trim().length > 256) {
      throw new CustomProviderInputError("Informe o client id OAuth2.");
    }
    if (auth.scope !== undefined && (typeof auth.scope !== "string" || auth.scope.trim().length > 512)) {
      throw new CustomProviderInputError("O escopo OAuth2 deve ter até 512 caracteres.");
    }
    const scope = typeof auth.scope === "string" && auth.scope.trim() ? auth.scope.trim() : undefined;
    return {
      type: "oauth2",
      tokenUrl: cleanHttpUrl(auth.tokenUrl, "A URL do token OAuth2", 512),
      clientId: auth.clientId.trim(),
      ...(scope ? { scope } : {}),
    };
  }
  throw new CustomProviderInputError("Tipo de autenticação do provedor inválido.");
}

export function validateCustomProviderInput(input: unknown): CustomProviderInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CustomProviderInputError("Configuração do provedor customizado inválida.");
  }
  const value = input as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name || name.length > 64 || /[\0-\x1f]/.test(name)) {
    throw new CustomProviderInputError("O nome do provedor deve ter entre 1 e 64 caracteres.");
  }
  let secret: string | null | undefined;
  if (value.secret !== undefined) {
    if (value.secret === null) secret = null;
    else if (typeof value.secret !== "string" || value.secret.length > 8192 || value.secret.includes("\0")) {
      throw new CustomProviderInputError("O segredo do provedor deve ser texto de até 8192 caracteres.");
    } else secret = value.secret;
  }
  const modelsRaw = value.models === undefined ? [] : value.models;
  if (!Array.isArray(modelsRaw) || modelsRaw.length > 200) {
    throw new CustomProviderInputError("Informe até 200 IDs de modelo do provedor.");
  }
  const models = [...new Set(modelsRaw.map(model => {
    if (typeof model !== "string") throw new CustomProviderInputError("Informe IDs de modelo válidos.");
    const id = model.trim();
    if (!id) return "";
    if (id.length > 200 || !MODEL_ID.test(id) || id.includes("..")) {
      throw new CustomProviderInputError("Informe IDs de modelo válidos (letras, números e . _ : / -).");
    }
    return id;
  }).filter(Boolean))];
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    throw new CustomProviderInputError("A opção ativo precisa ser booleana.");
  }
  return {
    name,
    baseUrl: cleanHttpUrl(value.baseUrl, "A URL base do provedor", 512),
    enabled: value.enabled !== false,
    auth: parseAuth(value.auth),
    headers: parseHeaders(value.headers),
    models,
    ...(secret !== undefined ? { secret } : {}),
  };
}

export function customProviderView(provider: CustomProvider): CustomProviderView {
  const { secret, ...rest } = provider;
  return { ...rest, secretSet: Boolean(secret) };
}

/** Headers for a direct request (connection test / model discovery). */
export function requestHeaders(provider: CustomProvider, secret?: string): Record<string, string> {
  const headers: Record<string, string> = { ...provider.headers };
  if (!secret) return headers;
  if (provider.auth.type === "header") headers[provider.auth.headerName] = `${provider.auth.prefix ?? ""}${secret}`;
  else if (provider.auth.type === "bearer" || provider.auth.type === "oauth2") headers.Authorization = `Bearer ${secret}`;
  return headers;
}

/** The OpenCode `provider.<id>` entry; secrets are `{env:...}` references. */
export function customProviderConfig(provider: CustomProvider, models: string[], hasSecret: boolean) {
  const ref = `{env:${customProviderSecretEnv(provider.id)}}`;
  const options: Record<string, unknown> = { baseURL: provider.baseUrl.trim().replace(/\/+$/, "") };
  const headers: Record<string, string> = { ...provider.headers };
  if (hasSecret && provider.auth.type === "header") {
    headers[provider.auth.headerName] = `${provider.auth.prefix ?? ""}${ref}`;
  } else if (hasSecret && (provider.auth.type === "bearer" || provider.auth.type === "oauth2")) {
    options.apiKey = ref;
  }
  if (Object.keys(headers).length > 0) options.headers = headers;
  return {
    npm: "@ai-sdk/openai-compatible",
    name: provider.name,
    options,
    models: Object.fromEntries([...new Set(models.filter(Boolean))].map(id => [id, { name: id }])),
  };
}

type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();

function tokenCacheKey(auth: Extract<CustomProviderAuth, { type: "oauth2" }>, secret: string) {
  const digest = createHash("sha256").update(secret).digest("hex");
  return `${auth.tokenUrl}|${auth.clientId}|${auth.scope ?? ""}|${digest}`;
}

/** OAuth2 client-credentials grant, cached until a minute before expiry. */
export async function clientCredentialsToken(
  auth: Extract<CustomProviderAuth, { type: "oauth2" }>,
  secret: string,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<string> {
  const key = tokenCacheKey(auth, secret);
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt - 60_000 > now) return cached.token;
  const params = new URLSearchParams({ grant_type: "client_credentials", client_id: auth.clientId, client_secret: secret });
  if (auth.scope) params.set("scope", auth.scope);
  const response = await fetchImpl(auth.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: params,
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  }).catch(() => { throw new Error("Não foi possível conectar ao endpoint de token OAuth2."); });
  const payload = await response.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!response.ok || !payload || typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error(`O endpoint de token OAuth2 respondeu HTTP ${response.status}.`);
  }
  const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0
    ? payload.expires_in : 300;
  tokenCache.set(key, { token: payload.access_token, expiresAt: now + expiresIn * 1000 });
  if (tokenCache.size > 200) tokenCache.delete(tokenCache.keys().next().value as string);
  return payload.access_token;
}

/** Test hook: forget cached OAuth2 tokens. */
export function resetCustomProviderTokenCache() { tokenCache.clear(); }

async function runtimeSecret(provider: CustomProvider, fetchImpl: typeof fetch, now?: number): Promise<string | undefined> {
  if (provider.auth.type === "none" || !provider.secret) return undefined;
  if (provider.auth.type === "oauth2") return clientCredentialsToken(provider.auth, provider.secret, fetchImpl, now);
  return provider.secret;
}

export async function listProviderModels(
  provider: CustomProvider,
  secret: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const response = await fetchImpl(`${provider.baseUrl.trim().replace(/\/+$/, "")}/models`, {
    headers: { Accept: "application/json", ...requestHeaders(provider, secret) },
    signal: AbortSignal.timeout(5_000),
    redirect: "error",
  }).catch(() => { throw new Error("Não foi possível conectar ao provedor para listar modelos."); });
  if (!response.ok) throw new Error(`O provedor respondeu HTTP ${response.status} ao listar modelos.`);
  const payload = await response.json().catch(() => null) as { data?: unknown } | null;
  const rows = payload && typeof payload.data === "object" && Array.isArray(payload.data) ? payload.data : [];
  const models = rows.flatMap(row => {
    if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string") return [];
    const id = row.id.trim();
    return MODEL_ID.test(id) && !id.includes("..") ? [id] : [];
  });
  return [...new Set(models)].sort();
}

/** Provider entries + env vars for every enabled custom provider. */
export async function resolveCustomProviders(
  providers: CustomProvider[],
  options: { discoverModels?: boolean; model?: string; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<{ config: Record<string, unknown>; env: Record<string, string> }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config: Record<string, unknown> = {};
  const env: Record<string, string> = {};
  await Promise.all(providers
    .filter(provider => provider.enabled && validCustomProviderId(provider.id))
    .map(async provider => {
      const secret = await runtimeSecret(provider, fetchImpl, options.now).catch((failure: unknown) => {
        console.warn(`[providers] ${provider.id}: ${failure instanceof Error ? failure.message : "falha ao obter token"}`);
        return undefined;
      });
      const models = [...provider.models];
      const prefix = `${provider.id}/`;
      if (options.model?.startsWith(prefix)) {
        const model = options.model.slice(prefix.length).split("#")[0];
        if (model) models.push(model);
      }
      if (options.discoverModels) models.push(...(await listProviderModels(provider, secret, fetchImpl).catch(() => [])));
      if (secret) env[customProviderSecretEnv(provider.id)] = secret;
      config[provider.id] = customProviderConfig(provider, models, Boolean(secret));
    }));
  return { config, env };
}
