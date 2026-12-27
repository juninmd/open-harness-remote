import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyMigrations, migrationFiles } from "../src/server/migrations";
import { SqlPrAutomationStateStore } from "../src/server/pr-automation-state";
import { localDay, nextLocalMidnight, parseTokenBudget, TokenBudget, TokenUsageMeter, tokensByDay } from "../src/server/token-budget";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const at = (iso: string) => Date.parse(iso);
const message = (created: number, input: number, read = 0) =>
  ({ info: { role: "assistant", time: { created }, tokens: { input, output: 0, cache: { read, write: 0 } } } });

describe("token budget days", () => {
  test("follow the account's time zone, including days with 25 hours", () => {
    expect(localDay(at("2026-01-02T02:00:00Z"), "America/Sao_Paulo")).toBe("2026-01-01");
    expect(new Date(nextLocalMidnight(at("2026-01-02T02:00:00Z"), "America/Sao_Paulo")).toISOString()).toBe("2026-01-02T03:00:00.000Z");
    // Clocks go back on this day in Berlin.
    expect(new Date(nextLocalMidnight(at("2026-10-24T22:00:00Z"), "Europe/Berlin")).toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  test("split a session's tokens by day and ignore messages without usage", () => {
    const days = tokensByDay([
      message(at("2026-01-01T12:00:00Z"), 100, 900), message(at("2026-01-02T12:00:00Z"), 5),
      { info: { role: "user", time: { created: 1 } } }, null,
    ], "UTC");
    expect([...days]).toEqual([["2026-01-01", 1000], ["2026-01-02", 5]]);
  });

  test("reject invalid settings", () => {
    const valid = { dailyTokens: 1000, warnPercent: 80, timeZone: "UTC" };
    expect(parseTokenBudget(valid)).toEqual(valid);
    expect(parseTokenBudget({ ...valid, dailyTokens: null }).dailyTokens).toBeNull();
    for (const bad of [null, {}, { ...valid, dailyTokens: 0 }, { ...valid, dailyTokens: 1.5e3 + 0.5 }, { ...valid, dailyTokens: "5000" }, { ...valid, warnPercent: 100 }, { ...valid, timeZone: "Marte/Base" }, { ...valid, timeZone: "" }]) {
      expect(() => parseTokenBudget(bad)).toThrow();
    }
  });
});

test("the startup list covers every migration file", () => {
  expect(migrationFiles()).toContain("026_environment_settings.sql");
  expect(migrationFiles()).toEqual([...migrationFiles()].sort());
});

test("the usage meter reads only accounts with a limit and survives a session that cannot be read", async () => {
  const recorded: string[] = [];
  const meter = new TokenUsageMeter({
    budget: { limitedOwners: async () => new Set(["a"]), recordSession: async (_owner, id) => { recorded.push(id); }, prune: async () => {} },
    listRunning: async () => [{ id: "1", owner_id: "a" }, { id: "2", owner_id: "b" }, { id: "3", owner_id: "a" }],
    messages: async id => { if (id === "1") throw new Error("offline"); return []; },
  });
  const warn = console.warn;
  console.warn = () => {};
  try { await meter.tick(); } finally { console.warn = warn; }
  expect(recorded).toEqual(["3"]);
});

describe.skipIf(!testUrl)("token budget in PostgreSQL", () => {
  let db: SQL;
  const owners: string[] = [];
  beforeAll(async () => { db = new SQL(testUrl!); await applyMigrations(db); });
  afterAll(async () => {
    for (const owner of owners) {
      for (const table of ["harness_token_usage", "harness_token_budgets", "harness_token_budget_days"]) await db`DELETE FROM ${db(table)} WHERE owner_id = ${owner}`;
    }
    await db.close();
  });

  function budget() {
    const owner = `test:${crypto.randomUUID()}`;
    owners.push(owner);
    let now = at("2026-01-01T12:00:00Z");
    const notices: string[] = [];
    const instance = new TokenBudget(db, async (_owner, notice) => { notices.push(notice.title); }, () => now);
    return { owner, instance, notices, go: (iso: string) => { now = at(iso); }, now: () => now };
  }

  test("warns once, pauses once, releases with an extension and resets the next day", async () => {
    const h = budget();
    await h.instance.recordManager(h.owner, 5000);
    expect(await h.instance.paused(h.owner)).toBe(false);
    await h.instance.update(h.owner, { dailyTokens: 10_000, warnPercent: 80, timeZone: "UTC" });
    await h.instance.recordManager(h.owner, 3000);
    await h.instance.recordManager(h.owner, 100);
    expect(h.notices).toEqual(["Você passou de 80% do limite de tokens"]);
    await h.instance.recordManager(h.owner, 1900);
    await h.instance.recordManager(h.owner, 1);
    expect(h.notices.slice(1)).toEqual(["Limite diário de tokens atingido"]);
    expect(await h.instance.status(h.owner)).toMatchObject({ usedTokens: 10_001, limitTokens: 10_000, paused: true, resetsAt: "2026-01-02T00:00:00.000Z" });
    const items = [{ ownerId: h.owner }, { ownerId: "test:someone-else" }];
    expect(await h.instance.withoutPaused(items)).toEqual([items[1]!]);

    expect(await h.instance.extend(h.owner, 50)).toMatchObject({ limitTokens: 15_000, paused: false, extraPercent: 50 });
    await h.instance.recordManager(h.owner, 5000);
    expect(h.notices.at(-1)).toBe("Limite diário de tokens atingido");
    expect(h.notices).toHaveLength(3);

    h.go("2026-01-02T00:00:01Z");
    expect(await h.instance.status(h.owner)).toMatchObject({ usedTokens: 0, limitTokens: 10_000, extraPercent: 0, paused: false });
  });

  test("reading a session again never counts it twice nor gives tokens back", async () => {
    const h = budget();
    const session = crypto.randomUUID();
    const messages = [message(h.now(), 100), message(h.now(), 200)];
    await h.instance.recordSession(h.owner, session, messages);
    await h.instance.recordSession(h.owner, session, messages);
    await h.instance.recordSession(h.owner, session, messages.slice(0, 1));
    expect((await h.instance.status(h.owner)).usedTokens).toBe(300);
    await h.instance.recordSession(h.owner, session, [message(at("2025-12-01T00:00:00Z"), 999)]);
    expect((await h.instance.status(h.owner)).usedTokens).toBe(300);
  });

  test("concurrent calls add up and announce the pause once", async () => {
    const h = budget();
    await h.instance.update(h.owner, { dailyTokens: 1000, warnPercent: 80, timeZone: "UTC" });
    await Promise.all(Array.from({ length: 10 }, () => h.instance.recordManager(h.owner, 200)));
    expect((await h.instance.status(h.owner)).usedTokens).toBe(2000);
    expect(h.notices.filter(title => title.startsWith("Limite"))).toHaveLength(1);
    expect(h.instance.extend(budget().owner, 50)).rejects.toThrow("Defina um limite");
  });

  test("the pull request automation state is stored as an object and removed with its session", async () => {
    const store = new SqlPrAutomationStateStore(db);
    const id = crypto.randomUUID();
    await store.save(id, { ciRun: "1" });
    expect(await store.load(id)).toBeUndefined();
    await db`INSERT INTO harness_environments (id, capacity) VALUES ('test', 1) ON CONFLICT DO NOTHING`;
    await db`INSERT INTO harness_sessions (id, request_id, environment_id, owner_id, title, state) VALUES (${id}, ${crypto.randomUUID()}, 'test', 'test:state', 'T', 'stopped')`;
    await store.save(id, { ciRun: "1", attempts: { ci_failed: { attempts: 1, firstAt: 5 } } });
    await store.save(id, { ciRun: "2" });
    expect(await store.load(id)).toEqual({ ciRun: "2" });
    const [row] = await db`SELECT jsonb_typeof(state) AS kind FROM harness_pr_automation_state WHERE session_id = ${id}`;
    expect(row.kind).toBe("object");
    await db`DELETE FROM harness_sessions WHERE id = ${id}`;
    expect(await store.load(id)).toBeUndefined();
  });
});
