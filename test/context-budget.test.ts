import type { SQL } from "bun";
import { describe, expect, test } from "bun:test";
import {
  buildMemoryInstructions,
  buildMemoryInstructionsWithSummary,
  DEFAULT_MEMORY_BUDGET_CHARS,
  selectMemoriesForSession,
  type AgentMemory,
} from "../src/server/memories";
import { composeSessionInstructions, truncateContextOnBoundary } from "../src/server/context-budget";
import { ProviderSettings } from "../src/server/providers";

const REPO = "https://github.com/acme/analytics-site.git";
const OTHER_REPO = "https://github.com/acme/other.git";
const BASE = { created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };

function memory(id: string, patch: Partial<AgentMemory> = {}): AgentMemory {
  return {
    ...BASE,
    id,
    scope: "global",
    repository_url: null,
    title: id,
    content: "",
    active: true,
    ...patch,
  };
}

describe("context budget and memory relevance", () => {
  test("prioritizes active repository memories, keeps keyword-relevant globals next and excludes other repositories", () => {
    const rows = [
      memory("generic", { title: "Idioma", content: "Sempre responder em português." }),
      memory("keyword", { title: "Login", content: "O fluxo de login usa cookies.", tags: ["auth"] }),
      memory("repo", { scope: "repository", repository_url: REPO, title: "Site", content: "Site usa bun test." }),
      memory("other", { scope: "repository", repository_url: OTHER_REPO, title: "Outro", content: "Assunto sem relação." }),
      memory("inactive", { scope: "repository", repository_url: REPO, title: "Pausada", content: "Nunca injetar.", active: false }),
    ];
    const result = buildMemoryInstructionsWithSummary(rows, { repository: REPO, prompt: "corrigir bug de login" });
    expect(result.instructions.indexOf("Site usa bun test")).toBeGreaterThan(-1);
    expect(result.instructions.indexOf("Site usa bun test")).toBeLessThan(result.instructions.indexOf("O fluxo de login"));
    expect(result.instructions.indexOf("O fluxo de login")).toBeLessThan(result.instructions.indexOf("Sempre responder"));
    expect(result.instructions).not.toContain("Outro");
    expect(result.instructions).not.toContain("Assunto sem relação");
    expect(result.instructions).not.toContain("Nunca injetar");
    expect(result.summary).toEqual({
      selectedCount: 3,
      skippedCount: 2,
      usedChars: result.instructions.length,
      budgetChars: DEFAULT_MEMORY_BUDGET_CHARS,
    });
  });

  test("ranks globals by repository-name, prompt and tag keywords", () => {
    const rows = [
      memory("generic", { title: "Preferências", content: "Usar português." }),
      memory("other-global", { title: "Culinária", content: "Receita de bolo." }),
      memory("tag-only", { title: "Notas", content: "Sem palavra no corpo.", tags: ["deploy"] }),
      memory("repo-name", { title: "Painel", content: "O site analytics usa gráficos." }),
    ];
    const result = buildMemoryInstructionsWithSummary(rows, { repository: REPO, prompt: "como fazer deploy do serviço" });
    const order = ["O site analytics", "Sem palavra no corpo", "Usar português", "Receita de bolo"]
      .map(fragment => result.instructions.indexOf(fragment));
    expect(order.every(index => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(result.summary.selectedCount).toBe(4);
  });

  test("never leaks a keyword-rich memory scoped to another repository", () => {
    const rows = [
      memory("other", { scope: "repository", repository_url: OTHER_REPO, title: "Outro", content: "login analytics-site deploy" }),
      memory("global", { title: "Global", content: "Regra geral curta." }),
    ];
    const result = buildMemoryInstructionsWithSummary(rows, { repository: REPO, prompt: "login analytics-site deploy" });
    expect(result.instructions).toContain("Regra geral curta.");
    expect(result.instructions).not.toContain("Outro");
    expect(result.summary).toMatchObject({ selectedCount: 1, skippedCount: 1 });
  });

  test("enforces a strict character budget and exposes observability counters", () => {
    const rows = [
      memory("one", { title: "Um", content: "a".repeat(400) }),
      memory("two", { title: "Dois", content: "b".repeat(400) }),
      memory("three", { title: "Três", content: "c".repeat(400) }),
    ];
    const result = buildMemoryInstructionsWithSummary(rows, { repository: REPO, maxChars: 700 });
    expect(result.summary.budgetChars).toBe(700);
    expect(result.summary.selectedCount).toBe(1);
    expect(result.summary.skippedCount).toBe(2);
    expect(result.summary.usedChars).toBe(result.instructions.length);
    expect(result.instructions.length).toBeLessThanOrEqual(700);
    expect(result.instructions).toContain("### Um");

    const none = buildMemoryInstructionsWithSummary(rows, { maxChars: 80 });
    expect(none.instructions).toBe("");
    expect(none.summary).toMatchObject({ selectedCount: 0, skippedCount: 3, usedChars: 0, budgetChars: 80 });

    const zero = buildMemoryInstructionsWithSummary(rows, { maxChars: 0 });
    expect(zero.instructions).toBe("");
    expect(zero.summary.usedChars).toBe(0);
  });

  test("reads the memory budget from HARNESS_MEMORY_BUDGET_CHARS when maxChars is omitted", () => {
    const previous = process.env.HARNESS_MEMORY_BUDGET_CHARS;
    try {
      process.env.HARNESS_MEMORY_BUDGET_CHARS = "650";
      const result = buildMemoryInstructionsWithSummary(
        [memory("one", { title: "Um", content: "a".repeat(400) }), memory("two", { title: "Dois", content: "b".repeat(400) })],
        { repository: REPO },
      );
      expect(result.summary.budgetChars).toBe(650);
      expect(result.instructions.length).toBeLessThanOrEqual(650);
      expect(result.summary.selectedCount).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.HARNESS_MEMORY_BUDGET_CHARS;
      else process.env.HARNESS_MEMORY_BUDGET_CHARS = previous;
    }
  });

  test("trims combined injected context on section or line boundaries with a concise marker", () => {
    const sections = composeSessionInstructions("Global curta", `## Memória do agente\n${"detalhe ".repeat(100)}`, { maxChars: 140 });
    expect(sections.summary).toMatchObject({ budgetChars: 140, truncated: true });
    expect(sections.summary.usedChars).toBe(sections.instructions.length);
    expect(sections.instructions.length).toBeLessThanOrEqual(140);
    expect(sections.instructions).toContain("Global curta");
    expect(sections.instructions).toContain("[Contexto truncado para respeitar o orçamento de 140 caracteres.]");
    expect(sections.instructions).not.toContain("## Memória do agente");

    const lines = [
      "Linha um completa com detalhe",
      "Linha dois completa com detalhe",
      "Linha três completa com detalhe",
      "Linha quatro completa com detalhe",
    ].join("\n");
    const trimmed = truncateContextOnBoundary(lines, 100);
    expect(trimmed.truncated).toBe(true);
    expect(trimmed.text.length).toBeLessThanOrEqual(100);
    expect(trimmed.text).toContain("Linha um completa com detalhe");
    expect(trimmed.text).not.toContain("Linha dois");
    expect(trimmed.text).toContain("[Contexto truncado para respeitar o orçamento de 100 caracteres.]");

    const tiny = truncateContextOnBoundary("abcdefghij", 4);
    expect(tiny).toEqual({ text: "abcd", truncated: true });
  });

  test("keeps combined instructions untouched when they fit the budget", () => {
    const result = composeSessionInstructions(" Regra A ", " Regra B ", { maxChars: 100 });
    expect(result.instructions).toBe("Regra A\n\nRegra B");
    expect(result.summary).toEqual({ usedChars: 16, budgetChars: 100, truncated: false });
    expect(composeSessionInstructions(undefined, undefined).instructions).toBe("");
  });

  test("stays backward compatible for callers without session context", () => {
    const rows = [
      memory("global", { title: "Global", content: "Sempre responder em português" }),
      memory("repo", { scope: "repository", repository_url: REPO, title: "Site", content: "Usar bun test" }),
      memory("other", { scope: "repository", repository_url: OTHER_REPO, title: "Outro", content: "Não vaza" }),
    ];
    expect(selectMemoriesForSession(rows, REPO).map(item => item.id)).toEqual(["global", "repo"]);
    expect(buildMemoryInstructions(rows, REPO)).toBe(buildMemoryInstructions(rows, { repository: REPO }));
    expect(buildMemoryInstructions(rows, REPO, 80)).toBe("");
    expect(buildMemoryInstructions(rows, "https://github.com/acme/other.git")).toContain("Outro");
    expect(buildMemoryInstructions(rows)).toContain("Sempre responder em português");
    expect(buildMemoryInstructions(rows)).not.toContain("Usar bun test");
    expect(buildMemoryInstructions([])).toBe("");
  });

  test("runnerEnvironment forwards prompt context and applies the combined budget", async () => {
    const fakeDb = (async () => []) as unknown as SQL;
    const providers = new ProviderSettings(fakeDb, "context-budget-test-secret-with-32-bytes");
    const seen: Array<{ owner: string; repositoryUrl?: string; prompt?: string }> = [];
    const longMemory = `## Memória do agente\nUse estas memórias.\n\n${"detalhe ".repeat(200)}`;
    providers.memories = {
      async instructionsFor(owner, repositoryUrl, context) {
        seen.push({ owner, repositoryUrl, prompt: context?.prompt });
        return longMemory;
      },
    };
    const capped = await providers.runnerEnvironment("alice", undefined, undefined, "harness/1234abcd", {
      prompt: "corrigir login",
      maxChars: 180,
    });
    expect(seen).toEqual([{ owner: "alice", repositoryUrl: undefined, prompt: "corrigir login" }]);
    const cappedInstructions = capped?.env.HARNESS_GLOBAL_INSTRUCTIONS ?? "";
    expect(cappedInstructions.length).toBeLessThanOrEqual(180);
    expect(cappedInstructions).toContain("[Contexto truncado para respeitar o orçamento de 180 caracteres.]");

    const uncapped = await providers.runnerEnvironment("bob", undefined, undefined, "harness/1234abcd");
    expect(seen[1]).toEqual({ owner: "bob", repositoryUrl: undefined, prompt: undefined });
    expect(uncapped?.env.HARNESS_GLOBAL_INSTRUCTIONS).toBe(longMemory.trim());
  });
});
