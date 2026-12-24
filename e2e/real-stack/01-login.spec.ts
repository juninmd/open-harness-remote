import { expect, state, test } from "./fixtures";

test.describe("real-stack login, session creation and brand", () => {
  test("login rejects a wrong token, signs in, creates and opens a session, then logs out", async ({ page }) => {
    const s = state();
    await page.goto("/");
    await page.locator("#login-title").waitFor({ timeout: 10_000 });
    await expect(page.locator(".auth-brand svg").first()).toBeVisible();
    const brandMark = await page.evaluate(() => {
      const svg = document.querySelector(".auth-brand svg");
      return Boolean(svg && svg.querySelector("linearGradient") && svg.querySelectorAll("path").length > 0);
    });
    expect(brandMark, "original gradient BrandMark SVG").toBe(true);
    const linkedAssets = await page.evaluate(() =>
      [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')]
        .map(element => element.getAttribute("href") ?? ""),
    );
    expect(linkedAssets.some(href => href.includes("icon.svg"))).toBe(true);
    expect(linkedAssets.some(href => href.includes("favicon"))).toBe(true);
    expect(linkedAssets.some(href => href.includes("manifest.webmanifest"))).toBe(true);
    expect(linkedAssets.some(href => href.includes("apple-touch-icon"))).toBe(true);

    await page.locator("#api-token").fill("token-incorreto");
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Token inválido" })).toBeVisible();

    await page.locator("#api-token").fill(s.tokens.apiToken);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.locator(".create-panel").waitFor({ timeout: 10_000 });
    await expect(page.locator(".create-panel")).toBeVisible();

    const created = await page.evaluate(async () => {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ title: "Sessão criada no QA", repository: "", baseBranch: "" }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    });
    expect(created.status, "browser creates session via real manager").toBe(202);
    expect(created.body?.id).toBeTruthy();

    let runningState = "";
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(500);
      runningState = await page.evaluate(async id => {
        const list = await fetch("/api/sessions").then(response => response.json()) as { sessions?: Array<{ id: string; state: string }> };
        return list.sessions?.find(session => session.id === id)?.state ?? "";
      }, created.body.id);
      if (runningState === "running") break;
    }
    expect(runningState, "created session transitions starting -> running via reconcile").toBe("running");

    await page.reload();
    await page.locator("#sessions .session-card").first().waitFor({ timeout: 10_000 });
    await page.locator(".session-card-main", { hasText: "Sessão criada no QA" }).click();
    await expect(page.locator("#title")).toContainText("Sessão criada no QA");
    await expect(page.locator("#messages")).toBeVisible();
    await expect(page.locator(".chat-empty")).toBeVisible();
    if (process.env.HARNESS_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/real-stack-session-created.png` });
    }

    await page.locator("#logout button").click();
    await page.locator("#login-title").waitFor({ timeout: 10_000 });
    await expect(page.locator("#login-title")).toBeVisible();
  });

  test("brand: icon, favicon, manifest and PWA icons decode in the browser", async ({ page }) => {
    await page.goto("/");
    await page.locator("#login-title").waitFor({ timeout: 10_000 });
    const assets = await page.evaluate(async () => {
      const urls = ["/icon.svg", "/favicon-32.png", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png"];
      return Promise.all(urls.map(async url => {
        const response = await fetch(url);
        if (!response.ok) return false;
        if (url.endsWith(".svg")) return (await response.text()).includes("<svg");
        return (await response.blob()).size > 100;
      }));
    });
    expect(assets.every(Boolean), "all logo/PWA assets return content").toBe(true);
  });
});
