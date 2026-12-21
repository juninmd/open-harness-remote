import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kubernetes } from "../src/server/kubernetes";
import { CONFIG_DIR, GLOBAL_INSTRUCTIONS_FILE, HOOK_PLUGIN_FILE, configListProblem, withGlobalInstructions } from "../src/server/opencode-config";
import { validateProviderUpdate } from "../src/server/providers";

const config = (value: unknown) => JSON.stringify(value);

test("plugins accept npm names, versions, scoped packages, local dirs and { package, options }", () => {
  const plugins = ["opencode-acme", "opencode-acme@1.2.0", "@acme/opencode-plugin", "./plugins/local", { package: "@acme/p", options: { strict: true } }];
  expect(validateProviderUpdate({ openCodeConfig: config({ plugins }) }).openCodeConfig?.plugins).toEqual(plugins);
});

test("a malformed plugins or instructions list is rejected before it can break every new session", () => {
  for (const plugins of ["opencode-acme", [1], [""], [{ options: {} }], [{ package: "x", options: [] }], [null]]) {
    expect(() => validateProviderUpdate({ openCodeConfig: config({ plugins }) }), JSON.stringify(plugins)).toThrow(/plugin/i);
  }
  for (const instructions of ["AGENTS.md", [1], [""], {}]) {
    expect(() => validateProviderUpdate({ openCodeConfig: config({ instructions }) }), JSON.stringify(instructions)).toThrow("instructions");
  }
  expect(configListProblem({})).toBeUndefined();
});

test("plugin options cannot carry inline secrets", () => {
  expect(() => validateProviderUpdate({ openCodeConfig: config({ plugins: [{ package: "x", options: { apiKey: "sk-live" } }] }) })).toThrow("{env:");
  expect(validateProviderUpdate({ openCodeConfig: config({ plugins: [{ package: "x", options: { apiKey: "{env:X_KEY}" } }] }) }).openCodeConfig).toBeDefined();
});

test("global instructions are appended once, after the user's own instructions", () => {
  expect(withGlobalInstructions({ instructions: ["CONTRIBUTING.md"] }, true).instructions).toEqual(["CONTRIBUTING.md", GLOBAL_INSTRUCTIONS_FILE]);
  expect(withGlobalInstructions({ instructions: [GLOBAL_INSTRUCTIONS_FILE] }, true).instructions).toEqual([GLOBAL_INSTRUCTIONS_FILE]);
  expect(withGlobalInstructions({}, true).instructions).toEqual([GLOBAL_INSTRUCTIONS_FILE]);
  expect(withGlobalInstructions({ instructions: ["a.md"] }, false)).toEqual({ instructions: ["a.md"] });
});

async function workspaceInit(env: Record<string, string>) {
  const created: any[] = [];
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async (args: string[], body?: any) => { if (args[0] === "create" && body) created.push(body); return ""; };
  await kube.createPod(crypto.randomUUID(), { env });
  const pod = created.find(item => item.kind === "Pod");
  return { pod, init: pod.spec.initContainers.find((container: any) => container.name === "workspace") };
}

test("the executor pod receives both files from secrets and OpenCode reads them from its global config dir", async () => {
  const { pod, init } = await workspaceInit({ HARNESS_GLOBAL_INSTRUCTIONS: "regra", HARNESS_HOOK_PLUGIN_CONTENT: "export const H = async () => ({})" });
  for (const name of ["HARNESS_GLOBAL_INSTRUCTIONS", "HARNESS_HOOK_PLUGIN_CONTENT"]) {
    expect(init.env.find((item: any) => item.name === name)?.valueFrom?.secretKeyRef).toBeDefined();
  }
  const main = pod.spec.containers.find((container: any) => container.name === "opencode");
  const value = (name: string) => main.env.find((item: any) => item.name === name)?.value;
  // OpenCode resolves its global config dir from XDG_CONFIG_HOME; the init container writes under the same tree.
  expect(`${value("XDG_CONFIG_HOME")}/opencode`).toBe(CONFIG_DIR);
  expect(HOOK_PLUGIN_FILE.startsWith(`${CONFIG_DIR}/plugins/`)).toBe(true);
});

test("the init script writes the files byte for byte and removes stale ones when a setting is cleared", async () => {
  const { init } = await workspaceInit({ HARNESS_GLOBAL_INSTRUCTIONS: "x", HARNESS_HOOK_PLUGIN_CONTENT: "x" });
  const full = String(init.args[0]);
  expect(full).toContain(GLOBAL_INSTRUCTIONS_FILE);
  expect(full).toContain(HOOK_PLUGIN_FILE);
  // Only the file-writing head runs here; the git branch below the marker must never execute.
  const marker = "if [ ! -e /session/workspace/.git ]";
  expect(full.split(marker)).toHaveLength(2);
  const root = mkdtempSync(join(tmpdir(), "harness-init-"));
  try {
    const script = full.split(marker)[0]!.replaceAll("/session", root) + "true";
    const run = (env: Record<string, string>) => Bun.spawnSync(["sh", "-ec", script], { env: { PATH: process.env.PATH!, ...env } });
    const instructions = GLOBAL_INSTRUCTIONS_FILE.replace("/session", root);
    const hook = HOOK_PLUGIN_FILE.replace("/session", root);
    const tricky = "-n 100% $HOME `id` \"quoted\" 'single'\nsegunda linha — ação";
    const plugin = "export const H = async () => ({ \"tool.execute.before\": async () => {} })\n";
    expect(run({ HARNESS_GLOBAL_INSTRUCTIONS: tricky, HARNESS_HOOK_PLUGIN_CONTENT: plugin }).exitCode).toBe(0);
    expect(readFileSync(instructions, "utf8")).toBe(tricky);
    expect(readFileSync(hook, "utf8")).toBe(plugin);
    expect(run({}).exitCode).toBe(0);
    expect(existsSync(instructions)).toBe(false);
    expect(existsSync(hook)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
