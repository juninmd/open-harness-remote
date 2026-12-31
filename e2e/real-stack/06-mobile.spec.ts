import { authenticate, axeViolations, expect, horizontalOverflow, setTheme, state, test } from "./fixtures";

test.describe("real-stack mobile 390x844 (dark and light)", () => {
  test.afterAll(async () => {
    await setTheme("alice", "dark");
  });

  for (const theme of ["dark", "light"] as const) {
    test(`mobile(${theme}): dashboard, drawer and session artifacts without overflow, with axe AA and 44px targets`, async ({ page }) => {
      const s = state();
      await page.setViewportSize({ width: 390, height: 844 });
      await setTheme("alice", theme);
      await authenticate(page, "alice");
      await page.goto("/");
      await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
      await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme, { timeout: 8_000 });
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      if (theme === "dark") expect(background).not.toMatch(/rgb\(245/);
      else expect(background).toMatch(/rgb\(245/);

      await page.locator(".topbar-menu").click();
      await page.locator(".app-sidebar.is-open").waitFor({ timeout: 5_000 });
      await expect(page.locator(".app-sidebar.is-open .brand-mark svg")).toBeVisible();
      await expect(page.locator(".app-sidebar.is-open .sidebar-session")).toHaveCount(3);
      await page.locator(".sidebar-close").click();
      await expect(page.locator(".app-sidebar.is-open")).toHaveCount(0);

      await page.goto(`/session?id=${s.ids.aliceRunning}`);
      await expect(page.locator("#messages")).toContainText("Qual é o erro?");
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await page.locator("#session-menu-toggle").click();
      await expect(page.locator("#conversation-view-mode")).toBeVisible();
      await page.locator("#session-menu header button").click();

      await page.locator("#artifacts-mode").click();
      await page.locator("#artifact-pane").waitFor({ timeout: 8_000 });
      await page.locator("#artifact-list").waitFor({ timeout: 5_000 });
      await page.locator('#artifact-list [data-artifact-slug="dashboard-login"] .artifact-card-button').click();
      await page.locator("#artifact-frame").waitFor({ timeout: 8_000 });
      const content = page.frameLocator("#artifact-frame");
      await expect(content.locator("h1")).toContainText("Painel de login");
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      for (const selector of [
        "#artifact-close",
        "#artifact-tab-code",
        "#artifact-copy",
        "#artifact-download",
        "#artifact-fullscreen",
        '#artifact-pane [data-artifact-version="1"]',
      ]) {
        const box = await page.locator(selector).first().boundingBox();
        expect(box?.height ?? 0, `${selector} height`).toBeGreaterThanOrEqual(44);
      }
      expect(await axeViolations(page)).toEqual([]);
      if (process.env.HARNESS_EVIDENCE_DIR) {
        await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/real-stack-mobile-${theme}.png` });
      }
      await page.locator("#artifact-close").click();
    });
  }
});
