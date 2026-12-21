import { expect, test } from "bun:test";
import { plural } from "../src/web/app/format";

test("plural agrees with the count and formats large numbers in pt-BR", () => {
  expect(plural(0, "sessão", "sessões")).toBe("0 sessões");
  expect(plural(1, "sessão", "sessões")).toBe("1 sessão");
  expect(plural(1200, "sessão", "sessões")).toBe("1.200 sessões");
});

test("no interface text falls back to a parenthesized plural", async () => {
  const offenders: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(".")) {
    // Log lines and commit/PR text are not interface copy.
    if (["src/server/index.ts", "src/server/pr-evidence.ts"].includes(file)) continue;
    if (/[a-zç]\((?:s|es|ões|ão|is|ram)\)[ `.<·]/.test((await Bun.file(file).text()).replace(/^import .*$/gm, ""))) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});
