import { describe, expect, test } from "bun:test";
import { isValidCron } from "../src/server/cron";
import { ROUTINE_TEMPLATES } from "../src/server/routine-templates";
import { parseRoutineCreate, ROUTINE_PRIORITIES } from "../src/server/routines";

describe("built-in routine templates", () => {
  test("ship at least the four maintenance recipes", () => {
    const slugs = ROUTINE_TEMPLATES.map(template => template.slug);
    expect(ROUTINE_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const expected of [
      "dead-code-cleanup",
      "flaky-test-triage",
      "stale-docs-refresh",
      "dependency-security-hygiene",
    ]) expect(slugs).toContain(expected);
  });

  test("every recipe has valid fields and an editable form draft", () => {
    for (const template of ROUTINE_TEMPLATES) {
      expect(template.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(template.name.trim().length).toBeGreaterThan(0);
      expect(template.name.length).toBeLessThanOrEqual(100);
      expect(template.description.trim().length).toBeGreaterThan(0);
      expect(template.description.length).toBeLessThanOrEqual(300);
      expect(template.category.trim().length).toBeGreaterThan(0);
      expect(isValidCron(template.scheduleCron)).toBe(true);
      expect(template.prompt.trim().length).toBeGreaterThan(0);
      expect(template.prompt.length).toBeLessThanOrEqual(3000);
      expect(typeof template.openPr).toBe("boolean");
      expect(ROUTINE_PRIORITIES).toContain(template.priority);
    }
  });

  test("a recipe can be copied into a valid routine create payload", () => {
    const template = ROUTINE_TEMPLATES[0]!;
    const input = parseRoutineCreate({
      title: template.name,
      prompt: template.prompt,
      repositoryUrl: "https://github.com/example/repo.git",
      defaultBranch: "main",
      cronExpression: template.scheduleCron,
      openPr: template.openPr,
      priority: template.priority,
    });
    expect(input).toMatchObject({
      title: template.name,
      prompt: template.prompt,
      cronExpression: template.scheduleCron,
      openPr: template.openPr,
      priority: template.priority,
    });
  });
});
