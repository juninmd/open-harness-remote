import { authenticate, axeViolations, chooseCombobox, expect, smallTextCount, test } from "./fixtures";

test.describe("real-stack settings: routines, CI metrics/goals, memories, themes and auto mode", () => {
  test("routines list and maintenance recipes fill the form without saving", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/settings");
    await page.locator("#workspace-settings").waitFor({ timeout: 10_000 });
    await page.locator("#routines-list [data-routine-id]").first().waitFor({ timeout: 10_000 });
    await expect(page.locator("#memories-settings")).toHaveCount(1);
    await expect(page.locator("#goals-settings")).toHaveCount(1);
    await expect(page.locator("#routines-settings")).toHaveCount(1);
    await expect(page.locator("#routines-list [data-routine-id]")).toHaveCount(2);
    await expect(page.locator("#routine-templates-list article")).toHaveCount(5);
    const routinesText = await page.locator("#routines-settings").innerText();
    expect(routinesText).toContain("Higiene de dependências e segurança");
    expect(routinesText).not.toContain("Rotina do Bob");
    expect(routinesText).toContain("Receitas de manutenção");
    await page.locator("#routine-templates-list article").first().getByRole("button", { name: "Usar receita" }).click();
    await expect(page.locator("#routine-title")).toHaveValue("Limpeza de código morto");
    await expect(page.locator("#routine-cron")).toHaveValue("0 8 * * 1");
    await expect(page.locator("#routines-status")).toContainText("Receita");
    await expect(page.locator("#routines-list [data-routine-id]")).toHaveCount(2);
  });

  test("CI metrics show p50/p90/success/trend cards, switch 7/30 days and goals create/delete", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/settings");
    await page.locator("#goal-list .ci-goal-item").first().waitFor({ timeout: 10_000 });
    const cards = page.locator("#goals-settings .ci-metric-card");
    await expect(cards).toHaveCount(4);
    const cardTexts = await cards.allInnerTexts();
    expect(cardTexts[0]).toContain("p50");
    expect(cardTexts[0]).not.toContain("—");
    expect(cardTexts[1]).toContain("p90");
    expect(cardTexts[1]).not.toContain("—");
    await expect(page.locator("#goal-list .ci-goal-item")).toHaveCount(2);
    const goalsText = await page.locator("#goals-settings").innerText();
    expect(goalsText).toContain("Meta atingida");
    expect(goalsText).toContain("Meta não atingida");
    await page.locator("#ci-window-30").click();
    await expect(page.locator("#ci-window-30")).toHaveAttribute("aria-pressed", "true");
    await expect(cards.first()).toContainText("30 dias");
    await page.locator("#goal-repository").fill("acme/ui");
    await page.locator("#goal-target").fill("5");
    await page.locator("#goal-create").click();
    await expect(page.locator("#goal-status")).toContainText("Meta criada.", { timeout: 8_000 });
    await expect(page.locator("#goal-list .ci-goal-item")).toHaveCount(3);
    await expect(page.locator("#goal-list")).toContainText("acme/ui");
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#goal-list .ci-goal-item", { hasText: "acme/ui" }).getByRole("button", { name: "Excluir" }).click();
    await expect(page.locator("#goal-list .ci-goal-item")).toHaveCount(2);
  });

  test("memories list, search, create and delete work through the UI", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/settings");
    await page.locator("#memory-list .memory-item").first().waitFor({ timeout: 10_000 });
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(4);
    await page.locator("#memory-search").fill("Bun");
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(1);
    await expect(page.locator("#memory-list")).toContainText("Bun + React");
    await page.locator("#memory-search").fill("");
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(4);
    await page.locator("#memory-new").click();
    await page.locator("#memory-title").fill("Memória QA UI");
    await page.locator("#memory-content").fill("Conteúdo criado na interface durante a homologação.");
    await page.locator("#memory-save").click();
    await expect(page.locator("#memory-list")).toContainText("Memória QA UI", { timeout: 8_000 });
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(5);
    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Excluir Memória QA UI" }).click();
    await expect(page.locator("#memory-list .memory-item")).toHaveCount(4);
  });

  test("theme palette persists across reload and auto mode opt-in shows fail-closed explanation", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/settings");
    await page.locator("#workspace-settings").waitFor({ timeout: 10_000 });
    expect((await page.evaluate(() => [document.documentElement.dataset.skin, document.documentElement.dataset.theme])).join(",")).toBe("dark,dark");

    await chooseCombobox(page, "app-theme", "Clara");
    await expect.poll(async () => page.evaluate(() => document.documentElement.dataset.skin)).toBe("light");
    const light = await page.evaluate(() => ({
      skin: document.documentElement.dataset.skin,
      theme: document.documentElement.dataset.theme,
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    expect(light.theme).toBe("light");
    expect(light.bg).toMatch(/rgb\(24[0-9], 24[0-9], 237\)|rgb\(24[0-9], 24[0-9], 23[0-9]\)/);
    if (process.env.HARNESS_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/real-stack-settings-light.png` });
    }
    await page.locator("#save").click();
    await expect(page.locator("#save")).toBeEnabled({ timeout: 8_000 });
    await page.reload();
    await page.locator("#workspace-settings").waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light", null, { timeout: 8_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.skin)).toBe("light");
    await chooseCombobox(page, "app-theme", "Escura");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 8_000 });
    await page.locator("#save").click();
    await expect(page.locator("#save")).toBeEnabled({ timeout: 8_000 });

    await chooseCombobox(page, "permission-mode", "Automático (classificador)");
    await expect(page.locator("#auto-mode-settings")).toBeVisible();
    await expect(page.locator("#auto-mode-help")).toContainText("fail-closed");
    await expect(page.locator("#auto-permission-model")).toBeVisible();
    await page.locator("#save").click();
    await expect.poll(async () => page.evaluate(async () => {
      const response = await fetch("/api/settings/providers");
      return (await response.json() as { permissionMode?: string }).permissionMode;
    }), { timeout: 8_000 }).toBe("auto");
  });

  test("settings page has 13px typography floor and no axe AA violations", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto("/settings");
    await page.locator("#workspace-settings").waitFor({ timeout: 10_000 });
    const small = await smallTextCount(page);
    expect(small.count, JSON.stringify(small.sample)).toBe(0);
    expect(await axeViolations(page)).toEqual([]);
  });
});
