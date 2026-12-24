import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CONTENT_SECURITY_POLICY } from "../src/server/security/headers";
import { ARTIFACT_RESPONSE_CSP } from "../src/shared/artifacts";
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
    const src = await frame.getAttribute("src");
    expect(src).toBe(`/api/sessions/${SESSION_ID}/artifacts/dashboard-login/versions/2/render`);
    expect(await frame.getAttribute("srcdoc")).toBeNull();
    const render = await page.evaluate(async url => {
      const response = await fetch(url!);
      return {
        status: response.status,
        csp: response.headers.get("content-security-policy"),
        nosniff: response.headers.get("x-content-type-options"),
        body: await response.text(),
      };
    }, src);
    expect(render.status).toBe(200);
    expect(render.csp).toBe(ARTIFACT_RESPONSE_CSP);
    expect(render.csp).toContain("connect-src 'none'");
    expect(render.csp).not.toContain("unsafe-eval");
    expect(render.nosniff).toBe("nosniff");
    expect(render.body).toContain('http-equiv="Content-Security-Policy"');
    expect(render.body).toContain("default-src 'none'");
    expect(render.body).not.toContain("allow-same-origin");

    // Inline script inside the sandboxed document still works without network.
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
    await expect(page.locator("#artifact-frame")).toHaveAttribute("src", `/api/sessions/${SESSION_ID}/artifacts/dashboard-login/versions/1/render`);
    await page.locator("[data-artifact-version=\"2\"]").click();
    await expect(page.frameLocator("#artifact-frame").locator("h1")).toHaveText("Painel de login v2");
    await expect(page.locator("#artifact-frame")).toHaveAttribute("src", `/api/sessions/${SESSION_ID}/artifacts/dashboard-login/versions/2/render`);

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
    await expect(page.locator("#artifact-fullscreen-frame")).toHaveAttribute("src", `/api/sessions/${SESSION_ID}/artifacts/dashboard-login/versions/2/render`);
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

  test("CSP do manager: render endpoint executa script inline, bloqueia rede externa e não permite same-origin", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = createMockState();
    // Fixed timestamp keeps the fixture deterministic; no unknown value shares a call with the script markup.
    const createdAt = "2026-01-01T00:00:00.000Z";
    const probe = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><style>body{margin:0;padding:24px;font-family:system-ui,sans-serif}button{min-height:40px;padding:8px 14px}</style></head>
<body>
<h1>Sonda CSP</h1>
<button id="toggle" type="button">Ver detalhes</button>
<div id="details" hidden>Script inline executou sem same-origin.</div>
<script>
document.documentElement.dataset.inline = "ran";
document.getElementById("toggle").onclick = function () {
  document.getElementById("details").hidden = false;
};
fetch("https://example.com/csp-probe")
  .then(function () { document.documentElement.dataset.network = "allowed"; })
  .catch(function () { document.documentElement.dataset.network = "blocked"; });
</script>
</body></html>`;
    state.artifacts.unshift({
      id: "aaaaaaa5-aaaa-4aaa-8aaa-aaaaaaaaaaa5",
      session_id: SESSION_ID,
      slug: "csp-probe",
      title: "Sonda CSP",
      kind: "html",
      language: "html",
      description: "Probe inline + rede externa",
      current_version: 1,
      created_at: createdAt,
      updated_at: createdAt,
      versions: [{
        version: 1,
        content: probe,
        summary: "Probe CSP",
        content_bytes: new TextEncoder().encode(probe).length,
        sha256: "e2e-csp-probe",
        created_at: createdAt,
      }],
    });
    const externalRequests: string[] = [];
    const cspErrors: string[] = [];
    page.on("request", request => {
      if (request.url().startsWith("https://example.com/")) externalRequests.push(request.url());
    });
    page.on("console", message => {
      if (message.type() === "error" && /Content Security Policy|Refused to connect/i.test(message.text())) cspErrors.push(message.text());
    });
    await mockApi(page, state);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    // Vite dev injects an inline react-refresh preamble, so apply the manager policy after bootstrap.
    await page.evaluate(policy => {
      const meta = document.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = policy;
      document.head.appendChild(meta);
    }, CONTENT_SECURITY_POLICY);
    const renderResponsePromise = page.waitForResponse(response =>
      response.url().endsWith(`/api/sessions/${SESSION_ID}/artifacts/csp-probe/versions/1/render`));
    await page.locator("#artifacts-toggle").click();
    await expect(page.locator("#artifact-pane")).toBeVisible();
    await expect(page.locator("#artifact-list [data-artifact-slug=\"csp-probe\"]")).toBeVisible();
    const renderResponse = await renderResponsePromise;
    expect(renderResponse.status()).toBe(200);
    expect(renderResponse.headers()["content-security-policy"]).toBe(ARTIFACT_RESPONSE_CSP);
    expect(renderResponse.headers()["x-content-type-options"]).toBe("nosniff");
    const frame = page.locator("#artifact-frame");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("src", `/api/sessions/${SESSION_ID}/artifacts/csp-probe/versions/1/render`);
    expect(await frame.getAttribute("srcdoc")).toBeNull();
    const sandbox = await frame.getAttribute("sandbox");
    expect(sandbox).toBe("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    const content = page.frameLocator("#artifact-frame");
    await expect(content.locator("h1")).toHaveText("Sonda CSP");
    await content.locator("#toggle").click();
    await expect(content.locator("#details")).toBeVisible();
    await expect(content.locator("#details")).toContainText("Script inline executou");
    const child = page.frames().find(item => item.url().endsWith(`/api/sessions/${SESSION_ID}/artifacts/csp-probe/versions/1/render`));
    expect(child).toBeTruthy();
    await expect.poll(async () => child ? child.evaluate(() => document.documentElement.dataset.network ?? "") : "").toBe("blocked");
    expect(await child!.evaluate(() => {
      let parentAccess = "allowed";
      try { void window.parent.document.title; } catch { parentAccess = "blocked"; }
      return {
        origin: window.origin,
        inline: document.documentElement.dataset.inline ?? "",
        network: document.documentElement.dataset.network ?? "",
        parentAccess,
      };
    })).toEqual({ origin: "null", inline: "ran", network: "blocked", parentAccess: "blocked" });
    expect(externalRequests).toEqual([]);
    expect(cspErrors.filter(text => /script-src|Executing inline script/i.test(text))).toEqual([]);
    expect(cspErrors.some(text => /connect-src 'none'|Refused to connect/i.test(text))).toBe(true);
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
