import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Deterministic validation contract for a session workspace.
 * Kept free of server imports so the same module can run inside the runner
 * image (deploy/validate-workspace.ts) and in unit tests.
 */

export type ValidationCommandSource = "workflow" | "package_json" | "detected";

export interface ValidationCommand {
  name: string;
  command: string;
  source: ValidationCommandSource;
}

export interface ValidationCommandResult extends ValidationCommand {
  exitCode: number;
  stdout: string;
  stderr: string;
  passed: boolean;
  reason: string;
  durationMs: number;
}

export interface ValidationRunResult {
  passed: boolean;
  skipped: boolean;
  summary: string;
  commands: string[];
  results: ValidationCommandResult[];
  durationMs: number;
  ranAt: string;
}

export class ValidationDiscoveryError extends Error {}

export const BASELINE_RESULT_MARKER = "__HARNESS_BASELINE_RESULT__";
export const VALIDATION_RESULT_MARKER = "__HARNESS_VALIDATION_RESULT__";

const WORKFLOW_FILE = "WORKFLOW.md";
const WORKFLOW_QUALITY_GATE_HEADING = "## Current Quality Gate";
const PACKAGE_JSON_FILE = "package.json";
const README_FILE = "README.md";
const MAKEFILE_FILE = "Makefile";
const MAX_OUTPUT_CHARS = 4_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_BASELINE_TIMEOUT_MS = 60_000;

const SAFE_ENV_KEYS = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP",
  "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "NODE_ENV",
];

const DEFAULT_PATH = "/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin";

/** Validation and install commands never inherit provider, database or Git secrets. */
export function sanitizedCommandEnv(base: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = base[key];
    if (value !== undefined) env[key] = value;
  }
  env.PATH ||= DEFAULT_PATH;
  env.CI = "true";
  return env;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true).catch(() => false);
}

function getShellCommand(command: string): string[] {
  if (process.platform === "win32") return ["powershell.exe", "-NoProfile", "-Command", command];
  return ["sh", "-lc", command];
}

function normalizeCommandLines(block: string): string[] {
  return block
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith("#"));
}

export function parseWorkflowCommands(workflowText: string): ValidationCommand[] {
  const headingIndex = workflowText.indexOf(WORKFLOW_QUALITY_GATE_HEADING);
  if (headingIndex < 0) return [];
  const afterHeading = workflowText.slice(headingIndex + WORKFLOW_QUALITY_GATE_HEADING.length);
  const codeFenceMatch = afterHeading.match(/```(?:bash|sh|shell)?\s*([\s\S]*?)```/i);
  if (!codeFenceMatch?.[1]) return [];
  return normalizeCommandLines(codeFenceMatch[1]).map((command, index) => ({
    name: `workflow_${index + 1}`,
    command,
    source: "workflow" as const,
  }));
}

function detectPackageManagerScriptCommand(scriptName: string, packageManager?: string): string {
  if (packageManager?.startsWith("pnpm")) return `pnpm ${scriptName}`;
  if (packageManager?.startsWith("yarn")) return `yarn ${scriptName}`;
  if (packageManager?.startsWith("npm")) return `npm run ${scriptName}`;
  return `bun run ${scriptName}`;
}

export function parsePackageJsonCommands(packageJsonText: string): ValidationCommand[] {
  const parsed = JSON.parse(packageJsonText) as { packageManager?: string; scripts?: Record<string, string> };
  const scripts = parsed.scripts ?? {};
  const orderedNames = ["lint", "typecheck", "type-check", "test", "build"].filter(name => {
    if (name === "type-check") return typeof scripts.typecheck !== "string" && typeof scripts["type-check"] === "string";
    return typeof scripts[name] === "string";
  });
  return orderedNames.map(name => ({
    name,
    command: detectPackageManagerScriptCommand(name, parsed.packageManager),
    source: "package_json" as const,
  }));
}

export function parseMakefileCommands(makefileText: string): ValidationCommand[] {
  const targets = new Set<string>();
  for (const line of makefileText.split(/\r?\n/)) {
    const match = /^([a-zA-Z0-9_-]+):/.exec(line);
    if (match && !match[1]!.startsWith(".")) targets.add(match[1]!);
  }
  const ordered = ["lint", "typecheck", "type-check", "test", "build", "check", "validate"];
  return ordered.flatMap(target => targets.has(target)
    ? [{ name: `make:${target}`, command: `make ${target}`, source: "detected" as const }]
    : []);
}

export function parseReadmeCommands(readmeText: string): ValidationCommand[] {
  const commands: ValidationCommand[] = [];
  const bashBlocks = readmeText.match(/```(?:bash|sh|shell)\n([\s\S]*?)```/gi) ?? [];
  for (const block of bashBlocks) {
    const body = block.replace(/^```(?:bash|sh|shell)\n?/i, "").replace(/```$/, "");
    for (const raw of body.split(/\r?\n/)) {
      const command = raw.trim();
      if (!/^(?:npm run |pnpm |yarn |bun )/.test(command)) continue;
      if (commands.some(item => item.command === command)) continue;
      const parts = command.split(/\s+/);
      commands.push({ name: parts.slice(0, 2).join(" "), command, source: "detected" });
    }
  }
  return commands;
}

export interface InstallPlan {
  lockfile: string;
  command: string[];
}

const INSTALL_PLANS: readonly InstallPlan[] = [
  { lockfile: "bun.lock", command: ["bun", "install", "--frozen-lockfile"] },
  { lockfile: "bun.lockb", command: ["bun", "install", "--frozen-lockfile"] },
  { lockfile: "pnpm-lock.yaml", command: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"] },
  { lockfile: "package-lock.json", command: ["npm", "ci", "--ignore-scripts"] },
];
const WORKSPACE_MARKERS = ["pnpm-workspace.yaml", "lerna.json"];
const LOCKFILE_COMMAND_NAMES: Record<string, string> = {
  "bun.lock": "bun", "bun.lockb": "bun", "pnpm-lock.yaml": "pnpm", "package-lock.json": "npm",
};

export async function detectInstallPlan(dir: string): Promise<InstallPlan | null> {
  for (const plan of INSTALL_PLANS) {
    if (await exists(join(dir, plan.lockfile))) return plan;
  }
  return null;
}

export async function isWorkspaceRepo(dir: string): Promise<boolean> {
  for (const marker of WORKSPACE_MARKERS) {
    if (await exists(join(dir, marker))) return true;
  }
  try {
    const pkg = JSON.parse(await readFile(join(dir, PACKAGE_JSON_FILE), "utf8")) as { workspaces?: unknown };
    return pkg.workspaces !== undefined;
  } catch {
    return false;
  }
}

export function installCommandName(lockfile: string): string {
  return LOCKFILE_COMMAND_NAMES[lockfile] ?? "install";
}

async function detectAdditionalCommands(dir: string): Promise<ValidationCommand[]> {
  const commands: ValidationCommand[] = [];
  try {
    const makefile = await readFile(join(dir, MAKEFILE_FILE), "utf8");
    commands.push(...parseMakefileCommands(makefile));
  } catch { /* no Makefile */ }
  try {
    const readme = await readFile(join(dir, README_FILE), "utf8");
    for (const command of parseReadmeCommands(readme)) {
      if (!commands.some(item => item.command === command.command)) commands.push(command);
    }
  } catch { /* no README */ }
  return commands;
}

export async function discoverValidationCommands(
  dir: string,
  options: { includeInstall?: boolean } = {}
): Promise<ValidationCommand[]> {
  try {
    const workflowText = await readFile(join(dir, WORKFLOW_FILE), "utf8");
    const workflowCommands = parseWorkflowCommands(workflowText);
    if (workflowCommands.length > 0) return workflowCommands;
  } catch { /* fall through */ }

  try {
    const packageJsonText = await readFile(join(dir, PACKAGE_JSON_FILE), "utf8");
    const packageJsonCommands = parsePackageJsonCommands(packageJsonText);
    if (packageJsonCommands.length > 0) {
      if (options.includeInstall === false) return packageJsonCommands;
      const hasModules = await exists(join(dir, "node_modules"));
      if (!hasModules) {
        const plan = await detectInstallPlan(dir);
        if (plan) {
          return [
            { name: "install", command: plan.command.join(" "), source: "package_json" as const },
            ...packageJsonCommands,
          ];
        }
      }
      return packageJsonCommands;
    }
  } catch { /* unsupported package.json shape */ }

  const additional = await detectAdditionalCommands(dir);
  if (additional.length > 0) return additional;

  throw new ValidationDiscoveryError(
    "Unable to discover validation commands from WORKFLOW.md, package.json, Makefile or README.md."
  );
}

function truncateOutput(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_OUTPUT_CHARS ? trimmed.slice(-MAX_OUTPUT_CHARS) : trimmed;
}

/** Human-readable failure reason extracted from the real command output. */
export function extractFailureReason(
  result: Pick<ValidationCommandResult, "command" | "exitCode" | "stdout" | "stderr">
): string {
  const { command, exitCode, stdout, stderr } = result;
  if (exitCode === 0) return "passed";
  const combined = [stdout, stderr].filter(Boolean).join("\n");

  const testMatch =
    combined.match(/((FAIL|FAILURE|ERROR|✕|×|FAILED)[\s\S]*?(?=\d+\s+(pass|fail|pending)|$))/i);
  if (testMatch) {
    return `exit ${exitCode} — ${testMatch[0].slice(0, 500).replace(/\n/g, " ").trim()}`;
  }

  const buildMatch = combined.match(/(error[^:\n]*:[^\n]+)/i) || combined.match(/(Error:[^\n]+)/);
  if (buildMatch) return `exit ${exitCode} — ${buildMatch[0].slice(0, 200)}`;

  const lintMatch = combined.match(/(warning|error)[\s\S]*?at line \d+/i);
  if (lintMatch) return `exit ${exitCode} — ${lintMatch[0].slice(0, 200)}`;

  const lines = combined.split("\n").map(line => line.trim()).filter(Boolean);
  const lastUseful = lines.filter(line => !/^\s*(✓|✔|passed|done|building|compiling)/i.test(line));
  if (lastUseful.length > 0) return `exit ${exitCode} — ${lastUseful[lastUseful.length - 1]!.slice(0, 200)}`;
  return `exit ${exitCode} (command: ${command})`;
}

export interface RunCommandOptions {
  timeoutMs?: number;
  env?: Record<string, string>;
}

const MAX_STREAM_BYTES = 256 * 1024;

async function readBounded(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes <= MAX_STREAM_BYTES) text += decoder.decode(value, { stream: true });
      if (bytes > MAX_STREAM_BYTES) { await reader.cancel().catch(() => {}); break; }
    }
  } catch { /* partial output is enough for the failure reason */ }
  return text + decoder.decode();
}

export async function runValidationCommand(
  dir: string,
  validationCommand: ValidationCommand,
  options: RunCommandOptions = {}
): Promise<ValidationCommandResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? (validationCommand.name === "install" ? DEFAULT_INSTALL_TIMEOUT_MS : DEFAULT_COMMAND_TIMEOUT_MS);
  const proc = Bun.spawn(getShellCommand(validationCommand.command), {
    cwd: dir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: options.env ?? sanitizedCommandEnv(),
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill(9); // SIGKILL: a hung command must not outlive its timeout.
  }, timeoutMs);
  try {
    // Bounded reads (256KB) and a 5s grace race after the timeout, so a
    // grandchild holding the pipes open cannot hang validation forever.
    const completion = Promise.all([
      readBounded(proc.stdout),
      readBounded(proc.stderr),
      proc.exited,
    ]);
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<[string, string, number | null]>(resolve => {
      graceTimer = setTimeout(() => resolve(["", "", null]), timeoutMs + 5_000);
      graceTimer.unref?.();
    });
    const [stdoutText, stderrText, exitCodeRaw] = await Promise.race([completion, grace]);
    clearTimeout(graceTimer);
    const stdout = truncateOutput(stdoutText);
    const stderr = truncateOutput(stderrText);
    const exitCode = timedOut ? 124 : (exitCodeRaw ?? 1);
    const passed = exitCode === 0 && !timedOut;
    const base = {
      ...validationCommand,
      exitCode,
      stdout,
      stderr,
      passed,
      durationMs: Date.now() - started,
    };
    return {
      ...base,
      reason: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : extractFailureReason(base),
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildVerificationSummary(results: readonly ValidationCommandResult[]): string {
  if (!results.length) return "no commands executed";
  return results.map(result => `${result.name}=${result.passed ? "passed" : `failed(${result.exitCode})`}`).join(", ");
}

function skippedResult(started: number, summary: string): ValidationRunResult {
  return {
    passed: true,
    skipped: true,
    summary,
    commands: [],
    results: [],
    durationMs: Date.now() - started,
    ranAt: new Date().toISOString(),
  };
}

export interface VerifyOptions {
  log?: (line: string) => void;
  timeoutMs?: number;
  env?: Record<string, string>;
}

/** Discovers and runs every validation command, keeping all structured results. */
export async function verifyWorkspace(dir: string, options: VerifyOptions = {}): Promise<ValidationRunResult> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  let commands: ValidationCommand[];
  try {
    commands = await discoverValidationCommands(dir);
  } catch (failure) {
    if (failure instanceof ValidationDiscoveryError) {
      return skippedResult(started, "Nenhum comando de validação encontrado no repositório");
    }
    throw failure;
  }
  const results: ValidationCommandResult[] = [];
  for (const command of commands) {
    log(`[validate] running: ${command.command}`);
    const result = await runValidationCommand(dir, command, {
      timeoutMs: options.timeoutMs ?? (command.name === "install" ? DEFAULT_INSTALL_TIMEOUT_MS : DEFAULT_COMMAND_TIMEOUT_MS),
      env: options.env,
    });
    results.push(result);
    log(`[validate:${command.name}] ${result.passed ? "passed" : result.reason}`);
  }
  return {
    passed: results.every(result => result.passed),
    skipped: false,
    summary: buildVerificationSummary(results),
    commands: commands.map(command => command.command),
    results,
    durationMs: Date.now() - started,
    ranAt: new Date().toISOString(),
  };
}

/** Finds the fast pre-agent typecheck command (package.json first, then Makefile). */
export async function detectBaselineCommand(dir: string): Promise<ValidationCommand | undefined> {
  try {
    const packageJsonText = await readFile(join(dir, PACKAGE_JSON_FILE), "utf8");
    const parsed = JSON.parse(packageJsonText) as { packageManager?: string; scripts?: Record<string, string> };
    const scripts = parsed.scripts ?? {};
    const scriptName = typeof scripts.typecheck === "string" ? "typecheck"
      : typeof scripts["type-check"] === "string" ? "type-check" : undefined;
    if (scriptName) {
      return {
        name: scriptName,
        command: detectPackageManagerScriptCommand(scriptName, parsed.packageManager),
        source: "package_json",
      };
    }
    return undefined;
  } catch { /* fall through to Makefile */ }
  try {
    const makefile = await readFile(join(dir, MAKEFILE_FILE), "utf8");
    if (/^type-?check\s*:/m.test(makefile)) {
      const target = /^typecheck\s*:/m.test(makefile) ? "typecheck" : "type-check";
      return { name: target, command: `make ${target}`, source: "detected" };
    }
  } catch { /* no Makefile */ }
  return undefined;
}

/** Lightweight typecheck before the agent starts; never hides a broken baseline. */
export async function runBaselineCheck(dir: string, options: VerifyOptions = {}): Promise<ValidationRunResult> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  const command = await detectBaselineCommand(dir);
  if (!command) return skippedResult(started, "Nenhum comando de checagem de tipos encontrado no repositório");
  const results: ValidationCommandResult[] = [];
  const commands: string[] = [];

  if (command.source === "package_json" && !(await exists(join(dir, "node_modules")))) {
    const plan = await detectInstallPlan(dir);
    if (plan) {
      const install: ValidationCommand = { name: "install", command: plan.command.join(" "), source: "package_json" };
      commands.push(install.command);
      log(`[baseline] running: ${install.command}`);
      const installed = await runValidationCommand(dir, install, {
        timeoutMs: options.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
        env: options.env,
      });
      results.push(installed);
      if (!installed.passed) {
        return {
          passed: false,
          skipped: false,
          summary: buildVerificationSummary(results),
          commands,
          results,
          durationMs: Date.now() - started,
          ranAt: new Date().toISOString(),
        };
      }
    }
  }

  commands.push(command.command);
  log(`[baseline] running: ${command.command}`);
  const result = await runValidationCommand(dir, command, {
    timeoutMs: options.timeoutMs ?? DEFAULT_BASELINE_TIMEOUT_MS,
    env: options.env,
  });
  results.push(result);
  return {
    passed: results.every(item => item.passed),
    skipped: false,
    summary: buildVerificationSummary(results),
    commands,
    results,
    durationMs: Date.now() - started,
    ranAt: new Date().toISOString(),
  };
}

export function isValidationRunResult(value: unknown): value is ValidationRunResult {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.passed === "boolean" &&
    typeof row.skipped === "boolean" &&
    typeof row.summary === "string" &&
    Array.isArray(row.commands) &&
    Array.isArray(row.results) &&
    typeof row.durationMs === "number" &&
    typeof row.ranAt === "string";
}

export interface ValidationPodLogs {
  validation?: ValidationRunResult;
  baseline?: ValidationRunResult;
}

/** Reads the structured JSON markers printed by deploy/validate-workspace.ts. */
export function parseValidationPodLogs(output: string): ValidationPodLogs {
  const parsed: ValidationPodLogs = {};
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const marker = line.startsWith(VALIDATION_RESULT_MARKER) ? VALIDATION_RESULT_MARKER
      : line.startsWith(BASELINE_RESULT_MARKER) ? BASELINE_RESULT_MARKER : undefined;
    if (!marker) continue;
    try {
      const value: unknown = JSON.parse(line.slice(marker.length));
      if (!isValidationRunResult(value)) continue;
      if (marker === VALIDATION_RESULT_MARKER) parsed.validation = value;
      else parsed.baseline = value;
    } catch { /* ignore malformed log lines */ }
  }
  return parsed;
}

export function failedValidationResult(message: string): ValidationRunResult {
  const summary = `Validation could not run: ${message}`.slice(0, 500);
  return {
    passed: false,
    skipped: false,
    summary,
    commands: [],
    results: [],
    durationMs: 0,
    ranAt: new Date().toISOString(),
  };
}
