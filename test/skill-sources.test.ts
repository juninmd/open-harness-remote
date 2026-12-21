import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SKILLS_DIR, SKILL_CLONE_SCRIPT, parseGithubSkillRepository, skillRepositoriesEnv, splitSkillSources } from "../src/server/skill-sources";

test("recognizes only plain GitHub repository URLs as clonable skill sources", () => {
  expect(parseGithubSkillRepository("https://github.com/acme/skills")).toEqual({ dir: "acme__skills", url: "https://github.com/acme/skills.git" });
  expect(parseGithubSkillRepository(" https://github.com/acme/skills.git/ ")).toEqual({ dir: "acme__skills", url: "https://github.com/acme/skills.git" });
  for (const entry of [
    "http://github.com/acme/skills", "https://github.com/acme", "https://github.com/acme/skills/tree/main/x", "https://evil.example/acme/skills",
    "https://github.com/../skills", "https://github.com/acme/..", "https://github.com/acme/.git", "https://github.com/acme/skills;rm -rf", "./team-skills", "https://example.com/.well-known/skills/",
  ]) expect(parseGithubSkillRepository(entry)).toBeUndefined();
});

test("splits repositories from entries OpenCode reads as they are, deduping and capping", () => {
  const many = Array.from({ length: 14 }, (_, index) => `https://github.com/o/r${index}`);
  const { entries, repositories } = splitSkillSources(["./local", "https://example.com/skills/", 7, "https://github.com/Acme/Skills", "https://github.com/acme/skills.git", ...many]);
  expect(entries).toEqual(["./local", "https://example.com/skills/", 7]);
  expect(repositories).toHaveLength(10);
  expect(repositories[0]).toEqual({ dir: "Acme__Skills", url: "https://github.com/Acme/Skills.git" });
  expect(splitSkillSources(undefined)).toEqual({ entries: [], repositories: [] });
  expect(skillRepositoriesEnv(repositories.slice(0, 1))).toBe("Acme__Skills https://github.com/Acme/Skills.git");
});

// Runs the real init-container script with a local git repository standing in for GitHub.
test("clone script materializes skills, drops .git, skips existing folders and survives an unreachable repository", () => {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  try {
    const source = join(root, "source");
    mkdirSync(join(source, "skills/review"), { recursive: true });
    writeFileSync(join(source, "skills/review/SKILL.md"), "---\nname: review\ndescription: Review code\n---\nBody\n");
    const git = (...args: string[]) => Bun.spawnSync(["git", "-C", source, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdout: "ignore", stderr: "pipe" });
    git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "init");
    const dest = join(root, "skills-out");
    const run = () => Bun.spawnSync(["sh", "-ec", SKILL_CLONE_SCRIPT], {
      env: { PATH: process.env.PATH!, HOME: root, HARNESS_SKILLS_DIR: dest, HARNESS_SKILL_REPOS: `acme__skills file://${source}\nghost__repo file://${join(root, "missing")}` },
      stdout: "pipe", stderr: "pipe",
    });
    const first = run();
    expect(first.exitCode).toBe(0);
    expect(readFileSync(join(dest, "acme__skills/skills/review/SKILL.md"), "utf8")).toContain("name: review");
    expect(existsSync(join(dest, "acme__skills/.git"))).toBe(false);
    expect(existsSync(join(dest, "ghost__repo"))).toBe(false);
    expect(existsSync(join(dest, "ghost__repo.tmp"))).toBe(false);
    expect(first.stderr.toString()).toContain("ghost__repo unavailable");
    writeFileSync(join(dest, "acme__skills/marker"), "kept");
    expect(run().exitCode).toBe(0);
    expect(readFileSync(join(dest, "acme__skills/marker"), "utf8")).toBe("kept");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A repo literally named "x.tmp" must not be wiped by the temp dir of repo "x", and the clone budget must stop new clones.
test("clone script keeps temp dirs out of the repository namespace and honours the time budget", () => {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  try {
    const source = join(root, "source");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "SKILL.md"), "x");
    const git = (...args: string[]) => Bun.spawnSync(["git", "-C", source, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdout: "ignore", stderr: "pipe" });
    git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "init");
    const dest = join(root, "out");
    const url = `file://${source}`;
    const run = (script: string) => Bun.spawnSync(["sh", "-ec", script], {
      env: { PATH: process.env.PATH!, HOME: root, HARNESS_SKILLS_DIR: dest, HARNESS_SKILL_REPOS: `o__x.tmp ${url}\no__x ${url}` }, stdout: "pipe", stderr: "pipe",
    });
    expect(run(SKILL_CLONE_SCRIPT).exitCode).toBe(0);
    expect(existsSync(join(dest, "o__x.tmp/SKILL.md"))).toBe(true);
    expect(existsSync(join(dest, "o__x/SKILL.md"))).toBe(true);
    expect(existsSync(join(dest, ".tmp"))).toBe(false);
    rmSync(dest, { recursive: true });
    const spent = run(SKILL_CLONE_SCRIPT.replace("-ge 120", "-ge 0"));
    expect(spent.exitCode).toBe(0);
    expect(spent.stderr.toString()).toContain("time budget spent");
    expect(existsSync(join(dest, "o__x"))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("default skills directory matches what the runner config points OpenCode at", () => {
  expect(SKILLS_DIR).toBe("/session/home/.config/opencode/harness-skills");
  expect(SKILL_CLONE_SCRIPT).toContain(SKILLS_DIR);
});
