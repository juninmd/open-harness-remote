import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID, type MockApiState } from "./fixtures";

const SECRET_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_RUNNING_ID = "44444444-4444-4444-8444-444444444444";

async function inboxState(page: Page): Promise<MockApiState> {
  const state = createMockState();
  state.permissions = [];
  state.secretRequests = [{
    id: SECRET_ID,
    name: "STRIPE_API_KEY",
    reason: "Consultar cobranças de teste no ambiente de staging",
    requestedAt: new Date().toISOString(),
    replaces: false,
  }];
  state.sessions.push({
    id: OTHER_RUNNING_ID,
    title: "Outra execução ativa",
    state: "running",
    pod_uid: "pod-uid-2",
    last_error: null,
    repository_url: "https://github.com/acme/site.git",
    last_activity_at: new Date().toISOString(),
  });
  await mockApi(page, state);
  return state;
}

test.describe("perguntas e pedidos de segredo no inbox", () => {
  test("mostra pergunta e segredo no topo, filtra, busca e mantém o segredo fora do inbox", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await inboxState(page);
    await page.goto("/inbox");

    const items = page.locator("#inbox-list .inbox-item");
    const question = page.locator('#inbox-list .inbox-item[data-type="question"]');
    const secret = page.locator('#inbox-list .inbox-item[data-type="secret_request"]');

    await expect(question).toBeVisible();
    await expect(secret).toBeVisible();
    await expect(items.nth(0)).toHaveAttribute("data-type", "question");
    await expect(items.nth(1)).toHaveAttribute("data-type", "secret_request");
    await expect(items.filter({ hasText: "Outra execução ativa" })).toHaveAttribute("data-type", "session_running");

    await expect(question).toContainText("Pergunta pendente");
    await expect(question).toContainText("O agente tem uma pergunta");
    await expect(question).toContainText("Qual banco devo usar no teste?");
    await expect(question).toContainText("Corrigir bug de login");
    await expect(question.getByRole("link", { name: "Responder" })).toHaveAttribute("href", `/session?id=${SESSION_ID}`);
    await expect(question.getByRole("button", { name: /Dispensar/ })).toHaveCount(0);

    await expect(secret).toContainText("Segredo pendente");
    await expect(secret).toContainText("Segredo solicitado · STRIPE_API_KEY");
    await expect(secret).toContainText("Consultar cobranças de teste no ambiente de staging");
    await expect(secret.getByRole("link", { name: "Responder segredo" })).toHaveAttribute("href", `/session?id=${SESSION_ID}`);
    await expect(secret.getByRole("button", { name: /Dispensar/ })).toHaveCount(0);
    await expect(secret.locator("input")).toHaveCount(0);

    await page.locator("#inbox-filters button", { hasText: "Críticos" }).click();
    await expect(question).toBeVisible();
    await expect(secret).toBeVisible();
    await expect(items.filter({ hasText: "Outra execução ativa" })).toHaveCount(0);
    await page.locator("#inbox-filters button", { hasText: "Todos" }).click();

    await page.locator("#inbox-search").fill("banco");
    await expect(question).toBeVisible();
    await expect(secret).toHaveCount(0);
    await page.locator("#inbox-search").fill("cobrancas");
    await expect(secret).toBeVisible();
    await expect(question).toHaveCount(0);
    await page.locator("#inbox-search").fill("");
    await expect(question).toBeVisible();
  });

  test("cabe no celular sem overflow e mantém os botões de resposta com alvo de toque", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await inboxState(page);
    await page.goto("/inbox");
    const question = page.locator('#inbox-list .inbox-item[data-type="question"]');
    const secret = page.locator('#inbox-list .inbox-item[data-type="secret_request"]');
    await expect(question).toBeVisible();
    await expect(secret).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    for (const link of [
      question.getByRole("link", { name: "Responder" }),
      secret.getByRole("link", { name: "Responder segredo" }),
    ]) {
      await expect(link).toBeVisible();
      const box = await link.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});
