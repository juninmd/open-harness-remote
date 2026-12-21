export type ContextTone = "unknown" | "ok" | "warn" | "danger";

export const contextPercent = (used: number, limit: number | null): number | null =>
  limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : null;

/** The bar turns amber at 70% and red at 90%: close to the point where the agent starts compacting. */
export function contextTone(percent: number | null): ContextTone {
  if (percent === null) return "unknown";
  return percent >= 90 ? "danger" : percent >= 70 ? "warn" : "ok";
}

/** 200000 → "200 mil", 1234567 → "1,2 mi": short enough for a phone header. */
export const compactTokens = (value: number) => new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(value);
