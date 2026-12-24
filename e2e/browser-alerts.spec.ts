import { expect, test } from "@playwright/test";
import { mockApi, SESSION_ID, STOPPED_SESSION_ID } from "./fixtures";

// Headless Chrome cannot make noise here; the recorder exposes the Web Audio calls the feature makes.
const audioRecorder = () => {
  let oscillators = 0;
  class FakeAudioContext {
    currentTime = 0;
    destination = {};
    state = "running";
    createOscillator() {
      oscillators += 1;
      (window as unknown as { __oscillators: number }).__oscillators = oscillators;
      return {
        type: "sine",
        frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() { return this; },
        start() {},
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() { return this; },
      };
    }
  }
  Object.defineProperty(window, "AudioContext", { value: FakeAudioContext, configurable: true });
  (window as unknown as { __oscillators: number }).__oscillators = 0;
};

test.describe("alertas no navegador", () => {
  test("persiste o som no localStorage, toca o teste e atualiza o favicon com selo", async ({ page }) => {
    await page.addInitScript(audioRecorder);
    await mockApi(page);
    await page.goto("/settings");
    await expect(page.locator("#notifications-settings")).toBeVisible();

    const preview = page.locator("#alert-favicon-preview");
    await expect(preview).toBeVisible();
    expect(await preview.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    await expect(page.locator("#alert-sound-enabled")).not.toBeChecked();
    await expect(page.locator("#test-alert-sound")).toBeDisabled();

    await page.locator("#alert-sound-enabled").check();
    expect(await page.evaluate(() => localStorage.getItem("harness.alert-sound"))).toBe("1");
    await expect(page.locator("#alert-sound-status")).toContainText("ativado");
    expect(await page.evaluate(() => (window as unknown as { __oscillators: number }).__oscillators)).toBeGreaterThan(0);

    const before = await page.evaluate(() => (window as unknown as { __oscillators: number }).__oscillators);
    await page.locator("#test-alert-sound").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __oscillators: number }).__oscillators)).toBeGreaterThan(before);
    await expect(page.locator("#alert-sound-status")).toContainText("Som de teste");
    await expect(page.locator("#sidebar-alert-sound")).toHaveAttribute("aria-pressed", "true");

    await page.reload();
    await expect(page.locator("#alert-sound-enabled")).toBeChecked();
    await page.locator("#sidebar-alert-sound").click();
    expect(await page.evaluate(() => localStorage.getItem("harness.alert-sound"))).toBe("0");
    await expect(page.locator("#alert-sound-enabled")).not.toBeChecked();

    await page.evaluate(([listKey, sessionKey, ids]) => {
      localStorage.setItem(listKey, JSON.stringify(ids));
      localStorage.setItem(sessionKey, JSON.stringify(ids));
    }, ["harness.unseen-sessions", "harness-unseen-sessions", [SESSION_ID, STOPPED_SESSION_ID]]);
    await page.goto("/");
    await expect(page.locator("#sessions")).toContainText("Corrigir bug de login");
    await expect.poll(() => page.locator('link[rel="icon"][type="image/svg+xml"]').getAttribute("href")).toMatch(/^data:image\/svg\+xml/);
    const href = await page.locator('link[rel="icon"][type="image/svg+xml"]').getAttribute("href");
    expect(decodeURIComponent(href ?? "")).toContain(">2</text>");
  });
});
