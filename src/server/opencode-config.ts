/** Where the executor init container writes the harness-managed files; OpenCode reads them from its global config dir. */
export const CONFIG_DIR = "/session/home/.config/opencode";
export const GLOBAL_INSTRUCTIONS_FILE = `${CONFIG_DIR}/instructions.md`;
export const HOOK_PLUGIN_FILE = `${CONFIG_DIR}/plugins/harness-hooks.ts`;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Returns the first problem with the OpenCode `plugins` / `instructions` lists, or undefined. OpenCode rejects the
 * whole config on a malformed list, which would stop every new session, so the shape is checked before it is saved.
 */
export function configListProblem(config: Record<string, unknown>): string | undefined {
  const { plugins, instructions } = config;
  if (plugins !== undefined) {
    if (!Array.isArray(plugins)) return "`plugins` deve ser uma lista.";
    const valid = plugins.every(entry => typeof entry === "string" && entry.trim() !== ""
      || isObject(entry) && typeof entry.package === "string" && entry.package.trim() !== ""
        && (entry.options === undefined || isObject(entry.options)));
    if (!valid) return "Cada plugin deve ser um texto ou um objeto { package, options }.";
  }
  if (instructions !== undefined) {
    if (!Array.isArray(instructions) || !instructions.every(entry => typeof entry === "string" && entry.trim() !== "")) {
      return "`instructions` deve ser uma lista de caminhos, globs ou URLs.";
    }
  }
  return undefined;
}

/** Appends the harness-managed global instructions file once; the user's own `instructions` entries stay first. */
export function withGlobalInstructions(config: Record<string, unknown>, hasGlobalInstructions: boolean): Record<string, unknown> {
  if (!hasGlobalInstructions) return config;
  const existing = Array.isArray(config.instructions) ? config.instructions as unknown[] : [];
  return { ...config, instructions: existing.includes(GLOBAL_INSTRUCTIONS_FILE) ? existing : [...existing, GLOBAL_INSTRUCTIONS_FILE] };
}
