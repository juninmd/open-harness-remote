/** Local helpers for the Settings page (copies of the legacy page's pure functions). */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { relativeTime } from "../../app/format";
import type { ThemePreference } from "../../app/theme";
import type { CustomProviderView } from "../../../server/custom-providers";

export type View = {
  openCodeConfig: Record<string, unknown>;
  globalInstructions: string;
  hookPlugin?: string;
  github: { configured: boolean; app?: { available: boolean; connected: boolean } };
  gitlab: { baseUrl: string; configured: boolean };
  opencodeGo: { configured: boolean };
  litellm: { baseUrl: string; configured: boolean; models: string[] };
  customProviders?: CustomProviderView[];
  defaultModel: string;
  appTheme: ThemePreference;
  permissionMode?: string;
  autoPermissionModel?: string;
  telegram?: { configured: boolean; chatId: string; enabled: boolean };
};

export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function stringLines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function splitLines(value: string): string[] {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function parsedObject(value: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(value || "{}"); }
  catch { throw new Error(`${label}: JSON inválido.`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label}: informe um objeto JSON.`);
  return parsed as Record<string, unknown>;
}

export function mcpServerConfig(config: Record<string, unknown>): Record<string, unknown> {
  return objectValue(objectValue(config.mcp).servers);
}

export const BUILTIN_MCPS = [
  { id: "context7", title: "Context7", description: "Documentação atualizada de bibliotecas.", enabledByDefault: true },
  { id: "playwright", title: "Playwright", description: "Automação e inspeção de páginas pelo navegador headless.", enabledByDefault: true },
  { id: "github", title: "GitHub", description: "Repositórios, issues, pull requests e Actions por OAuth.", enabledByDefault: false },
  { id: "gitlab", title: "GitLab", description: "Issues, merge requests, repositórios e pipelines por OAuth.", enabledByDefault: false },
] as const;

export type BuiltinId = (typeof BUILTIN_MCPS)[number]["id"];
export type BuiltinState = Record<BuiltinId, boolean>;

export function builtinStateFrom(servers: Record<string, unknown>): BuiltinState {
  const state = {} as BuiltinState;
  for (const item of BUILTIN_MCPS) {
    const existing = objectValue(servers[item.id]);
    state[item.id] = typeof existing.disabled === "boolean" ? !existing.disabled : item.enabledByDefault;
  }
  return state;
}

/** Mutates `servers` so built-in MCP entries match the toggles; returns the JSON text for the textarea. */
export function syncBuiltinMcps(servers: Record<string, unknown>, enabled: BuiltinState, gitlabUrl: string): string {
  const definitions: Record<BuiltinId, Record<string, unknown>> = {
    context7: { type: "remote", url: "https://mcp.context7.com/mcp", oauth: false },
    playwright: { type: "local", command: ["playwright-mcp", "--headless", "--browser", "chromium", "--no-sandbox"], environment: { PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" } },
    github: { type: "remote", url: "https://api.githubcopilot.com/mcp/" },
    gitlab: { type: "remote", url: `${gitlabUrl.trim().replace(/\/+$/, "") || "https://gitlab.com"}/api/v4/mcp` },
  };
  for (const { id } of BUILTIN_MCPS) {
    const current = objectValue(servers[id]);
    if (!enabled[id]) {
      if (id === "context7" || id === "playwright" || Object.keys(current).length) servers[id] = { ...definitions[id], ...current, disabled: true };
      else delete servers[id];
    } else {
      servers[id] = { ...definitions[id], ...current, disabled: false };
    }
  }
  return JSON.stringify(servers, null, 2);
}

export const HOOK_PRESETS = {
  guard: `export const HarnessHooks = async () => ({
  "tool.execute.before": async (input: { tool?: string; args?: Record<string, unknown> }) => {
    const text = JSON.stringify(input.args ?? {});
    if (/(^|\\/)\\.env(\\.|$)|id_rsa|credentials\\.json/i.test(text)) {
      throw new Error("Bloqueado pelo hook de proteção: leitura/uso de segredos locais.");
    }
  },
});`,
  audit: `export const HarnessHooks = async () => ({
  "tool.execute.before": async (input: { tool?: string; args?: Record<string, unknown> }) => {
    if (input.tool === "bash") console.log("[harness-hook] bash", JSON.stringify(input.args ?? {}));
  },
});`,
};

const SEARCH_DEBOUNCE_MS = 600;

/**
 * Catalog search state: explicit search (button/Enter) runs immediately, typing triggers a debounced search,
 * and stale responses are discarded.
 */
export function useCatalogSearch<R, T>(options: {
  minLength: number;
  path: string;
  loading: string;
  failure: string;
  select: (response: R) => T[];
  done: (items: T[]) => string;
}) {
  const { minLength, path, loading, failure, select, done } = options;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [items, setItems] = useState<T[]>([]);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(0);
  const lastQuery = useRef("");
  const config = useRef({ select, done, loading, failure });
  config.current = { select, done, loading, failure };

  const search = useCallback(async (raw: string, explicit: boolean) => {
    const text = raw.trim();
    if (text.length < minLength) {
      if (explicit) setStatus(`Digite pelo menos ${minLength} caracteres.`);
      return;
    }
    if (!explicit && text === lastQuery.current) return;
    lastQuery.current = text;
    const id = ++latest.current;
    setBusy(true);
    setStatus(config.current.loading);
    setItems([]);
    setAdded(new Set());
    try {
      const result = await api<R>(`${path}?q=${encodeURIComponent(text)}`);
      if (id !== latest.current) return;
      const next = config.current.select(result);
      setItems(next);
      setStatus(config.current.done(next));
    } catch (error) {
      if (id !== latest.current) return;
      setStatus(errorMessage(error, config.current.failure));
    } finally {
      if (id === latest.current) setBusy(false);
    }
  }, [minLength, path]);

  useEffect(() => {
    if (query.trim().length < minLength) return;
    const timer = window.setTimeout(() => { void search(query, false); }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, minLength, search]);

  const markAdded = useCallback((key: string) => setAdded(previous => new Set(previous).add(key)), []);
  return { query, setQuery, status, setStatus, items, busy, added, markAdded, run: () => search(query, true) };
}

function formatWhen(value: string | null): string {
  if (!value) return "—";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(timestamp);
}

export function whenLabel(value: string | null): string {
  if (!value) return "—";
  const relative = relativeTime(value);
  return relative ? `${formatWhen(value)} (${relative})` : formatWhen(value);
}
