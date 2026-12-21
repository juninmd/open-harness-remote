/** Desktop client URL resolution shared with tests (mirrors src-tauri/src/config.rs). */
export const DEFAULT_DESKTOP_SERVER_URL = "http://127.0.0.1:3000";
export const DESKTOP_ENV_PRIMARY = "HARNESS_DESKTOP_URL";
export const DESKTOP_ENV_FALLBACK = "VIBE_DESKTOP_URL";
export const DESKTOP_CONFIG_FILE = "desktop.json";

/** Accepts only absolute HTTP(S) URLs without credentials, query or fragment. */
export function normalizeServerUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${path}`;
}

export function parseDesktopEnv(primary: string | null | undefined, fallback: string | null | undefined): string | null {
  return normalizeServerUrl(primary) ?? normalizeServerUrl(fallback);
}

export function parseDesktopJson(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = (parsed as Record<string, unknown>).server_url;
    return typeof value === "string" ? normalizeServerUrl(value) : null;
  } catch {
    return null;
  }
}

/** Resolution order: HARNESS_DESKTOP_URL, VIBE_DESKTOP_URL, desktop.json, build default. */
export function resolveDesktopServerUrl(input: {
  env?: Record<string, string | undefined>;
  configJson?: string | null;
}): string {
  const env = input.env ?? {};
  return parseDesktopEnv(env[DESKTOP_ENV_PRIMARY], env[DESKTOP_ENV_FALLBACK])
    ?? parseDesktopJson(input.configJson)
    ?? DEFAULT_DESKTOP_SERVER_URL;
}
