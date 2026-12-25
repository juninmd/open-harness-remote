import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import type { SQL } from "bun";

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
}

export interface StoredEnvironmentSettings {
  envVarsEncrypted: string;
  egressAllowlist: EgressRule[];
  updatedAt: string | null;
}

export interface EnvironmentSettingsStore {
  read(environmentId: string, ownerId: string): Promise<StoredEnvironmentSettings | null>;
  save(environmentId: string, ownerId: string, value: { envVarsEncrypted: string; egressAllowlist: EgressRule[] }): Promise<string>;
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
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!ENV_NAME.test(name)) {
        throw new EnvironmentSettingsInputError(`Nome de variável inválido: "${name || "(vazio)"}". Use letras, números e "_" (começando com letra ou "_").`);
      }
      if (isReservedEnvName(name)) {
        throw new EnvironmentSettingsInputError(`A variável "${name}" é reservada pelo Harness Remote e não pode ser sobrescrita.`);
      }
      if (seen.has(name)) {
        throw new EnvironmentSettingsInputError(`A variável "${name}" foi informada mais de uma vez.`);
      }
      seen.add(name);
      const secret = item.secret === true;
      const keepExisting = item.keepExisting === true;
      const value = item.value === undefined ? undefined : String(item.value);
      if (value !== undefined) {
        if (value.length > MAX_ENV_VALUE) {
          throw new EnvironmentSettingsInputError(`O valor de "${name}" excede ${MAX_ENV_VALUE} caracteres.`);
        }
        if (value.includes("\0")) {
          throw new EnvironmentSettingsInputError(`O valor de "${name}" não pode conter bytes nulos.`);
        }
      }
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

  constructor(
    private readonly store: EnvironmentSettingsStore,
    private readonly environmentId: string,
    private readonly namespace: string,
    private readonly secret: string,
    private readonly egressApplier?: EgressPolicyApplier,
  ) {
    this.encryptionEnabled = Buffer.byteLength(secret) >= 32;
  }

  private readVars(stored: StoredEnvironmentSettings | null): StoredEnvVar[] {
    if (!stored?.envVarsEncrypted) return [];
    if (!this.encryptionEnabled) return [];
    try { return decryptEnvVars(stored.envVarsEncrypted, this.secret); }
    catch { return []; }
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

  async publicView(ownerId: string): Promise<EnvironmentSettingsView> {
    const stored = await this.store.read(this.environmentId, ownerId);
    const vars = this.readVars(stored);
    const egressAllowlist = stored?.egressAllowlist ?? [];
    return {
      envVars: vars.map(item => ({
        name: item.name,
        ...(item.secret ? {} : { value: item.value }),
        secret: item.secret,
        configured: true,
      })),
      egressAllowlist,
      networkPolicyYaml: renderEgressNetworkPolicy(this.namespace, egressAllowlist),
      egressSync: this.defaultSyncStatus(ownerId, egressAllowlist),
      encryptionEnabled: this.encryptionEnabled,
      updatedAt: stored?.updatedAt ?? null,
    };
  }

  async update(ownerId: string, input: EnvironmentSettingsUpdate): Promise<EnvironmentSettingsView> {
    const stored = await this.store.read(this.environmentId, ownerId);
    const existingVars = this.readVars(stored);
    const existingByName = new Map(existingVars.map(item => [item.name, item]));

    let nextVars = existingVars;
    if (input.envVars !== undefined) {
      if (input.envVars.length > 0 && !this.encryptionEnabled) {
        throw new EnvironmentSettingsInputError("Para salvar variáveis de ambiente, configure HARNESS_AUTH_SECRET com pelo menos 32 bytes.");
      }
      const resolved: StoredEnvVar[] = [];
      for (const item of input.envVars) {
        const previous = existingByName.get(item.name);
        const secret = item.secret === true;
        if (item.keepExisting && previous) {
          resolved.push({ name: item.name, value: previous.value, secret });
          continue;
        }
        if (secret && (item.value === undefined || item.value === "") && previous?.secret) {
          resolved.push({ name: item.name, value: previous.value, secret: true });
          continue;
        }
        resolved.push({ name: item.name, value: item.value ?? "", secret });
      }
      nextVars = resolved;
    }

    const nextEgress: EgressRule[] = input.egressAllowlist !== undefined
      ? input.egressAllowlist.map(rule => ({
          target: rule.target,
          ports: Array.isArray(rule.ports) ? rule.ports : parsePorts(rule.ports),
          note: rule.note ?? "",
        }))
      : (stored?.egressAllowlist ?? []);

    const envVarsEncrypted = nextVars.length ? encryptEnvVars(nextVars, this.secret) : "";
    const updatedAt = await this.store.save(this.environmentId, ownerId, {
      envVarsEncrypted,
      egressAllowlist: nextEgress,
    });
    const egressSync = await this.syncEgress(ownerId, nextEgress);

    return {
      envVars: nextVars.map(item => ({
        name: item.name,
        ...(item.secret ? {} : { value: item.value }),
        secret: item.secret,
        configured: true,
      })),
      egressAllowlist: nextEgress,
      networkPolicyYaml: renderEgressNetworkPolicy(this.namespace, nextEgress),
      egressSync,
      encryptionEnabled: this.encryptionEnabled,
      updatedAt,
    };
  }

  async runtimeEnv(ownerId: string): Promise<Record<string, string>> {
    const stored = await this.store.read(this.environmentId, ownerId);
    const vars = this.readVars(stored);
    const env: Record<string, string> = {};
    for (const item of vars) {
      if (!isReservedEnvName(item.name)) env[item.name] = item.value;
    }
    return env;
  }
}
