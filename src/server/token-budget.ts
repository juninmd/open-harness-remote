import type { SQL } from "bun";
import { contextTokenBreakdown } from "./context-usage";
import { SessionError } from "./sessions";

const DEFAULT_WARN_PERCENT = 80;
const MAX_DAILY_TOKENS = 1_000_000_000_000;
const MAX_EXTRA_PERCENT = 1000;
const KEEP_DAYS = 90;

export type TokenBudgetStatus = {
  /** Null while the account has no limit. */
  dailyTokens: number | null;
  warnPercent: number;
  timeZone: string;
  extraPercent: number;
  /** The limit of today, with what was released on top of it. */
  limitTokens: number | null;
  usedTokens: number;
  paused: boolean;
  resetsAt: string;
};

type Settings = { dailyTokens: number | null; warnPercent: number; timeZone: string };
type Notice = { title: string; body: string };

/** Calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDay(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The instant the local day changes; searched because days have 23 or 25 hours when the clock changes. */
export function nextLocalMidnight(now: number, timeZone: string): number {
  const today = localDay(now, timeZone);
  let same = now;
  let next = now + 26 * 3_600_000;
  while (next - same > 1) {
    const middle = Math.floor((same + next) / 2);
    if (localDay(middle, timeZone) === today) same = middle; else next = middle;
  }
  return next;
}

/** Tokens of a session per local day, from the messages OpenCode exports. Cache reads count, as in the context meter. */
export function tokensByDay(messages: readonly unknown[], timeZone: string): Map<string, number> {
  const days = new Map<string, number>();
  for (const message of messages as { info?: { role?: string; tokens?: Record<string, unknown>; time?: { created?: unknown } } }[]) {
    const created = message?.info?.time?.created;
    const total = typeof created === "number" ? contextTokenBreakdown([message])?.total : undefined;
    if (!total) continue;
    const day = localDay(created as number, timeZone);
    days.set(day, (days.get(day) ?? 0) + total);
  }
  return days;
}

export function parseTokenBudget(input: unknown): Settings {
  const body = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const { dailyTokens, warnPercent = DEFAULT_WARN_PERCENT, timeZone } = body;
  if (dailyTokens !== null && (!Number.isSafeInteger(dailyTokens) || (dailyTokens as number) < 1000 || (dailyTokens as number) > MAX_DAILY_TOKENS)) {
    throw new SessionError(400, "Informe um limite diário inteiro a partir de 1.000 tokens.");
  }
  if (!Number.isInteger(warnPercent) || (warnPercent as number) < 1 || (warnPercent as number) > 99) {
    throw new SessionError(400, "O aviso deve ficar entre 1% e 99% do limite.");
  }
  try { new Intl.DateTimeFormat("en-CA", { timeZone: typeof timeZone === "string" && timeZone ? timeZone : "invalid" }); }
  catch { throw new SessionError(400, "Informe um fuso horário válido, como America/Sao_Paulo."); }
  return { dailyTokens: dailyTokens as number | null, warnPercent: warnPercent as number, timeZone: timeZone as string };
}

/**
 * Daily token limit per account. Reaching it pauses only what starts by itself (pull request automation, conflicts,
 * routines and CI goals); people keep working and turns in progress are not interrupted.
 */
export class TokenBudget {
  constructor(
    private readonly db: SQL,
    private readonly notify: (owner: string, notice: Notice) => Promise<unknown>,
    private readonly now: () => number = Date.now,
  ) {}

  private async settings(owner: string): Promise<Settings> {
    const [row] = await this.db<Settings[]>`
      SELECT daily_tokens::float8 AS "dailyTokens", warn_percent AS "warnPercent", time_zone AS "timeZone"
      FROM harness_token_budgets WHERE owner_id = ${owner}`;
    return row ?? { dailyTokens: null, warnPercent: DEFAULT_WARN_PERCENT, timeZone: "UTC" };
  }

  async status(owner: string): Promise<TokenBudgetStatus> {
    const settings = await this.settings(owner);
    const now = this.now();
    const day = localDay(now, settings.timeZone);
    const [row] = await this.db<{ used: number; extra: number }[]>`
      SELECT
        (SELECT COALESCE(sum(tokens), 0)::float8 FROM harness_token_usage WHERE owner_id = ${owner} AND day = ${day}::date) AS used,
        COALESCE((SELECT extra_percent FROM harness_token_budget_days WHERE owner_id = ${owner} AND day = ${day}::date), 0) AS extra`;
    const { used, extra } = row!;
    const limitTokens = settings.dailyTokens === null ? null : Math.floor(settings.dailyTokens * (100 + extra) / 100);
    return {
      ...settings,
      extraPercent: extra,
      limitTokens,
      usedTokens: used,
      paused: limitTokens !== null && used >= limitTokens,
      resetsAt: new Date(nextLocalMidnight(now, settings.timeZone)).toISOString(),
    };
  }

  async paused(owner: string): Promise<boolean> {
    return (await this.status(owner)).paused;
  }

  /** Drops the items of paused accounts; they stay due and run once the account is released. */
  async withoutPaused<T extends { ownerId: string }>(items: T[]): Promise<T[]> {
    const owners = [...new Set(items.map(item => item.ownerId))];
    const paused = new Set((await Promise.all(owners.map(async owner => await this.paused(owner) ? [owner] : []))).flat());
    return items.filter(item => !paused.has(item.ownerId));
  }

  async update(owner: string, settings: Settings): Promise<TokenBudgetStatus> {
    await this.db`
      INSERT INTO harness_token_budgets (owner_id, daily_tokens, warn_percent, time_zone)
      VALUES (${owner}, ${settings.dailyTokens}, ${settings.warnPercent}, ${settings.timeZone})
      ON CONFLICT (owner_id) DO UPDATE SET daily_tokens = EXCLUDED.daily_tokens, warn_percent = EXCLUDED.warn_percent,
        time_zone = EXCLUDED.time_zone, updated_at = now()`;
    return this.status(owner);
  }

  /** Releases more tokens for today only. */
  async extend(owner: string, percent: unknown): Promise<TokenBudgetStatus> {
    if (!Number.isInteger(percent) || (percent as number) < 1 || (percent as number) > 100) {
      throw new SessionError(400, "Informe de 1% a 100% para liberar hoje.");
    }
    const { dailyTokens, timeZone } = await this.settings(owner);
    if (dailyTokens === null) throw new SessionError(409, "Defina um limite diário antes de liberar mais tokens.");
    await this.db`
      INSERT INTO harness_token_budget_days (owner_id, day, extra_percent)
      VALUES (${owner}, ${localDay(this.now(), timeZone)}::date, ${percent as number})
      ON CONFLICT (owner_id, day) DO UPDATE
        SET extra_percent = LEAST(harness_token_budget_days.extra_percent + EXCLUDED.extra_percent, ${MAX_EXTRA_PERCENT})`;
    return this.status(owner);
  }

  /** Adds a call the manager itself made, such as a pull request review. */
  async recordManager(owner: string, tokens: number): Promise<void> {
    const { timeZone } = await this.settings(owner);
    await this.db`
      INSERT INTO harness_token_usage (owner_id, day, source, tokens)
      VALUES (${owner}, ${localDay(this.now(), timeZone)}::date, 'manager', ${Math.round(tokens)})
      ON CONFLICT (owner_id, day, source) DO UPDATE
        SET tokens = harness_token_usage.tokens + EXCLUDED.tokens, updated_at = now()`;
    await this.announce(owner);
  }

  /** Stores the totals of a session. Re-reading is safe, and a rewound conversation does not give tokens back. */
  async recordSession(owner: string, sessionId: string, messages: readonly unknown[]): Promise<void> {
    const { timeZone } = await this.settings(owner);
    const recent = localDay(this.now() - 24 * 3_600_000, timeZone);
    for (const [day, tokens] of tokensByDay(messages, timeZone)) {
      if (day < recent) continue;
      await this.db`
        INSERT INTO harness_token_usage (owner_id, day, source, tokens)
        VALUES (${owner}, ${day}::date, ${`session:${sessionId}`}, ${tokens})
        ON CONFLICT (owner_id, day, source) DO UPDATE
          SET tokens = GREATEST(harness_token_usage.tokens, EXCLUDED.tokens), updated_at = now()`;
    }
    await this.announce(owner);
  }

  /** Accounts whose running sessions are worth reading: only those with a limit. */
  async limitedOwners(): Promise<Set<string>> {
    const rows = await this.db<{ owner: string }[]>`
      SELECT owner_id AS owner FROM harness_token_budgets WHERE daily_tokens IS NOT NULL`;
    return new Set(rows.map(row => row.owner));
  }

  async prune(): Promise<void> {
    const before = localDay(this.now() - KEEP_DAYS * 24 * 3_600_000, "UTC");
    await this.db`DELETE FROM harness_token_usage WHERE day < ${before}::date`;
    await this.db`DELETE FROM harness_token_budget_days WHERE day < ${before}::date`;
  }

  /** Warns and announces the pause once for each limit; raising the limit arms both again. */
  private async announce(owner: string): Promise<void> {
    const { limitTokens, usedTokens, warnPercent, timeZone, paused, resetsAt } = await this.status(owner);
    if (limitTokens === null || (!paused && usedTokens < limitTokens * warnPercent / 100)) return;
    const day = localDay(this.now(), timeZone);
    const warned = limitTokens;
    const stopped = paused ? limitTokens : 0;
    const claimed = await this.db`
      INSERT INTO harness_token_budget_days AS days (owner_id, day, warned_limit, paused_limit)
      VALUES (${owner}, ${day}::date, ${warned}, ${stopped})
      ON CONFLICT (owner_id, day) DO UPDATE
        SET warned_limit = EXCLUDED.warned_limit, paused_limit = GREATEST(days.paused_limit, EXCLUDED.paused_limit)
        WHERE CASE WHEN ${paused} THEN days.paused_limit <> EXCLUDED.paused_limit ELSE days.warned_limit <> EXCLUDED.warned_limit END
      RETURNING owner_id`;
    if (!claimed.length) return;
    const count = (value: number) => value.toLocaleString("pt-BR");
    const usage = `${count(usedTokens)} de ${count(limitTokens)} tokens usados hoje.`;
    const until = new Date(resetsAt).toLocaleString("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" });
    if (paused) console.warn("Token budget: automatic work paused for one account until its next local day.");
    await this.notify(owner, paused
      ? { title: "Limite diário de tokens atingido", body: `${usage} As automações param até ${until}; o uso manual continua.` }
      : { title: `Você passou de ${warnPercent}% do limite de tokens`, body: `${usage} Em 100% as automações param até ${until}.` });
  }
}

export type TokenUsageMeterDeps = {
  budget: Pick<TokenBudget, "limitedOwners" | "recordSession" | "prune">;
  listRunning(): Promise<{ id: string; owner_id: string }[]>;
  messages(id: string, owner: string): Promise<unknown[]>;
};

/** Reads the token totals of running sessions, one at a time so the executors are not hit in a burst. */
export class TokenUsageMeter {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;

  constructor(private readonly deps: TokenUsageMeterDeps, private readonly intervalMs = 60_000) {}

  start(): void {
    this.timer ??= setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const owners = await this.deps.budget.limitedOwners();
      if (!owners.size) return;
      for (const session of await this.deps.listRunning()) {
        if (!owners.has(session.owner_id)) continue;
        try {
          await this.deps.budget.recordSession(session.owner_id, session.id, await this.deps.messages(session.id, session.owner_id));
        } catch (failure) {
          console.warn(`Token usage [${session.id}]: ${failure instanceof Error ? failure.message : "failed"}`);
        }
      }
      await this.deps.budget.prune();
    } catch (failure) {
      console.warn(`Token usage: ${failure instanceof Error ? failure.message : "failed"}`);
    } finally {
      this.busy = false;
    }
  }
}
