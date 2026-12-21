export const INSTALL_DISMISSED_KEY = "harness.pwa-install-dismissed";

type Store = Pick<Storage, "getItem" | "setItem">;

function defaultStore(): Store | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; }
  catch { return undefined; }
}

export function isInstallPromptDismissed(store: Store | undefined = defaultStore()): boolean {
  try { return store?.getItem(INSTALL_DISMISSED_KEY) === "1"; }
  catch { return false; }
}

export function dismissInstallPrompt(store: Store | undefined = defaultStore()): void {
  try { store?.setItem(INSTALL_DISMISSED_KEY, "1"); }
  catch { /* Private mode or full storage simply keeps the prompt for this session. */ }
}
