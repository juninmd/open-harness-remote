import { expect, test, type Page } from "@playwright/test";
import { mockApi, SESSION_ID, STOPPED_SESSION_ID } from "./fixtures";

const ITEMS = [
  {
    id: `session_error:${SESSION_ID}`,
    type: "session_error",
    severity: "critical",
    title: "Falha no pod",
    description: "Pod não subiu (acme/site)",
    sessionId: SESSION_ID,
    repository: "https://github.com/acme/site.git",
    createdAt: "2026-12-17T12:00:00Z",
    actionLabel: "Abrir sessão",
  },
  {
    id: `session_waiting:${STOPPED_SESSION_ID}`,
    type: "session_waiting",
    severity: "warning",
    title: "Atualizar documentação",
    description: "Sessão parada aguardando você em acme/site.",
    sessionId: STOPPED_SESSION_ID,
    repository: "https://github.com/acme/site.git",
    createdAt: "2026-12-17T11:00:00Z",
    actionLabel: "Retomar",
  },
  {
    id: "pr_review:33333333-3333-4333-8333-333333333333",
    type: "pr_review",
    severity: "success",
    title: "Revisar login",
    description: "PR #9 pronto para revisão em acme/site.",
    sessionId: null,
    repository: "https://github.com/acme/site.git",
    createdAt: "2026-12-17T10:00:00Z",
    actionLabel: "Revisar PR",
  },
  {
    id: "session_running:44444444-4444-4444-8444-444444444444",
    type: "session_running",
    severity: "info",
    title: "Corrigir bug de login",
    description: "Execução ativa em acme/api.",
    sessionId: null,
    repository: "https://github.com/acme/api.git",
    createdAt: "2026-12-17T09:00:00Z",
    actionLabel: "Abrir sessão",
  },
];

async function openInbox(page: Page) {
  await mockApi(page);
  await page.route("**/api/inbox", route => route.fulfill({ status: 200, json: ITEMS }));
  await page.goto("/inbox");
  await expect(page.locator("#inbox-list")).toContainText("Falha no pod");
}

test.describe("triagem do inbox", () => {
  test("busca, filtra por gravidade, dispensa e restaura sinais persistindo no navegador", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openInbox(page);
    await expect(page.locator("#inbox-status")).toContainText("4 sinais");
    await expect(page.locator("#inbox-filters")).toContainText("Críticos 1");
    await expect(page.locator("#inbox-filters")).toContainText("Revisão 1");

    await page.locator("#inbox-search").fill("login");
    await expect(page.locator("#inbox-list .inbox-item")).toHaveCount(2);
    await expect(page.locator("#inbox-list")).toContainText("Revisar login");
    await expect(page.locator("#inbox-list")).not.toContainText("Falha no pod");

    await page.locator("#inbox-search").fill("documentacao");
    await expect(page.locator("#inbox-list .inbox-item")).toHaveCount(1);
    await expect(page.locator("#inbox-list")).toContainText("Atualizar documentação");
    await page.locator("#inbox-search").fill("");

    await page.locator("#inbox-filters button", { hasText: "Críticos" }).click();
    await expect(page.locator("#inbox-list .inbox-item")).toHaveCount(1);
    await page.locator("#inbox-filters button", { hasText: "Todos" }).click();

    await page.getByRole("button", { name: "Dispensar Falha no pod" }).click();
    await expect(page.locator("#inbox-list")).not.toContainText("Falha no pod");
    await expect(page.locator("#inbox-status")).toContainText("3 sinais");
    await expect(page.locator("#inbox-status")).toContainText("1 dispensado oculto");
    const stored = await page.evaluate(() => localStorage.getItem("harness.inboxDismissed"));
    expect(JSON.parse(stored ?? "[]")).toEqual([`session_error:${SESSION_ID}`]);

    await page.reload();
    await expect(page.locator("#inbox-list")).toContainText("Revisar login");
    await expect(page.locator("#inbox-list")).not.toContainText("Falha no pod");
    await page.locator("#inbox-show-dismissed").click();
    await expect(page.locator("#inbox-list")).toContainText("Falha no pod");
    await expect(page.locator("#inbox-list .inbox-item.is-dismissed")).toHaveCount(1);
    await expect(page.locator("#inbox-list .inbox-item.is-dismissed")).toContainText("Dispensado");

    await page.getByRole("button", { name: "Restaurar Falha no pod" }).click();
    await expect(page.locator("#inbox-status")).toContainText("Sinal restaurado.");
    expect(await page.evaluate(() => localStorage.getItem("harness.inboxDismissed"))).toBe("[]");
    await expect(page.locator("#inbox-list .inbox-item.is-dismissed")).toHaveCount(0);
    await expect(page.locator("#inbox-list")).toContainText("Falha no pod");
    await expect(page.locator("#inbox-show-dismissed")).toHaveCount(0);

    await page.locator("#inbox-filters button", { hasText: "Revisão" }).click();
    await expect(page.locator("#inbox-list .inbox-item")).toHaveCount(1);
    await expect(page.locator("#inbox-list")).toContainText("Revisar login");
    await page.locator("#inbox-search").fill("inexistente");
    await expect(page.locator("#inbox-empty")).toContainText("Nenhum sinal combina com os filtros");
  });

  test("cabe no celular sem overflow horizontal e mantém os botões de ação alcançáveis", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openInbox(page);
    await expect(page.locator("#inbox-filters")).toBeVisible();
    await expect(page.locator("#inbox-search")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const action = page.getByRole("button", { name: "Dispensar Falha no pod" });
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
