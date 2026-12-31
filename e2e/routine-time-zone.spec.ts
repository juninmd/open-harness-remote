import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test.use({ timezoneId: "America/Sao_Paulo", viewport: { width: 390, height: 844 } });

test("fuso da rotina: a nova usa o da pessoa e a antiga muda só com um clique", async ({ page }) => {
  const state = await mockApi(page);
  state.routines[0]!.timeZone = null;
  await page.goto("/settings#routines-settings");
  const old = page.locator(`[data-routine-id="${state.routines[0]!.id}"]`);
  await expect(old).toContainText("no fuso do servidor");
  await expect(page.locator(".routine-time-zone")).toHaveCount(1);

  await old.getByRole("button", { name: "Usar o meu fuso (America/Sao_Paulo)" }).click();
  await expect(page.locator("#routines-status")).toContainText("agora segue o seu fuso");
  await expect(old).toContainText("no fuso America/Sao_Paulo");
  await expect(page.locator(".routine-time-zone")).toHaveCount(0);

  await page.locator("#routine-repository").click();
  await page.getByRole("listbox").getByRole("option").first().click();
  await page.locator("#routine-title").fill("Diária");
  await page.locator("#routine-cron").fill("0 9 * * *");
  await page.locator("#routine-prompt").fill("Trabalhe");
  const request = page.waitForRequest(item => item.url().endsWith("/api/routines") && item.method() === "POST");
  await page.locator("#routine-save").click();
  expect((await request).postDataJSON()).toMatchObject({ cronExpression: "0 9 * * *", timeZone: "America/Sao_Paulo" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
