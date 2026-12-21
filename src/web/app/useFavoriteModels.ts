import { useSyncExternalStore } from "react";
import { FAVORITES_KEY, readFavorites, toggleFavorite, writeFavorites } from "./favorites";

// One store for the whole page: the picker and the Inspector are mounted together and must agree.
let snapshot: string[] | undefined;
const listeners = new Set<() => void>();
const current = () => (snapshot ??= readFavorites());

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Other tabs write through localStorage; this tab publishes directly.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== FAVORITES_KEY) return;
    snapshot = readFavorites();
    listeners.forEach(notify => notify());
  };
  addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); removeEventListener("storage", onStorage); };
}

function toggle(model: string) {
  snapshot = toggleFavorite(current(), model);
  writeFavorites(snapshot);
  listeners.forEach(notify => notify());
}

/** Starred models, shared by every component and tab. */
export function useFavoriteModels() {
  const favorites = useSyncExternalStore(subscribe, current, () => []);
  return { favorites, toggle };
}
