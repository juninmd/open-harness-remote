import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_GUARD_DIR, POD_HOOK_GUARD_DIR, hookGuardEnv } from "../src/server/hook-guard";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, args: string[], env: Record<string, string | undefined> = {}) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

/** A clone with one new commit, a fake gitleaks that fails on "LEAK", and the guard env. */
function setup(files: Record<string, string> = {}, gitleaks = true) {
  const root = mkdtempSync(join(tmpdir(), "harness-hook-guard-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(bin);
  git(root, ["init", "-q", "--bare", "-b", "main", origin]);
  git(root, ["clone", "-q", origin, repo]);
  git(repo, ["config", "user.email", "t@local"]);
  git(repo, ["config", "user.name", "t"]);
  for (const [name, content] of Object.entries({ "a.txt": "ok\n", ...files })) {
    writeFileSync(join(repo, name), content);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "work"]);
  if (gitleaks) {
    const fake = join(bin, "gitleaks");
    writeFileSync(fake, "#!/bin/sh\nfor a; do :; done\ncd \"$a\" && git log -p --all | grep -q LEAK && exit 1\nexit 0\n");
    chmodSync(fake, 0o755);
  }
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter(dir => gitleaks || !existsSync(join(dir, "gitleaks")))
    .join(":");
  return {
    repo,
    origin,
    env: {
      PATH: `${bin}:${path}`,
      ...hookGuardEnv({}, HOOK_GUARD_DIR),
      HARNESS_REQUIRE_GITLEAKS: undefined,
    } as Record<string, string | undefined>,
  };
}

const push = (repo: string, env: Record<string, string | undefined>) =>
  git(repo, ["push", "-q", "origin", "HEAD:main"], env);

describe("git hook guard", () => {
  test("routes git hooks through GIT_CONFIG_PARAMETERS and keeps the rollback and pod paths", () => {
    expect(HOOK_GUARD_DIR.endsWith("deploy/git-hooks")).toBe(true);
    expect(hookGuardEnv({}, HOOK_GUARD_DIR).GIT_CONFIG_PARAMETERS).toBe(`'core.hooksPath=${HOOK_GUARD_DIR}'`);
    expect(hookGuardEnv({ GIT_CONFIG_PARAMETERS: "'a.b=c'" }, "/opt/x").GIT_CONFIG_PARAMETERS).toBe("'a.b=c' 'core.hooksPath=/opt/x'");
    expect(hookGuardEnv({ HARNESS_GIT_HOOK_GUARD: "off" }, HOOK_GUARD_DIR)).toEqual({});
    expect(hookGuardEnv({}, POD_HOOK_GUARD_DIR).GIT_CONFIG_PARAMETERS).toBe("'core.hooksPath=/opt/harness/git-hooks'");
  });

  test("blocks a push whose commits contain a secret", () => {
    const { repo, origin, env } = setup({ "config.env": "TOKEN=LEAK\n" });
    const result = push(repo, env);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("gitleaks found secrets");
    expect(git(origin, ["rev-parse", "--verify", "-q", "main"]).code).not.toBe(0);
  });

  test("blocks a push when repository tests fail and allows passing tests", () => {
    const failing = setup({ "package.json": '{"scripts":{"test":"exit 3"}}' });
    const blocked = push(failing.repo, failing.env);
    expect(blocked.code).not.toBe(0);
    expect(blocked.out).toContain("tests failed");

    const passing = setup({ "package.json": '{"scripts":{"test":"exit 0"}}' });
    expect(push(passing.repo, passing.env).code).toBe(0);
  });

  test("pre-push tests run without Git tokens in their environment", () => {
    const { repo, env } = setup({
      "package.json": JSON.stringify({ scripts: { test: "sh -c 'test -z \"$HARNESS_GITHUB_TOKEN\" && test -z \"$HARNESS_GITLAB_TOKEN\"'" } }),
    });
    const result = push(repo, { ...env, HARNESS_GITHUB_TOKEN: "secret-token", HARNESS_GITLAB_TOKEN: "secret-token" });
    expect(result.code).toBe(0);
  });

  test("hands pre-push input to the repository's own hook", () => {
    const { repo, env } = setup();
    const hook = join(repo, ".git", "hooks", "pre-push");
    writeFileSync(hook, `#!/bin/sh\ncat > "${repo}/stdin-seen"\nexit 7\n`);
    chmodSync(hook, 0o755);
    const result = push(repo, env);
    expect(result.code).not.toBe(0);
    expect(readFileSync(join(repo, "stdin-seen"), "utf8")).toContain("refs/heads/main");
  });

  test("fails closed without gitleaks only when HARNESS_REQUIRE_GITLEAKS is set", () => {
    const relaxed = setup({}, false);
    expect(push(relaxed.repo, relaxed.env).code).toBe(0);
    const strict = setup({}, false);
    const result = push(strict.repo, { ...strict.env, HARNESS_REQUIRE_GITLEAKS: "1" });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("gitleaks is not installed; push blocked");
  });
});
