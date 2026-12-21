export const THEMES = ["dark", "light", "midnight", "forest"] as const;
export type ThemeName = (typeof THEMES)[number];

export const THEME_COLORS: Record<ThemeName, string> = { dark: "#0f1013", light: "#f3f4f7", midnight: "#0b1019", forest: "#0a0f16" };

export function isTheme(value: unknown): value is ThemeName {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

/** Stored skin names stay stable; each one renders a Sonido theme. */
export const SONIDO_THEME: Record<ThemeName, string> = { dark: "dark", light: "light", midnight: "glass", forest: "canto" };

export function applyTheme(theme: ThemeName) {
  document.documentElement.dataset.skin = theme;
  document.documentElement.dataset.theme = SONIDO_THEME[theme];
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  try { localStorage.setItem("harness-appearance", JSON.stringify(theme)); } catch { /* private window */ }
}
