/** Remembers the last repository and model picked on the create screen, so the next session is one tap away. */
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Key = "repository" | "model";
const name = (key: Key) => `harness.last-${key}`;

export function recallChoice(key: Key, store?: Store): string {
  try { return (store ?? localStorage).getItem(name(key)) ?? ""; } catch { return ""; }
}

export function rememberChoice(key: Key, value: string, store?: Store) {
  try {
    const target = store ?? localStorage;
    if (value) target.setItem(name(key), value); else target.removeItem(name(key));
  } catch { /* Storage can be unavailable (private mode); the choice just is not remembered. */ }
}
