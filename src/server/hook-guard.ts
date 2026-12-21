import { resolve } from "node:path";

/** Local checkout of the hooks shipped in the runner image at /opt/harness/git-hooks. */
export const HOOK_GUARD_DIR = resolve(import.meta.dir, "../../deploy/git-hooks");
export const POD_HOOK_GUARD_DIR = "/opt/harness/git-hooks";

type Env = Record<string, string | undefined>;

/**
 * Routes git hooks through the guard using GIT_CONFIG_PARAMETERS (the `git -c`
 * channel), which outranks the repository's core.hooksPath without disturbing
 * GIT_CONFIG_COUNT (GitHub auth). HARNESS_GIT_HOOK_GUARD=off is the rollback switch.
 */
export function hookGuardEnv(base: Env = process.env, dir = HOOK_GUARD_DIR): Record<string, string> {
  if (base.HARNESS_GIT_HOOK_GUARD === "off") return {};
  const entry = `'core.hooksPath=${dir.replaceAll("'", "'\\''")}'`;
  const existing = base.GIT_CONFIG_PARAMETERS?.trim();
  if (existing?.includes(entry)) return { GIT_CONFIG_PARAMETERS: existing };
  return { GIT_CONFIG_PARAMETERS: existing ? `${existing} ${entry}` : entry };
}
