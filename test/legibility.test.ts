import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const web = new URL("../src/web/", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(web, path), "utf8");

test("CSS keeps secondary text at the 13px floor and avoids spaced uppercase labels", () => {
  for (const name of ["styles.css", "focus.css", "mobile.css"]) {
    const css = read(name);
    const tiny = [...css.matchAll(/font-size:\s*(\d*\.?\d+)(rem|px)/g)]
      .map(match => Number(match[1]) * (match[2] === "rem" ? 16 : 1))
      .filter(px => px > 0 && px < 13);
    expect(tiny, `${name} has text below 13px`).toEqual([]);
    expect(css, `${name} uses uppercase labels`).not.toContain("text-transform: uppercase");
  }
  const styles = read("styles.css");
  expect(styles).not.toContain("box-shadow: none !important");
  expect(styles).not.toContain("box-shadow:none !important");
});

test("Tailwind utilities in TS and TSX follow the same 13px floor and label style", () => {
  const files = readdirSync(web, { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file));
  for (const file of files) {
    const source = read(file);
    const tiny = [...source.matchAll(/text-\[(\d*\.?\d+)rem\]/g)]
      .map(match => Number(match[1]) * 16)
      .filter(px => px > 0 && px < 13);
    expect(tiny, `${file} has text below 13px`).toEqual([]);
  }
  expect(read("app/ui.ts")).not.toContain("uppercase");
  expect(read("pages/session/ModelChip.tsx")).not.toContain("uppercase");
});

test("voice and send icon buttons keep explicit accessible names", () => {
  const composer = read("pages/session/Composer.tsx");
  expect(composer).toContain('aria-label={listening ? "Parar ditado" : "Ditado"}');
  expect(composer).toContain('aria-label="Enviar"');
});
