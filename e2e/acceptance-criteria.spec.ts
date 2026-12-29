import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID, STOPPED_SESSION_ID, type MockApiState } from "./fixtures";

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve("axe-core/axe.min.js");
const EVIDENCE = join(process.cwd(), "docs", "evidence", "acceptance-criteria");
const SEEDED = "- [ ] Login funciona em 390 px\n- [ ] Testes passam sem regressão";

async function openSession(page: Page, state: MockApiState, id: string, title: string) {
  await mockApi(page, state);
  await page.goto(`/session?id=${id}`);
  await expect(page.locator("#title")).toContainText(title);
  await expect(page.locator("#messages")).toBeVisible();
  if (!(await page.locator("#inspector").isVisible())) await page.locator("#inspector-toggle").click();
  await expect(page.locator("#inspector")).toBeVisible();
  return state;
}

async function axeViolations(page: Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: unknown[] }> }> } }).axe;
    const result = await axe.run({ exclude: [["svg"], [".xterm"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return result.violations.map(item => ({ id: item.id, help: item.help, nodes: item.nodes.length }));
  });
}

test.describe("critérios de aceite na sessão", () => {
  test.beforeAll(() => { mkdirSync(EVIDENCE, { recursive: true }); });

  test("desktop: edita, salva, persiste, limpa e passa no axe", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openSession(page, createMockState(), SESSION_ID, "Corrigir bug de login");

    const section = page.locator("#acceptance-criteria");
    const input = page.locator("#acceptance-criteria-input");
    const save = page.locator("#acceptance-criteria-save");
    const status = page.locator("#acceptance-criteria-status");
    await expect(section).toBeVisible();
    await expect(section.getByRole("heading", { name: "Critérios de aceite" })).toBeVisible();
    await expect(input).toHaveValue(SEEDED);
    await expect(input).toHaveAttribute("placeholder", /- \[ \] Login funciona/);
    await expect(input).toHaveAttribute("maxlength", "4000");
    await expect(save).toHaveText("Salvar critérios");
    await expect(save).toBeDisabled();
    await expect(status).toHaveAttribute("aria-live", "polite");

    const updated = "- [ ] Login funciona em 390 px\n- [ ] Testes passam sem regressão\n- [ ] Sessão permanece após recarregar";
    await input.fill(`${updated}\n`);
    await expect(save).toBeEnabled();
    const putResponse = page.waitForResponse(response => response.request().method() === "PUT"
      && response.url().endsWith(`/api/sessions/${SESSION_ID}/acceptance-criteria`) && response.status() === 200);
    await save.click();
    await putResponse;
    await expect.poll(() => state.mutations.filter(entry => entry.method === "PUT"
      && entry.path === `/api/sessions/${SESSION_ID}/acceptance-criteria`).at(-1)).toEqual({
      method: "PUT",
      path: `/api/sessions/${SESSION_ID}/acceptance-criteria`,
      body: { criteria: updated },
    });
    await expect(status).toContainText("Salvo");
    await expect(save).toBeDisabled();
    await page.screenshot({ path: join(EVIDENCE, "after.png") });

    const getResponse = page.waitForResponse(response => response.request().method() === "GET"
      && response.url().endsWith(`/api/sessions/${SESSION_ID}/acceptance-criteria`) && response.status() === 200);
    await page.reload();
    await getResponse;
    await expect(page.locator("#title")).toContainText("Corrigir bug de login");
    if (!(await page.locator("#inspector").isVisible())) await page.locator("#inspector-toggle").click();
    await expect(page.locator("#acceptance-criteria")).toBeVisible();
    await expect(page.locator("#acceptance-criteria-input")).toHaveValue(updated);
    expect(await axeViolations(page)).toEqual([]);

    await page.locator("#acceptance-criteria-input").fill("   ");
    const clearResponse = page.waitForResponse(response => response.request().method() === "PUT"
      && response.url().endsWith(`/api/sessions/${SESSION_ID}/acceptance-criteria`) && response.status() === 200);
    await page.locator("#acceptance-criteria-save").click();
    await clearResponse;
    await expect.poll(() => state.mutations.filter(entry => entry.method === "PUT"
      && entry.path === `/api/sessions/${SESSION_ID}/acceptance-criteria`).at(-1)).toEqual({
      method: "PUT",
      path: `/api/sessions/${SESSION_ID}/acceptance-criteria`,
      body: { criteria: null },
    });
    await expect(page.locator("#acceptance-criteria-status")).toContainText("Salvo");
    expect(state.acceptanceCriteria).toBeNull();
  });

  test("erro ao salvar mantém o rascunho e mostra a mensagem", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openSession(page, createMockState(), SESSION_ID, "Corrigir bug de login");
    const input = page.locator("#acceptance-criteria-input");
    const save = page.locator("#acceptance-criteria-save");
    const status = page.locator("#acceptance-criteria-status");
    const pattern = /\/api\/sessions\/[^/]+\/acceptance-criteria$/;
    const failPut = async (route: Route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await route.fulfill({ status: 500, json: { error: "Falha ao salvar os critérios." } });
    };
    await page.route(pattern, failPut);

    const draft = "- [ ] Critério que não será salvo";
    await input.fill(draft);
    await save.click();
    await expect(page.locator("#error")).toBeVisible();
    await expect(page.locator("#error")).toContainText("Falha ao salvar os critérios.");
    await expect(input).toHaveValue(draft);
    await expect(status).not.toContainText("Salvo");
    await expect(save).toBeEnabled();
    expect(state.acceptanceCriteria).toBe(SEEDED);

    await page.unroute(pattern, failPut);
    const rejected = await page.evaluate(async id => {
      const response = await fetch(`/api/sessions/${id}/acceptance-criteria`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ criteria: "x".repeat(4001) }),
      });
      return { status: response.status, body: await response.json() };
    }, SESSION_ID);
    expect(rejected).toEqual({ status: 400, body: { error: "Os critérios de aceite excedem 4 mil caracteres." } });
    expect(state.acceptanceCriteria).toBe(SEEDED);
  });

  test("mobile 390x844: painel cabe, botão tem 44 px e salva; sessão parada mostra o painel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = createMockState();
    await mockApi(page, state);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#title")).toContainText("Corrigir bug de login");
    await expect(page.locator("#messages")).toBeVisible();
    await expect(page.locator("#inspector")).toBeHidden();
    await page.locator("#inspector-toggle").click();
    await expect(page.locator("#inspector")).toBeVisible();

    const section = page.locator("#acceptance-criteria");
    const input = page.locator("#acceptance-criteria-input");
    const save = page.locator("#acceptance-criteria-save");
    await expect(section).toBeVisible();
    await expect(input).toBeVisible();
    await expect(save).toBeVisible();
    await expect(input).toHaveValue(SEEDED);
    const updated = "- [ ] Layout móvel cabe em 390 px\n- [ ] Testes passam";
    await input.fill(updated);
    await expect(save).toBeEnabled();
    const box = await save.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axeViolations(page)).toEqual([]);
    const putResponse = page.waitForResponse(response => response.request().method() === "PUT"
      && response.url().endsWith(`/api/sessions/${SESSION_ID}/acceptance-criteria`) && response.status() === 200);
    await save.click();
    await putResponse;
    await expect.poll(() => state.mutations.filter(entry => entry.method === "PUT"
      && entry.path === `/api/sessions/${SESSION_ID}/acceptance-criteria`).at(-1)).toEqual({
      method: "PUT",
      path: `/api/sessions/${SESSION_ID}/acceptance-criteria`,
      body: { criteria: updated },
    });
    await expect(page.locator("#acceptance-criteria-status")).toContainText("Salvo");

    await page.goto(`/session?id=${STOPPED_SESSION_ID}`);
    await expect(page.locator("#title")).toContainText("Atualizar documentação");
    await expect(page.locator("#messages")).toBeVisible();
    if (!(await page.locator("#inspector").isVisible())) await page.locator("#inspector-toggle").click();
    await expect(page.locator("#acceptance-criteria")).toBeVisible();
    await expect(page.locator("#acceptance-criteria-input")).toHaveValue(updated);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axeViolations(page)).toEqual([]);
  });
});
