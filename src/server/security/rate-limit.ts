/**
 * Small fixed-window limiter for unauthenticated endpoints.
 *
 * A single process is enough here: the deployment runs one replica, and the
 * goal is to stop scripted abuse of the login/callback routes, not to meter
 * authenticated work.
 */
export class FixedWindowLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Registers one request; false means the caller is over the limit. */
  take(key: string): boolean {
    const now = this.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      this.prune(now);
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count += 1;
    return true;
  }

  /** Drops expired keys so a long-lived process does not grow without bound. */
  private prune(now: number): void {
    if (this.hits.size < 1000) return;
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }
}

/**
 * Client identity behind the ingress. Each proxy appends the peer it saw to X-Forwarded-For, so only the
 * last `trustedHops` entries were written by our own proxies; the leftmost ones are whatever the client
 * sent, and keying on them let a script rotate a fake prefix past the login limit.
 */
export function clientKey(headers: Headers, options: { trustedHops?: number; peer?: string } = {}): string {
  const hops = options.trustedHops ?? 1;
  const chain = (headers.get("x-forwarded-for") ?? "").split(",").map(entry => entry.trim()).filter(Boolean);
  const forwarded = hops > 0 && chain.length ? chain[Math.max(0, chain.length - hops)] : undefined;
  // X-Real-IP only counts beside a proxy chain: alone, the client may have written it too.
  const realIp = forwarded && hops > 0 ? undefined : chain.length && hops > 0 ? headers.get("x-real-ip")?.trim() : undefined;
  return normalize(forwarded || realIp || options.peer) || "unknown";
}

/** One key per client: drop a port some balancers append (`1.2.3.4:5555`, `[::1]:443`) and the IPv4-mapped prefix. */
function normalize(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address)?.[1];
  const withoutPort = bracketed ?? (/^[\d.]+:\d+$/.test(address) ? address.slice(0, address.lastIndexOf(":")) : address);
  return withoutPort.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

/** Proxies in front of the manager that append X-Forwarded-For (Traefik alone is 1; 0 trusts no header). */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const raw = env.HARNESS_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return 1;
  if (!/^\d{1,2}$/.test(raw)) throw new Error("HARNESS_TRUSTED_PROXY_HOPS must be a whole number of proxies (0 to 99).");
  return Number(raw);
}

/** Login and OAuth callback routes are public; cap scripted abuse per client. */
export const AUTH_RATE_LIMIT = { limit: 60, windowMs: 5 * 60_000 } as const;

export function rateLimitResponse(): Response {
  return Response.json(
    { error: "Muitas tentativas de login. Tente novamente em instantes." },
    { status: 429, headers: { "Retry-After": String(Math.ceil(AUTH_RATE_LIMIT.windowMs / 1000)), "Cache-Control": "no-store" } },
  );
}
