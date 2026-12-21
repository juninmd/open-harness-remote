import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWorkspaceDiff, workspaceDiffScript } from "../src/server/kubernetes";

test("parses branch, status, stat, tracked diff and untracked files", () => {
  const output = [
    "---BRANCH---",
    "harness/abc12345",
    "---STATUS---",
    "## harness/abc12345",
    " M src/app.ts",
    "?? notes.txt",
    "---STAT---",
    " src/app.ts | 3 ++-",
    " 1 file changed, 2 insertions(+), 1 deletions(-)",
    "---DIFF---",
    "diff --git a/src/app.ts b/src/app.ts",
    "index 111..222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,3 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "---UNTRACKED---",
    "__FILE__notes.txt",
    "hello",
    "__ENDFILE__",
    "",
  ].join("\n");
  const diff = parseWorkspaceDiff(output);
  expect(diff.branch).toBe("harness/abc12345");
  expect(diff.status).toContain("M src/app.ts");
  expect(diff.stat).toContain("1 file changed");
  expect(diff.files).toHaveLength(1);
  expect(diff.files[0]!.path).toBe("src/app.ts");
  expect(diff.files[0]!.additions).toBe(1);
  expect(diff.files[0]!.deletions).toBe(1);
  expect(diff.files[0]!.diff).toContain("+const b = 3;");
  expect(diff.untracked).toEqual([{ path: "notes.txt", content: "hello" }]);
});

test("empty workspace yields no files", () => {
  const diff = parseWorkspaceDiff("---BRANCH---\nmain\n---STATUS---\n## main\n---STAT---\n\n---DIFF---\n\n---UNTRACKED---\n");
  expect(diff.files).toEqual([]);
  expect(diff.untracked).toEqual([]);
});

const diffOnly = (...lines: string[]) =>
  parseWorkspaceDiff(["---BRANCH---", "main", "---STATUS---", "---STAT---", "---DIFF---", ...lines, "---UNTRACKED---", ""].join("\n"));

test("keeps paths with spaces, renames, deletions and binary files", () => {
  const { files } = diffOnly(
    "diff --git a/docs/my notes.md b/docs/my notes.md",
    "--- a/docs/my notes.md\t",
    "+++ b/docs/my notes.md\t",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "diff --git a/old name.ts b/new name.ts",
    "similarity index 100%",
    "rename from old name.ts",
    "rename to new name.ts",
    "diff --git a/gone file.ts b/gone file.ts",
    "deleted file mode 100644",
    "--- a/gone file.ts\t",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-x",
    "diff --git a/img a.png b/img a.png",
    "Binary files a/img a.png and b/img a.png differ",
  );
  expect(files.map(file => [file.path, file.status])).toEqual([
    ["docs/my notes.md", "modified"],
    ["new name.ts", "renamed"],
    ["gone file.ts", "deleted"],
    ["img a.png", "modified"],
  ]);
});

test("counts changed lines whose own text starts with plus or minus signs", () => {
  const [file] = diffOnly(
    "diff --git a/a.sql b/a.sql",
    "--- a/a.sql",
    "+++ b/a.sql",
    "@@ -1,2 +1,2 @@",
    "--- old comment",
    "-++x",
    "+-- new comment",
    "+++i;",
  ).files;
  expect(file).toMatchObject({ path: "a.sql", additions: 2, deletions: 2 });
});

test("the workspace script reports accented and spaced file names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-diff-"));
  try {
    const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    git("init", "-b", "main");
    writeFileSync(join(dir, "configuração.ts"), "a\n");
    git("add", "-A");
    git("commit", "-m", "init");
    writeFileSync(join(dir, "configuração.ts"), "b\n");
    writeFileSync(join(dir, "anotação nova.txt"), "olá\n");
    const result = Bun.spawnSync(["sh", "-ec", workspaceDiffScript(dir)]);
    const diff = parseWorkspaceDiff(result.stdout.toString());
    expect(diff.files.map(file => file.path)).toEqual(["configuração.ts"]);
    expect(diff.untracked.map(file => file.path)).toEqual(["anotação nova.txt"]);
    expect(diff.status).toContain("configuração.ts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
