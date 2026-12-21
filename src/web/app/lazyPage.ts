import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RELOAD_KEY = "harness:chunk-reload";

/** Storage can be blocked; treat that as "already reloaded" so a failure never loops. */
function guard(action: "get" | "set" | "clear"): boolean {
  try {
    if (action === "get") return sessionStorage.getItem(RELOAD_KEY) === "1";
    if (action === "set") sessionStorage.setItem(RELOAD_KEY, "1"); else sessionStorage.removeItem(RELOAD_KEY);
    return false;
  } catch { return true; }
}

/** Route-level code splitting for named exports; a stale chunk after a deploy triggers one hard reload. */
export function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K): LazyExoticComponent<ComponentType> {
  return lazy(async () => {
    try {
      const module = await load();
      guard("clear");
      return { default: module[name] };
    } catch (error) {
      if (!guard("get")) {
        guard("set");
        location.reload();
        return new Promise<never>(() => {});
      }
      throw error;
    }
  });
}
