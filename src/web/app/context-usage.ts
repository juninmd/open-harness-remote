import type { ContextBreakdown } from "../pages/session/types";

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

/** 950 → "950", 12400 → "12,4k", 1240000 → "1,2M": compact token counters. */
export function formatCompact(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe < 1000) return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(Math.round(safe));
  const [unit, divisor] = safe < 1_000_000 ? ["k", 1_000] : ["M", 1_000_000];
  const scaled = safe / divisor;
  return `${scaled.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}${unit}`;
}

export type BreakdownEntry = { key: string; label: string; value: number };

const BREAKDOWN_LABELS: Array<["input" | "output" | "cacheRead" | "cacheWrite" | "reasoning", string]> = [
  ["input", "Entrada"],
  ["output", "Saída"],
  ["cacheRead", "Cache lido"],
  ["cacheWrite", "Cache gravado"],
  ["reasoning", "Raciocínio"],
];

/** Non-zero token counters in display order; absent breakdown is an empty list. */
export function breakdownEntries(breakdown: ContextBreakdown | null | undefined): BreakdownEntry[] {
  if (!breakdown) return [];
  return BREAKDOWN_LABELS.flatMap(([key, label]) => {
    const value = breakdown[key];
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? [{ key, label, value: Math.floor(value) }]
      : [];
  });
}
