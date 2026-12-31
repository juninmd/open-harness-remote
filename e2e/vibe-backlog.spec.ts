import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID, STOPPED_SESSION_ID } from "./fixtures";

async function sessionRoutes(page: Page) {
  await page.route(/\/api\/sessions\/[^/]+\/diff(?:\?.*)?$/, route => route.fulfill({ status: 200, json: { branch: "", status: "", stat: "", files: [], untracked: [] } }));
  await page.route(/\/api\/sessions\/[^/]+\/validation$/, route => route.fulfill({ status: 200, json: { baseline: null, validation: null } }));
  await page.route(/\/api\/sessions\/[^/]+\/turns$/, route => route.fulfill({ status: 200, json: { turns: [] } }));
  await page.route("**/api/lanes", route => route.fulfill({ status: 200, json: { enabled: false, status: { repos: [] } } }));
}

test.describe("backlog vibe-code no harness-remote", () => {
  test("lista de sessões: busca, fixar, renomear, seleção em massa e rótulos sem truncamento", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await mockApi(page);
    await page.goto("/");
    await expect(page.locator("#session-search")).toBeVisible();

    await page.locator("#session-search").fill("login");
    await expect(page.locator("#sessions .session-card")).toHaveCount(1);
    await expect(page.locator("#sessions")).toContainText("Corrigir bug de login");
    await page.locator("#session-search").fill("documentacao");
    await expect(page.locator("#sessions .session-card")).toHaveCount(1);
    await expect(page.locator("#sessions")).toContainText("Atualizar documentação");
    await page.locator("#session-search").fill("");

    await page.getByRole("button", { name: "Fixar Atualizar documentação" }).click();
    await expect(page.locator("#sessions .session-card").first()).toContainText("Atualizar documentação");
    await expect(page.locator("#sessions .session-card").first()).toHaveAttribute("data-pinned", "true");
    expect(await page.evaluate(() => localStorage.getItem("harness.pinnedSessions"))).toContain(STOPPED_SESSION_ID);

    await page.getByRole("button", { name: "Renomear Atualizar documentação" }).click();
    const renameInput = page.getByLabel("Novo título para Atualizar documentação");
    await renameInput.fill("Documentação revisada");
    await renameInput.press("Enter");
    await expect.poll(() => state.mutations.some(entry => entry.method === "PATCH" && entry.path === `/api/sessions/${STOPPED_SESSION_ID}` && (entry.body as { title?: string }).title === "Documentação revisada")).toBe(true);
    await expect(page.locator("#sessions")).toContainText("Documentação revisada");

    // Single labels stay whole even on the narrowest card layout.
    await page.setViewportSize({ width: 390, height: 844 });
    const stoppedCard = page.locator("#sessions .session-card").filter({ hasText: "Documentação revisada" });
    const createPr = stoppedCard.getByRole("button", { name: "Criar PR/MR" });
    await expect(createPr).toBeVisible();
    await expect(createPr).toHaveText("Criar PR/MR");
    const clipped = await createPr.evaluate(element => {
      const label = element.querySelector(".button-label") as HTMLElement;
      const rect = element.getBoundingClientRect();
      const card = element.closest(".session-card")!.getBoundingClientRect();
      return { labelOverflow: label.scrollWidth - label.clientWidth, insideCard: rect.right <= card.right + 1 };
    });
    expect(clipped).toEqual({ labelOverflow: 0, insideCard: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.locator("#select-mode").click();
    await expect(page.locator("#bulk-actions")).toBeVisible();
    await page.getByLabel("Selecionar Corrigir bug de login").check();
    await expect(page.locator("#bulk-actions")).toContainText("1 selecionada");
    await page.locator("#bulk-actions").getByRole("button", { name: "Parar selecionadas" }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path === `/api/sessions/${SESSION_ID}/stop`)).toBe(true);
    await expect(page.locator("#sessions .session-card").filter({ hasText: "Corrigir bug de login" })).toHaveAttribute("data-state", "stopped");

    await page.getByLabel("Selecionar Documentação revisada").check();
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#bulk-actions").getByRole("button", { name: "Arquivar selecionadas" }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path === `/api/sessions/${STOPPED_SESSION_ID}/archive`)).toBe(true);
    await expect(page.locator("#sessions .session-card").filter({ hasText: "Documentação revisada" })).toHaveAttribute("data-state", "archived");
  });

  test("projetos: grupos recolhíveis com resumo de atividade e preferência persistida", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = createMockState();
    state.sessions.push({
      id: "33333333-3333-4333-8333-333333333333",
      title: "Retry no gateway",
      state: "stopped",
      pod_uid: null,
      last_error: "Timeout no deploy",
      repository_url: "https://github.com/acme/api.git",
      default_branch: "main",
      work_branch: "harness/retry",
      github_pr_number: null,
      github_pr_url: null,
      last_activity_at: new Date(Date.now() - 600_000).toISOString(),
      pull_request_created_at: null,
      last_resumed_at: null,
    });
    await mockApi(page, state);
    await page.goto("/");
    await page.locator("#group-by-repo").click();
    await expect(page.locator("#sessions .session-group")).toHaveCount(2);
    await expect(page.locator("#toggle-projects")).toHaveText("Recolher tudo");
    await expect(page.locator("#sessions .session-group").filter({ hasText: "acme/api" })).toContainText("1 em atenção");

    const siteGroup = page.locator("#sessions .session-group").filter({ hasText: "acme/site" });
    const siteToggle = siteGroup.locator(".session-group-toggle");
    await expect(siteToggle).toHaveAttribute("aria-expanded", "true");
    await siteToggle.click();
    await expect(siteToggle).toHaveAttribute("aria-expanded", "false");
    await expect(siteGroup.locator(".sessions-grid")).toBeHidden();
    await expect(siteGroup).toContainText("2 sessões");
    expect(await page.evaluate(() => localStorage.getItem("harness.collapsedSessionProjects"))).toContain("acme/site");

    await page.reload();
    await expect(page.locator("#sessions .session-group")).toHaveCount(2);
    const reloadedSite = page.locator("#sessions .session-group").filter({ hasText: "acme/site" });
    await expect(reloadedSite.locator(".session-group-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(reloadedSite.locator(".sessions-grid")).toBeHidden();

    await page.locator("#toggle-projects").click();
    await expect(page.locator("#toggle-projects")).toHaveText("Expandir tudo");
    await expect(page.locator("#sessions .sessions-grid:visible")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("harness.collapsedSessionProjects"))).toBe('["https://github.com/acme/api.git","https://github.com/acme/site.git"]');

    await page.locator("#toggle-projects").click();
    await expect(page.locator("#toggle-projects")).toHaveText("Recolher tudo");
    await expect(page.locator("#sessions .sessions-grid:visible")).toHaveCount(2);
  });

  test("conversa: pergunta, markdown rico, mensagem longa, worklog e plano", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const state = createMockState();
    state.history.splice(3, 0, {
      info: { id: "msg-table", role: "assistant", time: { created: Date.now() - 18_000 } },
      parts: [{ type: "text", text: "| Campo | Estado |\n| --- | --- |\n| Autenticação | Aprovada |\n| Testes | Passaram |" }],
    });
    await mockApi(page, state);
    await sessionRoutes(page);
    await page.goto(`/session?id=${SESSION_ID}`);

    // Question card: single choice, answer, and disappears.
    const questions = page.locator("#questions");
    await expect(questions).toContainText("Qual banco devo usar no teste?");
    await questions.getByRole("radio").first().check();
    await questions.getByRole("button", { name: "Responder" }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path.endsWith("/questions/q-1/reply") && JSON.stringify((entry.body as { answers?: unknown }).answers) === JSON.stringify([["Postgres"]]))).toBe(true);
    await expect(questions).toBeHidden();

    // Rich Markdown: copy/fold code and export table.
    const code = page.locator(".md-code").first();
    await expect(code).toContainText("linha12");
    await expect(code).not.toContainText("linha24");
    await code.getByRole("button", { name: "Copiar código" }).click();
    await expect(code.getByRole("button", { name: "Código copiado" })).toBeVisible();
    await expect(code).toContainText("Copiado");
    await code.getByRole("button", { name: "Expandir código (24 linhas)" }).click();
    await expect(code).toContainText("linha24");
    await code.getByRole("button", { name: "Recolher" }).click();
    await expect(code).not.toContainText("linha24");

    const table = page.locator(".md-table-wrap").first();
    await expect(table.getByRole("button", { name: "Markdown" })).toHaveAttribute("aria-pressed", "true");
    await table.getByRole("button", { name: "CSV", exact: true }).click();
    await table.getByRole("button", { name: "Copiar tabela" }).click();
    await expect(table.getByRole("button", { name: "Copiado" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Campo,Estado");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      table.getByRole("button", { name: "Baixar tabela como CSV" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("tabela.csv");

    // Long user message folds and expands.
    const longMessage = page.locator(".user-message-body.is-collapsed").first();
    await expect(longMessage).toBeVisible();
    const expand = page.getByRole("button", { name: "Mostrar mais" }).first();
    await expand.click();
    await expect(page.getByRole("button", { name: "Mostrar menos" }).first()).toBeVisible();
    await page.getByRole("button", { name: "Mostrar menos" }).first().click();

    // Worklog groups consecutive tool calls.
    const worklog = page.locator(".worklog").first();
    await expect(worklog.locator(".worklog-summary")).toContainText("Trabalhou");
    await expect(worklog.locator(".worklog-summary")).toContainText("1 edição · 2 comandos · 1 leitura");
    await worklog.locator(".worklog-summary").click();
    await expect(worklog.locator(".worklog-row")).toHaveCount(4);
    await expect(worklog).toContainText("bun test");

    // Todo panel extracted from todowrite.
    const todos = page.locator("#todo-panel");
    await expect(todos).toContainText("Plano do agente");
    await expect(todos).toContainText("3/5 concluídas");
    await expect(todos).toContainText("Abrir o pull request");
  });

  test("configurações: memórias do agente listar, filtrar, criar, editar e excluir", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await mockApi(page);
    await page.goto("/settings");
    await expect(page.locator("#provider-form")).toBeVisible();
    const section = page.locator("#memories-settings");
    await expect(section).toContainText("Memória do agente");
    await expect(page.locator("#memory-list")).toContainText("Responder em português");
    await expect(page.locator("#memory-list")).toContainText("Site usa Bun + React");

    await page.locator('#memory-scope-filter button[data-memory-scope="repository"]').click();
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(1);
    await expect(page.locator("#memory-list")).toContainText("Site usa Bun + React");
    await page.locator('#memory-scope-filter button[data-memory-scope="all"]').click();
    await page.locator("#memory-search").fill("bun");
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(1);
    await page.locator("#memory-search").fill("");

    await page.locator("#memory-new").click();
    await page.locator("#memory-title").fill("Memória e2e");
    await page.locator("#memory-content").fill("Sempre rodar bun run check antes do push.");
    await page.locator("#memory-save").click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path === "/api/memories" && (entry.body as { title?: string }).title === "Memória e2e")).toBe(true);
    await expect(page.locator("#memory-list")).toContainText("Memória e2e");

    await page.getByRole("button", { name: "Editar Memória e2e" }).click();
    await page.locator("#memory-title").fill("Memória e2e editada");
    await page.locator("#memory-save").click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "PATCH" && entry.path.startsWith("/api/memories/"))).toBe(true);
    await expect(page.locator("#memory-list")).toContainText("Memória e2e editada");

    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Excluir Memória e2e editada" }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "DELETE" && entry.path.startsWith("/api/memories/"))).toBe(true);
    await expect(page.locator("#memory-list")).not.toContainText("Memória e2e editada");
  });
});

test.describe("correções visuais mobile do #46", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("topbar mobile sem título repetido e ações da sessão em uma única barra", async ({ page }) => {
    await mockApi(page, createMockState());
    await sessionRoutes(page);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Visão geral" })).toBeVisible();
    // The topbar names the page; the large heading stays only for screen readers.
    await expect(page.locator(".topbar-current")).toHaveText("Visão geral");
    expect((await page.locator(".page-header").boundingBox())?.height).toBeLessThanOrEqual(1);
    await expect(page.getByRole("heading", { name: "Visão geral" })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await page.goto("/board");
    await expect(page.locator("#board-columns")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Quadro" })).toBeVisible();
    await expect(page.locator(".topbar-current")).toHaveText("Quadro");
    await expect(page.getByRole("heading", { name: "Quadro" })).toHaveCount(1);

    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await expect(page.locator("#questions")).toContainText("Qual banco devo usar no teste?");
    // Secondary actions live in one sheet; the toolbar keeps only the views.
    await expect(page.locator(".session-toolbar .conversation-actions")).toHaveCount(0);
    await expect(page.locator("#session-menu")).toBeHidden();
    await page.locator("#session-menu-toggle").click();
    await expect(page.locator("#session-menu .conversation-actions")).toBeVisible();
    await expect(page.locator("#session-menu #conversation-view-mode")).toBeVisible();
    await page.locator("#inspector-toggle").click();
    await expect(page.locator("#session-menu")).toBeHidden();
    await expect(page.locator("#inspector")).toBeVisible();
    expect(await page.locator(".session-toolbar").evaluate(element => element.getBoundingClientRect().height)).toBeLessThanOrEqual(64);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await page.goto("/mobile");
    await expect(page.locator("#mobile-questions")).toContainText("Qual banco devo usar no teste?");
  });
});
