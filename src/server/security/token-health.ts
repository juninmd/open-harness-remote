/**
 * Git provider token health for stored account credentials.
 *
 * A manager login outlives a revoked/expired GitHub token; without a check the
 * user stays signed in but every git/PR call fails with a generic rejection.
 * One cached probe per token keeps diagnostics honest without hammering the API.
 */
import { createHash } from "node:crypto";

export type TokenStatus = "valid" | "invalid" | "unknown";

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { expiresAt: number; status: TokenStatus }>();

export function resetTokenHealthCache(): void {
  cache.clear();
}

type TokenProbeOptions = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
};

async function probeTokenStatus(url: string, token: string, options: TokenProbeOptions = {}): Promise<TokenStatus> {
  if (!token) return "unknown";
  const now = options.now ?? Date.now;
  const key = createHash("sha256").update(`${url}\n${token}`).digest("base64url");
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now()) return hit.status;
  let status: TokenStatus = "unknown";
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "Harness-Remote",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    status = response.status === 200 ? "valid" : response.status === 401 || response.status === 403 ? "invalid" : "unknown";
  } catch {
    // Network failure is not proof of a bad token; keep the session.
    status = "unknown";
  }
  cache.set(key, { expiresAt: now() + (options.ttlMs ?? TTL_MS), status });
  return status;
}

export function gitHubTokenStatus(token: string, options: TokenProbeOptions = {}): Promise<TokenStatus> {
  return probeTokenStatus("https://api.github.com/user", token, options);
}

export function gitLabTokenStatus(baseUrl: string, token: string, options: TokenProbeOptions = {}): Promise<TokenStatus> {
  return probeTokenStatus(`${baseUrl.replace(/\/+$/, "")}/api/v4/user`, token, options);
}
