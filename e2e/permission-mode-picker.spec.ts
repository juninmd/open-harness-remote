import { expect, test } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

async function openSession(page: import("@playwright/test").Page, mode: "default" | "ask" | "auto" | "readonly" | "full") {
  const state = createMockState();
  state.permissionMode = mode;
  await mockApi(page, state);
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toContainText("Qual é o erro?");
  await expect(page.locator("#permission-picker")).toBeVisible();
  return state;
}

test.describe("seletor de modo de permissão no composer", () => {
  test("mostra o modo configurado e persiste trocas para Automático e YOLO", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openSession(page, "ask");

    const picker = page.locator("#permission-picker");
    await expect(picker).toContainText("Assistida");
    await expect(page.locator("#inspector")).toContainText("Assistida (pedir aprovação)");

    await picker.click();
    await expect(page.locator("#permission-sheet")).toBeVisible();
    await expect(page.locator("#permission-sheet .permission-option").filter({ hasText: "Assistida (pedir aprovação)" })).toHaveAttribute("aria-pressed", "true");

    await page.locator("#permission-sheet .permission-option").filter({ hasText: "Automático (classificador)" }).click();
    await expect.poll(() => state.mutations.find(entry => entry.path === "/api/settings/providers" && entry.method === "POST")).toEqual({
      method: "POST",
      path: "/api/settings/providers",
      body: { permissionMode: "auto" },
    });
    await expect(picker).toContainText("Auto");
    await expect(page.locator("#inspector")).toContainText("Automático (classificador)");

    await picker.click();
    await page.locator("#permission-sheet .permission-option").filter({ hasText: "Acesso total (YOLO)" }).click();
    await expect(page.locator("#permission-yolo-confirm")).toBeVisible();
    await page.getByRole("button", { name: "Confirmar YOLO" }).click();
    await expect.poll(() => state.mutations.filter(entry => entry.path === "/api/settings/providers" && entry.method === "POST").at(-1)).toEqual({
      method: "POST",
      path: "/api/settings/providers",
      body: { permissionMode: "full" },
    });
    await expect(picker).toContainText("YOLO");
    await expect(page.locator("#inspector")).toContainText("Acesso total (YOLO)");
  });

  test("reverte o chip e mostra erro quando a troca falha", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openSession(page, "ask");
    await page.route("**/api/settings/providers", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      state.mutations.push({ method: "POST", path: "/api/settings/providers", body: route.request().postDataJSON() });
      await route.fulfill({ status: 500, json: { error: "Falha ao salvar o modo de permissão." } });
    });

    await page.locator("#permission-picker").click();
    await page.locator("#permission-sheet .permission-option").filter({ hasText: "Automático (classificador)" }).click();
    await expect(page.locator("#error")).toBeVisible();
    await expect(page.locator("#error")).toContainText("Falha ao salvar o modo de permissão.");
    await expect(page.locator("#permission-picker")).toContainText("Assistida");
    await expect(page.locator("#inspector")).toContainText("Assistida (pedir aprovação)");
  });

  test("funciona no celular sem overflow horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = await openSession(page, "default");
    await expect(page.locator("#permission-picker")).toContainText("Padrão");

    await page.locator("#permission-picker").click();
    await expect(page.locator("#permission-sheet")).toBeVisible();
    await page.locator("#permission-sheet .permission-option").filter({ hasText: "Assistida (pedir aprovação)" }).click();
    await expect.poll(() => state.mutations.find(entry => entry.path === "/api/settings/providers" && entry.method === "POST")).toMatchObject({
      body: { permissionMode: "ask" },
    });
    await expect(page.locator("#permission-picker")).toContainText("Assistida");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
