import { SQL } from "bun";
import { expect, test } from "bun:test";
import { GithubAppError } from "../src/server/github-app";
import { ProviderSettings, validateProviderUpdate } from "../src/server/providers";
import { resetTokenHealthCache } from "../src/server/security/token-health";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test("validates OpenCode language servers before persisting settings", () => {
  const lsp = { typescript: { command: ["typescript-language-server", "--stdio"], extensions: [".ts"] }, rust: { disabled: true } };
  for (const value of [lsp, false, true]) {
    expect(validateProviderUpdate({ openCodeConfig: JSON.stringify({ lsp: value }) }).openCodeConfig?.lsp).toEqual(value);
  }
  for (const value of [null, [], { typescript: { command: "tsserver" } }, { typescript: { command: ["tsserver"], extensions: [1] } }]) {
    expect(() => validateProviderUpdate({ openCodeConfig: JSON.stringify({ lsp: value }) })).toThrow("LSP");
  }
});

test("accepts the automatic appearance preference and rejects unknown skins", () => {
  expect(validateProviderUpdate({ appTheme: "auto" }).appTheme).toBe("auto");
  for (const value of ["system", "", "Dark", null, 7]) {
    expect(() => validateProviderUpdate({ appTheme: value })).toThrow("skin");
  }
});

test("validates Telegram bot preferences before persisting settings", () => {
  const update = validateProviderUpdate({ telegramBotToken: " 123456:ABC_def ", telegramChatId: " -100123 ", telegramEnabled: false });
  expect(update).toEqual({ telegramBotToken: "123456:ABC_def", telegramChatId: "-100123", telegramEnabled: false });
  expect(validateProviderUpdate({ clearTelegramBotToken: true })).toEqual({ clearTelegramBotToken: true });
  for (const bad of [
    { telegramBotToken: "token with space" },
    { telegramChatId: "---" },
    { telegramChatId: "chat id" },
    { telegramEnabled: "yes" },
    { clearTelegramBotToken: "no" },
  ]) expect(() => validateProviderUpdate(bad)).toThrow("Telegram");
});

test.skipIf(!testUrl)("encrypts provider credentials, masks them in the API view and builds a per-session OpenCode overlay", async () => {
  const db = new SQL(testUrl!);
  const owner = `provider-test-${crypto.randomUUID()}`;
  const secret = "ghp_" + "fixture_private_go_key_never_store_plaintext";
  const litellmKey = "sk-" + "testfixturevalue1234567890";
  const githubToken = "github_pat_" + "fixture_private_token";
  const telegramToken = "123456:fixture_private_bot_token";
  const openCodeConfig = {
    instructions: ["~/.config/opencode/AGENTS.md"],
    skills: ["./team-skills", "https://example.com/.well-known/skills/", "https://github.com/acme/skills"],
    mcp: { servers: { private: { type: "local", command: ["private-mcp"], environment: { token: "{env:HARNESS_GITHUB_TOKEN}" } } } },
  };
  const effectiveConfig = {
    ...openCodeConfig,
    mcp: { ...openCodeConfig.mcp, servers: {
      context7: { type: "remote", url: "https://mcp.context7.com/mcp", oauth: false },
      playwright: {
        type: "local", command: ["playwright-mcp", "--headless", "--browser", "chromium", "--no-sandbox"],
        environment: { PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" },
      },
      ...openCodeConfig.mcp.servers,
    } },
  };
  const globalInstructions = "Favor responder em português.";
  const hookPlugin = "export const HarnessHooks = async () => ({})";
  const encryptionSecret = "provider-test-encryption-secret-at-least-32-bytes";
  const providers = new ProviderSettings(db, encryptionSecret);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      await tx.unsafe(await Bun.file(new URL("../migrations/004_provider_settings.sql", import.meta.url)).text()).simple();
    });
    const saved = await providers.update(owner, validateProviderUpdate({
      openCodeConfig: JSON.stringify(openCodeConfig),
      globalInstructions,
      hookPlugin,
      goApiKey: secret,
      githubToken,
      litellmBaseUrl: "https://llm.example.test/v1/",
      litellmApiKey: litellmKey,
      litellmModels: ["openai/gpt-4o-mini"],
      defaultModel: "litellm/openai/gpt-4o-mini",
      appTheme: "forest",
      telegramBotToken: telegramToken,
      telegramChatId: "-100123",
      telegramEnabled: true,
    }));
    expect(saved.goApiKey).toBe(secret);
    const view = await providers.publicView(owner);
    expect(view).toEqual({
      openCodeConfig: effectiveConfig,
      globalInstructions,
      hookPlugin,
      opencodeGo: { configured: true },
      github: { configured: true, app: { available: false, connected: false } },
      gitlab: { baseUrl: "https://gitlab.com", configured: false },
      litellm: { baseUrl: "https://llm.example.test", configured: true, models: ["openai/gpt-4o-mini"] },
      defaultModel: "litellm/openai/gpt-4o-mini",
      appTheme: "forest",
      permissionMode: "default",
      autoPermissionModel: "",
      mcpTokens: {},
      customProviders: [],
      telegram: { configured: true, chatId: "-100123", enabled: true },
    });
    expect(JSON.stringify(view)).not.toContain(telegramToken);
    const [storedTelegram] = await db<{ ciphertext: Buffer }[]>`SELECT ciphertext FROM harness_provider_settings WHERE owner_id = ${owner}`;
    expect(storedTelegram.ciphertext.toString("utf8")).not.toContain(telegramToken);
    const usageProvider = new ProviderSettings(db, encryptionSecret, (async (input, init) => {
      expect(String(input)).toBe("https://opencode.ai/inference/go/v1/usage");
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${secret}`);
      return Response.json({ usage: {
        rolling: { status: "ok", percent: 30, resetsAt: "2026-12-05T15:00:00.000Z" },
        weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-12-07T00:00:00.000Z" },
        monthly: { status: "ok", percent: 50, resetsAt: "2027-01-01T00:00:00.000Z" },
      } });
    }) as typeof fetch);
    const quota = await usageProvider.goUsage(owner);
    expect(quota.configured).toBe(true);
    expect(quota.usage?.rolling.percent).toBe(30);
    expect(quota.usage?.weekly.status).toBe("rate-limited");
    expect(Date.parse(quota.checkedAt ?? "")).not.toBeNaN();
    const runner = await providers.runnerEnvironment(owner, "https://github.com/example/private.git", "main", "harness/1234abcd");
    expect(runner?.env.OPENCODE_API_KEY).toBe(secret);
    expect(runner?.env.HARNESS_GITHUB_TOKEN).toBe(githubToken);
    expect(runner?.env.HARNESS_REPOSITORY_URL).toBe("https://github.com/example/private.git");
    expect(runner?.env.HARNESS_DEFAULT_BRANCH).toBe("main");
    expect(runner?.env.HARNESS_WORK_BRANCH).toBe("harness/1234abcd");
    expect(runner?.env.HARNESS_GLOBAL_INSTRUCTIONS).toBe(globalInstructions);
    expect(runner?.env.HARNESS_HOOK_PLUGIN_CONTENT).toBe(hookPlugin);
    expect(runner?.env.VIBE_LITELLM_API_KEY).toBe(litellmKey);
    const config = JSON.parse(runner?.env.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(config.model).toBe("litellm/openai/gpt-4o-mini");
    expect(config.instructions).toEqual([...openCodeConfig.instructions, "/session/home/.config/opencode/instructions.md"]);
    // A GitHub repository is cloned into the pod and OpenCode is pointed at the folder; catalogs and paths pass through.
    expect(config.skills).toEqual(["./team-skills", "https://example.com/.well-known/skills/", "/session/home/.config/opencode/harness-skills/acme__skills"]);
    expect(runner?.env.HARNESS_SKILL_REPOS).toBe("acme__skills https://github.com/acme/skills.git");
    expect(config.mcp.servers.context7).toEqual({ type: "remote", url: "https://mcp.context7.com/mcp", oauth: false });
    expect(config.mcp.servers.playwright).toEqual(effectiveConfig.mcp.servers.playwright);
    expect(config.mcp.servers.private).toEqual(openCodeConfig.mcp.servers.private);
    expect(config.mcp.servers.harness).toBeUndefined();
    const withTool = JSON.parse((await new ProviderSettings(db, encryptionSecret, fetch, undefined, true).runnerEnvironment(owner, "https://github.com/example/private.git", "main", "harness/1234abcd"))?.env.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(withTool.mcp.servers.harness.command).toEqual(["bun", "/opt/harness/harness-mcp.ts"]);
    // Without this OpenCode 2.x only exposes MCP tools through its "execute" Code Mode and the agent never sees the PR tool.
    expect(withTool.mcp.servers.harness.codemode).toBe(false);
    expect(withTool.mcp.servers.harness.environment).toEqual({
      HARNESS_SESSION_ID: "{env:HARNESS_SESSION_ID}", HARNESS_CALLBACK_URL: "{env:HARNESS_CALLBACK_URL}", HARNESS_CALLBACK_TOKEN: "{env:HARNESS_CALLBACK_TOKEN}",
      HARNESS_WORK_BRANCH: "{env:HARNESS_WORK_BRANCH}", HARNESS_DEFAULT_BRANCH: "{env:HARNESS_DEFAULT_BRANCH}",
    });
    expect(config.provider.litellm.options).toEqual({
      baseURL: "https://llm.example.test/v1", apiKey: "{env:VIBE_LITELLM_API_KEY}",
    });
    const [row] = await db<{ ciphertext: Buffer }[]>`SELECT ciphertext FROM harness_provider_settings WHERE owner_id = ${owner}`;
    expect(row.ciphertext.toString("utf8")).not.toContain(secret);
    expect(row.ciphertext.toString("utf8")).not.toContain(litellmKey);
    expect(row.ciphertext.toString("utf8")).not.toContain(githubToken);
    expect(await providers.publicView(`other-${owner}`)).toMatchObject({
      opencodeGo: { configured: false }, github: { configured: false }, gitlab: { configured: false }, litellm: { configured: false },
    });
    await expect(new ProviderSettings(db, "a-different-encryption-key-that-is-also-long-enough").read(owner))
      .rejects.toThrow("As configurações cifradas dos providers não puderam ser lidas.");
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("lists only well-formed GitHub repositories using the owner's configured token", async () => {
  const db = new SQL(testUrl!);
  const owner = `github-repos-${crypto.randomUUID()}`;
  const token = "github_pat_" + "test_repo_token";
  const headSha = "a".repeat(40);
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    await tx.unsafe(await Bun.file(new URL("../migrations/004_provider_settings.sql", import.meta.url)).text()).simple();
  });
  const profile = new ProviderSettings(db, "provider-test-encryption-secret-at-least-32-bytes", (async (input, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${token}`);
    if (String(input) === "https://api.github.com/repos/org/private-repo/branches/release%2Fnext") return Response.json({ name: "release/next" });
    if (String(input) === "https://api.github.com/repos/org/private-repo/branches/missing") return new Response(null, { status: 404 });
    if (String(input) === "https://api.github.com/repos/org/private-repo/branches?per_page=100") {
      return Response.json([{ name: "main" }, { name: "release/next" }, { name: "a b" }]);
    }
    if (String(input) === "https://api.github.com/repos/org/private-repo/pulls") {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ title: "Harness change", body: "Please review", head: "harness/1234abcd", base: "main", draft: false });
      return Response.json({ number: 42, html_url: "https://github.com/org/private-repo/pull/42" }, { status: 201 });
    }
    if (String(input) === "https://api.github.com/repos/org/private-repo/pulls/42") {
      return Response.json({ state: "open", merged: false, title: "Harness change", html_url: "https://github.com/org/private-repo/pull/42", head: { sha: headSha } });
    }
    if (String(input) === `https://api.github.com/repos/org/private-repo/commits/${headSha}/check-runs?per_page=100`) {
      return Response.json({ check_runs: [{ status: "completed", conclusion: "success" }] });
    }
    if (String(input) === `https://api.github.com/repos/org/private-repo/commits/${headSha}/status`) {
      return Response.json({ statuses: [] });
    }
    expect(String(input)).toBe("https://api.github.com/user/repos?sort=pushed&per_page=100");
    return Response.json([
      { full_name: "org/private-repo", default_branch: "main", private: true },
      { full_name: "bad name/repo", default_branch: "main", private: false },
    ]);
  }) as typeof fetch);
  try {
    await profile.update(owner, validateProviderUpdate({ githubToken: token }));
    expect(await profile.githubRepositories(owner)).toEqual([
      { fullName: "org/private-repo", defaultBranch: "main", private: true },
    ]);
    expect(await profile.githubRepository(owner, "org/private-repo")).toEqual({
      url: "https://github.com/org/private-repo.git", defaultBranch: "main",
    });
    await profile.verifyRepositoryBranch(owner, "https://github.com/org/private-repo.git", "release/next");
    expect(await profile.listRepositoryBranches(owner, "github:org/private-repo")).toEqual(["main", "release/next"]);
    await expect(profile.verifyRepositoryBranch(owner, "https://github.com/org/private-repo.git", "missing")).rejects.toThrow("não existe");
    expect(await profile.createGithubPullRequest(owner, "https://github.com/org/private-repo.git", "harness/1234abcd", "main", "Harness change", "Please review"))
      .toEqual({ number: 42, url: "https://github.com/org/private-repo/pull/42" });
    expect(await profile.githubPullRequestStatus(owner, "https://github.com/org/private-repo.git", 42)).toEqual({
      state: "open", checks: "success", passed: 1, total: 1, title: "Harness change",
      url: "https://github.com/org/private-repo/pull/42", headSha,
    });
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("uses encrypted GitLab tokens for projects, merge requests and pipelines on a custom domain", async () => {
  const db = new SQL(testUrl!);
  const owner = `gitlab-${crypto.randomUUID()}`;
  const token = "glpat_fixture_private_token";
  const base = "https://gitlab.example.test/gitlab";
  const projectPath = "org/platform/remote-app";
  const repositoryUrl = `${base}/org/platform/remote-app.git`;
  const headSha = "b".repeat(40);
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    await tx.unsafe(await Bun.file(new URL("../migrations/004_provider_settings.sql", import.meta.url)).text()).simple();
  });
  const profile = new ProviderSettings(db, "provider-test-encryption-secret-at-least-32-bytes", (async (input, init) => {
    expect(new Headers(init?.headers).get("PRIVATE-TOKEN")).toBe(token);
    const url = String(input);
    if (url === `${base}/api/v4/projects/org%2Fplatform%2Fremote-app/repository/branches/release%2Fnext`) {
      return Response.json({ name: "release/next" });
    }
    if (url === `${base}/api/v4/projects/org%2Fplatform%2Fremote-app/repository/branches?per_page=100`) {
      return Response.json([{ name: "release/next" }]);
    }
    if (url === `${base}/api/v4/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100`) {
      return Response.json([
        { path_with_namespace: projectPath, default_branch: "main", visibility: "private" },
        { path_with_namespace: "bad/../project", default_branch: "main", visibility: "public" },
      ]);
    }
    if (url === `${base}/api/v4/projects/org%2Fplatform%2Fremote-app/merge_requests`) {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        source_branch: "harness/1234abcd", target_branch: "main", title: "Harness change",
        description: "Please review", remove_source_branch: false,
      });
      return Response.json({ iid: 7, web_url: `${base}/${projectPath}/-/merge_requests/7` }, { status: 201 });
    }
    if (url === `${base}/api/v4/projects/org%2Fplatform%2Fremote-app/merge_requests/7`) {
      return Response.json({ state: "opened", sha: headSha, title: "Harness change", web_url: `${base}/${projectPath}/-/merge_requests/7` });
    }
    expect(url).toBe(`${base}/api/v4/projects/org%2Fplatform%2Fremote-app/merge_requests/7/pipelines?per_page=1`);
    return Response.json([{ id: 77, status: "success" }]);
  }) as typeof fetch);
  try {
    await profile.update(owner, validateProviderUpdate({ gitlabBaseUrl: `${base}/`, gitlabToken: token }));
    expect(await profile.publicView(owner)).toMatchObject({ gitlab: { baseUrl: base, configured: true } });
    expect(await profile.gitlabRepositories(owner)).toEqual([
      { fullName: projectPath, defaultBranch: "main", private: true },
    ]);
    expect(await profile.gitlabRepository(owner, projectPath)).toEqual({ url: repositoryUrl, defaultBranch: "main" });
    await profile.verifyRepositoryBranch(owner, repositoryUrl, "release/next");
    expect(await profile.listRepositoryBranches(owner, `gitlab:${projectPath}`)).toEqual(["main", "release/next"]);
    const runner = await profile.runnerEnvironment(owner, repositoryUrl, "main", "harness/1234abcd");
    expect(runner?.env.HARNESS_GITLAB_TOKEN).toBe(token);
    expect(runner?.env.HARNESS_GITHUB_TOKEN).toBeUndefined();
    expect(runner?.env.HARNESS_REPOSITORY_URL).toBe(repositoryUrl);
    expect(await profile.createGitlabMergeRequest(owner, repositoryUrl, "harness/1234abcd", "main", "Harness change", "Please review"))
      .toEqual({ number: 7, url: `${base}/${projectPath}/-/merge_requests/7` });
    expect(await profile.gitlabMergeRequestStatus(owner, repositoryUrl, 7)).toEqual({
      state: "open", checks: "success", passed: 1, total: 1, title: "Harness change",
      url: `${base}/${projectPath}/-/merge_requests/7`, headSha,
    });
    const [row] = await db<{ ciphertext: Buffer }[]>`SELECT ciphertext FROM harness_provider_settings WHERE owner_id = ${owner}`;
    expect(row.ciphertext.toString("utf8")).not.toContain(token);
    expect(() => validateProviderUpdate({ gitlabBaseUrl: "http://gitlab.example.test" })).toThrow("HTTPS");
    expect(() => validateProviderUpdate({ gitlabBaseUrl: "https://gitlab.example.test/api/v4" })).toThrow("sufixo /api/v4");
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test("validates LiteLLM endpoints, model IDs and provider-qualified defaults", () => {
  expect(validateProviderUpdate({ litellmBaseUrl: "http://litellm.svc:4000/v1" }).litellmBaseUrl)
    .toBe("http://litellm.svc:4000");
  expect(() => validateProviderUpdate({ litellmBaseUrl: "file:///etc/passwd" })).toThrow();
  expect(() => validateProviderUpdate({ litellmBaseUrl: "https://user:pass@example.test" })).toThrow();
  expect(() => validateProviderUpdate({ litellmModels: ["model name"] })).toThrow();
  expect(() => validateProviderUpdate({ defaultModel: "gpt-4o-mini" })).toThrow();
  expect(validateProviderUpdate({ openCodeConfig: JSON.stringify({ instructions: ["./AGENTS.md"] }) }).openCodeConfig)
    .toEqual({ instructions: ["./AGENTS.md"] });
  expect(() => validateProviderUpdate({ openCodeConfig: "{" })).toThrow("JSON inválido");
  const secretConfig = { mcp: { servers: { private: { environment: { token: "plain-secret" } } } } };
  expect(() => validateProviderUpdate({ openCodeConfig: JSON.stringify(secretConfig) })).toThrow("referências");
  expect(validateProviderUpdate({ globalInstructions: "Use português." }).globalInstructions).toBe("Use português.");
  expect(() => validateProviderUpdate({ globalInstructions: "x".repeat(20001) })).toThrow("20 KiB");
  expect(validateProviderUpdate({ hookPlugin: "export const H = async () => ({})" }).hookPlugin).toBe("export const H = async () => ({})");
  expect(() => validateProviderUpdate({ hookPlugin: "x".repeat(16385) })).toThrow("16 KiB");
  expect(validateProviderUpdate({ clearHookPlugin: true }).clearHookPlugin).toBe(true);
});

test.skipIf(!testUrl)("renews an expiring GitHub App token once under concurrency and drops a revoked grant", async () => {
  const db = new SQL(testUrl!);
  const owner = `github-app-test-${crypto.randomUUID()}`;
  const secret = "provider-test-encryption-secret-at-least-32-bytes";
  let refreshes = 0;
  let revoked = false;
  const app = {
    repositories: async () => [],
    refresh: async (token: string) => {
      refreshes++;
      await new Promise(resolve => setTimeout(resolve, 30));
      if (revoked || token !== "ghr_current_token") throw new GithubAppError("bad_refresh_token", true);
      return { accessToken: "ghu_renewed_token", refreshToken: "ghr_rotated_token", expiresAt: Date.now() + 8 * 3_600_000 };
    },
  };
  const providers = new ProviderSettings(db, secret, fetch, app);
  try {
    await providers.connectGithubApp(owner, { accessToken: "ghu_old_token_value", refreshToken: "ghr_current_token", expiresAt: Date.now() + 1000 });
    expect((await providers.publicView(owner)).github).toEqual({ configured: true, app: { available: true, connected: true } });
    // A single-use refresh token must not be spent twice by simultaneous requests.
    const profiles = await Promise.all([providers.readFresh(owner), providers.readFresh(owner), providers.readFresh(owner)]);
    expect(refreshes).toBe(1);
    expect(profiles.every(profile => profile.githubToken === "ghu_renewed_token")).toBe(true);
    expect((await providers.read(owner)).githubApp?.refreshToken).toBe("ghr_rotated_token");
    // A healthy token is not renewed again.
    await providers.readFresh(owner);
    expect(refreshes).toBe(1);
    // GitHub rejecting the grant removes the stale credential instead of retrying forever.
    revoked = true;
    await providers.connectGithubApp(owner, { accessToken: "ghu_old_token_value", refreshToken: "ghr_rotated_token", expiresAt: Date.now() - 1 });
    await expect(providers.readFresh(owner)).rejects.toThrow("Conecte o GitHub novamente");
    const after = await providers.read(owner);
    expect(after.githubToken).toBeUndefined();
    expect(after.githubApp).toBeUndefined();
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db.close();
  }
});


test.skipIf(!testUrl)("reports provider diagnostics without exposing keys and validates GitHub token health", async () => {
  const db = new SQL(testUrl!);
  const owner = `doctor-${crypto.randomUUID()}`;
  const secret = "ghp_" + "doctor_secret_token_1234567890";
  const encryptionSecret = "provider-test-encryption-secret-at-least-32-bytes";
  const providers = new ProviderSettings(db, encryptionSecret, (async (input: string) => {
    if (String(input) === "https://api.github.com/user") return new Response("{}", { status: 401 });
    return Response.json({});
  }) as unknown as typeof fetch);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      await tx.unsafe(await Bun.file(new URL("../migrations/004_provider_settings.sql", import.meta.url)).text()).simple();
    });
    resetTokenHealthCache();
    await providers.update(owner, validateProviderUpdate({
      goApiKey: "oc_doctor_go_key_123456",
      githubToken: secret,
      litellmBaseUrl: "https://llm.example.test",
      litellmApiKey: "sk-" + "doctor-litellm-key-123456",
      litellmModels: ["m1", "m2"],
    }));
    const diagnostics = await providers.doctorProfile(owner);
    expect(diagnostics).toMatchObject({
      goKeyConfigured: true,
      litellmConfigured: true,
      litellmModelCount: 2,
      githubConfigured: true,
      githubTokenStatus: "invalid",
      gitlabConfigured: false,
      customProviderCount: 0,
    });
    expect(JSON.stringify(diagnostics)).not.toContain(secret);
    expect(JSON.stringify(diagnostics)).not.toContain("oc_doctor_go_key_123456");
    const health = await providers.checkStoredGithubTokens();
    expect(health.checked).toBeGreaterThanOrEqual(1);
    expect(health.invalid).toBeGreaterThanOrEqual(1);
  } finally {
    await db`DELETE FROM harness_provider_settings WHERE owner_id = ${owner}`;
    await db.close();
    resetTokenHealthCache();
  }
});
