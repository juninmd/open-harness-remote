import { SQL } from "bun";
import { expect, test } from "bun:test";
import {
  customProviderConfig,
  customProviderSecretEnv,
  customProviderView,
  resetCustomProviderTokenCache,
  resolveCustomProviders,
  validateCustomProviderInput,
  type CustomProvider,
} from "../src/server/custom-providers";
import { ProviderSettings, ProviderSettingsInputError, validateProviderUpdate } from "../src/server/providers";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

const corp: CustomProvider = {
  id: "corp-llm",
  name: "Corp LiteLLM",
  baseUrl: "https://llm.corp.local/v1",
  enabled: true,
  auth: { type: "header", headerName: "x-litellm-api-key" },
  headers: { "x-tenant": "acme" },
  models: ["corp-coder"],
  secret: "sk-123",
};

test("custom provider config references secrets through an env var and never inlines them", () => {
  const entry = customProviderConfig(corp, corp.models, true);
  const json = JSON.stringify(entry);
  expect(json).not.toContain("sk-123");
  expect(entry.options).toEqual({
    baseURL: "https://llm.corp.local/v1",
    headers: { "x-tenant": "acme", "x-litellm-api-key": "{env:HARNESS_PROVIDER_CORP_LLM_SECRET}" },
  });
  expect(customProviderSecretEnv("corp-llm")).toBe("HARNESS_PROVIDER_CORP_LLM_SECRET");
  expect(customProviderView(corp)).toMatchObject({ id: "corp-llm", secretSet: true });
  expect("secret" in customProviderView(corp)).toBe(false);
});

test("bearer and OAuth2 providers use apiKey and resolve client-credentials tokens", async () => {
  resetCustomProviderTokenCache();
  const calls: string[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push(`${url} ${String(init?.body ?? "")}`);
    return Response.json({ access_token: "cc-token", expires_in: 3600 });
  }) as unknown as typeof fetch;
  const oauth: CustomProvider = {
    ...corp,
    id: "oidc-gw",
    auth: { type: "oauth2", tokenUrl: "https://idp.test/token", clientId: "harness", scope: "llm" },
    secret: "client-secret",
  };
  const bearer: CustomProvider = { ...corp, id: "vllm", auth: { type: "bearer" }, headers: {}, secret: "bearer-key" };
  const { config, env } = await resolveCustomProviders([oauth, bearer, { ...corp, enabled: false }], { fetchImpl: fake });
  expect(Object.keys(config).sort()).toEqual(["oidc-gw", "vllm"]);
  expect((config["oidc-gw"] as { options: { apiKey: string } }).options.apiKey).toBe("{env:HARNESS_PROVIDER_OIDC_GW_SECRET}");
  expect(env.HARNESS_PROVIDER_OIDC_GW_SECRET).toBe("cc-token");
  expect(env.HARNESS_PROVIDER_VLLM_SECRET).toBe("bearer-key");
  expect(calls[0]).toContain("grant_type=client_credentials");
  // A cached token is reused instead of hitting the token endpoint again.
  await resolveCustomProviders([oauth], { fetchImpl: fake });
  expect(calls.filter(call => call.includes("grant_type=client_credentials"))).toHaveLength(1);
});

test("selecting a custom model declares it next to the provider's configured models", async () => {
  const { config } = await resolveCustomProviders([corp], { model: "corp-llm/big-model" });
  const provider = config["corp-llm"] as { models: Record<string, unknown> };
  expect(Object.keys(provider.models)).toEqual(["corp-coder", "big-model"]);
});

test("validates custom provider inputs and rejects reserved ids and dangerous URLs", () => {
  expect(validateCustomProviderInput({
    name: " Ollama ",
    baseUrl: "http://ollama.local:11434/v1/",
    auth: { type: "none" },
    headers: { "x-tenant": "acme" },
    models: ["llama3.1:8b", "qwen2.5-coder", "llama3.1:8b"],
  })).toEqual({
    name: "Ollama",
    baseUrl: "http://ollama.local:11434/v1",
    enabled: true,
    auth: { type: "none" },
    headers: { "x-tenant": "acme" },
    models: ["llama3.1:8b", "qwen2.5-coder"],
  });
  expect(() => validateCustomProviderInput({ name: "x", baseUrl: "file:///etc/passwd", auth: { type: "none" } })).toThrow();
  expect(() => validateCustomProviderInput({ name: "x", baseUrl: "https://u:p@host/v1", auth: { type: "none" } })).toThrow();
  expect(() => validateCustomProviderInput({ name: "x", baseUrl: "https://host/v1", auth: { type: "header", headerName: "bad name" } })).toThrow();
  expect(() => validateCustomProviderInput({ name: "x", baseUrl: "https://host/v1", auth: { type: "none" }, models: ["bad model"] })).toThrow();
});

test.skipIf(!testUrl)("stores custom providers encrypted, masks secrets and applies them to runner configs", async () => {
  const db = new SQL(testUrl!);
  const owner = `custom-provider-${crypto.randomUUID()}`;
  const secret = "sk-fixture-private-custom-provider-secret";
  const encryptionSecret = "provider-test-encryption-secret-at-least-32-bytes";
  const seen: { url: string; headers: Headers }[] = [];
  const providers = new ProviderSettings(db, encryptionSecret, (async (input, init) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers) });
    return Response.json({ data: [{ id: "corp-coder" }, { id: "corp-chat" }, { id: "bad model" }] });
  }) as typeof fetch);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["004_provider_settings.sql", "019_repository_defaults.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await expect(providers.saveCustomProvider(owner, "litellm", {
      name: "Reserved", baseUrl: "https://llm.test/v1", auth: { type: "none" },
    })).rejects.toBeInstanceOf(ProviderSettingsInputError);
    await expect(providers.saveCustomProvider(owner, "Bad Id", {
      name: "Bad", baseUrl: "https://llm.test/v1", auth: { type: "none" },
    })).rejects.toBeInstanceOf(ProviderSettingsInputError);

    const saved = await providers.saveCustomProvider(owner, "corp-llm", {
      name: "Corp LiteLLM",
      baseUrl: "https://llm.corp.local/v1",
      enabled: true,
      auth: { type: "header", headerName: "x-litellm-api-key" },
      headers: { "x-tenant": "acme" },
      models: ["corp-coder"],
      secret,
    });
    expect(saved).toMatchObject({ id: "corp-llm", secretSet: true });
    expect(JSON.stringify(saved)).not.toContain(secret);
    expect(JSON.stringify(await providers.publicView(owner))).not.toContain(secret);
    await expect(providers.update(owner, validateProviderUpdate({ defaultModel: "missing/model" })))
      .rejects.toThrow("provedor configurado");
    await providers.update(owner, validateProviderUpdate({ defaultModel: "corp-llm/corp-coder", githubToken: "ghp_test_custom_provider" }));

    const runner = await providers.runnerEnvironment(owner, "https://github.com/example/private.git", "main", "harness/1234abcd");
    expect(runner?.env.HARNESS_PROVIDER_CORP_LLM_SECRET).toBe(secret);
    const config = JSON.parse(runner?.env.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(config.model).toBe("corp-llm/corp-coder");
    expect(config.provider["corp-llm"]).toEqual({
      npm: "@ai-sdk/openai-compatible",
      name: "Corp LiteLLM",
      options: {
        baseURL: "https://llm.corp.local/v1",
        headers: { "x-tenant": "acme", "x-litellm-api-key": "{env:HARNESS_PROVIDER_CORP_LLM_SECRET}" },
      },
      models: { "corp-coder": { name: "corp-coder" } },
    });

    // Test/discover models uses the same auth header and returns sanitized ids.
    const tested = await providers.testCustomProvider(owner, "corp-llm");
    expect(tested).toEqual({ ok: true, models: ["corp-chat", "corp-coder"] });
    expect(seen[0]?.url).toBe("https://llm.corp.local/v1/models");
    expect(seen[0]?.headers.get("x-litellm-api-key")).toBe(secret);
    expect(seen[0]?.headers.get("x-tenant")).toBe("acme");

    // Omitted/empty secret keeps the stored secret; null removes it.
    await providers.saveCustomProvider(owner, "corp-llm", {
      name: "Corp LiteLLM", baseUrl: "https://llm.corp.local/v1", auth: { type: "header", headerName: "x-litellm-api-key" },
      headers: { "x-tenant": "acme" }, models: ["corp-coder", "corp-big"], secret: "",
    });
    expect((await providers.listCustomProviders(owner))[0]?.secretSet).toBe(true);

    // A per-repository default wins over the account default and declares its model.
    await providers.setRepositoryDefault(owner, "https://github.com/example/private.git", "corp-llm/corp-big");
    const repoRunner = await providers.runnerEnvironment(owner, "https://github.com/example/private.git", "main", "harness/1234abcd");
    const repoConfig = JSON.parse(repoRunner?.env.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(repoConfig.model).toBe("corp-llm/corp-big");
    expect(Object.keys(repoConfig.provider["corp-llm"].models)).toEqual(["corp-coder", "corp-big"]);
    expect(await providers.repositoryDefaults(owner)).toEqual({ "https://github.com/example/private.git": "corp-llm/corp-big" });
    await providers.setRepositoryDefault(owner, "https://github.com/example/private.git", null);
    const fallbackRunner = await providers.runnerEnvironment(owner, "https://github.com/example/private.git", "main", "harness/1234abcd");
    expect(JSON.parse(fallbackRunner?.env.OPENCODE_CONFIG_CONTENT ?? "{}").model).toBe("corp-llm/corp-coder");

    await providers.saveCustomProvider(owner, "corp-llm", {
      name: "Corp LiteLLM", baseUrl: "https://llm.corp.local/v1", auth: { type: "header", headerName: "x-litellm-api-key" },
      headers: { "x-tenant": "acme" }, models: ["corp-coder"], secret: null,
    });
    expect((await providers.listCustomProviders(owner))[0]?.secretSet).toBe(false);

    expect(await providers.deleteCustomProvider(owner, "corp-llm")).toBe(true);
    expect(await providers.listCustomProviders(owner)).toEqual([]);
    expect((await providers.publicView(owner)).defaultModel).toBe("");
    expect(await providers.deleteCustomProvider(owner, "corp-llm")).toBe(false);

    const [row] = await db<{ ciphertext: Buffer }[]>`SELECT ciphertext FROM harness_provider_settings WHERE owner_id = ${owner}`;
    expect(row.ciphertext.toString("utf8")).not.toContain(secret);
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db`DELETE FROM harness_repository_defaults WHERE owner_id = ${owner}`;
    await db.close();
  }
});
