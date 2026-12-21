import { describe, expect, test } from "bun:test";
import { BUILTIN_PROMPT_TEMPLATES, PromptTemplateError, validatePromptInput } from "../src/server/prompt-templates";

describe("saved prompt validation", () => {
  test("trims and accepts a complete prompt", () => {
    expect(validatePromptInput({ title: " Revisar ", description: " diff ", content: " Revise o diff ", category: " Engenharia " })).toEqual({
      title: "Revisar",
      description: "diff",
      content: "Revise o diff",
      category: "Engenharia",
    });
  });

  test("supports partial updates and rejects an empty patch", () => {
    expect(validatePromptInput({ content: "novo" }, true)).toEqual({ content: "novo" });
    expect(() => validatePromptInput({}, true)).toThrow(PromptTemplateError);
    expect(() => validatePromptInput({}, true)).toThrow("ao menos um campo");
  });

  test("rejects missing fields, long values and null bytes", () => {
    for (const bad of [
      null,
      [],
      { title: "", content: "x" },
      { title: "ok", content: "   " },
      { title: "x".repeat(101), content: "x" },
      { title: "ok", content: "a\0b" },
      { title: "ok", content: "x", description: "d".repeat(301) },
      { title: "ok", content: "x", category: "c".repeat(51) },
    ]) {
      expect(() => validatePromptInput(bad)).toThrow(PromptTemplateError);
    }
  });

  test("ships read-only built-in prompts", () => {
    expect(BUILTIN_PROMPT_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    for (const prompt of BUILTIN_PROMPT_TEMPLATES) {
      expect(prompt.builtin).toBe(true);
      expect(prompt.id.startsWith("builtin-")).toBe(true);
      expect(prompt.content.trim().length).toBeGreaterThan(0);
    }
  });
});
