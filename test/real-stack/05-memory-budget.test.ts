import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { buildMemoryInstructionsWithSummaryCore, rankMemoriesForSession } from "../../src/server/memory-relevance";
import { composeSessionInstructions, DEFAULT_CONTEXT_BUDGET_CHARS, DEFAULT_MEMORY_BUDGET_CHARS, truncateContextOnBoundary } from "../../src/server/context-budget";
import type { AgentMemory } from "../../src/server/memories";
import { state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;

describeReal("real-stack memory relevance and context budget", () => {
  let db: SQL;
  let memories: AgentMemory[] = [];
  const normalize = (value: string) => value.trim().toLowerCase();

  beforeAll(async () => {
    db = new SQL(state().dbUrl);
    const rows = await db<Array<{
      id: string; owner_id: string; scope: string; repository_url: string | null;
      title: string; content: string; active: boolean; created_at: unknown; updated_at: unknown;
    }>>`SELECT id, owner_id, scope, repository_url, title, content, active, created_at, updated_at
      FROM harness_agent_memories WHERE owner_id = 'alice' ORDER BY created_at`;
    memories = rows.map(row => ({
      id: row.id,
      scope: row.scope,
      repository_url: row.repository_url,
      title: row.title,
      content: row.content,
      active: row.active,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    })) as unknown as AgentMemory[];
  });

  afterAll(async () => {
    await db?.close();
  });

  test("relevance: inactive memory is excluded", () => {
    const titles = rankMemoriesForSession(memories, {
      repository: "https://github.com/acme/site.git",
      prompt: "Preciso corrigir o login e rodar bun test no site",
      normalizeRepository: normalize,
    }).map(memory => memory.title);
    expect(titles).not.toContain("Memória pausada");
  });

  test("relevance: repository memory is ranked first for the matching repository", () => {
    const titles = rankMemoriesForSession(memories, {
      repository: "https://github.com/acme/site.git",
      prompt: "Preciso corrigir o login e rodar bun test no site",
      normalizeRepository: normalize,
    }).map(memory => memory.title);
    expect(titles[0]).toBe("Site usa Bun + React");
  });

  test("relevance: prompt keywords rank relevant global memory above generic", () => {
    const titles = rankMemoriesForSession(memories, {
      repository: "https://github.com/acme/site.git",
      prompt: "Preciso corrigir o login e rodar bun test no site",
      normalizeRepository: normalize,
    }).map(memory => memory.title);
    expect(titles.indexOf("Segredos nunca em log")).toBeGreaterThanOrEqual(1);
    expect(titles.indexOf("Responder em português")).toBeGreaterThanOrEqual(1);
  });

  test("relevance: repository memory is excluded for a different repository", () => {
    const other = rankMemoriesForSession(memories, {
      repository: "https://github.com/acme/other.git",
      prompt: "",
      normalizeRepository: normalize,
    });
    expect(other.some(memory => memory.title === "Site usa Bun + React")).toBe(false);
    expect(other).toHaveLength(2);
  });

  test("budget: instructions include header + selected memories under the default 4000-char budget", () => {
    const full = buildMemoryInstructionsWithSummaryCore(memories, normalize, {
      repository: "https://github.com/acme/site.git",
      prompt: "bun test",
    });
    expect(full.instructions).toContain("## Memória do agente");
    expect(full.summary.selectedCount).toBe(3);
    expect(full.summary.skippedCount).toBe(1);
    expect(full.summary.usedChars).toBeLessThanOrEqual(DEFAULT_MEMORY_BUDGET_CHARS);
    expect(full.summary.usedChars).toBe(full.instructions.length);
  });

  test("budget: tight maxChars skips memories that do not fit and never exceeds budget", () => {
    const tight = buildMemoryInstructionsWithSummaryCore(memories, normalize, {
      repository: "https://github.com/acme/site.git",
      prompt: "bun test",
      maxChars: 260,
    });
    expect(tight.summary.usedChars).toBeLessThanOrEqual(260);
    expect(tight.summary.budgetChars).toBe(260);
    expect(tight.summary.skippedCount).toBeGreaterThanOrEqual(1);
    expect(tight.summary.selectedCount).toBeGreaterThanOrEqual(1);
    expect(tight.instructions.length).toBeLessThanOrEqual(260);
  });

  test("budget: a budget smaller than the header returns empty instructions with skipped count", () => {
    const tooTight = buildMemoryInstructionsWithSummaryCore(memories, normalize, {
      repository: "https://github.com/acme/site.git",
      maxChars: 10,
    });
    expect(tooTight.instructions).toBe("");
    expect(tooTight.summary.selectedCount).toBe(0);
    expect(tooTight.summary.usedChars).toBe(0);
    expect(tooTight.summary.skippedCount).toBe(memories.length);
  });

  test("context budget: combined instructions truncate on boundary with marker", () => {
    const global = "Instruções globais: " + "linha longa de contexto. ".repeat(40);
    const composed = composeSessionInstructions(global, "## Memória do agente\nmemória", { maxChars: 500 });
    expect(composed.summary.truncated).toBe(true);
    expect(composed.summary.usedChars).toBeLessThanOrEqual(500);
    expect(composed.summary.budgetChars).toBe(500);
    expect(composed.instructions).toContain("Contexto truncado para respeitar o orçamento");
    expect(composed.instructions.startsWith("Instruções globais:")).toBe(true);
  });

  test("context budget: zero budget returns empty truncated text", () => {
    const global = "Instruções globais: " + "linha longa de contexto. ".repeat(40);
    const zero = composeSessionInstructions(global, "memória", { maxChars: 0 });
    expect(zero.instructions).toBe("");
    expect(zero.summary.truncated).toBe(true);
    expect(zero.summary.usedChars).toBe(0);
  });

  test("context budget: short combined instructions stay intact with global first", () => {
    const short = composeSessionInstructions("global", "memoria", { maxChars: DEFAULT_CONTEXT_BUDGET_CHARS });
    expect(short.summary.truncated).toBe(false);
    expect(short.instructions).toBe("global\n\nmemoria");
  });

  test("context budget: boundary trim respects limit and appends marker", () => {
    const marker = truncateContextOnBoundary("a".repeat(100) + "\n\n" + "b".repeat(100), 80);
    expect(marker.truncated).toBe(true);
    expect(marker.text.length).toBeLessThanOrEqual(80);
    expect(marker.text).toContain("Contexto truncado");
  });
});
