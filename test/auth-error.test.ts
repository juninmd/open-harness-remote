import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");

test("a server outage explains the failure and retries from the same card", () => {
  const auth = read("app/auth.tsx");
  expect(auth).toContain("Não consegui falar com o servidor.");
  expect(auth).toContain("Confira a conexão e tente de novo.");
  expect(auth).toContain("<code>{failure}</code>");
  expect(auth).toContain("Tentar de novo");
  expect(auth).toContain("await reload()");
  expect(auth).toContain('role="alert"');
  const css = read("focus.css");
  expect(css).toContain(".auth-error-card");
  expect(css).toContain("overflow-wrap: anywhere");
});
