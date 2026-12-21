import { describe, expect, test } from "bun:test";
import { AgentTemplateRegistry, applyAgentTemplate } from "../src/server/agent-templates";

describe("AgentTemplateRegistry", () => {
  const registry = new AgentTemplateRegistry();

  test("loads the curated templates", () => {
    expect(registry.size()).toBeGreaterThanOrEqual(25);
    expect(registry.get("bug-fixer")?.name).toBe("Bug Fixer");
    expect(registry.get("code-reviewer")?.category).toBe("Engineering");
    expect(registry.get("does-not-exist")).toBeUndefined();
  });

  test("every template has required fields and a safe slug", () => {
    for (const template of registry.list()) {
      expect(template.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(template.name.trim().length).toBeGreaterThan(0);
      expect(template.instructions.trim().length).toBeGreaterThan(0);
      for (const skill of template.skills) expect(skill.source_url.startsWith("https://")).toBe(true);
    }
  });

  test("maps a template to an OpenCode subagent and preserves user overrides", () => {
    const template = registry.get("bug-fixer")!;
    expect(applyAgentTemplate(undefined, template)).toEqual({
      description: template.description,
      mode: "subagent",
      prompt: template.instructions,
    });
    expect(applyAgentTemplate({ mode: "primary", model: "litellm/mock/echo", disabled: true }, template)).toEqual({
      mode: "primary",
      model: "litellm/mock/echo",
      disabled: true,
      description: template.description,
      prompt: template.instructions,
    });
  });
});
