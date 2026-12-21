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

/** Best-effort client identity behind the ingress (Traefik sets X-Forwarded-For). */
export function clientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

/** Login and OAuth callback routes are public; cap scripted abuse per client. */
export const AUTH_RATE_LIMIT = { limit: 60, windowMs: 5 * 60_000 } as const;

export function rateLimitResponse(): Response {
  return Response.json(
    { error: "Muitas tentativas de login. Tente novamente em instantes." },
    { status: 429, headers: { "Retry-After": String(Math.ceil(AUTH_RATE_LIMIT.windowMs / 1000)), "Cache-Control": "no-store" } },
  );
}
