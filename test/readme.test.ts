import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../", import.meta.url).pathname;

test("README and docs/features.md only link to files and screenshots that exist", () => {
  for (const file of ["README.md", "docs/features.md"]) {
    const text = readFileSync(join(root, file), "utf8");
    const base = file.includes("/") ? join(root, "docs") : root;
    const targets = [...text.matchAll(/(?:src|href)="(\.?\/?[^"#:]+)"|\]\((\.{0,2}\/?[^)#:\s]+)\)/g)].map(match => match[1] ?? match[2]!)
      .filter(target => !/^https?:/.test(target));
    const missing = targets.filter(target => !existsSync(join(base, target)));
    expect(missing, file).toEqual([]);
  }
});

test("README shows the app: at least six screenshots", () => {
  const text = readFileSync(join(root, "README.md"), "utf8");
  expect([...text.matchAll(/<img src="docs\/img\//g)].length).toBeGreaterThanOrEqual(6);
});
