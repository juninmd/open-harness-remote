import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { EnvironmentSettings, SqlEnvironmentSettingsStore } from "../src/server/environment-settings";
import { callbackToken } from "../src/server/internal-callback";
import { applyMigrations } from "../src/server/migrations";
import type { PushPayload } from "../src/server/push";
import { handleInternalSecretRequest, parseSecretAnswer, parseSecretRequest, SecretRequests, SecretRequestStore } from "../src/server/secret-requests";
import { AutomationStore } from "../src/server/session-automation";
import { SessionError, Sessions, type Executor } from "../src/server/sessions";
import { redactSecrets, resetSecretCache } from "../src/server/utils/secret-redactor";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const KEY = "k".repeat(32);
const SESSION = "11111111-2222-4333-8444-555555555555";

describe("secret request input", () => {
  test("accepts only a usable variable name and a reason the person can read", () => {
    expect(parseSecretRequest({ name: " STRIPE_API_KEY ", reason: "Ler\u0000 cobranças\u202e" })).toEqual({ name: "STRIPE_API_KEY", reason: "Ler cobranças" });
    for (const bad of [null, {}, { name: "PATH", reason: "x" }, { name: "HARNESS_AUTH_SECRET", reason: "x" }, { name: "1A", reason: "x" }, { name: "A" }, { name: "A", reason: "x".repeat(501) }]) {
      expect(() => parseSecretRequest(bad)).toThrow(SessionError);
    }
  });

  test("an answer is a value or a refusal, never blank", () => {
    expect(parseSecretAnswer({ value: "linha 1\nlinha 2" })).toEqual({ value: "linha 1\nlinha 2" });
    expect(parseSecretAnswer({ dismiss: true, value: "x" })).toEqual({ dismiss: true });
    for (const bad of [null, {}, { value: "  " }, { value: 3 }]) expect(() => parseSecretAnswer(bad)).toThrow(SessionError);
  });
});

test("only the session's own token can ask", async () => {
  const asked: unknown[] = [];
  const requests = { ask: async (id: string, input: unknown) => { asked.push([id, input]); } };
  const call = (token: string, body: unknown = { name: "API_KEY", reason: "Testar" }) => handleInternalSecretRequest(new Request(
    `http://manager/internal/sessions/${SESSION}/secret-request`,
    { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) },
  ), KEY, requests);
  expect((await call(callbackToken(KEY, "99999999-2222-4333-8444-555555555555"))).status).toBe(401);
  expect((await call(callbackToken(KEY, SESSION), { name: "PATH", reason: "x" })).status).toBe(400);
  expect(asked).toEqual([]);
  expect((await call(callbackToken(KEY, SESSION))).status).toBe(202);
  expect(asked).toEqual([[SESSION, { name: "API_KEY", reason: "Testar" }]]);
});

describe.skipIf(!testUrl)("secret requests", () => {
  async function inWorld(work: (w: Awaited<ReturnType<typeof world>>) => Promise<void>) {
    const w = await world();
    try { await work(w); } finally { await w.close(); }
  }
  async function world() {
    const db = new SQL(testUrl!);
    const environment = `secrets-${crypto.randomUUID()}`;
    const owner = `github:${crypto.randomUUID()}`;
    const pods = new Map<string, string>();
    const executor: Executor = {
      async ensureVolume() {},
      async getPod(id) { const uid = pods.get(id); return uid ? { uid, ready: true, terminating: false } : undefined; },
      async createPod(id) { pods.set(id, crypto.randomUUID()); },
      async stopPod(id) { pods.delete(id); },
      async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
    };
    await applyMigrations(db);
    const sessions = new Sessions(db, environment, executor);
    await sessions.initialize(5);
    const { id } = await sessions.create(crypto.randomUUID(), "Sessão", owner);
    await sessions.reconcile(); await sessions.reconcile();
    const settings = new EnvironmentSettings(new SqlEnvironmentSettingsStore(db), environment, environment, KEY);
    const automation = new AutomationStore(db, environment);
    const notes: PushPayload[] = [];
    const delivered: Record<string, string>[] = [];
    const fake = { broken: false };
    const store = new SecretRequestStore(db, environment);
    const requests = new SecretRequests({
      store, settings,
      getSession: (session, by) => sessions.get(session, by),
      deliver: async (_session, variables) => { await Bun.sleep(20); if (fake.broken) throw new Error("exec failed"); delivered.push(variables); },
      prompt: (session, by, text) => automation.enqueuePrompt(session, by, text),
      notify: async (_owner, payload) => { notes.push(payload); },
    });
    return {
      id, owner, sessions, settings, store, requests, notes, delivered, fake,
      prompts: async () => (await automation.pendingPrompts()).filter(job => job.sessionId === id).map(job => job.text),
      close: async () => {
        resetSecretCache();
        await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
        await db`DELETE FROM harness_environment_settings WHERE environment_id = ${environment}`;
        await db.close();
      },
    };
  }

  test("the value reaches the settings and the executor, and never the conversation", () => inWorld(async w => {
    await w.settings.update(w.owner, { envVars: [{ name: "REGIAO", value: "sul", secret: false }] });
    await w.requests.ask(w.id, { name: "API_KEY", reason: "Consultar pedidos" });
    // Asking again only updates the reason: one card, one notification.
    await w.requests.ask(w.id, { name: "API_KEY", reason: "Consultar pedidos de teste" });
    const [request] = await w.requests.list(w.id, w.owner);
    expect(request).toMatchObject({ name: "API_KEY", reason: "Consultar pedidos de teste", replaces: false });
    expect(w.notes).toHaveLength(1);
    expect(w.notes[0]!.plainBody).not.toContain("Consultar");
    expect(await w.store.hasPending(w.id)).toBe(true);
    expect(await w.store.pendingForOwner(w.owner)).toEqual([{ sessionId: w.id, id: request!.id, name: "API_KEY", reason: "Consultar pedidos de teste" }]);
    expect(await w.store.pendingForOwner("github:outro")).toEqual([]);

    expect(await w.requests.answer(w.id, w.owner, request!.id, { value: "batata-frita-42" })).toEqual({ name: "API_KEY", state: "saved", delivered: true });
    expect(await w.settings.runtimeEnv(w.owner)).toEqual({ REGIAO: "sul", API_KEY: "batata-frita-42" });
    expect(w.delivered).toEqual([{ API_KEY: "batata-frita-42" }]);
    expect(await w.store.hasPending(w.id)).toBe(false);
    expect(await w.store.pendingForOwner(w.owner)).toEqual([]);
    const [prompt] = await w.prompts();
    expect(prompt).toContain("$API_KEY");
    expect(prompt).not.toContain("batata");
    expect(redactSecrets("saiu batata-frita-42", w.owner)).not.toContain("batata");
    await expect(w.requests.answer(w.id, w.owner, request!.id, { value: "outro" })).rejects.toMatchObject({ status: 404 });
  }));

  test("a second secret does not take the first one away from the executor", () => inWorld(async w => {
    for (const [name, value] of [["PRIMEIRO", "valor-primeiro"], ["SEGUNDO", "valor-segundo"]] as const) {
      await w.requests.ask(w.id, { name, reason: "Usar" });
      const [request] = await w.requests.list(w.id, w.owner);
      await w.requests.answer(w.id, w.owner, request!.id, { value });
    }
    expect(w.delivered.at(-1)).toEqual({ PRIMEIRO: "valor-primeiro", SEGUNDO: "valor-segundo" });
  }));

  test("two answers sent together both reach the executor, and one request is settled only once", () => inWorld(async w => {
    await w.requests.ask(w.id, { name: "PRIMEIRO", reason: "Usar" });
    await w.requests.ask(w.id, { name: "SEGUNDO", reason: "Usar" });
    const [first, second] = await w.requests.list(w.id, w.owner);
    const results = await Promise.allSettled([
      w.requests.answer(w.id, w.owner, first!.id, { value: "valor-primeiro" }),
      w.requests.answer(w.id, w.owner, first!.id, { dismiss: true }),
      w.requests.answer(w.id, w.owner, second!.id, { value: "valor-segundo" }),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(w.delivered.at(-1)).toEqual({ PRIMEIRO: "valor-primeiro", SEGUNDO: "valor-segundo" });
    expect(await w.prompts()).toHaveLength(2);
  }));

  test("a request left behind by a stopped executor holds nothing, and asking again notifies", () => inWorld(async w => {
    await w.requests.ask(w.id, { name: "API_KEY", reason: "Usar" });
    await w.sessions.change(w.id, "stop", w.owner);
    await w.sessions.reconcile(); await w.sessions.reconcile();
    await w.sessions.change(w.id, "resume", w.owner);
    await w.sessions.reconcile(); await w.sessions.reconcile();
    expect(await w.store.hasPending(w.id)).toBe(false);
    await w.requests.ask(w.id, { name: "API_KEY", reason: "Usar" });
    expect(await w.store.hasPending(w.id)).toBe(true);
    expect(w.notes).toHaveLength(2);
    expect(await w.requests.list(w.id, w.owner)).toHaveLength(1);
  }));

  test("says so when the executor did not get the value, and when the person declined", () => inWorld(async w => {
    w.fake.broken = true;
    await w.requests.ask(w.id, { name: "API_KEY", reason: "Usar" });
    await w.requests.ask(w.id, { name: "OUTRA", reason: "Usar" });
    const [first, second] = await w.requests.list(w.id, w.owner);
    expect(await w.requests.answer(w.id, w.owner, first!.id, { value: "valor-secreto" })).toMatchObject({ delivered: false });
    await w.requests.answer(w.id, w.owner, second!.id, { dismiss: true });
    const prompts = await w.prompts();
    expect(prompts[0]).toContain("retomada");
    expect(prompts[1]).toContain("recusado");
    expect(await w.settings.runtimeEnv(w.owner)).toEqual({ API_KEY: "valor-secreto" });
  }));

  test("another account cannot see or answer, and a session cannot flood the person", () => inWorld(async w => {
    for (let i = 0; i < 5; i++) await w.requests.ask(w.id, { name: `CHAVE_${i}`, reason: "Usar" });
    await expect(w.requests.ask(w.id, { name: "CHAVE_5", reason: "Usar" })).rejects.toMatchObject({ status: 409 });
    const [request] = await w.requests.list(w.id, w.owner);
    expect(await w.requests.list(w.id, "github:outra")).toEqual([]);
    await expect(w.requests.answer(w.id, "github:outra", request!.id, { value: "x" })).rejects.toThrow();
    await w.sessions.change(w.id, "stop", w.owner);
    await expect(w.requests.ask(w.id, { name: "CHAVE_0", reason: "Usar" })).rejects.toMatchObject({ status: 409 });
    // Answered while stopped: kept for the next start, with no message queued to an agent that is not there.
    await w.requests.answer(w.id, w.owner, request!.id, { value: "valor-guardado" });
    expect(await w.settings.runtimeEnv(w.owner)).toEqual({ CHAVE_0: "valor-guardado" });
    expect(await w.prompts()).toEqual([]);
  }));
});
