import { afterEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { applyMigrations } from "../src/server/migrations";
import {
  encryptEnvVars,
  EnvironmentSettings,
  EnvironmentSettingsInputError,
  EnvironmentSettingsStaleError,
  EnvironmentSettingsUnreadableError,
  SqlEnvironmentSettingsStore,
  type EnvironmentSettingsStore,
  type StoredEnvironmentSettings,
} from "../src/server/environment-settings";
import { Sessions, type Executor } from "../src/server/sessions";
import { REDACTED, redactJson, redactSecrets, resetSecretCache } from "../src/server/utils/secret-redactor";

const KEY = "a".repeat(32);
const ROTATED_KEY = "b".repeat(32);
const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

function memoryStore() {
  const rows = new Map<string, StoredEnvironmentSettings>();
  const store: EnvironmentSettingsStore = {
    async read(_environment, owner) { return rows.get(owner) ?? null; },
    async listEncrypted() { return [...rows].map(([ownerId, row]) => ({ ownerId, encrypted: row.envVarsEncrypted })); },
    async save(_environment, owner, value) {
      // Yields like a real database, so interleaved writers are observable.
      await Bun.sleep(1);
      rows.set(owner, { ...value, updatedAt: "2026-12-27T00:00:00.000Z" });
      return "2026-12-27T00:00:00.000Z";
    },
  };
  return { rows, store };
}

const settings = (store: EnvironmentSettingsStore, key = KEY) => new EnvironmentSettings(store, "env", "env", key);

afterEach(() => resetSecretCache());

describe("secret variables never reach a transcript", () => {
  test("redacts a value whose name and shape do not look like a credential", async () => {
    const { store } = memoryStore();
    await settings(store).update("ana", { envVars: [
      { name: "CLIENTE", value: "margarida-azul-77", secret: true },
      { name: "REGIAO", value: "sao-paulo-interior", secret: false },
    ] });
    expect(redactSecrets("CLIENTE=margarida-azul-77", "ana")).toBe(`CLIENTE=${REDACTED}`);
    expect(redactSecrets("REGIAO=sao-paulo-interior", "ana")).toBe("REGIAO=sao-paulo-interior");
  });

  test("redacts right after a manager restart, before anyone opens the settings", async () => {
    const { rows, store } = memoryStore();
    const envVarsEncrypted = encryptEnvVars([{ name: "FRASE", value: "cavalo-bateria-grampo", secret: true }], KEY);
    rows.set("bia", { envVarsEncrypted, egressAllowlist: [], updatedAt: null });
    expect(await settings(store).loadSecrets()).toBe(0);
    expect(redactSecrets("cavalo-bateria-grampo", "bia")).toBe(REDACTED);
  });

  test("redacts multiline and quoted values inside serialized tool output", async () => {
    const { store } = memoryStore();
    const value = "linha-um \"aspas\"\nlinha-dois-segura";
    await settings(store).update("caio", { envVars: [{ name: "CERTIFICADO", value, secret: true }] });
    expect(redactJson({ output: JSON.stringify({ value }) }, "caio").output).not.toContain("linha-dois-segura");
  });
});

describe("a secret variable belongs to one account", () => {
  test("another account cannot find it by guessing", async () => {
    await settings(memoryStore().store).update("dora", { envVars: [{ name: "SENHA_X", value: "Verao2026!", secret: true }] });
    expect(redactSecrets("Verao2025! Verao2026!", "eva")).toBe("Verao2025! Verao2026!");
    expect(redactSecrets("Verao2025! Verao2026!", "dora")).toBe(`Verao2025! ${REDACTED}`);
  });

  test("a common word used as a value does not break the transcript that carries it", async () => {
    await settings(memoryStore().store).update("davi", { envVars: [{ name: "PALAVRA", value: "assistant", secret: true }] });
    expect(redactJson([{ info: { role: "assistant" }, text: "assistant" }], "davi")).toEqual([{ info: { role: "assistant" }, text: REDACTED }]);
  });
});

test("a page opened before a secret was answered cannot erase it", async () => {
  const { rows, store } = memoryStore();
  const service = settings(store);
  await service.update("ana", { basedOn: null, envVars: [{ name: "REGIAO", value: "sul", secret: false }] });
  rows.get("ana")!.updatedAt = "2026-12-27T00:00:01.000Z";
  await expect(service.update("ana", { basedOn: "2026-12-27T00:00:00.000Z", envVars: [] })).rejects.toThrow(EnvironmentSettingsStaleError);
  expect(await service.runtimeEnv("ana")).toEqual({ REGIAO: "sul" });
  await service.update("ana", { basedOn: "2026-12-27T00:00:01.000Z", envVars: [] });
  expect(await service.runtimeEnv("ana")).toEqual({});
});

describe("unreadable stored variables", () => {
  async function rotated() {
    const { rows, store } = memoryStore();
    await settings(store).update("ana", { envVars: [{ name: "CLIENTE", value: "margarida-azul-77", secret: true }] });
    return { rows, service: settings(store, ROTATED_KEY), encrypted: rows.get("ana")!.envVarsEncrypted };
  }

  test("a session never starts without the variables the person configured", async () => {
    const { service } = await rotated();
    await expect(service.runtimeEnv("ana")).rejects.toThrow(EnvironmentSettingsUnreadableError);
    expect(await service.runtimeEnv("sem-configuracao")).toEqual({});
  });

  test("the settings screen is told, and saving only egress keeps the stored variables", async () => {
    const { rows, service, encrypted } = await rotated();
    expect(await service.publicView("ana")).toMatchObject({ envVars: [], envVarsUnreadable: true });
    const saved = await service.update("ana", { egressAllowlist: [{ target: "api.example.com", ports: [443] }] });
    expect(saved.envVarsUnreadable).toBe(true);
    expect(rows.get("ana")!.envVarsEncrypted).toBe(encrypted);
  });

  test("keeping a value that cannot be read asks for it instead of storing an empty one", async () => {
    const { service } = await rotated();
    await expect(service.update("ana", { envVars: [{ name: "CLIENTE", secret: true, keepExisting: true }] }))
      .rejects.toThrow(EnvironmentSettingsInputError);
    const saved = await service.update("ana", { envVars: [{ name: "CLIENTE", value: "nova-margarida-88", secret: true }] });
    expect(saved.envVarsUnreadable).toBe(false);
    expect(await service.runtimeEnv("ana")).toEqual({ CLIENTE: "nova-margarida-88" });
  });
});

test("saving one secret keeps the others, even when two arrive together", async () => {
  const { store } = memoryStore();
  const service = settings(store);
  await service.update("ana", { envVars: [{ name: "REGIAO", value: "sul", secret: false }] });
  await Promise.all([service.setSecret("ana", "PRIMEIRO", "valor-primeiro"), service.setSecret("ana", "SEGUNDO", "valor-segundo")]);
  expect(await service.runtimeEnv("ana")).toEqual({ REGIAO: "sul", PRIMEIRO: "valor-primeiro", SEGUNDO: "valor-segundo" });
  await expect(service.setSecret("ana", "PATH", "x")).rejects.toThrow(EnvironmentSettingsInputError);
  await expect(service.setSecret("ana", "VAZIO", "")).rejects.toThrow(EnvironmentSettingsInputError);
});

test.skipIf(!testUrl)("a session whose variables cannot be decrypted stops with the reason instead of retrying forever", async () => {
  const db = new SQL(testUrl!);
  const environment = `env-secrets-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  let created = 0;
  const executor: Executor = {
    async ensureVolume() {}, async getPod() { return undefined; }, async createPod() { created++; }, async stopPod() {},
    async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
  };
  const store = new SqlEnvironmentSettingsStore(db);
  const at = (key: string) => new EnvironmentSettings(store, environment, environment, key);
  try {
    await applyMigrations(db);
    await at(KEY).update(owner, { envVars: [{ name: "CLIENTE", value: "margarida-azul-77", secret: true }] });
    const sessions = new Sessions(db, environment, executor, async user => ({ env: await at(ROTATED_KEY).runtimeEnv(user) }) as never);
    await sessions.initialize(5);
    const session = await sessions.create(crypto.randomUUID(), "Sem variáveis", owner);
    await sessions.reconcile();
    const stopped = await sessions.get(session.id, owner);
    expect(stopped).toMatchObject({ state: "stopped", failure_code: "credential" });
    expect(stopped.last_error).toContain("Ambiente");
    expect(created).toBe(0);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environment_settings WHERE environment_id = ${environment}`;
    await db.close();
  }
});
