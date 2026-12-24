import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BASELINE_RESULT_MARKER,
  VALIDATION_RESULT_MARKER,
  ValidationDiscoveryError,
  detectBaselineCommand,
  detectInstallPlan,
  discoverValidationCommands,
  discoverValidationPlan,
  extractFailureReason,
  failedValidationResult,
  isValidationRunResult,
  parseMakefileCommands,
  parsePackageJsonCommands,
  parseReadmeCommands,
  parseValidationPodLogs,
  parseVerifyDocument,
  parseWorkflowCommands,
  runBaselineCheck,
  runValidationCommand,
  sanitizedCommandEnv,
  verifyWorkspace,
} from "../src/server/validation";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function workspace(files: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "harness-validation-"));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content, "utf8");
  }
  return dir;
}

describe("validation command discovery", () => {
  test("parses WORKFLOW.md commands after the quality gate heading only", () => {
    const text = [
      "# Workflow",
      "## Current Quality Gate",
      "Use the root scripts.",
      "```bash",
      "# comment ignored",
      "bun run lint",
      "",
      "bun run typecheck",
      "```",
      "```bash",
      "echo ignored",
      "```",
    ].join("\n");
    expect(parseWorkflowCommands(text)).toEqual([
      { name: "workflow_1", command: "bun run lint", source: "workflow" },
      { name: "workflow_2", command: "bun run typecheck", source: "workflow" },
    ]);
    expect(parseWorkflowCommands("# No heading\n```bash\nbun run lint\n```")).toEqual([]);
  });

  test("parses package.json scripts in validation order with the declared package manager", () => {
    const pkg = JSON.stringify({
      packageManager: "pnpm@10.0.0",
      scripts: { build: "vite build", test: "vitest", typecheck: "tsc", lint: "eslint" },
    });
    expect(parsePackageJsonCommands(pkg)).toEqual([
      { name: "lint", command: "pnpm lint", source: "package_json" },
      { name: "typecheck", command: "pnpm typecheck", source: "package_json" },
      { name: "test", command: "pnpm test", source: "package_json" },
      { name: "build", command: "pnpm build", source: "package_json" },
    ]);
    expect(parsePackageJsonCommands(JSON.stringify({ packageManager: "yarn@4", scripts: { "type-check": "tsc", test: "jest" } })).map(item => item.command))
      .toEqual(["yarn type-check", "yarn test"]);
    expect(parsePackageJsonCommands(JSON.stringify({ packageManager: "npm@10", scripts: { lint: "eslint" } }))[0]!.command).toBe("npm run lint");
    expect(parsePackageJsonCommands(JSON.stringify({ scripts: { lint: "eslint" } }))[0]!.command).toBe("bun run lint");
  });

  test("detects Makefile targets and README package-manager commands without duplicates", () => {
    const makefile = "lint:\n\teslint .\ntest:\n\tjest\n.PHONY: test\nbuild:\n\tvite build\n";
    expect(parseMakefileCommands(makefile).map(item => item.command)).toEqual(["make lint", "make test", "make build"]);
    const readme = [
      "# App",
      "```bash",
      "npm run test:e2e",
      "bun run format",
      "bun run format",
      "echo skipped",
      "```",
    ].join("\n");
    expect(parseReadmeCommands(readme).map(item => item.command)).toEqual(["npm run test:e2e", "bun run format"]);
  });

  test("prefers WORKFLOW.md over package.json, then detects lockfile install reproducibly", async () => {
    const workflowDir = await workspace({
      "WORKFLOW.md": "## Current Quality Gate\n```bash\nbun run check\n```",
      "package.json": JSON.stringify({ scripts: { test: "bun test" } }),
    });
    expect((await discoverValidationCommands(workflowDir)).map(item => item.command)).toEqual(["bun run check"]);

    const packageDir = await workspace({
      "package.json": JSON.stringify({ scripts: { lint: "eslint", test: "bun test" } }),
      "bun.lock": "",
    });
    expect((await discoverValidationCommands(packageDir)).map(item => item.command)).toEqual([
      "bun install --frozen-lockfile",
      "bun run lint",
      "bun run test",
    ]);
    await mkdir(join(packageDir, "node_modules"));
    expect((await discoverValidationCommands(packageDir)).map(item => item.command)).toEqual(["bun run lint", "bun run test"]);

    const noLockDir = await workspace({
      "package.json": JSON.stringify({ scripts: { test: "bun test" } }),
    });
    expect((await discoverValidationCommands(noLockDir)).map(item => item.command)).toEqual(["bun run test"]);
  });

  test("falls back to Makefile and README, and reports when nothing is discoverable", async () => {
    const detectedDir = await workspace({
      "Makefile": "test:\n\ttrue\n",
      "README.md": "```bash\nbun run lint\n```",
    });
    expect((await discoverValidationCommands(detectedDir)).map(item => item.command)).toEqual(["make test", "bun run lint"]);

    const emptyDir = await workspace({ "README.md": "# no commands" });
    await expect(discoverValidationCommands(emptyDir)).rejects.toBeInstanceOf(ValidationDiscoveryError);
  });

  test("parses verify.md shell commands, preview, healthcheck and edge-case checklist safely", () => {
    const parsed = parseVerifyDocument([
      "# Verify",
      "Preview URL: http://localhost:3000",
      "Healthcheck path: `/healthz`",
      "## Commands",
      "```bash",
      "# comment ignored",
      "",
      "$ bun run check",
      "bun test",
      "$ bun run check",
      "```",
      "```json",
      '{"ignored":"not a command"}',
      "```",
      "$ bun run build",
      "## Edge cases",
      "- empty input",
      "- unicode payload",
      "- [ ] missing verify.md falls back",
      "1. concurrent retry",
      "## Notes",
      "- not a checklist item",
    ].join("\n"));
    expect(parsed.commands).toEqual([
      { name: "verify_1", command: "bun run check", source: "verify" },
      { name: "verify_2", command: "bun test", source: "verify" },
      { name: "verify_3", command: "bun run build", source: "verify" },
    ]);
    expect(parsed.checklist).toEqual([
      "empty input",
      "unicode payload",
      "missing verify.md falls back",
      "concurrent retry",
    ]);
    expect(parsed.previewUrl).toBe("http://localhost:3000");
    expect(parsed.healthcheckPath).toBe("/healthz");
    expect(parseVerifyDocument("# Empty\n```bash\n# only a comment\n\n```").commands).toEqual([]);
  });

  test("bounds verify.md command count, command length and checklist size", () => {
    const commands = Array.from({ length: 25 }, (_, index) => `echo ${index + 1}`);
    const longCommand = `echo ${"x".repeat(600)}`;
    const items = Array.from({ length: 35 }, (_, index) => `- [ ] edge case ${index + 1}`);
    const parsed = parseVerifyDocument([
      "```sh",
      ...commands.slice(0, 10),
      longCommand,
      ...commands.slice(10),
      "```",
      ...items,
      `- [ ] ${"y".repeat(300)}`,
    ].join("\n"));
    expect(parsed.commands).toHaveLength(20);
    expect(parsed.commands.every(item => item.command.length <= 500)).toBe(true);
    expect(parsed.commands.some(item => item.command === longCommand)).toBe(false);
    expect(parsed.checklist).toHaveLength(30);
    expect(parsed.checklist.every(item => item.length <= 200)).toBe(true);
  });

  test("discovers verify.md before WORKFLOW.md and package.json in priority order", async () => {
    const rootDir = await workspace({
      "verify.md": "```bash\nbun run verify-root\n```\n- [ ] root edge",
      ".opencode/verify.md": "```bash\nbun run verify-opencode\n```",
      "WORKFLOW.md": "## Current Quality Gate\n```bash\nbun run workflow\n```",
      "package.json": JSON.stringify({ scripts: { test: "bun test" } }),
    });
    const rootPlan = await discoverValidationPlan(rootDir);
    expect(rootPlan.source).toBe("verify.md");
    expect(rootPlan.commands.map(item => item.command)).toEqual(["bun run verify-root"]);
    expect(rootPlan.checklist).toEqual(["root edge"]);

    const opencodeDir = await workspace({
      ".opencode/verify.md": "```bash\nbun run verify-opencode\n```",
      "docs/verify.md": "```bash\nbun run verify-docs\n```",
      "WORKFLOW.md": "## Current Quality Gate\n```bash\nbun run workflow\n```",
    });
    const opencodePlan = await discoverValidationPlan(opencodeDir);
    expect(opencodePlan.source).toBe(".opencode/verify.md");
    expect(opencodePlan.commands.map(item => item.command)).toEqual(["bun run verify-opencode"]);

    const docsDir = await workspace({
      "docs/verify.md": "```bash\nbun run verify-docs\n```",
      "package.json": JSON.stringify({ scripts: { test: "bun test" } }),
    });
    const docsPlan = await discoverValidationPlan(docsDir);
    expect(docsPlan.source).toBe("docs/verify.md");
    expect(docsPlan.commands.map(item => item.command)).toEqual(["bun run verify-docs"]);
    expect((await discoverValidationCommands(docsDir)).map(item => item.command)).toEqual(["bun run verify-docs"]);
  });

  test("falls back to WORKFLOW.md or package.json when verify.md has no runnable commands", async () => {
    const workflowDir = await workspace({
      "verify.md": "Preview URL: http://localhost:5173\n- [ ] edge case kept\n```bash\n# only comments\n```",
      "WORKFLOW.md": "## Current Quality Gate\n```bash\nbun run workflow\n```",
    });
    const workflowPlan = await discoverValidationPlan(workflowDir);
    expect(workflowPlan.source).toBe("WORKFLOW.md");
    expect(workflowPlan.commands.map(item => item.command)).toEqual(["bun run workflow"]);
    expect(workflowPlan.checklist).toEqual(["edge case kept"]);
    expect(workflowPlan.previewUrl).toBe("http://localhost:5173");

    const packageDir = await workspace({
      "verify.md": "- [ ] checklist only",
      "package.json": JSON.stringify({ scripts: { test: "echo pkg-ok" } }),
    });
    const packagePlan = await discoverValidationPlan(packageDir);
    expect(packagePlan.source).toBe("package.json");
    expect(packagePlan.commands.map(item => item.command)).toEqual(["bun run test"]);
    expect(packagePlan.checklist).toEqual(["checklist only"]);
  });

  test("detects reproducible install plans for supported lockfiles only", async () => {
    const bunDir = await workspace({ "bun.lock": "" });
    expect(await detectInstallPlan(bunDir)).toEqual({ lockfile: "bun.lock", command: ["bun", "install", "--frozen-lockfile"] });
    const npmDir = await workspace({ "package-lock.json": "{}" });
    expect(await detectInstallPlan(npmDir)).toEqual({ lockfile: "package-lock.json", command: ["npm", "ci", "--ignore-scripts"] });
    const noneDir = await workspace({ "package.json": "{}" });
    expect(await detectInstallPlan(noneDir)).toBeNull();
  });
});

describe("validation execution", () => {
  test("runs discovered commands and returns structured results without failing fast", async () => {
    const dir = await workspace({
      "WORKFLOW.md": [
        "## Current Quality Gate",
        "```bash",
        "echo lint-ok",
        "sh -c 'echo \"FAIL 1 test failed\" >&2; exit 3'",
        "echo build-ok",
        "```",
      ].join("\n"),
    });
    const result = await verifyWorkspace(dir);
    expect(result.passed).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.commands).toHaveLength(3);
    expect(result.results.map(item => item.exitCode)).toEqual([0, 3, 0]);
    expect(result.results[0]).toMatchObject({ passed: true, reason: "passed", stdout: "lint-ok" });
    expect(result.results[1]).toMatchObject({ passed: false, exitCode: 3 });
    expect(result.results[1]!.reason).toContain("FAIL 1 test failed");
    expect(result.results[2]!.stdout).toBe("build-ok");
    expect(result.results.every(item => typeof item.durationMs === "number")).toBe(true);
    expect(result.summary).toBe("workflow_1=passed, workflow_2=failed(3), workflow_3=passed");
    expect(Number.isNaN(Date.parse(result.ranAt))).toBe(false);
  });

  test("runs verify.md commands and exposes source, checklist and preview metadata", async () => {
    const dir = await workspace({
      "verify.md": [
        "Preview URL: http://localhost:3000",
        "Healthcheck: /healthz",
        "```bash",
        "echo verify-ok",
        "```",
        "- [ ] empty payload",
        "- [ ] unicode input",
      ].join("\n"),
      "package.json": JSON.stringify({ scripts: { test: "echo should-not-run" } }),
    });
    const result = await verifyWorkspace(dir);
    expect(result).toMatchObject({
      passed: true,
      skipped: false,
      summary: "verify_1=passed",
      source: "verify.md",
      checklist: ["empty payload", "unicode input"],
      previewUrl: "http://localhost:3000",
      healthcheckPath: "/healthz",
    });
    expect(result.results[0]).toMatchObject({ name: "verify_1", source: "verify", stdout: "verify-ok" });
    expect(isValidationRunResult(result)).toBe(true);
  });

  test("returns a skipped result when the repository has no validation contract", async () => {
    const dir = await workspace({ "README.md": "# empty" });
    const result = await verifyWorkspace(dir);
    expect(result).toEqual(expect.objectContaining({ passed: true, skipped: true, commands: [], results: [] }));
    expect(result.summary).toContain("Nenhum comando de validação");
  });

  test("validation commands receive a sanitized environment without provider or Git secrets", async () => {
    const dir = await workspace({
      "WORKFLOW.md": [
        "## Current Quality Gate",
        "```bash",
        "printf '%s|%s|%s|%s|%s' \"${HARNESS_AUTH_SECRET:-}\" \"${GITHUB_TOKEN:-}\" \"${OPENCODE_API_KEY:-}\" \"${DATABASE_URL:-}\" \"${PATH:+set}\" > leak.txt",
        "```",
      ].join("\n"),
    });
    const previous = {
      HARNESS_AUTH_SECRET: process.env.HARNESS_AUTH_SECRET,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
      DATABASE_URL: process.env.DATABASE_URL,
    };
    process.env.HARNESS_AUTH_SECRET = "auth-secret-value";
    process.env.GITHUB_TOKEN = "ghp_super_secret_token";
    process.env.OPENCODE_API_KEY = "sk-provider-secret";
    process.env.DATABASE_URL = "postgres://user:pass@db/harness";
    try {
      const result = await verifyWorkspace(dir);
      expect(result.passed).toBe(true);
      expect(await readFile(join(dir, "leak.txt"), "utf8")).toBe("||||set");
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("sanitizedCommandEnv keeps only safe values and sets CI", () => {
    const env = sanitizedCommandEnv({
      PATH: "/bin",
      HOME: "/home/agent",
      LANG: "pt_BR.UTF-8",
      HARNESS_AUTH_SECRET: "secret",
      GITHUB_TOKEN: "token",
      OPENCODE_API_KEY: "key",
      DATABASE_URL: "db",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/agent", LANG: "pt_BR.UTF-8", CI: "true" });
  });

  test("times out a hanging command and captures failures", async () => {
    const dir = await workspace({});
    const result = await runValidationCommand(dir, { name: "hang", command: "sh -c 'sleep 2'", source: "detected" }, { timeoutMs: 100 });
    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(124);
    expect(result.reason).toContain("timed out");
  });

  test("extracts readable failure reasons from real output shapes", () => {
    const base = { command: "bun run test", stdout: "", stderr: "" };
    expect(extractFailureReason({ ...base, exitCode: 0 })).toBe("passed");
    expect(extractFailureReason({ ...base, exitCode: 1, stderr: "FAIL 2 tests failed\n1 pass" })).toContain("FAIL 2 tests failed");
    expect(extractFailureReason({ ...base, exitCode: 1, stdout: "error TS2322: Type mismatch" })).toContain("error TS2322");
    expect(extractFailureReason({ ...base, exitCode: 1, stderr: "warning unused at line 4" })).toContain("at line 4");
    expect(extractFailureReason({ ...base, exitCode: 7, stdout: "Oops something broke" })).toBe("exit 7 — Oops something broke");
    expect(extractFailureReason({ ...base, exitCode: 9 })).toBe("exit 9 (command: bun run test)");
  });
});

describe("baseline check", () => {
  test("runs package typecheck before the agent starts", async () => {
    const dir = await workspace({
      "package.json": JSON.stringify({ scripts: { typecheck: "echo type-ok" } }),
    });
    expect((await detectBaselineCommand(dir))?.command).toBe("bun run typecheck");
    const result = await runBaselineCheck(dir);
    expect(result).toMatchObject({ passed: true, skipped: false, summary: "typecheck=passed" });
    expect(result.results[0]!.stdout).toBe("type-ok");
  });

  test("supports type-check and Makefile baseline targets and skips unknown repos", async () => {
    const npmDir = await workspace({
      "package.json": JSON.stringify({ packageManager: "npm@10", scripts: { "type-check": "echo ok" } }),
    });
    expect((await runBaselineCheck(npmDir)).commands).toEqual(["npm run type-check"]);

    const makeDir = await workspace({ "Makefile": "type-check:\n\techo make-ok\n" });
    expect((await runBaselineCheck(makeDir)).commands).toEqual(["make type-check"]);

    const noneDir = await workspace({ "README.md": "# none" });
    expect(await runBaselineCheck(noneDir)).toMatchObject({ passed: true, skipped: true });
  });

  test("reports a failing baseline with the real reason", async () => {
    const dir = await workspace({
      "package.json": JSON.stringify({ scripts: { typecheck: "sh -c 'echo \"error TS1005: bad\" >&2; exit 2'" } }),
    });
    const result = await runBaselineCheck(dir);
    expect(result.passed).toBe(false);
    expect(result.results[0]!.reason).toContain("error TS1005");
  });
});

describe("runner pod protocol", () => {
  test("parses structured markers and ignores unrelated log lines", () => {
    const validation = {
      passed: false,
      skipped: false,
      summary: "test=failed(1)",
      commands: ["bun run test"],
      results: [],
      durationMs: 12,
      ranAt: new Date().toISOString(),
    };
    const baseline = { ...validation, passed: true, summary: "typecheck=passed" };
    const logs = [
      "some install output",
      `${BASELINE_RESULT_MARKER}${JSON.stringify(baseline)}`,
      `${VALIDATION_RESULT_MARKER}not-json`,
      `${VALIDATION_RESULT_MARKER}${JSON.stringify(validation)}`,
    ].join("\n");
    expect(isValidationRunResult(validation)).toBe(true);
    expect(parseValidationPodLogs(logs)).toEqual({ baseline, validation });
    expect(failedValidationResult("pod crashed")).toMatchObject({ passed: false, skipped: false, summary: "Validation could not run: pod crashed" });
  });

  test("the runner entrypoint prints validation and baseline markers and writes the result file", async () => {
    const dir = await workspace({
      "WORKFLOW.md": "## Current Quality Gate\n```bash\necho entry-ok\n```",
    });
    await mkdir(join(dir, ".harness"), { recursive: true });
    const baseline = {
      passed: true, skipped: false, summary: "typecheck=passed", commands: ["bun run typecheck"],
      results: [], durationMs: 5, ranAt: new Date().toISOString(),
    };
    await writeFile(join(dir, ".harness", "baseline.json"), JSON.stringify(baseline), "utf8");
    const outputPath = join(dir, "result.json");
    const proc = Bun.spawn([process.execPath, new URL("../deploy/validate-workspace.ts", import.meta.url).pathname], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "/tmp",
        HARNESS_VALIDATION_MODE: "validation",
        HARNESS_VALIDATION_DIR: dir,
        HARNESS_VALIDATION_OUTPUT: outputPath,
        HARNESS_BASELINE_FILE: join(dir, ".harness", "baseline.json"),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(exitCode).toBe(0);
    const parsed = parseValidationPodLogs(stdout);
    expect(parsed.validation).toMatchObject({ passed: true, summary: "workflow_1=passed" });
    expect(parsed.baseline).toEqual(baseline);
    expect(JSON.parse(await readFile(outputPath, "utf8"))).toMatchObject({ passed: true, summary: "workflow_1=passed" });
  });
});
