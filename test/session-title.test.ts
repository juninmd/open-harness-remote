import { expect, test } from "bun:test";
import { isUntitled, PLACEHOLDER_TITLE } from "../src/web/app/session-title";
import { untitledSessionTitle } from "../src/server/sessions";

test("a new session is untitled until OpenCode names it after the first prompt", () => {
  expect(isUntitled(PLACEHOLDER_TITLE)).toBe(true);
  expect(isUntitled("")).toBe(true);
  expect(isUntitled(undefined)).toBe(true);
  expect(isUntitled("Adicionar README")).toBe(false);
});

test("the client placeholder stays in sync with the server one", () => {
  expect(PLACEHOLDER_TITLE).toBe(untitledSessionTitle);
});
