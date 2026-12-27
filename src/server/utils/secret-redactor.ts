/**
 * Scrubs credentials from text that leaves the manager process: transcripts
 * (persisted and returned to the browser), SSE frames, error messages and
 * task logs. Agents print whatever they read — env dumps, config files,
 * failing curl commands — and those transcripts are shown on any device the
 * operator opens the app on.
 *
 * Two layers: exact values of known secrets (server env and account
 * credentials) and well-known token shapes. Values a person typed as secret
 * variables count only for that person: applied to everyone, another account
 * could find them by guessing, and a common word would erase their text.
 */

export const REDACTED = "[REDACTED]";
const MIN_SECRET_LENGTH = 8;

const TOKEN_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  // Anchored to the header: a bare "Basic <word>" is ordinary prose.
  /(\bAuthorization:\s*Basic\s+)[A-Za-z0-9+/]+={0,2}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
  // URL userinfo; lookbehind/lookahead keep scheme and host: https://[REDACTED]@host
  /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]*:[^\s/@]+(?=@)/gi,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  // Credentials passed on a command line, which approval notifications now show.
  /(--(?:password|passwd|token|secret|api-key|auth-token)(?:=|\s+))[^\s"'`;]{4,}/gi,
  /(\b(?:X-)?(?:Api-Key|Auth-Token|Access-Token|Private-Token):\s*)[^\s"'`;]{8,}/gi,
  /(\b_authToken\s*=\s*)[^\s"'`;]+/g,
  // Secret-looking environment assignments printed by a shell or an env dump.
  /(\b[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY)\s*=\s*)(["']?)([^\s"'`;]{8,})\2/gi,
];

/** Env names whose values count as secrets even when the server does not own them directly. */
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|_KEY$|PRIVATE_KEY|ACCESS_KEY)/i;
const SERVER_ONLY_ENV = /^(?:DATABASE_URL|POSTGRES_URL|HARNESS_AUTH_SECRET|HARNESS_API_TOKEN|HARNESS_METRICS_TOKEN|HARNESS_PUSH_VAPID_PRIVATE|HARNESS_.*_CLIENT_SECRET)$/;

type SecretSource = () => Iterable<string | null | undefined>;
const sources: SecretSource[] = [];

export function registerSecretSource(source: SecretSource): void {
  sources.push(source);
}

type OwnerSecretSource = (owner: string) => Iterable<string>;
const ownerSources: OwnerSecretSource[] = [];

export function registerOwnerSecretSource(source: OwnerSecretSource): void {
  ownerSources.push(source);
}

function envSecrets(env: Record<string, string | undefined> = process.env): string[] {
  return Object.entries(env)
    .filter(([name]) => SECRET_ENV.test(name) || SERVER_ONLY_ENV.test(name))
    .map(([, value]) => value ?? "");
}

const cache = new Map<string, { at: number; values: string[] }>();
function knownSecrets(owner = ""): string[] {
  // Settings change rarely; re-reading them for every log line would be wasteful.
  const cached = cache.get(owner);
  if (cached && Date.now() - cached.at < 5_000) return cached.values;
  const values = new Set<string>();
  const add = (value: string | null | undefined) => {
    const v = value?.trim();
    if (!v || v.length < MIN_SECRET_LENGTH) return;
    values.add(v);
    // Tool output is often serialized JSON, where quotes and line breaks arrive escaped.
    values.add(JSON.stringify(v).slice(1, -1));
  };
  for (const value of envSecrets()) add(value);
  for (const source of [...sources, ...(owner ? ownerSources.map(read => () => read(owner)) : [])]) {
    try {
      for (const value of source()) add(value);
    } catch {
      /* a failing source must never break logging */
    }
  }
  // Longest first, so a secret containing another is replaced whole.
  const sorted = [...values].sort((a, b) => b.length - a.length);
  cache.set(owner, { at: Date.now(), values: sorted });
  return sorted;
}

export function resetSecretCache(): void {
  cache.clear();
}

export function redactSecrets(text: string, owner?: string | null): string {
  if (!text) return text;
  let out = text;
  for (const secret of knownSecrets(owner ?? "")) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replace(pattern, (...args: unknown[]) => {
      const match = String(args[0]);
      // replace() appends offset and the full input after the capture groups.
      const groups = args.slice(1, -2);
      if (groups.length >= 2) {
        const [prefix, quote] = groups.map(String);
        return `${prefix}${quote}${REDACTED}${quote}`;
      }
      if (groups.length === 1) return `${String(groups[0])}${REDACTED}`;
      return REDACTED;
    });
  }
  return out;
}

/** Protocol words the app reads back; a secret that is also a plain word must not break the transcript. */
const STRUCTURAL_KEYS = new Set(["role", "type", "outcome", "status"]);
const isProtocolWord = (key: string, value: unknown) => STRUCTURAL_KEYS.has(key) && typeof value === "string" && /^[a-z][a-z-]{0,19}$/.test(value);

/** Redacts every string inside a JSON-like value (transcripts preserve their shape). */
export function redactJson<T>(value: T, owner?: string | null): T {
  if (typeof value === "string") return redactSecrets(value, owner) as T;
  if (Array.isArray(value)) return value.map(item => redactJson(item, owner)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isProtocolWord(key, item) ? item : redactJson(item, owner)])) as T;
  }
  return value;
}
