import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectExtensions, matchSkillsForTask, matchSkillsForText, tokenize, type SkillsIndex } from "../src/server/skill-matcher";

function fixtureWorkdir(): string {
  const root = mkdtempSync(join(tmpdir(), "skill-match-"));
  writeFileSync(join(root, "index.ts"), "export {};\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/app.tsx"), "export {};\n");
  writeFileSync(join(root, "src/utils.js"), "export {};\n");
  return root;
}

const index: SkillsIndex = {
  rules: [
    { name: "React rules", description: "React components", applyTo: "**/*.{tsx,jsx}" },
    { name: "TS rules", description: "TypeScript typing", applyTo: "*.ts" },
    { name: "Python rules", description: "Python style", applyTo: "*.py" },
    { name: "Global rules", description: "Global conventions" },
  ],
  skills: [
    { name: "Frontend", description: "Build React and TypeScript interfaces" },
    { name: "Backend", description: "Node.js APIs and databases" },
    { name: "Devops", description: "Deployment and Kubernetes" },
  ],
  workflows: [{ name: "Review Code", description: "Reviews a diff" }],
  agents: [{ name: "Frontend Expert", description: "React and TypeScript specialist", skills: ["Frontend"] }],
};

describe("skill matcher", () => {
  test("detects extensions in the workdir and common source folders, tolerating a missing dir", async () => {
    const root = fixtureWorkdir();
    try {
      expect([...(await detectExtensions(root))].sort()).toEqual(["js", "ts", "tsx"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
    expect((await detectExtensions("/path/that/does/not/exist")).size).toBe(0);
  });

  test("matches rules by file extension, skills and agents by task text, and explains reasons", async () => {
    const root = fixtureWorkdir();
    try {
      const result = await matchSkillsForTask(index, "Fix frontend bug", "Update React components in TypeScript", root);
      expect(result.rules.map(rule => rule.name)).toEqual(expect.arrayContaining(["React rules", "TS rules", "Global rules"]));
      expect(result.rules.map(rule => rule.name)).not.toContain("Python rules");
      expect(result.skills.map(skill => skill.name)).toEqual(["Frontend"]);
      expect(result.agents.map(agent => agent.name)).toEqual(["Frontend Expert"]);
      expect(result.workflow).toBeNull();
      expect(result.metadata.rankedSkills[0]).toMatchObject({ name: "Frontend" });
      expect(result.metadata.rankedSkills[0]!.reasons.join(" ")).toContain("task-overlap");
      expect(result.metadata.rankedRules.find(entry => entry.name === "React rules")?.reasons).toContain("surface-match");
      expect(result.metadata.rankedRules.find(entry => entry.name === "Global rules")?.reasons).toContain("global-rule");
      expect(result.metadata.fileExtensions.sort()).toEqual(["js", "ts", "tsx"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("matches workflows when the task names one or a hint is given", () => {
    const named = matchSkillsForText(index, "Please run the review code workflow");
    expect(named.workflow?.name).toBe("Review Code");
    const hinted = matchSkillsForText({ workflows: index.workflows }, "Qualquer tarefa", { workflowHint: "review" });
    expect(hinted.metadata.workflow?.reasons).toContain("explicit-workflow-hint");
  });

  test("prefers historically effective skills when lexical overlap ties", () => {
    const result = matchSkillsForText(index, "Backend frontend polish", {
      skillEffectiveness: [{ name: "Backend", totalRuns: 8, successRate: 96, avgBlockers: 0, avgWarnings: 0.2 }],
      recentFindings: [{ persona: "reviewer", severity: "warning", content: "Backend validation regressed." }],
    });
    expect(result.metadata.rankedSkills[0]?.name).toBe("Backend");
    expect(result.metadata.rankedSkills[0]?.reasons.join(" ")).toContain("historical-success");
  });

  test("falls back to the first five rules when no file extensions are known and trims to the character budget", () => {
    const withoutExt = matchSkillsForText({ rules: index.rules!.map(rule => ({ ...rule, applyTo: "**/*.tsx" })) }, "task", { fileExtensions: [] });
    expect(withoutExt.rules).toHaveLength(4);
    const huge = Array.from({ length: 50 }, (_, i) => ({ name: `Rule ${i}`, description: "A".repeat(500) }));
    const trimmed = matchSkillsForText({ rules: huge }, "task", { fileExtensions: [] });
    expect(trimmed.rules.length).toBeGreaterThan(0);
    expect(trimmed.rules.length).toBeLessThan(50);
    expect(trimmed.rules.reduce((sum, rule) => sum + rule.name.length + rule.description.length + 50, 0)).toBeLessThanOrEqual(8000);
  });

  test("tokenize keeps only meaningful tokens", () => {
    expect(tokenize("Fix the React bug, bug! a b")).toEqual(["fix", "the", "react", "bug"]);
  });
});
