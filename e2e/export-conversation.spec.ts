import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

async function sessionRoutes(page: Page) {
  await page.route(/\/api\/sessions\/[^/]+\/diff(?:\?.*)?$/, route => route.fulfill({ status: 200, json: { branch: "", status: "", stat: "", files: [], untracked: [] } }));
  await page.route(/\/api\/sessions\/[^/]+\/validation$/, route => route.fulfill({ status: 200, json: { baseline: null, validation: null } }));
  await page.route(/\/api\/sessions\/[^/]+\/turns$/, route => route.fulfill({ status: 200, json: { turns: [] } }));
  await page.route("**/api/lanes", route => route.fulfill({ status: 200, json: { enabled: false, status: { repos: [] } } }));
}

test.describe("exportar conversa em Markdown", () => {
  test("prévia, inclusão de ferramentas, cópia e download .md", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApi(page, createMockState());
    await sessionRoutes(page);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("O login falha depois de recarregar a página.");

    const menu = page.locator("#session-menu-toggle");
    const trigger = page.locator("#export-conversation");
    await menu.click();
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-label", "Exportar conversa em Markdown");
    await trigger.click();

    const dialog = page.locator("#export-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator(".export-dialog")).toContainText("Revise o Markdown de 5 mensagens");
    await expect(page.locator("#export-filename")).toContainText("corrigir-bug-de-login.md");

    const preview = page.locator("#export-preview");
    const initial = await preview.inputValue();
    expect(initial).toContain("# Corrigir bug de login");
    expect(initial).toContain("- Repositório: acme/site");
    expect(initial).toContain("- Branch: `harness/11111111`");
    expect(initial).toContain("## Você ·");
    expect(initial).toContain("O login falha depois de recarregar a página.");
    expect(initial).toContain("**Qual é o erro?** Envie os passos para reproduzir.");
    expect(initial).not.toContain("Atividade de ferramentas");
    expect(initial).not.toContain("bun test");

    await page.locator("#export-include-tools").check();
    const withTools = await preview.inputValue();
    expect(withTools).toContain("### Atividade de ferramentas");
    expect(withTools).toContain("- **Comando**: `bun test`");
    expect(withTools).toContain("- **Leitura**: `src/session.ts`");
    expect(withTools).not.toContain("todo");

    await page.locator("#export-copy").click();
    await expect(page.locator("#export-status")).toHaveText("Markdown copiado.");
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(withTools);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#export-download").click(),
    ]);
    expect(download.suggestedFilename()).toBe("corrigir-bug-de-login.md");
    const path = await download.path();
    expect(path).toBeTruthy();
    const content = await readFile(path!, "utf8");
    expect(content).toBe(withTools);

    await page.locator("#export-cancel").click();
    await expect(dialog).toBeHidden();

    await menu.click();
    await trigger.click();
    await expect(page.locator("#export-include-tools")).not.toBeChecked();
    await expect(page.locator("#export-preview")).not.toHaveValue(withTools);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("funciona em sessão parada e sem mensagens de texto", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = createMockState();
    state.history = [];
    state.questions = [];
    state.permissions = [];
    state.working = false;
    await mockApi(page, state);
    await sessionRoutes(page);
    await page.route(`**/api/sessions/${SESSION_ID}/artifacts`, route => route.fulfill({ status: 200, json: { artifacts: [] } }));
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#state-text")).toHaveText("Agente ocioso");

    await page.locator("#session-menu-toggle").click();
    await page.locator("#export-conversation").click();
    await expect(page.locator("#export-preview")).toHaveValue(/_Nenhuma mensagem de texto nesta conversa\._/);
    await page.locator("#export-cancel").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
