import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureCheckpointScript,
  CheckpointConflict,
  isBaseHead,
  isCommitId,
  parseCheckpointOutput,
  restoreCheckpointScript,
  turnDiffScript,
} from "../src/server/checkpoints";
import { Kubernetes, parseWorkspaceDiff } from "../src/server/kubernetes";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function sh(cwd: string, ...args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  const err = new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) throw new Error(await err);
  return out.trim();
}

function runScript(script: string, cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(["sh", "-ec", script, "test", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return {
    code: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim(),
  };
}

const capture = (dir: string) => parseCheckpointOutput(runScript(captureCheckpointScript(), dir, dir).stdout);

async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "harness-ckpt-"));
  roots.push(dir);
  await sh(dir, "init", "-q");
  await sh(dir, "config", "user.email", "t@t.t");
  await sh(dir, "config", "user.name", "t");
  await writeFile(join(dir, ".gitignore"), "node_modules\n");
  await writeFile(join(dir, "a.txt"), "original\n");
  await sh(dir, "add", ".");
  await sh(dir, "commit", "-qm", "init");
  return dir;
}

describe("workspace checkpoints", () => {
  test("undo a turn's edits, new files and staged changes, keeping earlier untracked and ignored files", async () => {
    const dir = await repo();
    await writeFile(join(dir, "draft.txt"), "before the turn\n");
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "node_modules", "dep.js"), "dep\n");
    const checkpoint = capture(dir);
    expect(await sh(dir, "status", "--porcelain")).toBe("?? draft.txt");

    await writeFile(join(dir, "a.txt"), "edited by the agent\n");
    await writeFile(join(dir, "new.ts"), "export {};\n");
    await writeFile(join(dir, "draft.txt"), "changed\n");
    await writeFile(join(dir, "node_modules", "dep.js"), "updated\n");
    await sh(dir, "add", "new.ts");
    const restored = runScript(restoreCheckpointScript(), dir, dir, checkpoint.checkpoint, checkpoint.baseHead);
    expect(restored.code).toBe(0);
    expect(restored.stdout).toContain("OK");

    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("original\n");
    expect(await readFile(join(dir, "draft.txt"), "utf8")).toBe("before the turn\n");
    expect(existsSync(join(dir, "new.ts"))).toBe(false);
    expect(await readFile(join(dir, "node_modules", "dep.js"), "utf8")).toBe("updated\n");
    expect(await sh(dir, "status", "--porcelain")).toBe("?? draft.txt");
  }, 30_000);

  test("refuses to rewind past commits made after the checkpoint", async () => {
    const dir = await repo();
    const checkpoint = capture(dir);
    await writeFile(join(dir, "a.txt"), "committed later\n");
    await sh(dir, "commit", "-qam", "later");
    const restored = runScript(restoreCheckpointScript(), dir, dir, checkpoint.checkpoint, checkpoint.baseHead);
    expect(restored.stdout).toContain("CONFLICT");
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("committed later\n");
  }, 30_000);

  test("rejects anything that is not a commit id before touching the workspace", () => {
    expect(isCommitId("HEAD; rm -rf /")).toBe(false);
    expect(isBaseHead("")).toBe(true);
    expect(isBaseHead("a".repeat(40))).toBe(true);
    const invalid = runScript(restoreCheckpointScript(), tmpdir(), tmpdir(), "HEAD; rm -rf /", "");
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain("Invalid checkpoint");
  });

  test("works in an ephemeral workspace with no commits yet", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-ckpt-empty-"));
    roots.push(dir);
    await sh(dir, "init", "-q");
    await sh(dir, "config", "user.email", "t@t.t");
    await sh(dir, "config", "user.name", "t");
    await writeFile(join(dir, "a.txt"), "before\n");
    const checkpoint = capture(dir);
    expect(checkpoint.baseHead).toBe("");
    await writeFile(join(dir, "a.txt"), "after\n");
    await writeFile(join(dir, "new.ts"), "x\n");
    const restored = runScript(restoreCheckpointScript(), dir, dir, checkpoint.checkpoint, checkpoint.baseHead);
    expect(restored.stdout).toContain("OK");
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("before\n");
    expect(existsSync(join(dir, "new.ts"))).toBe(false);
  }, 30_000);
});

describe("per-turn diff", () => {
  test("shows only what one turn changed, including new files", async () => {
    const dir = await repo();
    const beforeFirst = capture(dir);
    await writeFile(join(dir, "a.txt"), "original\ntwo\n");
    await writeFile(join(dir, "b.txt"), "new\n");
    const beforeSecond = capture(dir);
    await writeFile(join(dir, "a.txt"), "original\ntwo\nthree\n");

    const first = parseWorkspaceDiff(runScript(turnDiffScript(), dir, dir, beforeFirst.checkpoint, beforeSecond.checkpoint).stdout);
    expect(first.files.map(file => file.path).sort()).toEqual(["a.txt", "b.txt"]);
    expect(first.files.find(file => file.path === "b.txt")).toMatchObject({ status: "added", additions: 1, deletions: 0 });
    expect(first.files.find(file => file.path === "a.txt")).toMatchObject({ status: "modified", additions: 1, deletions: 0 });
    expect(first.files.find(file => file.path === "a.txt")?.diff).not.toContain("three");

    const second = parseWorkspaceDiff(runScript(turnDiffScript(), dir, dir, beforeSecond.checkpoint, "").stdout);
    expect(second.files.map(file => file.path)).toEqual(["a.txt"]);
    expect(second.files[0]?.diff).toContain("+three");
  }, 30_000);
});

test("Kubernetes executor checks the pod and surfaces rewind conflicts", async () => {
  const kube = new Kubernetes("harness-test") as any;
  const uid = "pod-a";
  let execOutput = `CHECKPOINT ${"a".repeat(40)}\nHEAD ${"b".repeat(40)}`;
  let execCount = 0;
  kube.kubectl = async (args: string[]) => {
    if (args[0] === "get") {
      return JSON.stringify({
        metadata: { name: "session-s1", uid, labels: { "harness-remote/session": "s1" } },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      });
    }
    if (args[0] === "exec") {
      execCount += 1;
      return execOutput;
    }
    return "";
  };
  const checkpoint = await kube.captureCheckpoint("s1", uid);
  expect(checkpoint).toEqual({ checkpoint: "a".repeat(40), baseHead: "b".repeat(40) });
  expect((await kube.turnDiff("s1", uid, checkpoint.checkpoint, null)).files).toEqual([]);
  execOutput = "CONFLICT";
  await expect(kube.restoreCheckpoint("s1", uid, checkpoint.checkpoint, checkpoint.baseHead)).rejects.toBeInstanceOf(CheckpointConflict);
  await expect(kube.restoreCheckpoint("s1", uid, "bad", checkpoint.baseHead)).rejects.toThrow("Invalid checkpoint");
  expect(execCount).toBe(3);
});
