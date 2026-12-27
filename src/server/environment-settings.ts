import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import type { SQL } from "bun";
import { registerOwnerSecretSource, resetSecretCache } from "./utils/secret-redactor";

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const RESERVED_ENV_NAMES = new Set([
  "HOME",
  "PATH",
  "OPENCODE_PASSWORD",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "GIT_ASKPASS",
  "GIT_SSH_COMMAND",
]);
const RESERVED_ENV_PREFIXES = ["HARNESS_", "XDG_"];
const HOSTNAME_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;
const MAX_ENV_VARS = 100;
const MAX_ENV_VALUE = 4096;
const MAX_EGRESS_RULES = 100;
const MAX_EGRESS_NOTE = 160;
const MAX_EGRESS_PORTS = 16;

export class EnvironmentSettingsInputError extends Error {}

/** Stored variables exist but cannot be decrypted; starting a session without them would hide the loss. */
export class EnvironmentSettingsUnreadableError extends Error {
  constructor() {
    super("Não foi possível ler as variáveis de ambiente salvas; a chave HARNESS_AUTH_SECRET pode ter mudado. Abra Ambiente, informe as variáveis de novo e retome a sessão.");
  }
}

/** The settings changed after the person opened the page; saving would undo that change. */
export class EnvironmentSettingsStaleError extends Error {
  constructor() {
    super("As configurações do ambiente mudaram depois que esta página foi aberta. Recarregue a página e repita a alteração.");
  }
}

export interface StoredEnvVar {
  name: string;
  value: string;
  secret: boolean;
}

export interface EnvVarView {
  name: string;
  value?: string;
  secret: boolean;
  configured: boolean;
}

export interface EgressRule {
  target: string;
  ports: number[];
  note: string;
}

export interface EgressSyncStatus {
  applied: boolean;
  policyName: string;
  appliedCidrCount: number;
  resolvedHostCount: number;
  pendingHostnames: string[];
  syncedAt: string | null;
  error?: string;
}

export interface EgressPolicyApplier {
  apply(ownerId: string, rules: EgressRule[]): Promise<EgressSyncStatus>;
}

export type HostLookup = (hostname: string) => Promise<string[]>;

export interface ResolvedEgress {
  cidrs: Array<{ cidr: string; ports: number[]; note: string }>;
  resolvedHostCount: number;
  pendingHostnames: string[];
}

export interface EnvironmentSettingsView {
  envVars: EnvVarView[];
  egressAllowlist: EgressRule[];
  networkPolicyYaml: string;
  egressSync: EgressSyncStatus;
  encryptionEnabled: boolean;
  envVarsUnreadable: boolean;
  updatedAt: string | null;
}

export interface EnvVarUpdateInput {
  name: string;
  value?: string;
  secret?: boolean;
  keepExisting?: boolean;
}

export interface EnvironmentSettingsUpdate {
  envVars?: EnvVarUpdateInput[];
  egressAllowlist?: Array<{ target: string; ports?: number[] | string; note?: string }>;
  /** `updatedAt` of the settings being edited (`null` when nothing was saved yet). */
  basedOn?: string | null;
}

export interface StoredEnvironmentSettings {
  envVarsEncrypted: string;
  egressAllowlist: EgressRule[];
  updatedAt: string | null;
}

export interface EnvironmentSettingsStore {
  read(environmentId: string, ownerId: string): Promise<StoredEnvironmentSettings | null>;
  save(environmentId: string, ownerId: string, value: { envVarsEncrypted: string; egressAllowlist: EgressRule[] }): Promise<string>;
  /** Encrypted variables of every owner, read once at startup to know what to redact. */
  listEncrypted?(environmentId: string): Promise<{ ownerId: string; encrypted: string }[]>;
}

function cipherKey(secret: string): Buffer {
  if (Buffer.byteLength(secret) < 32) {
    throw new Error("A criptografia de variáveis secretas não está configurada (HARNESS_AUTH_SECRET com pelo menos 32 bytes).");
  }
  return createHmac("sha256", secret).update("harness-remote/environment-settings/v1").digest();
}

export function encryptEnvVars(items: StoredEnvVar[], secret: string): string {
  if (!items.length) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(secret), iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify(items), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${payload.toString("base64")}`;
}

export function decryptEnvVars(encoded: string, secret: string): StoredEnvVar[] {
  if (!encoded) return [];
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Formato de variáveis criptografadas inválido.");
  const [, ivB64, tagB64, dataB64] = parts;
  const decipher = createDecipheriv("aes-256-gcm", cipherKey(secret), Buffer.from(ivB64!, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tagB64!, "base64"));
  const json = Buffer.concat([decipher.update(Buffer.from(dataB64!, "base64")), decipher.final()]).toString("utf8");
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is StoredEnvVar => (
    Boolean(item) &&
    typeof item === "object" &&
    typeof (item as StoredEnvVar).name === "string" &&
    typeof (item as StoredEnvVar).value === "string" &&
    typeof (item as StoredEnvVar).secret === "boolean"
  ));
}

function isReservedEnvName(name: string): boolean {
  if (RESERVED_ENV_NAMES.has(name)) return true;
  return RESERVED_ENV_PREFIXES.some(prefix => name.startsWith(prefix));
}

export function parseEnvName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!ENV_NAME.test(name)) {
    throw new EnvironmentSettingsInputError(`Nome de variável inválido: "${name || "(vazio)"}". Use letras, números e "_" (começando com letra ou "_").`);
  }
  if (isReservedEnvName(name)) {
    throw new EnvironmentSettingsInputError(`A variável "${name}" é reservada pelo Harness Remote e não pode ser sobrescrita.`);
  }
  return name;
}

function checkEnvValue(name: string, value: string): void {
  if (value.length > MAX_ENV_VALUE) {
    throw new EnvironmentSettingsInputError(`O valor de "${name}" excede ${MAX_ENV_VALUE} caracteres.`);
  }
  if (value.includes("\0")) {
    throw new EnvironmentSettingsInputError(`O valor de "${name}" não pode conter bytes nulos.`);
  }
}

function isValidIpv4Target(target: string): { valid: boolean; blocked: boolean; cidr: string | null } {
  const match = IPV4_RE.exec(target);
  if (!match) return { valid: false, blocked: false, cidr: null };
  const octets = [match[1], match[2], match[3], match[4]].map(Number);
  if (octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) {
    return { valid: false, blocked: false, cidr: null };
  }
  const prefix = match[5] !== undefined ? Number(match[5]) : 32;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return { valid: false, blocked: false, cidr: null };
  }
  // Reject overly broad 0.0.0.0/0 and cloud metadata link-local range.
  if (prefix === 0) return { valid: true, blocked: true, cidr: null };
  if (octets[0] === 169 && octets[1] === 254) return { valid: true, blocked: true, cidr: null };
  return { valid: true, blocked: false, cidr: `${octets.join(".")}/${prefix}` };
}

function parsePorts(raw: number[] | string | undefined): number[] {
  if (raw === undefined) return [];
  const items = Array.isArray(raw)
    ? raw
    : raw.split(",").map(part => part.trim()).filter(Boolean).map(Number);
  if (items.length > MAX_EGRESS_PORTS) {
    throw new EnvironmentSettingsInputError(`Informe no máximo ${MAX_EGRESS_PORTS} portas por regra de egress.`);
  }
  const unique = new Set<number>();
  for (const port of items) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new EnvironmentSettingsInputError("Portas de egress devem ser números inteiros entre 1 e 65535.");
    }
    unique.add(port);
  }
  return [...unique].sort((a, b) => a - b);
}

export function validateEnvironmentSettingsUpdate(input: unknown): EnvironmentSettingsUpdate {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new EnvironmentSettingsInputError("Corpo de configurações do ambiente inválido.");
  }
  const body = input as Record<string, unknown>;
  const update: EnvironmentSettingsUpdate = {};
  if (body.basedOn !== undefined) {
    if (body.basedOn !== null && typeof body.basedOn !== "string") throw new EnvironmentSettingsInputError("Versão das configurações do ambiente inválida.");
    update.basedOn = body.basedOn;
  }

  if (body.envVars !== undefined) {
    if (!Array.isArray(body.envVars)) {
      throw new EnvironmentSettingsInputError("As variáveis de ambiente devem ser uma lista.");
    }
    if (body.envVars.length > MAX_ENV_VARS) {
      throw new EnvironmentSettingsInputError(`Informe no máximo ${MAX_ENV_VARS} variáveis de ambiente.`);
    }
    const seen = new Set<string>();
    const vars: EnvVarUpdateInput[] = [];
    for (const raw of body.envVars) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new EnvironmentSettingsInputError("Cada variável de ambiente deve ser um objeto válido.");
      }
      const item = raw as Record<string, unknown>;
      const name = parseEnvName(item.name);
      if (seen.has(name)) {
        throw new EnvironmentSettingsInputError(`A variável "${name}" foi informada mais de uma vez.`);
      }
      seen.add(name);
      const secret = item.secret === true;
      const keepExisting = item.keepExisting === true;
      const value = item.value === undefined ? undefined : String(item.value);
      if (value !== undefined) checkEnvValue(name, value);
      vars.push({ name, value, secret, keepExisting });
    }
    update.envVars = vars;
  }

  if (body.egressAllowlist !== undefined) {
    if (!Array.isArray(body.egressAllowlist)) {
      throw new EnvironmentSettingsInputError("A lista de endereços de egress deve ser uma lista.");
    }
    if (body.egressAllowlist.length > MAX_EGRESS_RULES) {
      throw new EnvironmentSettingsInputError(`Informe no máximo ${MAX_EGRESS_RULES} endereços de egress.`);
    }
    const seen = new Set<string>();
    const rules: Array<{ target: string; ports?: number[] | string; note?: string }> = [];
    for (const raw of body.egressAllowlist) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new EnvironmentSettingsInputError("Cada regra de egress deve ser um objeto válido.");
      }
      const item = raw as Record<string, unknown>;
      const target = typeof item.target === "string" ? item.target.trim().toLowerCase() : "";
      if (!target) {
        throw new EnvironmentSettingsInputError("Informe o host, IP ou CIDR da regra de egress.");
      }
      if (target.includes("://") || target.includes("@") || /\s/.test(target)) {
        throw new EnvironmentSettingsInputError(`Endereço de egress inválido: "${target}". Informe apenas host (ex.: api.example.com), IPv4 ou CIDR.`);
      }
      const ipv4 = isValidIpv4Target(target);
      if (ipv4.valid) {
        if (ipv4.blocked) {
          throw new EnvironmentSettingsInputError(`Endereço de egress bloqueado por segurança: "${target}".`);
        }
      } else if (!HOSTNAME_RE.test(target)) {
        throw new EnvironmentSettingsInputError(`Endereço de egress inválido: "${target}". Use hostname (ex.: api.example.com), *.example.com, IPv4 ou CIDR.`);
      }
      if (seen.has(target)) {
        throw new EnvironmentSettingsInputError(`O endereço de egress "${target}" está duplicado.`);
      }
      seen.add(target);
      const ports = item.ports !== undefined && item.ports !== null && (Array.isArray(item.ports) || typeof item.ports === "string")
        ? parsePorts(item.ports as number[] | string)
        : [];
      const note = typeof item.note === "string" ? item.note.trim() : "";
      if (note.length > MAX_EGRESS_NOTE) {
        throw new EnvironmentSettingsInputError(`A nota da regra "${target}" excede ${MAX_EGRESS_NOTE} caracteres.`);
      }
      rules.push({ target, ports, note });
    }
    update.egressAllowlist = rules;
  }

  return update;
}

export function egressPolicyName(ownerId: string): string {
  const hash = createHash("sha256").update(ownerId).digest("hex").slice(0, 12);
  return `session-egress-allowlist-${hash}`;
}

export async function defaultHostLookup(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true, family: 4 });
  return records.map(record => record.address);
}

export async function resolveEgressRules(rules: EgressRule[], lookupHost: HostLookup = defaultHostLookup): Promise<ResolvedEgress> {
  const cidrs: Array<{ cidr: string; ports: number[]; note: string }> = [];
  const pendingHostnames: string[] = [];
  const seen = new Set<string>();
  let resolvedHostCount = 0;

  for (const rule of rules) {
    const ipv4 = isValidIpv4Target(rule.target);
    if (ipv4.valid && !ipv4.blocked && ipv4.cidr) {
      const key = `${ipv4.cidr}|${rule.ports.join(",")}`;
      if (!seen.has(key)) {
        seen.add(key);
        cidrs.push({ cidr: ipv4.cidr, ports: rule.ports, note: rule.note });
      }
      continue;
    }
    if (rule.target.startsWith("*.")) {
      pendingHostnames.push(rule.target);
      continue;
    }
    try {
      const addresses = await lookupHost(rule.target);
      const validAddresses = addresses.filter(address => {
        const parsed = isValidIpv4Target(address);
        return parsed.valid && !parsed.blocked && parsed.cidr;
      });
      if (!validAddresses.length) {
        pendingHostnames.push(rule.target);
        continue;
      }
      resolvedHostCount += 1;
      for (const address of validAddresses) {
        const cidr = `${address}/32`;
        const key = `${cidr}|${rule.ports.join(",")}`;
        if (!seen.has(key)) {
          seen.add(key);
          cidrs.push({ cidr, ports: rule.ports, note: rule.note || rule.target });
        }
      }
    } catch {
      pendingHostnames.push(rule.target);
    }
  }

  return { cidrs, resolvedHostCount, pendingHostnames };
}

export function buildEgressNetworkPolicy(
  namespace: string,
  policyName: string,
  cidrs: Array<{ cidr: string; ports: number[]; note: string }>,
) {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: {
      name: policyName,
      namespace: namespace || "harness-sessions",
      labels: { "app.kubernetes.io/managed-by": "harness-remote" },
    },
    spec: {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [
        {
          to: [{
            namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } },
          }],
          ports: [
            { protocol: "UDP", port: 53 },
            { protocol: "TCP", port: 53 },
          ],
        },
        ...cidrs.map(rule => ({
          to: [{ ipBlock: { cidr: rule.cidr } }],
          ...(rule.ports.length ? { ports: rule.ports.map(port => ({ protocol: "TCP", port })) } : {}),
        })),
      ],
    },
  };
}

export function renderEgressNetworkPolicy(namespace: string, rules: EgressRule[]): string {
  const safeNamespace = namespace || "harness-sessions";
  const lines = [
    "apiVersion: networking.k8s.io/v1",
    "kind: NetworkPolicy",
    "metadata:",
    "  name: session-egress-allowlist",
    `  namespace: ${safeNamespace}`,
    "spec:",
    "  podSelector: {}",
    "  policyTypes: [\"Egress\"]",
    "  egress:",
    "    - to:",
    "        - namespaceSelector:",
    "            matchLabels:",
    "              kubernetes.io/metadata.name: kube-system",
    "      ports:",
    "        - { protocol: UDP, port: 53 }",
    "        - { protocol: TCP, port: 53 }",
  ];

  const cidrRules: EgressRule[] = [];
  const hostRules: EgressRule[] = [];
  for (const rule of rules) {
    const ipv4 = isValidIpv4Target(rule.target);
    if (ipv4.valid && !ipv4.blocked && ipv4.cidr) cidrRules.push({ ...rule, target: ipv4.cidr });
    else hostRules.push(rule);
  }

  for (const rule of cidrRules) {
    if (rule.note) lines.push(`    # ${rule.note.replace(/\r?\n/g, " ")}`);
    lines.push("    - to:");
    lines.push("        - ipBlock:");
    lines.push(`            cidr: ${rule.target}`);
    if (rule.ports.length) {
      lines.push("      ports:");
      for (const port of rule.ports) {
        lines.push(`        - { protocol: TCP, port: ${port} }`);
      }
    }
  }

  if (hostRules.length) {
    lines.push("    # Hostnames exigem CNI com suporte a FQDN (Cilium/Calico) ou proxy de egress:");
    for (const rule of hostRules) {
      const portText = rule.ports.length ? ` (TCP ${rule.ports.join(", ")})` : "";
      const noteText = rule.note ? ` — ${rule.note.replace(/\r?\n/g, " ")}` : "";
      lines.push(`    # - ${rule.target}${portText}${noteText}`);
    }
  }

  return lines.join("\n");
}

function parseEgressJson(value: unknown): EgressRule[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try { list = JSON.parse(value); }
    catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    .map(item => ({
      target: typeof item.target === "string" ? item.target : "",
      ports: Array.isArray(item.ports) ? item.ports.filter((p): p is number => typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 65535) : [],
      note: typeof item.note === "string" ? item.note : "",
    }))
    .filter(item => Boolean(item.target));
}

export class SqlEnvironmentSettingsStore implements EnvironmentSettingsStore {
  constructor(private readonly db: SQL) {}

  async read(environmentId: string, ownerId: string): Promise<StoredEnvironmentSettings | null> {
    const [row] = await this.db<{ env_vars_encrypted: string; egress_allowlist: unknown; updated_at: string | Date }[]>`
      SELECT env_vars_encrypted, egress_allowlist, updated_at
      FROM harness_environment_settings
      WHERE environment_id = ${environmentId} AND owner_id = ${ownerId}
    `;
    if (!row) return null;
    return {
      envVarsEncrypted: row.env_vars_encrypted ?? "",
      egressAllowlist: parseEgressJson(row.egress_allowlist),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
  }

  async listEncrypted(environmentId: string): Promise<{ ownerId: string; encrypted: string }[]> {
    return this.db<{ ownerId: string; encrypted: string }[]>`
      SELECT owner_id AS "ownerId", env_vars_encrypted AS encrypted FROM harness_environment_settings
      WHERE environment_id = ${environmentId} AND env_vars_encrypted <> ''`;
  }

  async save(environmentId: string, ownerId: string, value: { envVarsEncrypted: string; egressAllowlist: EgressRule[] }): Promise<string> {
    const [row] = await this.db<{ updated_at: string | Date }[]>`
      INSERT INTO harness_environment_settings (environment_id, owner_id, env_vars_encrypted, egress_allowlist, updated_at)
      VALUES (${environmentId}, ${ownerId}, ${value.envVarsEncrypted}, ${this.db.json(value.egressAllowlist)}, now())
      ON CONFLICT (environment_id, owner_id) DO UPDATE SET
        env_vars_encrypted = EXCLUDED.env_vars_encrypted,
        egress_allowlist = EXCLUDED.egress_allowlist,
        updated_at = now()
      RETURNING updated_at
    `;
    return row?.updated_at instanceof Date ? row.updated_at.toISOString() : String(row?.updated_at ?? new Date().toISOString());
  }
}

export class EnvironmentSettings {
  private readonly encryptionEnabled: boolean;
  private readonly lastSync = new Map<string, EgressSyncStatus>();
  /** Secret values seen by owner, replaced ones included: older transcripts still carry them. */
  private readonly knownSecrets = new Map<string, Set<string>>();
  private readonly writes = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: EnvironmentSettingsStore,
    private readonly environmentId: string,
    private readonly namespace: string,
    private readonly secret: string,
    private readonly egressApplier?: EgressPolicyApplier,
  ) {
    this.encryptionEnabled = Buffer.byteLength(secret) >= 32;
    registerOwnerSecretSource(owner => this.knownSecrets.get(owner) ?? []);
  }

  private decrypt(ownerId: string, encoded: string): StoredEnvVar[] {
    if (!encoded) return [];
    let vars: StoredEnvVar[];
    try { vars = decryptEnvVars(encoded, this.secret); }
    catch { throw new EnvironmentSettingsUnreadableError(); }
    this.remember(ownerId, vars);
    return vars;
  }

  private remember(ownerId: string, vars: StoredEnvVar[]): void {
    const known = this.knownSecrets.get(ownerId) ?? new Set<string>();
    const fresh = vars.filter(item => item.secret && item.value && !known.has(item.value));
    if (!fresh.length) return;
    for (const item of fresh) known.add(item.value);
    this.knownSecrets.set(ownerId, known);
    resetSecretCache();
  }

  /** Stored variables, or `undefined` when they exist and cannot be decrypted. */
  private tryDecrypt(ownerId: string, encoded: string): StoredEnvVar[] | undefined {
    try { return this.decrypt(ownerId, encoded); }
    catch (failure) {
      if (failure instanceof EnvironmentSettingsUnreadableError) return undefined;
      throw failure;
    }
  }

  /** Teaches the redactor every stored secret before the first transcript is served. Returns how many owners are unreadable. */
  async loadSecrets(): Promise<number> {
    const rows = await this.store.listEncrypted?.(this.environmentId) ?? [];
    return rows.filter(row => this.tryDecrypt(row.ownerId, row.encrypted) === undefined).length;
  }

  /** The row is read, changed and written back, so writers of the same owner take turns. */
  private exclusive<T>(ownerId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.writes.get(ownerId) ?? Promise.resolve()).then(work, work);
    const settled = run.then(() => {}, () => {});
    this.writes.set(ownerId, settled);
    void settled.then(() => { if (this.writes.get(ownerId) === settled) this.writes.delete(ownerId); });
    return run;
  }

  private defaultSyncStatus(ownerId: string, rules: EgressRule[]): EgressSyncStatus {
    const cached = this.lastSync.get(ownerId);
    if (cached) return cached;
    return {
      applied: false,
      policyName: egressPolicyName(ownerId),
      appliedCidrCount: 0,
      resolvedHostCount: 0,
      pendingHostnames: rules.filter(rule => !isValidIpv4Target(rule.target).valid).map(rule => rule.target),
      syncedAt: null,
    };
  }

  async syncEgress(ownerId: string, rules?: EgressRule[]): Promise<EgressSyncStatus> {
    const targetRules = rules ?? (await this.store.read(this.environmentId, ownerId))?.egressAllowlist ?? [];
    const policyName = egressPolicyName(ownerId);
    if (!this.egressApplier) {
      const status: EgressSyncStatus = {
        applied: false,
        policyName,
        appliedCidrCount: 0,
        resolvedHostCount: 0,
        pendingHostnames: targetRules.filter(rule => !isValidIpv4Target(rule.target).valid).map(rule => rule.target),
        syncedAt: null,
        error: "Executor Kubernetes indisponível para aplicar NetworkPolicy automaticamente.",
      };
      this.lastSync.set(ownerId, status);
      return status;
    }
    try {
      const status = await this.egressApplier.apply(ownerId, targetRules);
      this.lastSync.set(ownerId, status);
      return status;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Falha ao aplicar NetworkPolicy no cluster.";
      const status: EgressSyncStatus = {
        applied: false,
        policyName,
        appliedCidrCount: 0,
        resolvedHostCount: 0,
        pendingHostnames: targetRules.filter(rule => !isValidIpv4Target(rule.target).valid).map(rule => rule.target),
        syncedAt: new Date().toISOString(),
        error: message,
      };
      this.lastSync.set(ownerId, status);
      return status;
    }
  }

  private view(vars: StoredEnvVar[] | undefined, egressAllowlist: EgressRule[], egressSync: EgressSyncStatus, updatedAt: string | null): EnvironmentSettingsView {
    return {
      envVars: (vars ?? []).map(item => ({
        name: item.name,
        ...(item.secret ? {} : { value: item.value }),
        secret: item.secret,
        configured: true,
      })),
      egressAllowlist,
      networkPolicyYaml: renderEgressNetworkPolicy(this.namespace, egressAllowlist),
      egressSync,
      encryptionEnabled: this.encryptionEnabled,
      envVarsUnreadable: vars === undefined,
      updatedAt,
    };
  }

  async publicView(ownerId: string): Promise<EnvironmentSettingsView> {
    const stored = await this.store.read(this.environmentId, ownerId);
    const egressAllowlist = stored?.egressAllowlist ?? [];
    return this.view(this.tryDecrypt(ownerId, stored?.envVarsEncrypted ?? ""), egressAllowlist, this.defaultSyncStatus(ownerId, egressAllowlist), stored?.updatedAt ?? null);
  }

  update(ownerId: string, input: EnvironmentSettingsUpdate): Promise<EnvironmentSettingsView> {
    return this.exclusive(ownerId, () => this.write(ownerId, input));
  }

  /** Adds or replaces one secret variable, keeping every other one. */
  async setSecret(ownerId: string, rawName: string, value: string): Promise<void> {
    const name = parseEnvName(rawName);
    if (!value) throw new EnvironmentSettingsInputError(`Informe o valor de "${name}".`);
    checkEnvValue(name, value);
    await this.exclusive(ownerId, async () => {
      const stored = await this.store.read(this.environmentId, ownerId);
      const others = this.decrypt(ownerId, stored?.envVarsEncrypted ?? "").filter(item => item.name !== name);
      if (others.length >= MAX_ENV_VARS) throw new EnvironmentSettingsInputError(`Informe no máximo ${MAX_ENV_VARS} variáveis de ambiente.`);
      const envVars = [...others.map(item => ({ name: item.name, secret: item.secret, keepExisting: true })), { name, value, secret: true }];
      await this.write(ownerId, { envVars });
    });
  }

  private resolveVars(items: EnvVarUpdateInput[], existing: StoredEnvVar[]): StoredEnvVar[] {
    if (items.length > 0 && !this.encryptionEnabled) {
      throw new EnvironmentSettingsInputError("Para salvar variáveis de ambiente, configure HARNESS_AUTH_SECRET com pelo menos 32 bytes.");
    }
    const existingByName = new Map(existing.map(item => [item.name, item]));
    return items.map(item => {
      const previous = existingByName.get(item.name);
      const secret = item.secret === true;
      const blankSecret = secret && !item.value && previous?.secret;
      if (previous && (item.keepExisting || blankSecret)) return { name: item.name, value: previous.value, secret };
      if (item.keepExisting && !item.value) {
        throw new EnvironmentSettingsInputError(`Informe o valor de "${item.name}": não há valor salvo para manter.`);
      }
      return { name: item.name, value: item.value ?? "", secret };
    });
  }

  private async write(ownerId: string, input: EnvironmentSettingsUpdate): Promise<EnvironmentSettingsView> {
    const stored = await this.store.read(this.environmentId, ownerId);
    if (input.basedOn !== undefined && input.basedOn !== (stored?.updatedAt ?? null)) throw new EnvironmentSettingsStaleError();
    const existing = this.tryDecrypt(ownerId, stored?.envVarsEncrypted ?? "");
    const vars = input.envVars === undefined ? existing : this.resolveVars(input.envVars, existing ?? []);
    if (vars) this.remember(ownerId, vars);

    const nextEgress: EgressRule[] = input.egressAllowlist !== undefined
      ? input.egressAllowlist.map(rule => ({
          target: rule.target,
          ports: Array.isArray(rule.ports) ? rule.ports : parsePorts(rule.ports),
          note: rule.note ?? "",
        }))
      : (stored?.egressAllowlist ?? []);

    // Variables this request does not mention keep their stored bytes, readable or not.
    const envVarsEncrypted = input.envVars === undefined ? stored?.envVarsEncrypted ?? ""
      : vars?.length ? encryptEnvVars(vars, this.secret) : "";
    const updatedAt = await this.store.save(this.environmentId, ownerId, { envVarsEncrypted, egressAllowlist: nextEgress });
    return this.view(vars, nextEgress, await this.syncEgress(ownerId, nextEgress), updatedAt);
  }

  async runtimeEnv(ownerId: string): Promise<Record<string, string>> {
    const stored = await this.store.read(this.environmentId, ownerId);
    const vars = this.decrypt(ownerId, stored?.envVarsEncrypted ?? "");
    const env: Record<string, string> = {};
    for (const item of vars) {
      if (!isReservedEnvName(item.name)) env[item.name] = item.value;
    }
    return env;
  }
}
