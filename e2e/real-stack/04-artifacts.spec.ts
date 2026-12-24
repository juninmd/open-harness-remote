import { authenticate, axeViolations, expect, state, test } from "./fixtures";

test.describe("real-stack artifacts: sandbox, versions, preview kinds, CSP and resizable pane", () => {
  test("desktop artifact panel previews v2, switches versions, shows code, fullscreen and other kinds", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    const cspErrors: string[] = [];
    page.on("console", message => {
      if (message.type() === "error" && /Content Security Policy|Refused to connect/i.test(message.text())) cspErrors.push(message.text());
    });

    await page.locator('#messages [data-artifact-slug="dashboard-login"] .artifact-card-button').click();
    await page.locator("#artifact-pane").waitFor({ timeout: 8_000 });
    await page.locator("#artifact-viewer").waitFor({ timeout: 8_000 });
    const frame = page.locator("#artifact-frame");
    await frame.waitFor({ timeout: 8_000 });
    const sandbox = await frame.getAttribute("sandbox");
    expect(sandbox).toBe("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).not.toContain("allow-forms");
    expect(sandbox).not.toContain("allow-top-navigation");

    const src = await frame.getAttribute("src");
    const srcdoc = await frame.getAttribute("srcdoc") ?? "";
    if (src) {
      expect(src).toContain("/artifacts/dashboard-login/versions/2/render");
    } else {
      expect(srcdoc).toContain('http-equiv="Content-Security-Policy"');
      expect(srcdoc).toContain("default-src 'none'");
      expect(srcdoc).toContain("connect-src 'none'");
    }

    const content = page.frameLocator("#artifact-frame");
    await content.locator("h1").waitFor({ timeout: 8_000 });
    await expect(content.locator("h1")).toHaveText("Painel de login v2");

    await content.locator("#toggle").click();
    let interactive = true;
    try {
      await expect(content.locator("#details")).toBeVisible({ timeout: 1_500 });
    } catch {
      interactive = false;
    }
    if (src) {
      // With the render endpoint the iframe owns the response CSP, so inline scripts must run.
      expect(interactive, "inline artifact script runs through the render endpoint").toBe(true);
    } else {
      // Compatible with master before PR #35: srcdoc inherits the manager's script-src 'self'.
      const blockedByKnownCsp = cspErrors.some(error => /script-src 'self'|Executing inline script/i.test(error));
      expect(interactive || blockedByKnownCsp, "preview is interactive or blocked only by the known srcdoc CSP").toBe(true);
    }

    await page.locator('#artifact-pane [data-artifact-version="1"]').click();
    await expect(content.locator("h1")).toHaveText("Painel de login v1");
    await page.locator("#artifact-tab-code").click();
    await expect(page.locator("#artifact-code")).toContainText("Painel de login v1");
    await page.locator('#artifact-pane [data-artifact-version="2"]').click();
    await expect(page.locator("#artifact-code")).toContainText("Painel de login v2");
    await page.locator("#artifact-tab-preview").click();
    await page.locator("#artifact-fullscreen").click();
    await page.locator("#artifact-fullscreen-dialog").waitFor({ timeout: 5_000 });
    expect(await page.locator("#artifact-fullscreen-frame").getAttribute("sandbox")).toBe("allow-scripts");
    await page.keyboard.press("Escape");
    await expect(page.locator("#artifact-fullscreen-dialog")).toHaveCount(0);

    const selector = page.locator("#artifact-list");
    await selector.waitFor({ timeout: 5_000 });
    await selector.locator('[data-artifact-slug="spec-login"] .artifact-card-button').click();
    await expect(content.locator("h1")).toHaveText("Especificação de login");
    await expect(content.locator("table")).toBeVisible();
    await selector.locator('[data-artifact-slug="arquitetura-auth"] .artifact-card-button').click();
    await expect(content.locator("svg").first()).toBeVisible();
    await expect(content.getByText("Edge TLS")).toBeVisible();
    await selector.locator('[data-artifact-slug="latencia-ci"] .artifact-card-button').click();
    await expect(content.locator("svg").first()).toBeVisible();
    if (process.env.HARNESS_EVIDENCE_DIR) {
      await page.locator('#artifact-list [data-artifact-slug="dashboard-login"] .artifact-card-button').click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/real-stack-artifacts-desktop.png` });
    }
  });

  test("CSP probe inside the sandbox never reaches the external network", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    const externalRequests: string[] = [];
    page.on("request", request => {
      if (/example\.com/.test(request.url())) externalRequests.push(request.url());
    });

    await page.locator("#artifacts-toggle").click();
    await page.locator("#artifact-list").waitFor({ timeout: 8_000 });
    await page.locator('#artifact-list [data-artifact-slug="csp-probe"] .artifact-card-button').click();
    const frame = page.locator("#artifact-frame");
    await frame.waitFor({ timeout: 8_000 });
    const content = page.frameLocator("#artifact-frame");
    await expect(content.locator("h1")).toHaveText("CSP probe");
    const src = await frame.getAttribute("src");
    if (src) {
      await expect(content.locator("html")).toHaveAttribute("data-inline", "ran", { timeout: 5_000 });
      await expect(content.locator("#result")).toHaveText("network-blocked", { timeout: 5_000 });
    } else {
      // Master before PR #35 blocks inline script; the strict CSP meta must still be embedded.
      const srcdoc = await frame.getAttribute("srcdoc") ?? "";
      expect(srcdoc).toContain("default-src 'none'");
      expect(srcdoc).toContain("connect-src 'none'");
      await expect(content.locator("#result")).toHaveText(/pending|network-blocked/);
    }
    expect(externalRequests).toEqual([]);
    expect(await axeViolations(page)).toEqual([]);
  });

  test("pane resize drag persists width, keyboard ArrowRight moves and Enter resets to 440", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    if (!(await page.locator("#artifact-pane").isVisible().catch(() => false))) {
      await page.locator("#artifacts-toggle").click();
    }
    await page.locator("#artifact-pane").waitFor({ timeout: 5_000 });
    const handle = page.locator(".pane-resize-handle");
    await handle.waitFor({ timeout: 5_000 });
    const initial = Number(await handle.getAttribute("aria-valuenow"));
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 - 90, box!.y + box!.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Number(await handle.getAttribute("aria-valuenow"))).toBeGreaterThan(initial);
    const dragged = Number(await handle.getAttribute("aria-valuenow"));
    expect(Number(await page.evaluate(() => localStorage.getItem("harness.sidePaneWidth")))).toBe(dragged);

    await page.reload();
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    if (!(await page.locator("#artifact-pane").isVisible().catch(() => false))) {
      await page.locator("#artifacts-toggle").click();
    }
    const restoredHandle = page.locator(".pane-resize-handle");
    await restoredHandle.waitFor({ timeout: 5_000 });
    await expect.poll(async () => Number(await restoredHandle.getAttribute("aria-valuenow"))).toBe(dragged);
    await restoredHandle.focus();
    const restored = Number(await restoredHandle.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => Number(await restoredHandle.getAttribute("aria-valuenow"))).toBe(restored - 24);
    await page.keyboard.press("Enter");
    await expect.poll(async () => Number(await restoredHandle.getAttribute("aria-valuenow"))).toBe(440);
  });
});
