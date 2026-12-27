import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mockApi, SESSION_ID } from "./fixtures";

const OUT = join(process.cwd(), "test-results", "agent-control");

test.use({ deviceScaleFactor: 2 });
test.beforeAll(() => { mkdirSync(OUT, { recursive: true }); });

/** The same card on desktop and reloaded on a 390px phone, where axe and horizontal overflow are checked. */
async function capture(page: Page, selector: string, name: string, prepare?: () => Promise<unknown>) {
  const card = page.locator(selector);
  // Tall enough for the sticky bars not to cover the card in the picture.
  await page.setViewportSize({ width: 1280, height: 2600 });
  await card.screenshot({ path: join(OUT, `${name}.png`) });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await prepare?.();
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 2600 });
  await card.screenshot({ path: join(OUT, `${name}-celular.png`) });
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async context => {
    const axe = (window as unknown as { axe: { run: (context: string) => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe;
    return (await axe.run(context)).violations.map(item => `${item.id}: ${item.nodes[0]?.html}`);
  }, selector);
  expect(violations).toEqual([]);
}

test("teste de MCP separa credencial recusada de servidor fora do ar", async ({ page }) => {
  await mockApi(page);
  await page.goto("/settings#mcp-settings");
  const run = () => page.getByRole("button", { name: "Testar conexão" }).click();
  await run();
  const card = page.locator("#mcp-health");
  await expect(card.locator("[data-mcp-health=auth]")).toContainText("Credencial recusada");
  await expect(card.locator("[data-mcp-health=unreachable]")).toContainText("Fora do ar");
  await capture(page, "#mcp-health", "mcp", async () => { await run(); await expect(card.locator("[data-mcp-health=auth]")).toBeVisible(); });
});

test("rotina pausada mostra o motivo, o histórico e os limites", async ({ page }) => {
  await mockApi(page);
  await page.goto("/settings#routines-settings");
  await expect(page.locator("#routine-history")).toBeVisible();
  await expect(page.locator("#routines-list")).toContainText("falha");
  await capture(page, "#routines-list", "rotinas");
  await capture(page, "#routine-history", "historico");
});

test("segredo pedido pelo agente é salvo sem passar pela conversa", async ({ page }) => {
  const state = await mockApi(page);
  state.secretRequests = [{ id: "70000000-0000-4000-8000-000000000001", name: "STRIPE_TEST_KEY", reason: "Rodar os testes do checkout.", createdAt: new Date().toISOString() } as never];
  const bodies: string[] = [];
  page.on("request", request => { if (request.method() === "POST") bodies.push(`${new URL(request.url()).pathname} ${request.postData() ?? ""}`); });
  await page.goto(`/session?id=${SESSION_ID}`);
  const card = page.locator("#secret-requests");
  await expect(card).toContainText("STRIPE_TEST_KEY");
  await card.getByLabel("Valor").fill("valor-de-exemplo");
  await capture(page, "#secret-requests", "segredo", () => card.getByLabel("Valor").fill("valor-de-exemplo"));
  await card.getByLabel("Valor").press("Enter");
  await expect(card).toHaveCount(0);
  expect(bodies.filter(body => body.includes("valor-de-exemplo")).map(body => body.split(" ")[0]))
    .toEqual([`/api/sessions/${SESSION_ID}/secret-requests/70000000-0000-4000-8000-000000000001`]);
  await expect(page.locator("body")).not.toContainText("valor-de-exemplo");
});

test("variáveis ilegíveis avisam antes de serem descartadas", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/environment-settings", route => route.fulfill({ json: {
    envVars: [], egressAllowlist: [], networkPolicyYaml: "", encryptionEnabled: true, envVarsUnreadable: true, updatedAt: null,
    egressSync: { applied: true, policyName: "", appliedCidrCount: 0, resolvedHostCount: 0, pendingHostnames: [], syncedAt: null },
  } }));
  await page.goto("/environment");
  await expect(page.getByLabel(/Descartar as variáveis antigas/)).toBeVisible();
  await capture(page, "#env-unreadable", "ambiente");
});
