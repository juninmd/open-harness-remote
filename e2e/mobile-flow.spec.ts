import { expect, test } from "@playwright/test";
import { mockApi, SESSION_ID } from "./fixtures";

test.describe("fluxo mobile do Harness Remote", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("lista sessões, abre a conversa, aprova, sugere skill e envia prompt sem overflow", async ({ page }) => {
    const state = await mockApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Visão geral" })).toBeVisible();
    await expect(page.locator("#sessions")).toContainText("Corrigir bug de login");
    await expect(page.locator("#sessions")).toContainText("Atualizar documentação");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await page.locator("#sessions").getByRole("link", { name: /Corrigir bug de login/ }).click();
    await expect(page).toHaveURL(new RegExp(`/session\\?id=${SESSION_ID}`));
    await expect(page.locator("#title")).toHaveText("Corrigir bug de login");
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await expect(page.locator("#approvals")).toContainText("Autorização necessária");

    await page.locator("#approvals").getByRole("button", { name: "Permitir uma vez" }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path.endsWith("/permissions/perm-1"))).toBe(true);
    await expect(page.locator("#approvals")).toBeHidden();

    await page.locator("#prompt").fill("Ajuste o design frontend com acessibilidade e rode os testes");
    const suggestions = page.locator("#skill-suggestions");
    await expect(suggestions).toContainText("@frontend-design");
    await expect(suggestions).toContainText("combina com o texto");
    await suggestions.getByRole("button", { name: /@frontend-design/ }).click();
    await expect(page.locator("#prompt")).toHaveValue(/@frontend-design/);

    await page.locator("#prompt").fill("Rode os testes de novo e me diga o resultado");
    await page.locator("#send").click();
    // The agent is still working: the message waits in the queue and goes out when the turn ends.
    await expect(page.locator("#message-queue")).toContainText("Rode os testes de novo");
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path === `/api/sessions/${SESSION_ID}/prompt`)).toBe(false);
    await expect(page.locator("#prompt")).toHaveValue("");
    state.working = false;
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST" && entry.path === `/api/sessions/${SESSION_ID}/prompt`), { timeout: 6_000 }).toBe(true);
    await expect(page.locator("#messages")).toContainText("Recebido. Vou continuar a investigação.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });

  test("distingue sem internet do servidor indisponível e controla o convite de instalação", async ({ page, context }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Visão geral" })).toBeVisible();

    await context.setOffline(true);
    await expect(page.locator("#connection-notice")).toContainText("Sem internet neste aparelho");
    await context.setOffline(false);
    await expect(page.locator("#connection-notice")).toHaveCount(0);

    await page.evaluate(() => {
      const event = new Event("beforeinstallprompt") as Event & {
        prompt(): Promise<void>;
        userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
      };
      event.prompt = async () => { (window as unknown as { __installPrompted?: boolean }).__installPrompted = true; };
      event.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(event);
    });
    await expect(page.locator("#pwa-install-bar")).toContainText("Instale o Harness Remote");
    await page.locator("#pwa-install-dismiss").click();
    await expect(page.locator("#pwa-install-bar")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Visão geral" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("harness.pwa-install-dismissed"))).toBe("1");
  });
});
