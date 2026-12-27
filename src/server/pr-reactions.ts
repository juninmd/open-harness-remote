/** Reaction policy: what to do when a pull-request automation event happens. */

export type ReactionEvent =
  | "ci_failed"
  | "changes_requested"
  | "approved"
  | "agent_stuck"
  | "validation_failed";
export type ReactionAction = "reinvoke" | "notify" | "skip";

export interface ReactionConfig {
  action: ReactionAction;
  max_retries?: number;
  escalate_after?: string;
}

export type ReactionsConfig = Partial<Record<ReactionEvent, ReactionConfig>>;

export const REACTION_EVENTS: ReactionEvent[] = [
  "ci_failed",
  "changes_requested",
  "approved",
  "agent_stuck",
  "validation_failed",
];

export const DEFAULT_REACTIONS: Record<ReactionEvent, ReactionConfig> = {
  ci_failed: { action: "reinvoke", max_retries: 3, escalate_after: "30m" },
  changes_requested: { action: "reinvoke", max_retries: 2, escalate_after: "1h" },
  approved: { action: "notify" },
  agent_stuck: { action: "notify" },
  validation_failed: { action: "reinvoke", max_retries: 2 },
};

export const REACTION_EVENTS_DOC: Record<ReactionEvent, string> = {
  ci_failed: "CI falhou: reenviar o agente para corrigir até o limite, depois escalar.",
  changes_requested: "Revisão pediu mudanças: reenviar os comentários até o limite, depois escalar.",
  approved: "PR aprovado: notificar o usuário.",
  agent_stuck: "Agente travado: notificar o usuário.",
  validation_failed: "Critérios de aceite não cumpridos: reenviar até o limite, depois escalar.",
};

/** Parses "30m", "1h" or "90s" into milliseconds; null when invalid. */
export function parseDuration(duration: string | undefined): number | null {
  if (!duration) return null;
  const match = duration.match(/^(\d+)(s|m|h)$/);
  if (!match) return null;
  const value = Number.parseInt(match[1] as string, 10);
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[match[2] as "s" | "m" | "h"];
  return value * unit;
}

export function resolveReaction(
  event: ReactionEvent,
  userReactions: ReactionsConfig | undefined,
): ReactionConfig {
  return { ...DEFAULT_REACTIONS[event], ...userReactions?.[event] };
}

/** True once the retry budget or the escalation window is exhausted. */
export function shouldEscalate(
  reaction: ReactionConfig,
  attempts: number,
  firstTriggeredAt: number,
  now = Date.now(),
): boolean {
  if (reaction.max_retries !== undefined && attempts >= reaction.max_retries) return true;
  const durationMs = parseDuration(reaction.escalate_after);
  return durationMs !== null && now - firstTriggeredAt >= durationMs;
}

/** Validates an optional JSON/env overrides object so a typo cannot silently disable automation. */
export function parseReactionsConfig(input: unknown): ReactionsConfig {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("Reaction configuration must be an object.");
  const result: ReactionsConfig = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!REACTION_EVENTS.includes(key as ReactionEvent)) throw new Error(`Unknown reaction event: ${key}`);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid reaction for ${key}.`);
    const entry = value as Record<string, unknown>;
    if (!["reinvoke", "notify", "skip"].includes(String(entry.action))) throw new Error(`Invalid reaction action for ${key}.`);
    if (entry.max_retries !== undefined && (!Number.isInteger(entry.max_retries) || (entry.max_retries as number) < 0)) {
      throw new Error(`Invalid max_retries for ${key}.`);
    }
    if (entry.escalate_after !== undefined && parseDuration(String(entry.escalate_after)) === null) {
      throw new Error(`Invalid escalate_after for ${key}.`);
    }
    result[key as ReactionEvent] = {
      action: entry.action as ReactionAction,
      ...(entry.max_retries !== undefined ? { max_retries: entry.max_retries as number } : {}),
      ...(entry.escalate_after !== undefined ? { escalate_after: String(entry.escalate_after) } : {}),
    };
  }
  return result;
}

interface TrackerState {
  attempts: number;
  firstAt: number;
}

export type TrackerSnapshot = Partial<Record<ReactionEvent, TrackerState>>;

/** Tracks attempts per (session, event) and decides the next step. */
export class ReactionTracker {
  private state = new Map<string, TrackerState>();

  decide(
    sessionId: string,
    event: ReactionEvent,
    userReactions?: ReactionsConfig,
    now = Date.now(),
  ): { action: ReactionAction; escalate: boolean; attempt: number } {
    const reaction = resolveReaction(event, userReactions);
    const key = `${sessionId}:${event}`;
    const current = this.state.get(key) ?? { attempts: 0, firstAt: now };
    if (reaction.action === "reinvoke" && shouldEscalate(reaction, current.attempts, current.firstAt, now)) {
      return { action: "notify", escalate: true, attempt: current.attempts };
    }
    if (reaction.action === "reinvoke") {
      current.attempts += 1;
      this.state.set(key, current);
    }
    return { action: reaction.action, escalate: false, attempt: current.attempts };
  }

  snapshot(sessionId: string): TrackerSnapshot {
    return Object.fromEntries(REACTION_EVENTS.flatMap(event => {
      const state = this.state.get(`${sessionId}:${event}`);
      return state ? [[event, { ...state }]] : [];
    }));
  }

  restore(sessionId: string, snapshot: TrackerSnapshot | undefined): void {
    this.reset(sessionId);
    for (const event of REACTION_EVENTS) {
      const state = snapshot?.[event];
      if (state) this.state.set(`${sessionId}:${event}`, { ...state });
    }
  }

  reset(sessionId: string, event?: ReactionEvent): void {
    for (const key of [...this.state.keys()]) {
      if (key.startsWith(`${sessionId}:`) && (!event || key === `${sessionId}:${event}`)) this.state.delete(key);
    }
  }
}
