/** Models the user starred in the picker. Kept on the device: a phone and a laptop may favour different models. */
type Store = Pick<Storage, "getItem" | "setItem">;
export const FAVORITES_KEY = "harness.favorite-models";
const KEY = FAVORITES_KEY;
const LIMIT = 30;

export function readFavorites(store?: Store): string[] {
  try {
    const parsed: unknown = JSON.parse((store ?? localStorage).getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0))].slice(0, LIMIT) : [];
  } catch { return []; }
}

export function writeFavorites(list: string[], store?: Store) {
  try { (store ?? localStorage).setItem(KEY, JSON.stringify(list)); } catch { /* Storage can be unavailable (private mode); favourites then last for this visit only. */ }
}

/** Newest favourite first; starring past the limit drops the oldest. */
export function toggleFavorite(list: string[], model: string): string[] {
  return list.includes(model) ? list.filter(item => item !== model) : [model, ...list].slice(0, LIMIT);
}

/** Splits a (filtered) list into the starred models, in the order they were starred, and the rest in their original order. */
export function groupByFavorites(options: string[], favorites: string[]): { starred: string[]; rest: string[] } {
  const present = new Set(options);
  const starred = favorites.filter(item => present.has(item));
  const marked = new Set(starred);
  return { starred, rest: options.filter(item => !marked.has(item)) };
}
