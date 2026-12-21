import { expect, test } from "bun:test";
import { dirname, join, normalize } from "node:path";

const root = new URL("../", import.meta.url).pathname;

test("the runner image ships every module its entry points import", async () => {
  const dockerfile = await Bun.file(join(root, "deploy/runner.Dockerfile")).text();
  const copies = new Map([...dockerfile.matchAll(/^COPY (?!--from)(\S+) (\S+)$/gm)].map(match => [normalize(match[1]!), normalize(match[2]!)]));
  const scripts = [...copies.keys()].filter(path => path.endsWith(".ts"));
  expect(scripts.length).toBeGreaterThan(3);
  const missing: string[] = [];
  for (const source of scripts) {
    const code = await Bun.file(join(root, source)).text();
    const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(code).map(item => item.path).filter(path => path.startsWith("."));
    for (const path of imports) {
      // Resolve it the way the container does: from where the importing file was copied to.
      const wanted = `${normalize(join(dirname(copies.get(source)!), path))}.ts`;
      if (![...copies.values()].includes(wanted)) missing.push(`${source} -> ${wanted}`);
    }
  }
  expect(missing).toEqual([]);
});
