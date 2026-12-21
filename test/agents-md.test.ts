import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const text = readFileSync(join(root, "AGENTS.md"), "utf8");

test("every file or folder AGENTS.md points to exists, so the map never rots", () => {
  const paths = [...text.matchAll(/`((?:src|test|deploy|docs|migrations|\.github)\/[\w./-]+|[\w-]+\.(?:ts|tsx|css|md|yml|js|sql|webmanifest))`/g)]
    .map(match => match[1]!)
    .filter(path => !path.includes("NNN") && !path.includes("<"));
  expect(paths.length).toBeGreaterThan(20);
  // Bare names ("kubernetes.ts") appear inside a table row for a folder; resolve them against the repo's source trees.
  const dirs = ["", "src/server", "src/web", "src/web/app", "src/web/public", "src/web/pages", "deploy", "test", "docs", "migrations"];
  const missing = paths.filter(path => !dirs.some(dir => existsSync(join(root, dir, path))));
  expect(missing).toEqual([]);
});
