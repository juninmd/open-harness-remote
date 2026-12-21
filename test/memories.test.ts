import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  buildMemoryInstructions,
  InMemoryMemoryStore,
  MemoryError,
  Memories,
  normalizeRepositoryUrl,
  selectMemoriesForSession,
  SqlMemoryStore,
  validateMemoryInput,
} from "../src/server/memories";

const REPO = "https://github.com/acme/site.git";

describe("agent memories", () => {
  test("validates and redacts memory input", () => {
    const secret = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
    const parsed = validateMemoryInput({
      scope: "repository",
      repositoryUrl: `${REPO}/`,
      title: "Chave antiga",
      content: `Use ${secret} apenas em teste`,
    });
    expect(parsed).toEqual({
      scope: "repository",
      repositoryUrl: REPO,
      title: "Chave antiga",
      content: "Use [REDACTED] apenas em teste",
      active: true,
    });
    expect(() => validateMemoryInput({ scope: "global", title: "", content: "x" })).toThrow(MemoryError);
    expect(() => validateMemoryInput({ scope: "repository", repositoryUrl: "", title: "x", content: "y" })).toThrow(MemoryError);
    expect(() => validateMemoryInput({ scope: "global", repositoryUrl: "javascript:alert(1)", title: "x", content: "y" })).toThrow(MemoryError);
    expect(() => validateMemoryInput({ scope: "global", repositoryUrl: "https://user:pass@github.com/a/b", title: "x", content: "y" })).toThrow(MemoryError);
    expect(normalizeRepositoryUrl("https://github.com/acme/site.git/")).toBe(REPO);
  });

  test("keeps memories strictly owner-scoped and supports CRUD/update scope", async () => {
    let now = 0;
    const store = new InMemoryMemoryStore(() => new Date(1_700_000_000_000 + now++ * 1000));
    const memories = new Memories(store);
    const created = await memories.create("alice", { scope: "global", title: "Global", content: "Fato global" });
    expect(created.scope).toBe("global");
    expect(created.active).toBe(true);
    const repo = await memories.create("alice", { scope: "repository", repositoryUrl: REPO, title: "Repo", content: "Detalhe do repo" });
    await memories.create("bob", { scope: "global", title: "Bob", content: "Segredo do Bob" });
    expect((await memories.list("alice")).map(item => item.title).sort()).toEqual(["Global", "Repo"]);
    expect((await memories.list("bob")).map(item => item.title)).toEqual(["Bob"]);
    expect((await memories.list("alice", { scope: "repository", repository: REPO })).map(item => item.id)).toEqual([repo.id]);
    expect((await memories.list("alice", { query: "global" })).map(item => item.id)).toEqual([created.id]);
    // Another owner cannot update or delete Alice's memory.
    expect(await memories.update("bob", created.id, { title: "invadida" })).toBeUndefined();
    expect(await memories.remove("bob", created.id)).toBe(false);
    const updated = await memories.update("alice", repo.id, { title: "Repo atual", active: false });
    expect(updated).toMatchObject({ title: "Repo atual", active: false });
    const toGlobal = await memories.update("alice", repo.id, { scope: "global" });
    expect(toGlobal).toMatchObject({ scope: "global", repository_url: null });
    await expect(memories.update("alice", repo.id, { scope: "repository" })).rejects.toThrow(MemoryError);
    expect(await memories.remove("alice", created.id)).toBe(true);
    expect(await memories.remove("alice", created.id)).toBe(false);
  });

  test("builds bounded instructions from active global and matching repository memories", () => {
    const base = { created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
    const rows = [
      { ...base, id: "1", scope: "global" as const, repository_url: null, title: "Global", content: "Sempre responder em português", active: true },
      { ...base, id: "2", scope: "repository" as const, repository_url: REPO, title: "Site", content: "Usar bun test", active: true },
      { ...base, id: "3", scope: "repository" as const, repository_url: "https://github.com/acme/other.git", title: "Outro", content: "Não vaza", active: true },
      { ...base, id: "4", scope: "global" as const, repository_url: null, title: "Pausada", content: "Não vaza", active: false },
    ];
    expect(selectMemoriesForSession(rows, REPO).map(item => item.id)).toEqual(["1", "2"]);
    const prompt = buildMemoryInstructions(rows, REPO);
    expect(prompt).toContain("## Memória do agente");
    expect(prompt).toContain("Sempre responder em português");
    expect(prompt).toContain("Usar bun test");
    expect(prompt).not.toContain("Não vaza");
    expect(buildMemoryInstructions(rows, "https://github.com/acme/other.git")).toContain("Não vaza".replace("Não vaza", "Outro"));
    expect(buildMemoryInstructions([])).toBe("");
    const capped = buildMemoryInstructions(rows, REPO, 80);
    expect(capped).toBe("");
  });
});

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("SQL memory store is owner-scoped and persists updates", async () => {
  const db = new SQL(testUrl!);
  const owner = `memory-test-${crypto.randomUUID()}`;
  const other = `memory-other-${crypto.randomUUID()}`;
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      await tx.unsafe(await Bun.file(new URL("../migrations/022_agent_memories.sql", import.meta.url)).text()).simple();
    });
    const memories = new Memories(new SqlMemoryStore(db));
    const created = await memories.create(owner, { scope: "repository", repositoryUrl: REPO, title: "Repo", content: "Conteúdo", active: true });
    expect(created).toMatchObject({ scope: "repository", repository_url: REPO, title: "Repo", active: true });
    expect((await memories.list(owner)).map(item => item.id)).toEqual([created.id]);
    expect(await memories.list(other)).toEqual([]);
    expect(await memories.update(other, created.id, { title: "invadida" })).toBeUndefined();
    expect(await memories.remove(other, created.id)).toBe(false);
    const updated = await memories.update(owner, created.id, { title: "Repo atual", active: false });
    expect(updated).toMatchObject({ title: "Repo atual", active: false });
    expect(await buildMemoryInstructions(await memories.list(owner), REPO)).toBe("");
    expect(await memories.remove(owner, created.id)).toBe(true);
    expect(await memories.remove(owner, created.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_agent_memories WHERE owner_id IN (${owner}, ${other})`;
    await db.close();
  }
});
