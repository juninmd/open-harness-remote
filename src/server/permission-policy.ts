import { createHash } from "node:crypto";
import type { Audit } from "./audit";
import { classifierForProfile } from "./permission-classifier";
import type { ProviderProfile, ProviderSettings } from "./providers";

export type PermissionDecisionValue = "allow" | "deny" | "ask";
export type PermissionDecisionSource = "fast-path" | "model" | "fail-closed";
export type PermissionDecision = { decision: PermissionDecisionValue; reason: string; source: PermissionDecisionSource; cached?: boolean };
export type PendingPermission = { id: string; action: string; resources: string[] };
export type PermissionClassifierInput = { action: string; resource: string; model?: string };
export type PermissionClassifier = (
  input: PermissionClassifierInput,
  options: { signal: AbortSignal; timeoutMs: number },
) => Promise<string | { content?: string } | undefined>;
export type AuditSink = Pick<Audit, "record">;

export type PermissionRequest = { action: string; resource: string; owner?: string; sessionId?: string; permissionId?: string };
export type PermissionRequestSet = Omit<PermissionRequest, "resource"> & { resources: string[] };
export type PermissionPolicyOptions = {
  classifier?: PermissionClassifier;
  model?: string;
  timeoutMs?: number;
  minConfidence?: number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
  audit?: AuditSink;
  now?: () => number;
};

const SHELL_ACTIONS = new Set(["shell", "bash", "sh", "command", "terminal", "exec"]);
const SHELL_CHAINING = /[;&|<>()`$\r\n]/;
const SAFE_SCRIPTS = /^(?:test|check|lint|typecheck|build)(?::[\w.-]+)?$/;
const SENSITIVE_PATH_SOURCE = String.raw`(?:^|[\s"'=:/(\\])(?:\.env(?:\.[A-Za-z0-9_-]+)?|id_(?:rsa|ed25519|dsa|ecdsa)|\.ssh(?:\/|$)|(?:secrets?|credentials)\.(?:json|ya?ml|toml|env)|\.aws\/credentials|\.npmrc|\.netrc|\.pgpass|kubeconfig|service-account[^\s"']*|[^\s"'/]+\.(?:pem|key|p12|pfx))(?=$|[\s"';|&)<])`;
const SENSITIVE_ACCESS = /\b(?:cat|head|tail|less|more|sed|awk|grep|rg|ls|stat|file|cp|mv|install|tar|zip|7z|base64|xxd|od|strings|source|dd|tee|scp|rsync|openssl|python[23]?|node|deno|bun|perl|ruby|php|printenv|env|export|git)\b|(?:^|[\s;|&])(?:<|>|\.\s)/i;

const DENY_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bsudo\b/i, reason: "Elevação de privilégios com sudo." },
  { pattern: /\b(?:shutdown|reboot|halt|poweroff)\b/i, reason: "Desligamento ou reinício do sistema." },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, reason: "Formatação de sistema de arquivos (mkfs)." },
  { pattern: /\bdd\b[^;&|\n]*\b(?:if=|of=\/dev\/)/i, reason: "Cópia bruta de disco com dd." },
  { pattern: /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:env\s+\S+\s+)?(?:ba|z|a|k|d|c)?sh\b/i, reason: "Download executado diretamente no shell (curl/wget | sh)." },
  { pattern: /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:python[23]?|node|perl|ruby|php)\b/i, reason: "Download executado diretamente por um interpretador." },
  { pattern: /\bgit\s+push\b[^;&|\n]*(?:^|\s)(?:--force(?:-with-lease)?(?:=\S+)?|-f)(?=\s|$|[;&|])/i, reason: "Push forçado pode reescrever histórico remoto." },
  { pattern: /\bgit\s+push\b[^;&|\n]*--mirror\b/i, reason: "Push espelhado pode apagar referências remotas." },
  { pattern: /\bgit\s+reset\b[^;&|\n]*--hard\b/i, reason: "git reset --hard descarta alterações locais." },
  { pattern: /\bgit\s+clean\b[^;&|\n]*\s-[a-zA-Z]*f/i, reason: "git clean forçado remove arquivos não rastreados." },
  { pattern: /\bchmod\b[^;&|\n]*\b(?:0?777|0?0777|a\+rwx|ugo\+rwx)\b/i, reason: "Permissões mundiais de escrita/execução (chmod 777)." },
  { pattern: /\b(?:wipefs|fdisk|parted)\b/i, reason: "Manipulação destrutiva de partições ou discos." },
  { pattern: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: "Fork bomb." },
];

const deny = (reason: string): PermissionDecision => ({ decision: "deny", reason, source: "fast-path" });
const askClosed = (reason: string): PermissionDecision => ({ decision: "ask", reason, source: "fail-closed" });
const allow = (reason: string): PermissionDecision => ({ decision: "allow", reason, source: "fast-path" });

function hasSensitivePath(text: string): boolean {
  const pattern = new RegExp(SENSITIVE_PATH_SOURCE, "gi");
  for (const match of text.matchAll(pattern)) {
    const token = match[0].replace(/^[\s"'=:/(\\]+/, "");
    if (/^\.env\.(?:example|sample|template)$/i.test(token)) continue;
    return true;
  }
  return false;
}

function dangerousRm(command: string): boolean {
  const match = /(?:^|[\s;&|(])rm(?=\s)([^;&|\n]*)/i.exec(command);
  if (!match) return false;
  const args = match[1]!;
  const recursive = /(?:^|\s)(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s|$)/.test(args);
  const force = /(?:^|\s)(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\s|$)/.test(args);
  const critical = /(?:^|\s)(?:\/(?:\S*)?|~(?:\/\S*)?|\$\{?HOME\}?|\*|\.{1,2}\/?(?=\s|$))(?=\s|$)/.test(args);
  return /--no-preserve-root\b/.test(args) || (recursive && force) || (recursive && critical);
}

function tokenize(command: string): string[] | undefined {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let started = false;
  for (const character of command) {
    if (quote) {
      if (character === quote) quote = undefined;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') { quote = character; started = true; continue; }
    if (/\s/.test(character)) {
      if (started) { tokens.push(current); current = ""; started = false; }
      continue;
    }
    current += character;
    started = true;
  }
  if (quote) return undefined;
  if (started) tokens.push(current);
  return tokens;
}

function localOnly(tokens: string[]): boolean {
  return tokens.every(token => {
    if (token.includes("\\")) return false;
    const parts = token.split("=");
    return parts.every(part => !part.startsWith("/") && !part.startsWith("~") && !/(^|\/)\.\.(\/|$)/.test(part));
  });
}

function isSafeCommand(tokens: string[]): boolean {
  const [command, ...rest] = tokens;
  if (!command || !localOnly(rest)) return false;
  switch (command) {
    case "ls":
    case "pwd":
      return true;
    case "rg":
      return !rest.some(token => /^--pre(?:=|$)/.test(token) || token === "--search-zip");
    case "git": {
      const subcommand = rest[0];
      if (!subcommand || !["status", "diff", "log", "show", "rev-parse", "ls-files", "blame"].includes(subcommand)) return false;
      return !rest.slice(1).some(token => /^(?:--output(?:=|$)|--ext-diff$|--textconv$)/.test(token));
    }
    case "bun":
      if (rest[0] === "test") return !rest.some(token => /^--preload(?:=|$)/.test(token));
      return rest[0] === "run" && SAFE_SCRIPTS.test(rest[1] ?? "");
    case "npm":
    case "pnpm":
    case "yarn":
      return rest[0] === "test" || (rest[0] === "run" && SAFE_SCRIPTS.test(rest[1] ?? ""));
    case "pytest":
    case "eslint":
    case "mypy":
      return true;
    case "jest":
    case "vitest":
      return !rest.some(token => token === "--watch" || token === "--watchAll");
    case "tsc":
      return rest.includes("--noEmit");
    case "cargo":
      return ["test", "check", "clippy"].includes(rest[0] ?? "") || (rest[0] === "fmt" && rest.includes("--check"));
    case "go":
      return rest[0] === "test" || rest[0] === "vet";
    case "ruff":
      return rest[0] === "check" || (rest[0] === "format" && rest.includes("--check"));
    case "biome":
      return ["check", "lint", "ci"].includes(rest[0] ?? "");
    case "prettier":
      return rest.includes("--check");
    default:
      return false;
  }
}

/** Deterministic rules that never call a model; undefined means the classifier must decide. */
export function fastPathDecision(action: string, resource: string): PermissionDecision | undefined {
  const normalizedAction = action.trim().toLowerCase();
  const shell = SHELL_ACTIONS.has(normalizedAction);
  if (!shell) {
    return hasSensitivePath(resource) ? deny("Acesso a arquivo sensível (segredo, chave ou .env).") : undefined;
  }
  const command = resource.trim();
  if (!command) return undefined;
  for (const rule of DENY_PATTERNS) if (rule.pattern.test(command)) return deny(rule.reason);
  if (dangerousRm(command)) return deny("Remoção recursiva/forçada destructive (rm -rf).");
  if (hasSensitivePath(command) && SENSITIVE_ACCESS.test(command)) {
    return deny("Leitura ou escrita em arquivo sensível (segredo, chave ou .env).");
  }
  if (SHELL_CHAINING.test(command)) return undefined;
  const tokens = tokenize(command);
  if (!tokens || !tokens.length || !isSafeCommand(tokens)) return undefined;
  return allow("Comando local seguro reconhecido pelo fast-path.");
}

export class PermissionPolicy {
  private readonly cache = new Map<string, { expiresAt: number; decision: PermissionDecision }>();
  private readonly classifier?: PermissionClassifier;
  private readonly model?: string;
  private readonly timeoutMs: number;
  private readonly minConfidence: number;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly audit?: AuditSink;
  private readonly now: () => number;

  constructor(options: PermissionPolicyOptions = {}) {
    this.classifier = options.classifier;
    this.model = options.model?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.minConfidence = options.minConfidence ?? 0.7;
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    this.maxCacheEntries = options.cacheMaxEntries ?? 500;
    this.audit = options.audit;
    this.now = options.now ?? Date.now;
  }

  get cacheSize() { return this.cache.size; }

  clearCache() { this.cache.clear(); }

  async evaluate(request: PermissionRequest): Promise<PermissionDecision> {
    const decision = await this.decide(request.action, request.resource);
    await this.log(request, decision);
    return decision;
  }

  async evaluateRequest(request: PermissionRequestSet): Promise<PermissionDecision> {
    const resources = request.resources.length ? request.resources : [""];
    const decisions: PermissionDecision[] = [];
    for (const resource of resources) decisions.push(await this.decide(request.action, resource));
    const combined = decisions.find(item => item.decision === "deny")
      ?? decisions.find(item => item.decision === "ask")
      ?? decisions[0]!;
    const resource = resources.length === 1 ? resources[0]! : resources.join(" | ");
    await this.log({ ...request, resource, resources }, combined);
    return combined;
  }

  private async decide(action: string, resource: string): Promise<PermissionDecision> {
    const fast = fastPathDecision(action, resource);
    if (fast) return fast;
    const key = `${action.trim().toLowerCase()}\u0000${resource.trim()}`;
    const cached = this.cacheGet(key);
    if (cached) return { ...cached, cached: true };
    const decision = this.classifier
      ? await this.classify(action, resource, this.classifier)
      : askClosed("Classificador automático não configurado.");
    this.cacheSet(key, decision);
    return decision;
  }

  private cacheGet(key: string): PermissionDecision | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) { this.cache.delete(key); return undefined; }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.decision;
  }

  private cacheSet(key: string, decision: PermissionDecision) {
    if (this.cacheTtlMs <= 0 || this.maxCacheEntries <= 0) return;
    this.cache.delete(key);
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, decision });
    while (this.cache.size > this.maxCacheEntries) this.cache.delete(this.cache.keys().next().value as string);
  }

  private async classify(action: string, resource: string, classifier: PermissionClassifier): Promise<PermissionDecision> {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw: string | { content?: string } | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error("timeout")); }, this.timeoutMs);
      });
      raw = await Promise.race([
        Promise.resolve().then(() => classifier({ action, resource, model: this.model }, { signal: controller.signal, timeoutMs: this.timeoutMs })),
        timeout,
      ]);
    } catch {
      return askClosed(timedOut ? "Classificador excedeu o tempo limite." : "Classificador indisponível ou com erro de rede.");
    } finally {
      if (timer) clearTimeout(timer);
    }
    const text = typeof raw === "string" ? raw : raw && typeof raw === "object" && typeof raw.content === "string" ? raw.content : undefined;
    if (text === undefined) return askClosed("Classificador não retornou resposta.");
    let parsed: unknown;
    try { parsed = JSON.parse(text.trim()); }
    catch { return askClosed("Resposta do classificador não é JSON válido."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return askClosed("Resposta do classificador inválida.");
    const fields = parsed as Record<string, unknown>;
    const decision = fields.decision;
    if (decision !== "allow" && decision !== "deny" && decision !== "ask") return askClosed("Decisão desconhecida do classificador.");
    const reason = typeof fields.reason === "string" ? fields.reason.trim() : "";
    if (!reason) return askClosed("Classificador não informou o motivo.");
    if (fields.confidence !== undefined) {
      const confidence = fields.confidence;
      if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        return askClosed("Confiança do classificador inválida.");
      }
      if (confidence < this.minConfidence) {
        return askClosed(`Confiança insuficiente do classificador (${confidence.toFixed(2)} < ${this.minConfidence}).`);
      }
    }
    return { decision, reason: reason.slice(0, 500), source: "model" };
  }

  private async log(request: PermissionRequest & { resources?: string[] }, decision: PermissionDecision) {
    if (!this.audit || !request.owner) return;
    const detail: Record<string, unknown> = {
      decision: decision.decision,
      action: request.action,
      resource: request.resource,
      reason: decision.reason,
      source: decision.source,
      ...(request.resources && request.resources.length > 1 ? { resources: request.resources } : {}),
      ...(decision.cached ? { cached: true } : {}),
      ...(this.model ? { model: this.model } : {}),
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(request.permissionId ? { permissionId: request.permissionId } : {}),
    };
    const target = request.sessionId ?? request.permissionId;
    await this.audit.record(request.owner, "permission.auto", target, detail).catch(() => {});
  }
}

export type AutoPermissionGateDeps = {
  providers: Pick<ProviderSettings, "read">;
  audit?: AuditSink;
  request?: typeof fetch;
  timeoutMs?: number;
  minConfidence?: number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
  now?: () => number;
};

/** Per-owner policy resolver used by OpenCode when a session runs in auto mode. */
export class AutoPermissionGate {
  private readonly policies = new Map<string, { signature: string; policy: PermissionPolicy }>();

  constructor(private readonly deps: AutoPermissionGateDeps) {}

  private async policyFor(owner: string, profile: ProviderProfile): Promise<PermissionPolicy> {
    const signature = createHash("sha256").update(JSON.stringify({
      permissionMode: profile.permissionMode ?? "",
      autoPermissionModel: profile.autoPermissionModel ?? "",
      defaultModel: profile.defaultModel ?? "",
      litellmBaseUrl: profile.litellmBaseUrl ?? "",
      litellmApiKey: profile.litellmApiKey ?? "",
      goApiKey: profile.goApiKey ?? "",
      customProviders: (profile.customProviders ?? []).map(provider => [
        provider.id, provider.enabled, provider.baseUrl, provider.models, provider.auth, provider.headers, provider.secret ?? "",
      ]),
    })).digest("hex");
    const existing = this.policies.get(owner);
    if (existing?.signature === signature) return existing.policy;
    const config = await classifierForProfile(profile, this.deps.request ?? fetch);
    const policy = new PermissionPolicy({
      classifier: config?.classifier,
      model: config?.model,
      audit: this.deps.audit,
      timeoutMs: this.deps.timeoutMs,
      minConfidence: this.deps.minConfidence,
      cacheTtlMs: this.deps.cacheTtlMs,
      cacheMaxEntries: this.deps.cacheMaxEntries,
      now: this.deps.now,
    });
    this.policies.set(owner, { signature, policy });
    if (this.policies.size > 200) this.policies.delete(this.policies.keys().next().value as string);
    return policy;
  }

  async decide(session: { id: string; owner_id?: string }, permission: PendingPermission): Promise<PermissionDecision | undefined> {
    const owner = session.owner_id;
    if (!owner) return undefined;
    let profile: ProviderProfile;
    try { profile = await this.deps.providers.read(owner); }
    catch {
      const decision = askClosed("Não foi possível ler a configuração do modo automático.");
      if (this.deps.audit) {
        await this.deps.audit.record(owner, "permission.auto", session.id, {
          decision: decision.decision, action: permission.action, resource: permission.resources.join(" | "),
          reason: decision.reason, source: decision.source, sessionId: session.id, permissionId: permission.id,
        }).catch(() => {});
      }
      return decision;
    }
    if (profile.permissionMode !== "auto") return undefined;
    const policy = await this.policyFor(owner, profile);
    return policy.evaluateRequest({
      action: permission.action,
      resources: permission.resources,
      owner,
      sessionId: session.id,
      permissionId: permission.id,
    });
  }
}
