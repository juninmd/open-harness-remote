export const THEMES = ["dark", "light", "midnight", "forest"] as const;
export type ThemeName = (typeof THEMES)[number];
export const THEME_PREFERENCES = ["auto", ...THEMES] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const THEME_COLORS: Record<ThemeName, string> = { dark: "#181816", light: "#f5f4ed", midnight: "#131311", forest: "#15170f" };

export function isTheme(value: unknown): value is ThemeName {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

/** `auto` follows the operating system, picking between the dark and light skins. */
export function resolveTheme(preference: ThemePreference, prefersLight: boolean): ThemeName {
  if (preference !== "auto") return preference;
  return prefersLight ? "light" : "dark";
}

/** Stored skin names stay stable; each one renders a Sonido theme. */
export const SONIDO_THEME: Record<ThemeName, string> = { dark: "dark", light: "light", midnight: "glass", forest: "canto" };

const LIGHT_SCHEME_QUERY = "(prefers-color-scheme: light)";
let activePreference: ThemePreference | null = null;
let boundQuery: MediaQueryList | null = null;

function paintTheme(preference: ThemePreference, prefersLight: boolean) {
  const theme = resolveTheme(preference, prefersLight);
  document.documentElement.dataset.skin = theme;
  document.documentElement.dataset.theme = SONIDO_THEME[theme];
  document.documentElement.dataset.appearance = preference;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
}

function onSystemPreferenceChange(event: MediaQueryListEvent) {
  if (activePreference === "auto") paintTheme("auto", event.matches);
}

export function applyTheme(preference: ThemePreference) {
  activePreference = preference;
  const query = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(LIGHT_SCHEME_QUERY)
    : null;
  if (boundQuery !== query) {
    boundQuery?.removeEventListener("change", onSystemPreferenceChange);
    query?.addEventListener("change", onSystemPreferenceChange);
    boundQuery = query;
  }
  paintTheme(preference, query?.matches ?? false);
  try { localStorage.setItem("harness-appearance", JSON.stringify(preference)); } catch { /* private window */ }
}
