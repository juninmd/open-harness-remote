import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve("axe-core/axe.min.js");
const EVIDENCE = process.env.HARNESS_E2E_EVIDENCE ? join(process.cwd(), process.env.HARNESS_E2E_EVIDENCE) : null;

async function openSession(page: Page, theme: "dark" | "light" = "dark") {
  const state = createMockState();
  state.appTheme = theme;
  await mockApi(page, state);
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toContainText("Qual é o erro?");
  await expect(page.locator("#messages [data-artifact-slug=\"dashboard-login\"]")).toBeVisible();
  await expect(page.locator("#artifacts-toggle .artifact-count")).toHaveText("4");
  return state;
}

async function openDashboard(page: Page) {
  await page.locator("#messages [data-artifact-slug=\"dashboard-login\"] .artifact-card-button").click();
  await expect(page.locator("#artifact-pane")).toBeVisible();
  await expect(page.locator("#artifact-viewer")).toBeVisible();
  await expect(page.locator("#artifact-title")).toHaveText("Painel de login");
  const frame = page.locator("#artifact-frame");
  await expect(frame).toBeVisible();
  const content = page.frameLocator("#artifact-frame");
  await expect(content.locator("h1")).toHaveText("Painel de login v2");
  return frame;
}

async function axeViolations(page: Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: unknown[] }> }> } }).axe;
    const result = await axe.run({ exclude: [["svg"], [".xterm"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return result.violations.map(item => ({ id: item.id, help: item.help, nodes: item.nodes.length }));
  });
}

test.describe("Artefatos da sessão", () => {
  test.beforeAll(() => { if (EVIDENCE) mkdirSync(EVIDENCE, { recursive: true }); });

  test("desktop: card inline abre painel, preview sandbox, versões, copiar, baixar e tela cheia", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await openSession(page, "dark");

    const inlineCard = page.locator("#messages [data-artifact-slug=\"dashboard-login\"] .artifact-card-button");
    await expect(inlineCard).toContainText("Painel de login");
    await expect(inlineCard).toContainText("v2");
    await expect(page.locator(".artifact-strip .artifact-card")).toHaveCount(3);

    const frame = await openDashboard(page);
    const sandbox = await frame.getAttribute("sandbox");
    expect(sandbox).toBe("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).not.toContain("allow-top-navigation");
    expect(sandbox).not.toContain("allow-forms");
    expect(sandbox).not.toContain("allow-popups");
    const srcdoc = await frame.getAttribute("srcdoc");
    expect(srcdoc).toContain("meta http-equiv=\"Content-Security-Policy\"");
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).not.toContain("allow-same-origin");

    // Inline script inside the opaque-origin iframe still works without network.
    await page.frameLocator("#artifact-frame").locator("#toggle").click();
    await expect(page.frameLocator("#artifact-frame").locator("#details")).toBeVisible();
    await expect(page.frameLocator("#artifact-frame").locator("#details")).toContainText("Cache de sessão");

    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "artifacts-desktop-preview-dark.png") });

    // Code tab shows source and version pills.
    await page.locator("#artifact-tab-code").click();
    await expect(page.locator("#artifact-code")).toContainText("Painel de login v2");
    await expect(page.locator("#artifact-code")).toContainText("Ver detalhes");
    await expect(page.locator("[data-artifact-version=\"2\"]")).toHaveAttribute("aria-pressed", "true");
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "artifacts-desktop-code-versions.png") });

    // Version switcher updates both code and sandboxed preview.
    await page.locator("[data-artifact-version=\"1\"]").click();
    await expect(page.locator("#artifact-code")).toContainText("Painel de login v1");
    await page.locator("#artifact-tab-preview").click();
    await expect(page.frameLocator("#artifact-frame").locator("h1")).toHaveText("Painel de login v1");
    await page.locator("[data-artifact-version=\"2\"]").click();
    await expect(page.frameLocator("#artifact-frame").locator("h1")).toHaveText("Painel de login v2");

    // Copy with feedback.
    await page.locator("#artifact-copy").click();
    await expect(page.locator("#artifact-copy")).toContainText("Copiado");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Painel de login v2");

    // Download uses the right extension for the kind.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#artifact-download").click(),
    ]);
    expect(download.suggestedFilename()).toBe("dashboard-login-v2.html");

    // Fullscreen modal and Escape.
    await page.locator("#artifact-fullscreen").click();
    await expect(page.locator("#artifact-fullscreen-dialog")).toBeVisible();
    await expect(page.locator("#artifact-fullscreen-frame")).toHaveAttribute("sandbox", "allow-scripts");
    await expect(page.frameLocator("#artifact-fullscreen-frame").locator("h1")).toHaveText("Painel de login v2");
    await page.keyboard.press("Escape");
    await expect(page.locator("#artifact-fullscreen-dialog")).toHaveCount(0);

    // Closes the panel and returns to chat.
    await page.locator("#artifact-close").click();
    await expect(page.locator("#artifact-pane")).toBeHidden();
    await expect(page.locator("#artifacts-toggle")).toHaveAttribute("aria-pressed", "false");

    // Other kinds render safely inside the sandbox with zero external requests.
    await page.locator("#artifacts-toggle").click();
    await expect(page.locator("#artifact-pane")).toBeVisible();
    const selector = page.locator("#artifact-list");
    await expect(selector).toBeVisible();
    await selector.locator("[data-artifact-slug=\"arquitetura-auth\"] .artifact-card-button").click();
    await expect(page.locator("#artifact-title")).toHaveText("Arquitetura de autenticação");
    await expect(page.frameLocator("#artifact-frame").locator("svg")).toBeVisible();
    await expect(page.frameLocator("#artifact-frame").getByText("Edge TLS")).toBeVisible();

    await selector.locator("[data-artifact-slug=\"latencia-ci\"] .artifact-card-button").click();
    await expect(page.locator("#artifact-title")).toHaveText("Latência de CI (7 dias)");
    await expect(page.frameLocator("#artifact-frame").locator("svg")).toBeVisible();

    await selector.locator("[data-artifact-slug=\"spec-login\"] .artifact-card-button").click();
    await expect(page.locator("#artifact-title")).toHaveText("Especificação de login");
    await expect(page.frameLocator("#artifact-frame").locator("h1")).toHaveText("Especificação de login");
    await expect(page.frameLocator("#artifact-frame").locator("table")).toBeVisible();
  });

  test("painel de artefatos vazio mostra estado vazio acessível", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = createMockState();
    state.artifacts = [];
    await mockApi(page, state);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await expect(page.locator("#artifacts-toggle .artifact-count")).toHaveCount(0);
    await page.locator("#artifacts-toggle").click();
    await expect(page.locator("#artifact-empty")).toContainText("Nenhum artefato ainda");
    expect(await axeViolations(page)).toEqual([]);
  });

  test("desktop light: tema Papel mantém preview, card e painel sem overflow", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSession(page, "light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await openDashboard(page);
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "artifacts-desktop-preview-light.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axeViolations(page)).toEqual([]);
  });

  for (const theme of ["dark", "light"] as const) {
    test(`mobile 390x844 (${theme}): sem overflow, alvos de toque e axe AA`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await openSession(page, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      await openDashboard(page);
      if (theme === "dark" && EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "artifacts-mobile-preview.png") });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      for (const selector of ["#artifact-close", "#artifact-tab-code", "#artifact-copy", "#artifact-download", "#artifact-fullscreen", "[data-artifact-version=\"1\"]"]) {
        const box = await page.locator(selector).boundingBox();
        expect(box, selector).not.toBeNull();
        expect(box!.height, `${selector} height`).toBeGreaterThanOrEqual(44);
      }
      // Version switch works on the phone sheet too.
      await page.locator("[data-artifact-version=\"1\"]").click();
      await expect(page.frameLocator("#artifact-frame").locator("h1")).toHaveText("Painel de login v1");
      expect(await axeViolations(page)).toEqual([]);
      await page.locator("#artifact-close").click();
      await expect(page.locator("#artifact-pane")).toBeHidden();
    });
  }
});
