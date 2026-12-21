import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { keyboardInset } from "../src/web/app/keyboardInset";
import { SHORTCUTS } from "../src/web/app/shortcuts";

const read = (path: string) => readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");

test("keyboard inset ignores browser chrome and reports the covered height", () => {
  expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);
  expect(keyboardInset(844, { height: 790, offsetTop: 0 })).toBe(0);
  expect(keyboardInset(844, { height: 500, offsetTop: 0 })).toBe(344);
  expect(keyboardInset(844, { height: 520, offsetTop: 44 })).toBe(280);
});

test("shortcut help lists the conversation and diff keys", () => {
  const labels = SHORTCUTS.flatMap(group => group.items.map(item => item.label));
  expect(labels).toContain("Paleta de comandos");
  expect(labels).toContain("Guardar rascunho no stash");
  expect(labels).toContain("Marcar visto e avançar");
  expect(labels).toContain("Próximo não visto");
});

test("the app wires skip link, shortcut help, keyboard inset and diff review keys", () => {
  expect(read("pages/Session.tsx")).toContain('className="skip-link"');
  expect(read("pages/Session.tsx")).toContain("useKeyboardInset(root)");
  expect(read("app/palette.tsx")).toContain('event.key === "?"');
  expect(read("app/palette.tsx")).toContain("ShortcutsDialog");
  expect(read("app/ShortcutsDialog.tsx")).toContain('aria-modal="true"');
  expect(read("pages/session/DiffPane.tsx")).toContain('event.key === "j"');
  expect(read("pages/session/DiffPane.tsx")).toContain('event.key === "v"');
  expect(read("pages/session/DiffPane.tsx")).toContain('event.key === "u"');
  expect(read("mobile.css")).toContain("--kb-inset");
});
