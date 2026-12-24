import { authenticate, expect, state, test } from "./fixtures";

test.describe("real-stack desktop shell: sidebar, grouping, palette and shortcuts", () => {
  test("alice dashboard lists only her sessions with recent sidebar, logo and repo grouping controls", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await expect(page.locator("#sessions .session-card")).toHaveCount(3);
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("Sessão do Bob");
    await expect(page.locator("#sidebar-sessions-title")).toContainText("Sessões recentes");
    await expect(page.locator(".sidebar-session")).toHaveCount(3);
    const recentText = await page.locator(".sidebar-session-list").innerText();
    expect(recentText).toContain("Corrigir bug de login");
    expect(recentText).toContain("acme/site");
    expect(recentText).not.toContain("Sessão do Bob");
    await expect(page.locator(".brand-mark svg").first()).toBeVisible();
    await expect(page.locator("#repo-filter")).toBeVisible();
    await expect(page.locator("#group-by-repo")).toBeVisible();
  });

  test("grouping by repository creates 2 groups and persists across reload", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await page.locator("#group-by-repo").click();
    await page.locator("#sessions .session-group").first().waitFor({ timeout: 5_000 });
    await expect(page.locator("#sessions .session-group")).toHaveCount(2);
    const headings = await page.locator("#sessions .session-group-head").allInnerTexts();
    expect(headings.some(heading => heading.includes("acme/site"))).toBe(true);
    expect(headings.some(heading => heading.includes("acme/api"))).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("harness.groupSessionsByRepo"))).toBe("true");
    await page.reload();
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await expect(page.locator("#group-by-repo")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#sessions .session-group")).toHaveCount(2);
  });

  test("command palette searches sessions by title and navigates with Enter", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await page.keyboard.press("Control+k");
    await page.locator("#command-palette").waitFor({ timeout: 5_000 });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Buscar na paleta de comandos");
    await page.getByLabel("Buscar na paleta de comandos").fill("documentação");
    await page.locator("#command-palette .palette-session", { hasText: "Atualizar documentação" }).first().waitFor({ timeout: 5_000 });
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/session\?id=/, { timeout: 8_000 });
    expect(page.url()).toContain(state().ids.aliceStopped);
  });

  test("Ctrl+/ opens the shortcuts dialog and Escape closes it", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await page.keyboard.press("Control+/");
    const dialog = page.locator("#shortcuts-dialog");
    await dialog.waitFor({ timeout: 5_000 });
    await expect(dialog).toContainText("Atalhos de teclado");
    await expect(dialog).toContainText("Paleta de comandos");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("sidebar recent session opens the live conversation", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/");
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await page.locator(".sidebar-session", { hasText: "Corrigir bug de login" }).click();
    await page.locator("#messages").waitFor({ timeout: 10_000 });
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    expect(page.url()).toContain(state().ids.aliceRunning);
  });
});
