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
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: { length: number }[] }> }> } }).axe;
    const result = await axe.run({ exclude: [["svg"], [".xterm"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return result.violations.map(item => ({ id: item.id, help: item.help, nodes: item.nodes.length }));
  });
}

/** The textarea must have no overlaid counter/widget and its own count must sit below it. */
async function expectReadableTextarea(page: Page) {
  const report = await page.evaluate(() => {
    const input = document.querySelector("#acceptance-criteria-input") as HTMLTextAreaElement;
    const count = document.querySelector("#acceptance-criteria-count") as HTMLElement;
    const rect = input.getBoundingClientRect();
    const countRect = count.getBoundingClientRect();
    const points: Array<{ x: number; y: number }> = [];
    for (const fx of [0.5, 0.85, 0.95, 0.98]) {
      for (const fy of [0.08, 0.2, 0.5, 0.85, 0.95]) points.push({ x: rect.left + rect.width * fx, y: rect.top + rect.height * fy });
    }
    const covered = points
      .map(point => ({ point, hit: document.elementFromPoint(point.x, point.y) }))
      .filter(({ hit }) => hit !== input)
      .map(({ point, hit }) => `${Math.round(point.x)},${Math.round(point.y)} -> ${hit?.tagName ?? "null"}#${hit?.id ?? ""}`);
    const intersects = !(countRect.bottom <= rect.top || countRect.top >= rect.bottom
      || countRect.right <= rect.left || countRect.left >= rect.right);
    return {
      covered,
      intersects,
      countBelow: countRect.top >= rect.bottom - 0.5,
      countText: count.textContent?.trim() ?? "",
      paddingRight: parseFloat(getComputedStyle(input).paddingRight),
      maxLengthAttr: input.getAttribute("maxlength"),
      clippedText: input.scrollHeight > input.clientHeight + 2,
    };
  });
  expect(report.covered, "nothing may overlap the textarea").toEqual([]);
  expect(report.intersects, "the panel counter must not overlap the textarea").toBe(false);
  expect(report.countBelow, "the panel counter must render below the textarea").toBe(true);
  expect(report.countText).toMatch(/^\d+\/4000$/);
  expect(report.paddingRight).toBeGreaterThanOrEqual(8);
  expect(report.maxLengthAttr, "native maxlength overlay must not be used").toBeNull();
  expect(report.clippedText, "textarea must show all its text without clipping").toBe(false);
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
    await expect(input).not.toHaveAttribute("maxlength");
    await expect(page.locator("#acceptance-criteria-count")).toHaveText(`${SEEDED.length}/4000`);
    await expect(save).toHaveText("Salvar critérios");
    await expect(save).toBeDisabled();
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expectReadableTextarea(page);

    await input.fill("x".repeat(4001));
    await expect.poll(async () => (await input.inputValue()).length).toBe(4000);
    await expect(page.locator("#acceptance-criteria-count")).toHaveText("4000/4000");

    const updated = "- [ ] Login funciona em 390 px\n- [ ] Testes passam sem regressão\n- [ ] Sessão permanece após recarregar";
    await input.fill(`${updated}\n`);
    await expect(page.locator("#acceptance-criteria-count")).toHaveText(`${updated.length + 1}/4000`);
    await expectReadableTextarea(page);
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
    await expectReadableTextarea(page);
    await page.screenshot({ path: join(EVIDENCE, "after.png") });

    const getResponse = page.waitForResponse(response => response.request().method() === "GET"
      && response.url().endsWith(`/api/sessions/${SESSION_ID}/acceptance-criteria`) && response.status() === 200);
    await page.reload();
    await getResponse;
    await expect(page.locator("#title")).toContainText("Corrigir bug de login");
    if (!(await page.locator("#inspector").isVisible())) await page.locator("#inspector-toggle").click();
    await expect(page.locator("#acceptance-criteria")).toBeVisible();
    await expect(page.locator("#acceptance-criteria-input")).toHaveValue(updated);
    await expectReadableTextarea(page);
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

  test("sessão indisponível não consulta critérios nem gera 404 (carga direta e navegação interna)", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = createMockState();
    await mockApi(page, state);
    const missing = "99999999-9999-4999-8999-999999999999";
    const criteriaRequests: string[] = [];
    const criteriaResponses: string[] = [];
    page.on("request", request => { if (request.url().includes("/acceptance-criteria")) criteriaRequests.push(request.url()); });
    page.on("response", response => { if (response.url().includes("/acceptance-criteria")) criteriaResponses.push(`${response.status()} ${response.url()}`); });

    await page.goto(`/session?id=${missing}`);
    await expect(page.locator("body")).toContainText("Sessão não encontrada ou sem autorização");
    await expect(page.locator("#acceptance-criteria")).toHaveCount(0);
    expect(criteriaRequests.filter(url => url.includes(missing))).toEqual([]);
    expect(criteriaResponses.filter(entry => entry.includes(missing))).toEqual([]);

    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    if (!(await page.locator("#inspector").isVisible())) await page.locator("#inspector-toggle").click();
    await expect(page.locator("#acceptance-criteria-input")).toHaveValue(SEEDED);
    criteriaRequests.length = 0;
    criteriaResponses.length = 0;

    await page.evaluate(target => {
      history.pushState(null, "", `/session?id=${target}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, missing);
    await expect(page.locator("body")).toContainText("Sessão não encontrada");
    await expect(page.locator("#acceptance-criteria")).toHaveCount(0);
    expect(criteriaRequests.filter(url => url.includes(missing))).toEqual([]);
    expect(criteriaResponses.filter(entry => entry.includes(missing))).toEqual([]);
  });

  test("mobile 390x844: painel cabe, botão tem 44 px e salva; sessão parada mostra o painel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = createMockState();
    await mockApi(page, state);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#title")).toContainText("Corrigir bug de login");
    await expect(page.locator("#messages")).toBeVisible();
    await expect(page.locator("#inspector")).toBeHidden();
    await page.locator("#session-menu-toggle").click();
    await page.locator("#inspector-toggle").click();
    await expect(page.locator("#inspector")).toBeVisible();

    const section = page.locator("#acceptance-criteria");
    const input = page.locator("#acceptance-criteria-input");
    const save = page.locator("#acceptance-criteria-save");
    await expect(section).toBeVisible();
    await expect(input).toBeVisible();
    await expect(save).toBeVisible();
    await expect(input).toHaveValue(SEEDED);
    await expectReadableTextarea(page);
    const updated = "- [ ] Layout móvel cabe em 390 px\n- [ ] Testes passam";
    await input.fill(updated);
    await expect(save).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const box = await save.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expectReadableTextarea(page);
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
    if (!(await page.locator("#inspector").isVisible())) {
      await page.locator("#session-menu-toggle").click();
      await page.locator("#inspector-toggle").click();
    }
    await expect(page.locator("#acceptance-criteria")).toBeVisible();
    await expect(page.locator("#acceptance-criteria-input")).toHaveValue(updated);
    await expectReadableTextarea(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axeViolations(page)).toEqual([]);
  });
});
