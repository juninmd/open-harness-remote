import { authenticate, expect, state, test } from "./fixtures";

test.describe("real-stack UI isolation between owners", () => {
  test("bob sees only his session and opening alice's URL shows an error without leaking messages", async ({ page }) => {
    const s = state();
    await authenticate(page, "bob", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    const dashboard = await page.locator("body").innerText();
    expect(dashboard).toContain("Sessão do Bob");
    expect(dashboard).not.toContain("Corrigir bug de login");
    expect(dashboard).not.toContain("Atualizar documentação");

    await page.goto(`/session?id=${s.ids.aliceRunning}`);
    await expect(page.locator("body")).toContainText("Sessão não encontrada ou sem autorização", { timeout: 10_000 });
    const body = await page.locator("body").innerText();
    expect(body).not.toContain("Qual é o erro?");
    expect(body).not.toContain("O login falha depois de recarregar a página");
  });
});
