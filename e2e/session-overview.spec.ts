import { expect, test } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await mockApi(page, createMockState());
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toBeVisible();
});

async function openOverview(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Mais ações da sessão" }).click();
  await page.locator("#inspector-toggle").click();
}

test("the overview fills the phone and keeps the plan and criteria draft across tabs", async ({ page }) => {
  await openOverview(page);
  const overview = page.locator("#inspector");
  expect((await overview.boundingBox())?.width).toBe(390);
  await expect(overview.locator("#todo-panel")).toBeVisible();
  const criteria = page.locator("#acceptance-criteria-input");
  await expect(criteria).toBeEnabled();
  await criteria.fill("- [ ] rascunho");
  await page.getByRole("tab", { name: "Atividade" }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Biblioteca" })).toBeFocused();
  await expect(criteria).toBeHidden();
  await page.getByRole("tab", { name: "Atividade" }).click();
  await expect(criteria).toHaveValue("- [ ] rascunho");
});

test("an artifact opens from the library and closes the overview", async ({ page }) => {
  await openOverview(page);
  await page.getByRole("tab", { name: "Biblioteca" }).click();
  await page.locator("#inspector").getByRole("button", { name: /Painel de login/ }).click();
  await expect(page.locator("#inspector")).toBeHidden();
  await expect(page.locator("#artifact-pane")).toBeVisible();
});

test("the model chip lands on the details tab", async ({ page }) => {
  // Below 620px the chip gives way to the composer's model picker.
  await page.setViewportSize({ width: 700, height: 900 });
  await page.getByRole("button", { name: "Mais ações da sessão" }).click();
  await page.locator("#model-chip").click();
  await expect(page.getByRole("tab", { name: "Detalhes" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#inspector-model")).toBeVisible();
});
