import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

const OUT = join(process.cwd(), "test-results", "token-budget");

test.use({ deviceScaleFactor: 2 });

test("limite diário de tokens: definir, pausar e liberar mais hoje", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await mockApi(page);
  await page.goto("/settings#token-budget-settings");
  const card = page.locator("#token-budget-settings");
  const status = page.locator("#token-budget-status");
  await expect(status).toContainText("Sem limite");

  await page.getByLabel("Tokens por dia").fill("2.000.000");
  await page.getByLabel("Tokens por dia").press("Enter");
  await expect(status).toContainText("Automações pausadas");
  await expect(card.getByRole("progressbar")).toHaveAccessibleName("Uso de hoje: 107% do limite");
  await card.screenshot({ path: join(OUT, "pausado.png") });

  await page.getByRole("button", { name: "Liberar +50% hoje" }).click();
  await expect(status).toContainText("Automações liberadas");
  await expect(card).toContainText("2.140.000 de 3.000.000 (71%)");
  await card.screenshot({ path: join(OUT, "liberado.png") });

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await card.screenshot({ path: join(OUT, "celular.png") });

  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: string) => Promise<{ violations: { id: string }[] }> } }).axe;
    return (await axe.run("#token-budget-settings")).violations.map(item => item.id);
  });
  expect(violations).toEqual([]);
});
