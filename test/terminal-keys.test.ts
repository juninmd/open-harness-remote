import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TERMINAL_KEYS } from "../src/web/pages/terminal/keys";

const read = (path: string) => readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");

test("terminal helper keys send the bytes a TUI expects", () => {
  const byLabel = Object.fromEntries(TERMINAL_KEYS.map(key => [key.label, key.input]));
  expect(byLabel.Esc).toBe("\x1b");
  expect(byLabel.Tab).toBe("\t");
  expect(byLabel["⇧Tab"]).toBe("\x1b[Z");
  expect(byLabel["↑"]).toBe("\x1b[A");
  expect(byLabel["^C"]).toBe("\x03");
  expect(byLabel["^D"]).toBe("\x04");
  expect(TERMINAL_KEYS.every(key => key.title.length > 0)).toBe(true);
});

test("the terminal page renders helper keys hidden on fine pointers", () => {
  expect(read("pages/Terminal.tsx")).toContain("<TerminalKeys onSend={sendKey} />");
  expect(read("mobile.css")).toContain(".terminal-keys { display: none; }");
  expect(read("mobile.css")).toMatch(/@media \(pointer: coarse\)[\s\S]*\.terminal-keys \{ display: flex/);
});
