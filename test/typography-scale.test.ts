import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const web = new URL("../src/web/", import.meta.url).pathname;
const cssFiles = readdirSync(web).filter(file => file.endsWith(".css"));

function stripAtRules(css: string, name: string): string {
  return css.replace(new RegExp(`@${name}\\b[^{]*\\{(?:[^{}]*\\{[^{}]*\\})*[^{}]*\\}`, "g"), "");
}

test("web CSS uses the type scale tokens instead of literal font-size values", () => {
  const offenders: string[] = [];
  for (const file of cssFiles) {
    const css = stripAtRules(readFileSync(join(web, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), "font-face");
    for (const match of css.matchAll(/(?<![-\w])font-size\s*:\s*([^;{}]+);/g)) {
      const value = match[1]!.trim();
      if (value === "inherit" || /^var\(--fs-[\w-]+\)$/.test(value)) continue;
      offenders.push(`${file}: font-size: ${value}`);
    }
  }
  expect(offenders).toEqual([]);
});

test("styles.css defines the shared type scale and legacy alias", () => {
  const styles = readFileSync(join(web, "styles.css"), "utf8");
  for (const token of [
    "--fs-display", "--fs-h1", "--fs-h2", "--fs-h3", "--fs-body", "--fs-small", "--fs-caption", "--fs-label", "--fs-mono",
  ]) {
    expect(styles, `missing ${token}`).toContain(`${token}:`);
  }
  expect(styles).toContain("--text-meta: var(--fs-caption);");
  expect(styles).toContain("-webkit-font-smoothing: antialiased;");
  expect(styles).toContain("text-rendering: optimizeLegibility;");
});
