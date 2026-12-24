import { expect, test } from "@playwright/test";
import { createMockState, mockApi } from "./fixtures";

test.describe("tema automático pelo sistema", () => {
  test("segue prefers-color-scheme, reage ao vivo e salva a preferência auto", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    const state = createMockState();
    state.appTheme = "dark";
    await mockApi(page, state);

    await page.goto("/settings");
    await expect(page.locator("#provider-form")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-skin", "dark");

    // An explicit skin ignores the system setting.
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-skin", "dark");
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");

    await page.locator("#app-theme").click();
    await page.getByRole("option", { name: "Sistema (automático)" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-skin", "light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "auto");
    expect(await page.evaluate(() => localStorage.getItem("harness-appearance"))).toBe(JSON.stringify("auto"));

    // The system changing while the app is open repaints without a reload.
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-skin", "dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.locator("#save").click();
    await expect.poll(() => state.mutations.some(item => item.path === "/api/settings/providers" && (item.body as { appTheme?: string })?.appTheme === "auto")).toBe(true);
    await expect(page.locator("#error")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });

  test("restaura auto antes da pintura em sessão nova", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("harness-appearance", JSON.stringify("auto")));
    await page.emulateMedia({ colorScheme: "light" });
    const state = createMockState();
    state.appTheme = "auto";
    await mockApi(page, state);
    await page.goto("/");
    await expect(page.locator("#sessions")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-skin", "light");
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "auto");
  });
});
