import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { SQL } from "bun";
import { SKILLS_DIR, skillRepositoriesEnv, splitSkillSources } from "./skill-sources";
import { GithubAppError, needsRefresh, type GithubApp, type GithubAppGrant } from "./github-app";
import { configListProblem, withGlobalInstructions } from "./opencode-config";
import { composeSessionInstructions } from "./context-budget";
import { gitlabProjectPath } from "./git-paths";
import { IssueClient, type IssueCredentials, type LabelSpec, type ListIssuesOptions, type RepositoryIssue } from "./issues";
import type { McpCatalogItem, McpPolicy } from "./mcp-catalog";
import { context7Server, defaultGitlabBaseUrl, harnessServer, playwrightServer, resolveMcpServers, validToken } from "./mcp-policy";
import {
  CustomProviderInputError,
  MAX_CUSTOM_PROVIDERS,
  assertCustomProviderId,
  clientCredentialsToken,
  customProviderView,
  listProviderModels,
  resolveCustomProviders,
  validateCustomProviderInput,
  type CustomProvider,
  type CustomProviderInput,
  type CustomProviderView,
} from "./custom-providers";
import { isValidTelegramChatId, isValidTelegramToken } from "./telegram";
import { gitHubTokenStatus, gitLabTokenStatus, type TokenStatus } from "./security/token-health";
import { registerSecretSource } from "./utils/secret-redactor";

export const permissionModes = ["default", "ask", "readonly", "full", "auto"] as const;
export type PermissionMode = (typeof permissionModes)[number];

/** OpenCode 2.x permission rules (ordered; the last matching rule wins). User rules are appended after these. */
export function permissionRules(mode: PermissionMode | undefined): { action: string; resource: string; effect: "allow" | "ask" | "deny" }[] {
  switch (mode) {
    case "ask": return [{ action: "shell", resource: "*", effect: "ask" }, { action: "edit", resource: "*", effect: "ask" }];
    case "readonly": return [{ action: "shell", resource: "*", effect: "ask" }, { action: "edit", resource: "*", effect: "deny" }];
    case "full": return [{ action: "*", resource: "*", effect: "allow" }];
    // Auto asks OpenCode first; the manager classifies and replies allow/deny, leaving ask for the user.
    case "auto": return [{ action: "shell", resource: "*", effect: "ask" }, { action: "edit", resource: "*", effect: "ask" }];
    default: return [];
  }
}

export type ProviderProfile = {
  openCodeConfig?: Record<string, unknown>;
  globalInstructions?: string;
  hookPlugin?: string;
  goApiKey?: string;
  githubToken?: string;
  /** Present when githubToken is a GitHub App user token: it expires, so the refresh token renews it. */
  githubApp?: { refreshToken: string; expiresAt: number; refreshExpiresAt?: number };
  gitlabBaseUrl?: string;
  gitlabToken?: string;
  litellmBaseUrl?: string;
  litellmApiKey?: string;
  litellmModels: string[];
  customProviders?: CustomProvider[];
  defaultModel?: string;
  appTheme?: "auto" | "dark" | "light" | "midnight" | "forest";
  permissionMode?: PermissionMode;
  /** Optional model reference (`provider/model`) for the auto permission classifier. */
  autoPermissionModel?: string;
  /** Per-user keys for catalog MCP servers, by catalog id. */
  mcpTokens?: Record<string, string>;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramEnabled?: boolean;
};

export type ProviderUpdate = {
  openCodeConfig?: Record<string, unknown>;
  globalInstructions?: string;
  hookPlugin?: string;
  clearHookPlugin?: boolean;
  goApiKey?: string;
  githubToken?: string;
  gitlabBaseUrl?: string;
  gitlabToken?: string;
  clearGithubToken?: boolean;
  clearGitlabToken?: boolean;
  clearGoApiKey?: boolean;
  litellmBaseUrl?: string;
  litellmApiKey?: string;
  clearLiteLLMApiKey?: boolean;
  litellmModels?: string[];
  defaultModel?: string;
  appTheme?: "auto" | "dark" | "light" | "midnight" | "forest";
  permissionMode?: PermissionMode;
  autoPermissionModel?: string;
  /** Catalog id to key; an empty string removes the stored key. */
  mcpTokens?: Record<string, string>;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramEnabled?: boolean;
  clearTelegramBotToken?: boolean;
};

export type RunnerProvider = { env: Record<string, string> };
export type RunnerContext = { prompt?: string; maxChars?: number };
export type GoUsageMeter = { status: "ok" | "rate-limited"; percent: number; resetsAt: string };
export type GithubPullRequestStatus = {
  state: "open" | "closed" | "merged";
  checks: "success" | "failure" | "pending" | "none" | "unavailable";
  passed: number;
  total: number;
  title: string;
  url: string;
  headSha: string;
};

export class ProviderSettingsInputError extends Error {}
export class ProviderRequestError extends Error {}
export class ProviderConfigurationError extends Error {}

const blank = (): ProviderProfile => ({ litellmModels: [] });
const defaultKey = (profile: ProviderProfile) => profile.defaultModel?.trim() || undefined;
const modelIdPattern = /^[a-zA-Z0-9._:/-]{1,200}$/;

/** `<provider>/<model>`: a built-in provider or an account-defined custom provider id. */
export function validModelReference(value: string): boolean {
  if (value.length > 240) return false;
  const slash = value.indexOf("/");
  if (slash < 1) return false;
  const provider = value.slice(0, slash);
  const model = value.slice(slash + 1);
  return /^[a-z][a-z0-9-]{1,31}$/.test(provider) && modelIdPattern.test(model) && !model.includes("..");
}

function customProviderInputError(failure: unknown) {
  return failure instanceof CustomProviderInputError
    ? new ProviderSettingsInputError(failure.message)
    : failure;
}
function withBuiltinMcp(config: Record<string, unknown> = {}, agentPullRequests = false) {
  const mcp = config.mcp && typeof config.mcp === "object" && !Array.isArray(config.mcp) ? config.mcp as Record<string, unknown> : {};
  const servers = mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers) ? mcp.servers as Record<string, unknown> : {};
  return { ...config, mcp: { ...mcp, servers: { context7: context7Server, playwright: playwrightServer, ...(agentPullRequests ? { harness: harnessServer } : {}), ...servers } } };
}

function cipherKey(secret: string) {
  if (Buffer.byteLength(secret) < 32) throw new Error("Provider credential encryption is not configured.");
  return createHmac("sha256", secret).update("harness-remote/provider-settings/v1").digest();
}

function cleanBaseUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new ProviderSettingsInputError("Informe uma URL LiteLLM válida."); }
  if (!/[a-zA-Z0-9]/.test(url.hostname) || !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash) {
    throw new ProviderSettingsInputError("A URL do LiteLLM precisa usar HTTP(S) e não pode conter credenciais, query ou fragmento.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
  return url.toString().replace(/\/$/, "");
}

function cleanGitlabBaseUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new ProviderSettingsInputError("Informe o domínio GitLab válido, por exemplo https://gitlab.com."); }
  if (!/[a-zA-Z0-9]/.test(url.hostname) || url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    /\/(?:api\/v4)\/?$/i.test(url.pathname)) {
    throw new ProviderSettingsInputError("O GitLab precisa usar uma URL HTTPS sem credenciais, query, fragmento ou sufixo /api/v4.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

function validBranch(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._/-]{1,200}$/.test(value) && !value.split("/").some(part => part === ".." || part === ".");
}

export function validateProviderUpdate(input: unknown): ProviderUpdate {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ProviderSettingsInputError("Configuração de providers inválida.");
  const value = input as Record<string, unknown>;
  const update: ProviderUpdate = {};
  if (value.globalInstructions !== undefined) {
    if (typeof value.globalInstructions !== "string" || value.globalInstructions.includes("\0") || Buffer.byteLength(value.globalInstructions) > 20000) {
      throw new ProviderSettingsInputError("As instruções globais devem ter no máximo 20 KiB.");
    }
    update.globalInstructions = value.globalInstructions;
  }
  if (value.hookPlugin !== undefined) {
    if (typeof value.hookPlugin !== "string" || value.hookPlugin.includes("\0") || Buffer.byteLength(value.hookPlugin) > 16384) {
      throw new ProviderSettingsInputError("O plugin de hooks deve ter no máximo 16 KiB.");
    }
    update.hookPlugin = value.hookPlugin;
  }
  if (value.clearHookPlugin !== undefined) {
    if (typeof value.clearHookPlugin !== "boolean") throw new ProviderSettingsInputError("A opção para remover o plugin de hooks precisa ser booleana.");
    update.clearHookPlugin = value.clearHookPlugin;
  }
  if (value.openCodeConfig !== undefined) {
    if (typeof value.openCodeConfig !== "string" || Buffer.byteLength(value.openCodeConfig) > 16384) {
      throw new ProviderSettingsInputError("A configuração OpenCode deve ser JSON de até 16 KiB.");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(value.openCodeConfig); }
    catch { throw new ProviderSettingsInputError("A configuração OpenCode contém JSON inválido."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ProviderSettingsInputError("A configuração OpenCode deve ser um objeto JSON.");
    }
    if (JSON.stringify(parsed).includes("\0")) throw new ProviderSettingsInputError("A configuração OpenCode não pode conter bytes nulos.");
    const validateSecretReferences = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.every(validateSecretReferences);
      if (!node || typeof node !== "object") return true;
      return Object.entries(node).every(([key, child]) => {
        if (/(api.?key|token|secret|password|authorization|credential)/i.test(key)) {
          return typeof child === "string" && /^\{(?:env|file):[^{}]+\}$/.test(child);
        }
        return validateSecretReferences(child);
      });
    };
    if (!validateSecretReferences(parsed)) {
      throw new ProviderSettingsInputError("Segredos do OpenCode devem usar referências `{env:VARIAVEL}` ou `{file:caminho}`.");
    }
    const config = parsed as Record<string, unknown>;
    const listProblem = configListProblem(config);
    if (listProblem) throw new ProviderSettingsInputError(listProblem);
    const lsp = config.lsp;
    if (lsp !== undefined && typeof lsp !== "boolean") {
      const valid = lsp && typeof lsp === "object" && !Array.isArray(lsp)
        && Object.values(lsp).every(entry => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
          const { command, extensions, disabled, env, initialization } = entry;
          if (disabled !== undefined && typeof disabled !== "boolean") return false;
          if (disabled === true && command === undefined) return true;
          return Array.isArray(command) && command.length > 0 && command.every(item => typeof item === "string")
            && (extensions === undefined || Array.isArray(extensions) && extensions.every(item => typeof item === "string"))
            && (env === undefined || env && typeof env === "object" && !Array.isArray(env)
              && Object.values(env).every(item => typeof item === "string"))
            && (initialization === undefined || initialization && typeof initialization === "object" && !Array.isArray(initialization));
        });
      if (!valid) throw new ProviderSettingsInputError("Informe true, false ou servidores LSP com comando e extensões válidos.");
    }
    update.openCodeConfig = config;
  }
  for (const field of ["goApiKey", "githubToken", "gitlabToken", "litellmApiKey"] as const) {
    if (value[field] !== undefined) {
      if (typeof value[field] !== "string" || value[field].trim().length > 4096) throw new ProviderSettingsInputError("A chave do provider excede 4096 caracteres.");
      update[field] = value[field].trim();
    }
  }
  for (const field of ["clearGoApiKey", "clearGithubToken", "clearGitlabToken", "clearLiteLLMApiKey"] as const) {
    if (value[field] !== undefined) {
      if (typeof value[field] !== "boolean") throw new ProviderSettingsInputError("A opção para remover a chave precisa ser booleana.");
      update[field] = value[field];
    }
  }
  if (value.gitlabBaseUrl !== undefined) {
    if (typeof value.gitlabBaseUrl !== "string" || value.gitlabBaseUrl.length > 2048) throw new ProviderSettingsInputError("Informe o domínio GitLab válido.");
    update.gitlabBaseUrl = value.gitlabBaseUrl.trim() ? cleanGitlabBaseUrl(value.gitlabBaseUrl) : defaultGitlabBaseUrl;
  }
  if (value.litellmBaseUrl !== undefined) {
    if (typeof value.litellmBaseUrl !== "string" || value.litellmBaseUrl.length > 2048) throw new ProviderSettingsInputError("Informe uma URL LiteLLM válida.");
    update.litellmBaseUrl = value.litellmBaseUrl.trim() ? cleanBaseUrl(value.litellmBaseUrl) : "";
  }
  if (value.litellmModels !== undefined) {
    if (!Array.isArray(value.litellmModels) || value.litellmModels.length > 100 ||
      value.litellmModels.some(model => typeof model !== "string" || model.length > 200 || !/^[a-zA-Z0-9._:/-]+$/.test(model))) {
      throw new ProviderSettingsInputError("Informe até 100 IDs de modelo LiteLLM válidos.");
    }
    update.litellmModels = [...new Set((value.litellmModels as string[]).map(model => model.trim()).filter(Boolean))];
  }
  if (value.defaultModel !== undefined) {
    if (typeof value.defaultModel !== "string" || value.defaultModel.length > 240 ||
      (value.defaultModel.trim() !== "" && !validModelReference(value.defaultModel.trim()))) {
      throw new ProviderSettingsInputError("O modelo padrão deve usar `<provedor>/<modelo>`, por exemplo `opencode-go/<modelo>`, `litellm/<modelo>` ou `<provedor-customizado>/<modelo>`.");
    }
    update.defaultModel = value.defaultModel.trim();
  }
  if (value.appTheme !== undefined) {
    if (!["auto", "dark", "light", "midnight", "forest"].includes(String(value.appTheme))) throw new ProviderSettingsInputError("Escolha uma skin válida para a interface.");
    update.appTheme = value.appTheme as ProviderUpdate["appTheme"];
  }
  if (value.permissionMode !== undefined) {
    if (!(permissionModes as readonly string[]).includes(String(value.permissionMode))) throw new ProviderSettingsInputError("Escolha um modo de permissão válido.");
    update.permissionMode = value.permissionMode as PermissionMode;
  }
  if (value.autoPermissionModel !== undefined) {
    if (typeof value.autoPermissionModel !== "string" || value.autoPermissionModel.length > 240 ||
      (value.autoPermissionModel.trim() !== "" && !validModelReference(value.autoPermissionModel.trim()))) {
      throw new ProviderSettingsInputError("O modelo do classificador automático deve usar `<provedor>/<modelo>`.");
    }
    update.autoPermissionModel = value.autoPermissionModel.trim();
  }
  if (value.mcpTokens !== undefined) {
    const tokens = value.mcpTokens;
    const entries = tokens && typeof tokens === "object" && !Array.isArray(tokens) ? Object.entries(tokens) : undefined;
    if (!entries || entries.length > 30 || entries.some(([id, token]) => !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || (token !== "" && !validToken(token)))) {
      throw new ProviderSettingsInputError("As chaves de MCP devem ser texto sem espaços, de até 4096 caracteres.");
    }
    update.mcpTokens = Object.fromEntries(entries) as Record<string, string>;
  }
  if (value.telegramBotToken !== undefined) {
    if (typeof value.telegramBotToken !== "string") throw new ProviderSettingsInputError("O token do bot Telegram é inválido.");
    const token = value.telegramBotToken.trim();
    if (token && !isValidTelegramToken(token)) throw new ProviderSettingsInputError("Informe um token de bot do Telegram válido (sem espaços).");
    update.telegramBotToken = token;
  }
  if (value.clearTelegramBotToken !== undefined) {
    if (typeof value.clearTelegramBotToken !== "boolean") throw new ProviderSettingsInputError("A opção para remover o token do Telegram precisa ser booleana.");
    update.clearTelegramBotToken = value.clearTelegramBotToken;
  }
  if (value.telegramChatId !== undefined) {
    if (typeof value.telegramChatId !== "string") throw new ProviderSettingsInputError("O chat ID do Telegram é inválido.");
    const chatId = value.telegramChatId.trim();
    if (chatId && !isValidTelegramChatId(chatId)) throw new ProviderSettingsInputError("Informe um chat ID numérico ou @canal do Telegram válido.");
    update.telegramChatId = chatId;
  }
  if (value.telegramEnabled !== undefined) {
    if (typeof value.telegramEnabled !== "boolean") throw new ProviderSettingsInputError("A preferência de avisos do Telegram precisa ser booleana.");
    update.telegramEnabled = value.telegramEnabled;
  }
  return update;
}

export type MemoryInstructionsSource = { instructionsFor(owner: string, repositoryUrl?: string, context?: { prompt?: string }): Promise<string> };

export class ProviderSettings {
  private readonly key?: Buffer;
  private readonly knownSecrets = new Set<string>();
  private readonly issues: IssueClient;
  /** Set when a company MCP catalog is configured: it decides which servers pods get and supplies their keys. */
  mcp?: { policy: McpPolicy; items: () => Promise<McpCatalogItem[]> };
  /** Optional agent-memory source appended to the global instructions of new/resumed sessions. */
  memories?: MemoryInstructionsSource;

  constructor(private readonly db: SQL, encryptionSecret: string, private readonly request: typeof fetch = fetch, private readonly githubApp?: Pick<GithubApp, "refresh" | "repositories">, private readonly agentPullRequests = false) {
    if (Buffer.byteLength(encryptionSecret) >= 32) this.key = cipherKey(encryptionSecret);
    registerSecretSource(() => this.knownSecrets);
    this.issues = new IssueClient(request);
  }

  /** Remembers the decrypted credentials so logs, transcripts and SSE can scrub them. */
  private rememberSecrets(profile: ProviderProfile) {
    const add = (value: string | undefined) => {
      if (value && value.length >= 8) this.knownSecrets.add(value);
    };
    add(profile.goApiKey);
    add(profile.githubToken);
    add(profile.gitlabToken);
    add(profile.litellmApiKey);
    add(profile.githubApp?.refreshToken);
    for (const token of Object.values(profile.mcpTokens ?? {})) add(token);
    // Keep memory bounded in a long-lived process serving many accounts.
    if (this.knownSecrets.size > 10_000) {
      for (const value of [...this.knownSecrets].slice(0, this.knownSecrets.size - 10_000)) this.knownSecrets.delete(value);
    }
  }

  async read(owner: string, db: SQL = this.db): Promise<ProviderProfile> {
    const [row] = await db<{ ciphertext: Buffer; iv: Buffer; auth_tag: Buffer }[]>`
      SELECT ciphertext, iv, auth_tag FROM harness_provider_settings WHERE owner_id = ${owner}`;
    if (!row) return blank();
    if (!this.key) throw new ProviderConfigurationError("O servidor ainda não está configurado para armazenar credenciais de providers.");
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, row.iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(`owner:${owner}:provider-settings:v1`));
      decipher.setAuthTag(row.auth_tag);
      const plaintext = Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(plaintext) as ProviderProfile;
      if (!Array.isArray(parsed.litellmModels)) throw new Error("Invalid stored provider profile");
      if (parsed.customProviders !== undefined && !Array.isArray(parsed.customProviders)) throw new Error("Invalid stored provider profile");
      this.rememberSecrets(parsed);
      return parsed;
    } catch {
      throw new Error("As configurações cifradas dos providers não puderam ser lidas. Salve as chaves novamente.");
    }
  }

  private async write(owner: string, profile: ProviderProfile, db: SQL = this.db) {
    if (!this.key) throw new ProviderConfigurationError("O servidor ainda não está configurado para armazenar credenciais de providers.");
    this.rememberSecrets(profile);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(`owner:${owner}:provider-settings:v1`));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(profile), "utf8"), cipher.final()]);
    await db`INSERT INTO harness_provider_settings (owner_id, ciphertext, iv, auth_tag)
      VALUES (${owner}, ${ciphertext}, ${iv}, ${cipher.getAuthTag()})
      ON CONFLICT (owner_id) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv,
        auth_tag = EXCLUDED.auth_tag, updated_at = now()`;
  }

  async update(owner: string, update: ProviderUpdate): Promise<ProviderProfile> {
    const profile = await this.read(owner);
    if (update.openCodeConfig !== undefined) profile.openCodeConfig = update.openCodeConfig;
    if (update.globalInstructions !== undefined) profile.globalInstructions = update.globalInstructions || undefined;
    if (update.hookPlugin !== undefined) profile.hookPlugin = update.hookPlugin.trim() || undefined;
    if (update.clearHookPlugin) delete profile.hookPlugin;
    if (update.goApiKey !== undefined && update.goApiKey) profile.goApiKey = update.goApiKey;
    if (update.githubToken !== undefined && update.githubToken) { profile.githubToken = update.githubToken; delete profile.githubApp; }
    if (update.gitlabBaseUrl !== undefined) profile.gitlabBaseUrl = update.gitlabBaseUrl === defaultGitlabBaseUrl ? undefined : update.gitlabBaseUrl;
    if (update.gitlabToken !== undefined && update.gitlabToken) profile.gitlabToken = update.gitlabToken;
    if (update.clearGoApiKey) delete profile.goApiKey;
    if (update.clearGithubToken) { delete profile.githubToken; delete profile.githubApp; }
    if (update.clearGitlabToken) delete profile.gitlabToken;
    if (update.litellmBaseUrl !== undefined) profile.litellmBaseUrl = update.litellmBaseUrl || undefined;
    if (update.litellmApiKey !== undefined && update.litellmApiKey) profile.litellmApiKey = update.litellmApiKey;
    if (update.clearLiteLLMApiKey) delete profile.litellmApiKey;
    if (update.litellmModels !== undefined) profile.litellmModels = update.litellmModels;
    if (update.defaultModel !== undefined) profile.defaultModel = update.defaultModel || undefined;
    if (update.appTheme !== undefined) profile.appTheme = update.appTheme;
    if (update.permissionMode !== undefined) profile.permissionMode = update.permissionMode === "default" ? undefined : update.permissionMode;
    if (update.autoPermissionModel !== undefined) profile.autoPermissionModel = update.autoPermissionModel || undefined;
    if (update.mcpTokens !== undefined) {
      const tokens = { ...profile.mcpTokens };
      for (const [id, token] of Object.entries(update.mcpTokens)) { if (token) tokens[id] = token; else delete tokens[id]; }
      profile.mcpTokens = Object.keys(tokens).length ? tokens : undefined;
    }
    if (update.telegramBotToken) profile.telegramBotToken = update.telegramBotToken;
    if (update.clearTelegramBotToken) delete profile.telegramBotToken;
    if (update.telegramChatId !== undefined) profile.telegramChatId = update.telegramChatId || undefined;
    if (update.telegramEnabled !== undefined) profile.telegramEnabled = update.telegramEnabled;
    if (profile.defaultModel) this.validateModelForProfile(profile, profile.defaultModel);
    await this.write(owner, profile);
    return profile;
  }

  private validateModelForProfile(profile: ProviderProfile, model: string) {
    if (!validModelReference(model)) {
      throw new ProviderSettingsInputError("O modelo padrão deve usar `<provedor>/<modelo>`.");
    }
    const providerId = model.slice(0, model.indexOf("/"));
    if (providerId === "litellm") {
      if (profile.litellmModels.length && !profile.litellmModels.includes(model.slice("litellm/".length))) {
        throw new ProviderSettingsInputError("O modelo LiteLLM padrão precisa estar na lista configurada.");
      }
      if (!profile.litellmApiKey || !profile.litellmBaseUrl) {
        throw new ProviderSettingsInputError("Configure URL e chave LiteLLM antes de escolher um modelo padrão.");
      }
      return;
    }
    if (providerId === "opencode-go") {
      if (!profile.goApiKey) {
        throw new ProviderSettingsInputError("Configure a chave OpenCode Go antes de escolher um modelo Go padrão.");
      }
      return;
    }
    const provider = (profile.customProviders ?? []).find(item => item.id === providerId);
    if (!provider) {
      throw new ProviderSettingsInputError("Escolha um provedor configurado antes de definir esse modelo como padrão.");
    }
    if (provider.auth.type !== "none" && !provider.secret) {
      throw new ProviderSettingsInputError("Configure o segredo do provedor customizado antes de escolher um modelo padrão.");
    }
  }

  async listCustomProviders(owner: string): Promise<CustomProviderView[]> {
    return ((await this.read(owner)).customProviders ?? []).map(customProviderView);
  }

  async saveCustomProvider(owner: string, idInput: string, input: unknown): Promise<CustomProviderView> {
    let id: string;
    let fields: CustomProviderInput;
    try {
      id = assertCustomProviderId(idInput);
      fields = validateCustomProviderInput(input);
    } catch (failure) {
      throw customProviderInputError(failure);
    }
    const profile = await this.read(owner);
    const providers = [...(profile.customProviders ?? [])];
    const index = providers.findIndex(provider => provider.id === id);
    if (index < 0 && providers.length >= MAX_CUSTOM_PROVIDERS) {
      throw new ProviderSettingsInputError(`Máximo de ${MAX_CUSTOM_PROVIDERS} provedores customizados.`);
    }
    const previous = index >= 0 ? providers[index]!.secret : undefined;
    const { secret: inputSecret, ...rest } = fields;
    let secret: string | undefined;
    if (fields.auth.type !== "none") {
      if (inputSecret === null) secret = undefined;
      else if (typeof inputSecret === "string" && inputSecret.trim()) secret = inputSecret.trim();
      else secret = previous;
    }
    const next: CustomProvider = { id, ...rest, ...(secret ? { secret } : {}) };
    if (index >= 0) providers[index] = next;
    else providers.push(next);
    profile.customProviders = providers.length ? providers : undefined;
    await this.write(owner, profile);
    return customProviderView(next);
  }

  async deleteCustomProvider(owner: string, idInput: string): Promise<boolean> {
    let id: string;
    try { id = assertCustomProviderId(idInput); }
    catch (failure) { throw customProviderInputError(failure); }
    const profile = await this.read(owner);
    const providers = profile.customProviders ?? [];
    const remaining = providers.filter(provider => provider.id !== id);
    if (remaining.length === providers.length) return false;
    profile.customProviders = remaining.length ? remaining : undefined;
    if (profile.defaultModel?.startsWith(`${id}/`)) delete profile.defaultModel;
    await this.write(owner, profile);
    await this.db`DELETE FROM harness_repository_defaults WHERE owner_id = ${owner} AND default_model LIKE ${`${id}/%`}`.catch(() => {});
    return true;
  }

  async testCustomProvider(owner: string, idInput: string): Promise<{ ok: boolean; models: string[]; error?: string }> {
    let id: string;
    try { id = assertCustomProviderId(idInput); }
    catch (failure) { throw customProviderInputError(failure); }
    const profile = await this.read(owner);
    const provider = (profile.customProviders ?? []).find(item => item.id === id);
    if (!provider) throw new ProviderSettingsInputError("Provedor customizado não encontrado.");
    try {
      const secret = provider.auth.type === "oauth2" && provider.secret
        ? await clientCredentialsToken(provider.auth, provider.secret, this.request)
        : provider.secret;
      const models = await listProviderModels(provider, secret, this.request);
      return { ok: true, models };
    } catch (failure) {
      return { ok: false, models: [], error: failure instanceof Error ? failure.message : "Não foi possível conectar ao provedor." };
    }
  }

  async repositoryDefault(owner: string, repositoryUrl: string): Promise<string | undefined> {
    const [row] = await this.db<{ default_model: string }[]>`SELECT default_model FROM harness_repository_defaults
      WHERE owner_id = ${owner} AND repository_url = ${repositoryUrl}`;
    return row?.default_model || undefined;
  }

  async repositoryDefaults(owner: string): Promise<Record<string, string>> {
    const rows = await this.db<{ repository_url: string; default_model: string }[]>`SELECT repository_url, default_model
      FROM harness_repository_defaults WHERE owner_id = ${owner} ORDER BY repository_url`;
    return Object.fromEntries(rows.map(row => [row.repository_url, row.default_model]));
  }

  async setRepositoryDefault(owner: string, repositoryUrlInput: string, modelInput: unknown): Promise<string> {
    const repositoryUrl = repositoryUrlInput.trim();
    let url: URL;
    try { url = new URL(repositoryUrl); }
    catch { throw new ProviderSettingsInputError("Informe um repositório GitHub ou GitLab válido."); }
    if (repositoryUrl.length > 2048 || url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
      throw new ProviderSettingsInputError("Informe um repositório GitHub ou GitLab válido.");
    }
    if (modelInput === null || modelInput === undefined || (typeof modelInput === "string" && !modelInput.trim())) {
      await this.db`DELETE FROM harness_repository_defaults WHERE owner_id = ${owner} AND repository_url = ${repositoryUrl}`;
      return "";
    }
    if (typeof modelInput !== "string") throw new ProviderSettingsInputError("Informe um modelo padrão válido para o repositório.");
    const model = modelInput.trim();
    const profile = await this.read(owner);
    this.validateModelForProfile(profile, model);
    await this.db`INSERT INTO harness_repository_defaults (owner_id, repository_url, default_model)
      VALUES (${owner}, ${repositoryUrl}, ${model})
      ON CONFLICT (owner_id, repository_url) DO UPDATE SET default_model = EXCLUDED.default_model, updated_at = now()`;
    return model;
  }

  /** Stores a GitHub App grant as the account's GitHub credential (replaces any personal access token). */
  async connectGithubApp(owner: string, grant: GithubAppGrant) {
    const profile = await this.read(owner);
    profile.githubToken = grant.accessToken;
    if (grant.refreshToken && grant.expiresAt) profile.githubApp = { refreshToken: grant.refreshToken, expiresAt: grant.expiresAt, refreshExpiresAt: grant.refreshExpiresAt };
    else delete profile.githubApp;
    await this.write(owner, profile);
  }

  /**
   * Reads the profile, renewing an expiring GitHub App token first. Refresh tokens are single use,
   * so renewal runs under a per-owner advisory lock and re-checks after acquiring it.
   */
  async readFresh(owner: string): Promise<ProviderProfile> {
    const profile = await this.read(owner);
    if (!needsRefresh(profile.githubApp)) return profile;
    const result = await this.db.begin(async (tx): Promise<ProviderProfile | "revoked"> => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`github-app:${owner}`}, 0))`;
      const current = await this.read(owner, tx as unknown as SQL);
      if (!current.githubApp || !needsRefresh(current.githubApp)) return current;
      if (!this.githubApp) throw new ProviderConfigurationError("O GitHub App não está configurado neste servidor.");
      try {
        const grant = await this.githubApp.refresh(current.githubApp.refreshToken);
        if (!grant.refreshToken || !grant.expiresAt) throw new GithubAppError("O GitHub não devolveu um novo refresh token.", true);
        current.githubToken = grant.accessToken;
        current.githubApp = { refreshToken: grant.refreshToken, expiresAt: grant.expiresAt, refreshExpiresAt: grant.refreshExpiresAt };
        await this.write(owner, current, tx as unknown as SQL);
        return current;
      } catch (failure) {
        if (failure instanceof GithubAppError && failure.permanent) {
          delete current.githubToken;
          delete current.githubApp;
          await this.write(owner, current, tx as unknown as SQL);
          return "revoked"; // Thrown after commit: throwing here would roll the removal back.
        }
        if (failure instanceof ProviderRequestError || failure instanceof ProviderConfigurationError) throw failure;
        throw new ProviderRequestError("Não foi possível renovar o acesso ao GitHub agora. Tente novamente em instantes.");
      }
    });
    if (result === "revoked") throw new ProviderRequestError("A conexão com o GitHub expirou ou foi revogada. Conecte o GitHub novamente.");
    return result;
  }

  async publicView(owner: string) {
    const profile = await this.read(owner);
    return {
      openCodeConfig: withBuiltinMcp(profile.openCodeConfig),
      globalInstructions: profile.globalInstructions ?? "",
      hookPlugin: profile.hookPlugin ?? "",
      opencodeGo: { configured: Boolean(profile.goApiKey) },
      github: { configured: Boolean(profile.githubToken), app: { available: Boolean(this.githubApp), connected: Boolean(profile.githubApp) } },
      gitlab: { baseUrl: profile.gitlabBaseUrl ?? defaultGitlabBaseUrl, configured: Boolean(profile.gitlabToken) },
      litellm: {
        baseUrl: profile.litellmBaseUrl ?? "",
        configured: Boolean(profile.litellmApiKey && profile.litellmBaseUrl),
        models: profile.litellmModels,
      },
      customProviders: (profile.customProviders ?? []).map(customProviderView),
      defaultModel: defaultKey(profile) ?? "",
      appTheme: profile.appTheme ?? "dark",
      permissionMode: profile.permissionMode ?? "default",
      autoPermissionModel: profile.autoPermissionModel ?? "",
      mcpTokens: Object.fromEntries(Object.keys(profile.mcpTokens ?? {}).map(id => [id, true])),
      telegram: {
        configured: Boolean(profile.telegramBotToken),
        chatId: profile.telegramChatId ?? "",
        enabled: profile.telegramEnabled !== false,
      },
    };
  }

  /** SAFE diagnostic profile: booleans/counts only, never key material. */
  async doctorProfile(owner: string) {
    const profile = await this.readFresh(owner).catch(async failure => {
      // A revoked GitHub App grant is deleted by readFresh; report the remaining profile instead of failing the whole doctor.
      if (failure instanceof ProviderRequestError || failure instanceof ProviderConfigurationError) {
        return this.read(owner).catch(() => blank());
      }
      throw failure;
    });
    const githubTokenStatus: TokenStatus = profile.githubToken
      ? await gitHubTokenStatus(profile.githubToken, { fetchImpl: this.request })
      : "unknown";
    const gitlabTokenStatus: TokenStatus = profile.gitlabToken
      ? await gitLabTokenStatus(profile.gitlabBaseUrl ?? defaultGitlabBaseUrl, profile.gitlabToken, { fetchImpl: this.request })
      : "unknown";
    const providers = profile.openCodeConfig?.provider;
    return {
      goKeyConfigured: Boolean(profile.goApiKey),
      litellmConfigured: Boolean(profile.litellmApiKey && profile.litellmBaseUrl),
      litellmModelCount: profile.litellmModels.length,
      githubConfigured: Boolean(profile.githubToken),
      gitlabConfigured: Boolean(profile.gitlabToken),
      githubTokenStatus,
      gitlabTokenStatus,
      customProviderCount: providers && typeof providers === "object" && !Array.isArray(providers) ? Object.keys(providers).length : 0,
      defaultModel: profile.defaultModel ?? null,
      permissionMode: profile.permissionMode ?? "default",
    };
  }

  /**
   * Periodic check of stored GitHub tokens for the diagnostics background job.
   * Uses the cached token-health probe, so a healthy token is not re-checked on every run.
   */
  async checkStoredGithubTokens(): Promise<{ checked: number; invalid: number }> {
    if (!this.key) return { checked: 0, invalid: 0 };
    const rows = await this.db<{ owner_id: string }[]>`SELECT owner_id FROM harness_provider_settings`;
    let checked = 0;
    let invalid = 0;
    for (const { owner_id } of rows) {
      try {
        const profile = await this.read(owner_id);
        if (!profile.githubToken) continue;
        checked += 1;
        const status = await gitHubTokenStatus(profile.githubToken, { fetchImpl: this.request });
        if (status === "invalid") invalid += 1;
      } catch {
        // Unreadable rows are reported by the settings screen; the periodic check never fails startup.
      }
    }
    return { checked, invalid };
  }

  async runnerEnvironment(owner: string, repositoryUrl?: string, defaultBranch?: string, workBranch?: string, context?: RunnerContext): Promise<RunnerProvider | undefined> {
    if (!this.key) return workBranch && /^harness\/[0-9a-f]{8}$/.test(workBranch) ? { env: { HARNESS_WORK_BRANCH: workBranch } } : undefined;
    const [profile, memoryInstructions, repositoryModel] = await Promise.all([
      this.readFresh(owner),
      this.memories
        ? this.memories.instructionsFor(owner, repositoryUrl, { prompt: context?.prompt }).catch(() => "")
        : Promise.resolve(""),
      repositoryUrl
        ? this.repositoryDefault(owner, repositoryUrl).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const env: Record<string, string> = {};
    const { instructions: globalInstructions } = composeSessionInstructions(profile.globalInstructions, memoryInstructions, { maxChars: context?.maxChars });
    if (globalInstructions) env.HARNESS_GLOBAL_INSTRUCTIONS = globalInstructions;
    if (profile.hookPlugin) env.HARNESS_HOOK_PLUGIN_CONTENT = profile.hookPlugin;
    if (profile.goApiKey) env.OPENCODE_API_KEY = profile.goApiKey;
    if (profile.githubToken) env.HARNESS_GITHUB_TOKEN = profile.githubToken;
    if (profile.gitlabToken) env.HARNESS_GITLAB_TOKEN = profile.gitlabToken;
    if (workBranch) {
      if (!/^harness\/[0-9a-f]{8}$/.test(workBranch)) throw new ProviderConfigurationError("A branch de trabalho da sessão é inválida.");
      env.HARNESS_WORK_BRANCH = workBranch;
    }
    if (repositoryUrl) {
      const gitlabPath = gitlabProjectPath(profile.gitlabBaseUrl ?? defaultGitlabBaseUrl, repositoryUrl);
      const githubRepository = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(repositoryUrl);
      if (githubRepository ? !profile.githubToken : !gitlabPath || !profile.gitlabToken) {
        throw new ProviderConfigurationError("A sessão requer um repositório GitHub ou GitLab autorizado com token configurado.");
      }
      env.HARNESS_REPOSITORY_URL = repositoryUrl;
      if (!defaultBranch || !/^[A-Za-z0-9._/-]{1,200}$/.test(defaultBranch)) {
        throw new ProviderConfigurationError("A branch padrão do repositório é inválida.");
      }
      env.HARNESS_DEFAULT_BRANCH = defaultBranch;
      if (!workBranch) throw new ProviderConfigurationError("A branch de trabalho da sessão é inválida.");
      env.HARNESS_WORK_BRANCH = workBranch;
    }
    let effectiveModel = profile.defaultModel;
    if (repositoryUrl && repositoryModel && validModelReference(repositoryModel)) {
      const providerId = repositoryModel.slice(0, repositoryModel.indexOf("/"));
      const providerKnown = providerId === "litellm" || providerId === "opencode-go" || providerId === "opencode"
        || (profile.customProviders ?? []).some(provider => provider.id === providerId);
      if (providerKnown) effectiveModel = repositoryModel;
    }
    const config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
    if (effectiveModel) config.model = effectiveModel;
    if (profile.litellmApiKey && profile.litellmBaseUrl) {
      env.VIBE_LITELLM_API_KEY = profile.litellmApiKey;
      const provider: Record<string, unknown> = {
        npm: "@ai-sdk/openai-compatible",
        name: "LiteLLM",
        options: {
          baseURL: `${profile.litellmBaseUrl.replace(/\/+$/, "")}/v1`,
          apiKey: "{env:VIBE_LITELLM_API_KEY}",
        },
        models: Object.fromEntries(profile.litellmModels.map(id => [id, { name: id }])),
      };
      config.provider = { litellm: provider };
    }
    Object.assign(config, withBuiltinMcp(profile.openCodeConfig, this.agentPullRequests));
    const custom = await resolveCustomProviders(profile.customProviders ?? [], { model: effectiveModel, fetchImpl: this.request });
    Object.assign(env, custom.env);
    if (Object.keys(custom.config).length) {
      const current = config.provider && typeof config.provider === "object" && !Array.isArray(config.provider)
        ? config.provider as Record<string, unknown> : {};
      config.provider = { ...current, ...custom.config };
    }
    if (this.mcp) {
      const mcp = config.mcp as { servers: Record<string, unknown> };
      const resolved = resolveMcpServers(mcp.servers, await this.mcp.items(), this.mcp.policy, profile.mcpTokens ?? {}, profile.gitlabBaseUrl ?? defaultGitlabBaseUrl);
      config.mcp = { ...mcp, servers: resolved.servers };
      Object.assign(env, resolved.env);
    }
    config.$schema = "https://opencode.ai/config.json";
    const { entries: skillEntries, repositories: skillRepositories } = splitSkillSources(config.skills);
    if (skillRepositories.length) {
      config.skills = [...skillEntries, ...skillRepositories.map(({ dir }) => `${SKILLS_DIR}/${dir}`)];
      env.HARNESS_SKILL_REPOS = skillRepositoriesEnv(skillRepositories);
    }
    const modeRules = permissionRules(profile.permissionMode);
    if (modeRules.length) config.permissions = [...modeRules, ...(Array.isArray(config.permissions) ? config.permissions : [])];
    const finalConfig = withGlobalInstructions(config, Boolean(globalInstructions));
    if (Object.keys(finalConfig).length > 1) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(finalConfig);
    return Object.keys(env).length ? { env } : undefined;
  }

  async discoverLiteLLMModels(owner: string) {
    const profile = await this.read(owner);
    if (!profile.litellmBaseUrl || !profile.litellmApiKey) throw new ProviderSettingsInputError("Configure URL e chave LiteLLM antes de buscar modelos.");
    const base = `${profile.litellmBaseUrl.replace(/\/+$/, "")}/v1/models`;
    let response: Response;
    try {
      response = await this.request(base, {
        headers: { Authorization: `Bearer ${profile.litellmApiKey}` },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível conectar ao endpoint LiteLLM. Verifique a URL e a conectividade do servidor.");
    }
    if (!response.ok) throw new ProviderRequestError(`LiteLLM respondeu HTTP ${response.status} ao listar modelos.`);
    const payload: unknown = await response.json();
    const rows = payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
    const models = rows.flatMap(row => row && typeof row === "object" && "id" in row && typeof row.id === "string" &&
      /^[a-zA-Z0-9._:/-]{1,200}$/.test(row.id) ? [row.id] : []);
    if (!models.length) throw new ProviderRequestError("A API LiteLLM não retornou modelos utilizáveis.");
    return [...new Set(models)].sort();
  }

  async githubRepositories(owner: string) {
    const profile = await this.readFresh(owner);
    if (!profile.githubToken) throw new ProviderSettingsInputError("Configure um token GitHub para listar repositórios.");
    if (profile.githubApp && this.githubApp) {
      try { return await this.githubApp.repositories(profile.githubToken); }
      catch (failure) { throw new ProviderRequestError(failure instanceof GithubAppError ? failure.message : "Não foi possível consultar os repositórios GitHub agora."); }
    }
    let response: Response;
    try {
      response = await this.request("https://api.github.com/user/repos?sort=pushed&per_page=100", {
        headers: { Authorization: `Bearer ${profile.githubToken}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Harness-Remote" },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível consultar os repositórios GitHub agora.");
    }
    if (response.status === 401 || response.status === 403) throw new ProviderRequestError("GitHub rejeitou o token ou o limite de consultas foi atingido.");
    if (!response.ok) throw new ProviderRequestError(`GitHub respondeu HTTP ${response.status} ao listar repositórios.`);
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload)) throw new ProviderRequestError("GitHub retornou uma lista de repositórios inválida.");
    return payload.flatMap(row => {
      if (!row || typeof row !== "object") return [];
      const repo = row as Record<string, unknown>;
      if (typeof repo.full_name !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.full_name) ||
        typeof repo.default_branch !== "string" || !/^[A-Za-z0-9._/-]{1,200}$/.test(repo.default_branch) ||
        typeof repo.private !== "boolean") return [];
      return [{ fullName: repo.full_name, defaultBranch: repo.default_branch, private: repo.private }];
    });
  }

  async githubRepository(owner: string, fullName: string) {
    const repositories = await this.githubRepositories(owner);
    const repo = repositories.find(item => item.fullName.toLowerCase() === fullName.toLowerCase());
    if (!repo) throw new ProviderSettingsInputError("Escolha um repositório retornado pela sua conta GitHub.");
    return { url: `https://github.com/${repo.fullName}.git`, defaultBranch: repo.defaultBranch };
  }

  async gitlabRepositories(owner: string) {
    const profile = await this.read(owner);
    if (!profile.gitlabToken) throw new ProviderSettingsInputError("Configure um token GitLab para listar projetos.");
    const base = profile.gitlabBaseUrl ?? defaultGitlabBaseUrl;
    let response: Response;
    try {
      response = await this.request(`${base}/api/v4/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100`, {
        headers: { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível consultar os projetos GitLab agora. Verifique o domínio e a conectividade.");
    }
    if (response.status === 401 || response.status === 403) throw new ProviderRequestError("GitLab rejeitou o token ou a permissão para listar projetos.");
    if (!response.ok) throw new ProviderRequestError(`GitLab respondeu HTTP ${response.status} ao listar projetos.`);
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload)) throw new ProviderRequestError("GitLab retornou uma lista de projetos inválida.");
    return payload.flatMap(row => {
      if (!row || typeof row !== "object") return [];
      const project = row as Record<string, unknown>;
      const fullName = project.path_with_namespace;
      const defaultBranch = project.default_branch;
      if (typeof fullName !== "string" || !gitlabProjectPath(base, `${base}/${fullName}.git`) || !validBranch(defaultBranch)) return [];
      return [{ fullName, defaultBranch, private: project.visibility !== "public" }];
    });
  }

  async gitlabRepository(owner: string, fullName: string) {
    const repositories = await this.gitlabRepositories(owner);
    const repo = repositories.find(item => item.fullName === fullName);
    if (!repo) throw new ProviderSettingsInputError("Escolha um projeto retornado pela sua conta GitLab.");
    const base = (await this.read(owner)).gitlabBaseUrl ?? defaultGitlabBaseUrl;
    return { url: `${base}/${repo.fullName.split("/").map(encodeURIComponent).join("/")}.git`, defaultBranch: repo.defaultBranch };
  }

  private async repositoryBranchRequest(owner: string, repositoryUrl: string, branch?: string) {
    const profile = await this.readFresh(owner);
    const github = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\.git$/.exec(repositoryUrl);
    const gitlabBase = profile.gitlabBaseUrl ?? defaultGitlabBaseUrl;
    const gitlab = github ? undefined : gitlabProjectPath(gitlabBase, repositoryUrl);
    const token = github ? profile.githubToken : profile.gitlabToken;
    if (!token || (!github && !gitlab)) throw new ProviderSettingsInputError("Configure o acesso ao repositório antes de selecionar uma branch.");
    const suffix = branch ? `/${encodeURIComponent(branch)}` : "?per_page=100";
    const endpoint = github ? `https://api.github.com/repos/${github[1]}/branches${suffix}`
      : `${gitlabBase}/api/v4/projects/${encodeURIComponent(gitlab!)}/repository/branches${suffix}`;
    const headers = new Headers({ Accept: "application/json", "User-Agent": "Harness-Remote" });
    headers.set(github ? "Authorization" : "PRIVATE-TOKEN", github ? `Bearer ${token}` : token);
    const response = await this.request(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(8000) })
      .catch(() => { throw new ProviderRequestError("Não foi possível verificar a branch no provedor Git."); });
    if (branch && response.status === 404) throw new ProviderSettingsInputError("A branch base não existe ou não está acessível neste repositório.");
    if (!response.ok) throw new ProviderRequestError(`O provedor Git respondeu HTTP ${response.status} ao consultar branches.`);
    return response;
  }

  async verifyRepositoryBranch(owner: string, repositoryUrl: string, branch: string) {
    await this.repositoryBranchRequest(owner, repositoryUrl, branch);
  }

  async listRepositoryBranches(owner: string, repository: string) {
    const [provider, ...name] = repository.split(":");
    if (!["github", "gitlab"].includes(provider) || name.length !== 1 || !name[0]) {
      throw new ProviderSettingsInputError("Escolha um repositório GitHub ou GitLab.");
    }
    const selection = provider === "github" ? await this.githubRepository(owner, name[0])
      : await this.gitlabRepository(owner, name[0]);
    const response = await this.repositoryBranchRequest(owner, selection.url);
    const rows: unknown = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new ProviderRequestError("O provedor Git retornou uma lista de branches inválida.");
    return [...new Set([selection.defaultBranch, ...rows.map(row => row?.name).filter(validBranch)])];
  }

  async createGithubPullRequest(owner: string, repositoryUrl: string, head: string, base: string, title: string, body: string) {
    const profile = await this.readFresh(owner);
    if (!profile.githubToken) throw new ProviderSettingsInputError("Configure um token GitHub para criar pull requests.");
    const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git$/.exec(repositoryUrl);
    if (!match || !/^harness\/[0-9a-f]{8}$/.test(head) || !/^[A-Za-z0-9._/-]{1,200}$/.test(base)) {
      throw new ProviderSettingsInputError("Os dados do repositório ou branch do pull request são inválidos.");
    }
    const repository = `${match[1]}/${match[2]}`;
    let response: Response;
    try {
      response = await this.request(`https://api.github.com/repos/${repository}/pulls`, {
        method: "POST",
        headers: { Authorization: `Bearer ${profile.githubToken}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Harness-Remote", "Content-Type": "application/json" },
        body: JSON.stringify({ title, body, head, base, draft: false }),
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível conectar ao GitHub para abrir o pull request.");
    }
    if (response.status === 401 || response.status === 403) throw new ProviderRequestError("GitHub rejeitou o token ou a permissão para criar pull requests.");
    if (response.status === 422) throw new ProviderRequestError("GitHub não encontrou uma branch enviada para abrir o pull request, ou já existe um PR para ela.");
    if (!response.ok) throw new ProviderRequestError(`GitHub respondeu HTTP ${response.status} ao criar o pull request.`);
    const result: unknown = await response.json().catch(() => null);
    if (!result || typeof result !== "object" || !("number" in result) || !Number.isSafeInteger(result.number) ||
      !("html_url" in result) || typeof result.html_url !== "string" || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(result.html_url)) {
      throw new ProviderRequestError("GitHub retornou dados inválidos para o pull request.");
    }
    return { number: result.number as number, url: result.html_url };
  }

  async createGitlabMergeRequest(owner: string, repositoryUrl: string, head: string, baseBranch: string, title: string, description: string) {
    const profile = await this.read(owner);
    const base = profile.gitlabBaseUrl ?? defaultGitlabBaseUrl;
    const projectPath = gitlabProjectPath(base, repositoryUrl);
    if (!profile.gitlabToken) throw new ProviderSettingsInputError("Configure um token GitLab para criar merge requests.");
    if (!projectPath || !/^harness\/[0-9a-f]{8}$/.test(head) || !validBranch(baseBranch)) {
      throw new ProviderSettingsInputError("Os dados do projeto ou branch do merge request são inválidos.");
    }
    let response: Response;
    try {
      response = await this.request(`${base}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests`, {
        method: "POST",
        headers: { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ source_branch: head, target_branch: baseBranch, title, description, remove_source_branch: false }),
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível conectar ao GitLab para abrir o merge request.");
    }
    if (response.status === 401 || response.status === 403) throw new ProviderRequestError("GitLab rejeitou o token ou a permissão para criar merge requests.");
    if (response.status === 400 || response.status === 409) throw new ProviderRequestError("GitLab não encontrou uma branch enviada ou já existe um merge request para ela.");
    if (!response.ok) throw new ProviderRequestError(`GitLab respondeu HTTP ${response.status} ao criar o merge request.`);
    const result: unknown = await response.json().catch(() => null);
    const expectedPrefix = `${base}/${projectPath.split("/").map(encodeURIComponent).join("/")}/-/merge_requests/`;
    if (!result || typeof result !== "object" || !("iid" in result) || !Number.isSafeInteger(result.iid) ||
      !("web_url" in result) || typeof result.web_url !== "string" || !result.web_url.startsWith(expectedPrefix) ||
      !/^\d+$/.test(result.web_url.slice(expectedPrefix.length))) {
      throw new ProviderRequestError("GitLab retornou dados inválidos para o merge request.");
    }
    return { number: result.iid as number, url: result.web_url };
  }

  async githubPullRequestStatus(owner: string, repositoryUrl: string, number: number): Promise<GithubPullRequestStatus> {
    const profile = await this.readFresh(owner);
    if (!profile.githubToken) throw new ProviderSettingsInputError("Configure um token GitHub para acompanhar pull requests.");
    const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git$/.exec(repositoryUrl);
    if (!match || !Number.isSafeInteger(number) || number < 1) throw new ProviderSettingsInputError("O pull request associado à sessão é inválido.");
    const repository = `${match[1]}/${match[2]}`;
    const root = `https://api.github.com/repos/${repository}`;
    const headers = { Authorization: `Bearer ${profile.githubToken}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Harness-Remote" };
    const get = async (url: string) => {
      try {
        return await this.request(url, { headers, signal: AbortSignal.timeout(8000), redirect: "error" });
      } catch {
        throw new ProviderRequestError("Não foi possível consultar o pull request e seus pipelines no GitHub.");
      }
    };
    const prResponse = await get(`${root}/pulls/${number}`);
    if (prResponse.status === 401 || prResponse.status === 403) throw new ProviderRequestError("GitHub rejeitou o token ou o limite de consultas foi atingido.");
    if (!prResponse.ok) throw new ProviderRequestError(`GitHub respondeu HTTP ${prResponse.status} ao consultar o pull request.`);
    const pr: unknown = await prResponse.json().catch(() => null);
    if (!pr || typeof pr !== "object" || !("head" in pr) || !pr.head || typeof pr.head !== "object" ||
      !("sha" in pr.head) || typeof pr.head.sha !== "string" || !/^[a-f0-9]{40}$/i.test(pr.head.sha) ||
      !("html_url" in pr) || typeof pr.html_url !== "string" || !("title" in pr) || typeof pr.title !== "string" ||
      !("state" in pr) || (pr.state !== "open" && pr.state !== "closed") || !("merged" in pr) || typeof pr.merged !== "boolean") {
      throw new ProviderRequestError("GitHub retornou dados inválidos para o pull request.");
    }
    const headSha = pr.head.sha;
    const [checksResponse, statusResponse] = await Promise.all([
      get(`${root}/commits/${headSha}/check-runs?per_page=100`),
      get(`${root}/commits/${headSha}/status`),
    ]);
    if ([checksResponse, statusResponse].some(response => response.status === 401)) {
      throw new ProviderRequestError("GitHub rejeitou o token para consultar os checks.");
    }
    const unavailable = checksResponse.status === 403 || statusResponse.status === 403;
    const checkPayload: unknown = checksResponse.ok ? await checksResponse.json().catch(() => null) : null;
    const checks = checkPayload && typeof checkPayload === "object" && "check_runs" in checkPayload && Array.isArray(checkPayload.check_runs)
      ? checkPayload.check_runs as Record<string, unknown>[] : [];
    const statusPayload: unknown = statusResponse.ok ? await statusResponse.json().catch(() => null) : null;
    const statuses = statusPayload && typeof statusPayload === "object" && "statuses" in statusPayload && Array.isArray(statusPayload.statuses)
      ? statusPayload.statuses as Record<string, unknown>[] : [];
    const conclusions = [
      ...checks.map(check => check.status === "completed" ? check.conclusion : "pending"),
      ...statuses.map(status => status.state),
    ];
    const passing = (value: unknown) => value === "success" || value === "neutral" || value === "skipped";
    const waiting = (value: unknown) => value === "pending" || value === "queued" || value === "in_progress";
    const failed = conclusions.some(value => !passing(value) && !waiting(value));
    const pending = conclusions.some(waiting);
    const total = conclusions.length;
    const passed = conclusions.filter(passing).length;
    return {
      state: pr.merged ? "merged" : pr.state,
      checks: unavailable && !total ? "unavailable" : failed ? "failure" : pending ? "pending" : total ? "success" : "none",
      passed,
      total,
      title: pr.title,
      url: pr.html_url,
      headSha,
    };
  }

  async gitlabMergeRequestStatus(owner: string, repositoryUrl: string, iid: number): Promise<GithubPullRequestStatus> {
    const profile = await this.read(owner);
    const base = profile.gitlabBaseUrl ?? defaultGitlabBaseUrl;
    const projectPath = gitlabProjectPath(base, repositoryUrl);
    if (!profile.gitlabToken) throw new ProviderSettingsInputError("Configure um token GitLab para acompanhar merge requests.");
    if (!projectPath || !Number.isSafeInteger(iid) || iid < 1) throw new ProviderSettingsInputError("O merge request associado à sessão é inválido.");
    const root = `${base}/api/v4/projects/${encodeURIComponent(projectPath)}`;
    const headers = { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json" };
    const get = async (path: string) => {
      try { return await this.request(`${root}${path}`, { headers, signal: AbortSignal.timeout(8000), redirect: "error" }); }
      catch { throw new ProviderRequestError("Não foi possível consultar o merge request e seus pipelines no GitLab."); }
    };
    const mrResponse = await get(`/merge_requests/${iid}`);
    if (mrResponse.status === 401 || mrResponse.status === 403) throw new ProviderRequestError("GitLab rejeitou o token para consultar o merge request.");
    if (!mrResponse.ok) throw new ProviderRequestError(`GitLab respondeu HTTP ${mrResponse.status} ao consultar o merge request.`);
    const mr: unknown = await mrResponse.json().catch(() => null);
    if (!mr || typeof mr !== "object" || !("state" in mr) || !["opened", "closed", "merged"].includes(String(mr.state)) ||
      !("web_url" in mr) || typeof mr.web_url !== "string" || !("title" in mr) || typeof mr.title !== "string") {
      throw new ProviderRequestError("GitLab retornou dados inválidos para o merge request.");
    }
    const headSha = "sha" in mr && typeof mr.sha === "string" ? mr.sha :
      "diff_refs" in mr && mr.diff_refs && typeof mr.diff_refs === "object" && "head_sha" in mr.diff_refs ? mr.diff_refs.head_sha : undefined;
    if (typeof headSha !== "string" || !/^[a-f0-9]{40}$/i.test(headSha)) throw new ProviderRequestError("GitLab não retornou o commit atual do merge request.");
    const pipelinesResponse = await get(`/merge_requests/${iid}/pipelines?per_page=1`);
    if (pipelinesResponse.status === 401 || pipelinesResponse.status === 403) throw new ProviderRequestError("GitLab rejeitou o token para consultar os pipelines.");
    if (!pipelinesResponse.ok) throw new ProviderRequestError(`GitLab respondeu HTTP ${pipelinesResponse.status} ao consultar os pipelines.`);
    const pipelines: unknown = await pipelinesResponse.json().catch(() => null);
    if (!Array.isArray(pipelines)) throw new ProviderRequestError("GitLab retornou uma lista de pipelines inválida.");
    const latest = pipelines[0] && typeof pipelines[0] === "object" ? pipelines[0] as Record<string, unknown> : undefined;
    const pipelineState = latest?.status;
    const waiting = pipelineState === "created" || pipelineState === "pending" || pipelineState === "preparing" || pipelineState === "running" || pipelineState === "waiting_for_resource" || pipelineState === "scheduled";
    const checks: GithubPullRequestStatus["checks"] = !latest ? "none" : pipelineState === "success" ? "success" :
      pipelineState === "failed" ? "failure" : waiting ? "pending" : "unavailable";
    return {
      state: mr.state === "opened" ? "open" : mr.state as "closed" | "merged",
      checks,
      passed: checks === "success" ? 1 : 0,
      total: latest ? 1 : 0,
      title: mr.title,
      url: mr.web_url,
      headSha,
    };
  }

  async createPullRequest(owner: string, repositoryUrl: string, head: string, base: string, title: string, body: string) {
    if (/^https:\/\/github\.com\//.test(repositoryUrl)) return this.createGithubPullRequest(owner, repositoryUrl, head, base, title, body);
    return this.createGitlabMergeRequest(owner, repositoryUrl, head, base, title, body);
  }

  async pullRequestStatus(owner: string, repositoryUrl: string, number: number) {
    if (/^https:\/\/github\.com\//.test(repositoryUrl)) return this.githubPullRequestStatus(owner, repositoryUrl, number);
    return this.gitlabMergeRequestStatus(owner, repositoryUrl, number);
  }

  /** Issue labels and backlog import use the account's own Git credentials (never sent to the agent pod). */
  async listRepositoryIssues(owner: string, repositoryUrl: string, options?: ListIssuesOptions): Promise<RepositoryIssue[]> {
    const profile = await this.readFresh(owner);
    return this.issues.listIssues(profile as IssueCredentials, repositoryUrl, options);
  }

  async updateRepositoryIssueLabels(
    owner: string,
    repositoryUrl: string,
    number: number,
    change: { add: string[]; remove: string[] },
  ): Promise<void> {
    const profile = await this.readFresh(owner);
    await this.issues.updateIssueLabels(profile as IssueCredentials, repositoryUrl, number, change);
  }

  async ensureRepositoryLabels(owner: string, repositoryUrl: string, labels: LabelSpec[]): Promise<void> {
    const profile = await this.readFresh(owner);
    await this.issues.ensureLabels(profile as IssueCredentials, repositoryUrl, labels);
  }

  async repositoryIssueSource(owner: string, repositoryUrl: string) {
    const profile = await this.read(owner);
    return this.issues.source(repositoryUrl, profile as IssueCredentials);
  }

  async goUsage(owner: string): Promise<{ configured: boolean; usage?: Record<"rolling" | "weekly" | "monthly", GoUsageMeter>; checkedAt?: string }> {
    const profile = await this.read(owner);
    if (!profile.goApiKey) return { configured: false };
    let response: Response;
    try {
      response = await this.request("https://opencode.ai/inference/go/v1/usage", {
        headers: { Authorization: `Bearer ${profile.goApiKey}` },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
    } catch {
      throw new ProviderRequestError("Não foi possível consultar a quota OpenCode Go agora.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ProviderRequestError("OpenCode Go rejeitou a chave ou não encontrou uma assinatura ativa.");
    }
    if (!response.ok) throw new ProviderRequestError(`OpenCode Go respondeu HTTP ${response.status} ao consultar a quota.`);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ProviderRequestError("A resposta de quota OpenCode Go veio em formato inválido."); }
    const source: Record<string, unknown> | undefined = payload && typeof payload === "object" && "usage" in payload &&
      payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : undefined;
    const usage = {} as Record<"rolling" | "weekly" | "monthly", GoUsageMeter>;
    for (const window of ["rolling", "weekly", "monthly"] as const) {
      const meter = source && typeof source === "object" && window in source ? source[window] : undefined;
      if (!meter || typeof meter !== "object") throw new ProviderRequestError("A resposta de quota OpenCode Go está incompleta.");
      const item = meter as Record<string, unknown>;
      if ((item.status !== "ok" && item.status !== "rate-limited") || typeof item.percent !== "number" ||
        !Number.isInteger(item.percent) || item.percent < 0 || item.percent > 100 || typeof item.resetsAt !== "string" ||
        !Number.isFinite(Date.parse(item.resetsAt))) {
        throw new ProviderRequestError("A resposta de quota OpenCode Go contém dados inválidos.");
      }
      usage[window] = { status: item.status, percent: item.percent, resetsAt: item.resetsAt };
    }
    return { configured: true, usage, checkedAt: new Date().toISOString() };
  }
}
