import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID, type MockApiState, type MockSession } from "./fixtures";

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve("axe-core/axe.min.js");
const EVIDENCE = process.env.HARNESS_E2E_EVIDENCE ? join(process.cwd(), process.env.HARNESS_E2E_EVIDENCE) : null;

const CHILD_DONE = "aaaaaaaa-1111-4111-8111-111111111111";
const CHILD_RUNNING = "bbbbbbbb-2222-4222-8222-222222222222";
const CHILD_FAILED = "cccccccc-3333-4333-8333-333333333333";

function delegationState() {
  const state = createMockState();
  const now = Date.now();
  const children: MockSession[] = [
    {
      id: CHILD_DONE,
      title: "Revisar cookie de sessão",
      state: "stopped",
      pod_uid: null,
      last_error: null,
      repository_url: "https://github.com/acme/site.git",
      default_branch: "main",
      work_branch: "harness/aaaaaaaa",
      last_activity_at: new Date(now - 90_000).toISOString(),
      parent_session_id: SESSION_ID,
      delegation_depth: 1,
      delegation_status: "completed",
      delegation_task: "Revise o cookie de sessão e sugira SameSite.",
      delegation_result: "Cookie renovado com SameSite=Lax e teste de regressão adicionado.",
      delegation_requested_at: new Date(now - 600_000).toISOString(),
      delegation_completed_at: new Date(now - 90_000).toISOString(),
      delegation_result_delivered_at: new Date(now - 85_000).toISOString(),
    },
    {
      id: CHILD_RUNNING,
      title: "Auditar logout concorrente",
      state: "running",
      pod_uid: "pod-uid-child",
      last_error: null,
      repository_url: "https://github.com/acme/site.git",
      default_branch: "main",
      work_branch: "harness/bbbbbbbb",
      last_activity_at: new Date(now - 30_000).toISOString(),
      parent_session_id: SESSION_ID,
      delegation_depth: 1,
      delegation_status: "running",
      delegation_task: "Garanta que o logout invalide o cache de sessão.",
      delegation_requested_at: new Date(now - 300_000).toISOString(),
    },
    {
      id: CHILD_FAILED,
      title: "Validar fluxo de login no CI",
      state: "stopped",
      pod_uid: null,
      last_error: "Pod do executor falhou ao iniciar.",
      repository_url: "https://github.com/acme/site.git",
      default_branch: "main",
      work_branch: "harness/cccccccc",
      last_activity_at: new Date(now - 180_000).toISOString(),
      parent_session_id: SESSION_ID,
      delegation_depth: 1,
      delegation_status: "failed",
      delegation_task: "Rode o fluxo de login no CI e reporte.",
      delegation_error: "Pod do executor falhou ao iniciar.",
      delegation_requested_at: new Date(now - 700_000).toISOString(),
      delegation_completed_at: new Date(now - 180_000).toISOString(),
    },
  ];
  state.sessions = [...children, ...state.sessions];
  state.questions = [];
  state.permissions = [];
  return state;
}

async function openParent(page: Page, state: MockApiState = delegationState()) {
  await mockApi(page, state);
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toContainText("Qual é o erro?");
  await expect(page.locator("#delegation-panel")).toBeVisible();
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

test.describe("delegação multi-sessão", () => {
  test.beforeAll(() => { if (EVIDENCE) mkdirSync(EVIDENCE, { recursive: true }); });

  test("desktop: painel Delegado no chat, resultado entregue, cancelamento, quadro e inbox", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openParent(page);

    await expect(page.locator("#state-text")).toHaveText("Delegando tarefas");
    await expect(page.locator("#delegation-status")).toContainText("1 ativa");
    await expect(page.locator("#delegation-status")).toContainText("3 subtarefas");
    const done = page.locator(`[data-delegation-id="${CHILD_DONE}"]`);
    await expect(done).toContainText("Revisar cookie de sessão");
    await expect(done).toContainText("Concluída");
    await expect(done).toContainText("Resultado: Cookie renovado com SameSite=Lax");
    await expect(done.getByRole("link", { name: "Abrir sessão" })).toHaveAttribute("href", `/session?id=${CHILD_DONE}`);
    const running = page.locator(`[data-delegation-id="${CHILD_RUNNING}"]`);
    await expect(running).toContainText("Auditar logout concorrente");
    await expect(running).toContainText("Em execução");
    const failed = page.locator(`[data-delegation-id="${CHILD_FAILED}"]`);
    await expect(failed).toContainText("Falhou");
    await expect(failed).toContainText("Erro: Pod do executor falhou ao iniciar.");
    expect(await axeViolations(page)).toEqual([]);
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "after-session-delegation-desktop.png") });

    await running.getByRole("button", { name: /Cancelar subtarefa Auditar logout concorrente/ }).click();
    await expect.poll(() => state.mutations.some(entry => entry.method === "POST"
      && entry.path === `/api/sessions/${SESSION_ID}/delegations/${CHILD_RUNNING}/cancel`)).toBe(true);
    await expect(running).toContainText("Cancelada");

    await page.goto("/board");
    await expect(page.locator(".board-card").first()).toBeVisible();
    const childCard = page.locator(".board-card").filter({ hasText: "Revisar cookie de sessão" });
    await expect(childCard).toContainText("Resultado pronto");
    await expect(childCard).toContainText("Subtarefa de Corrigir bug de login");
    await expect(childCard.getByRole("link", { name: /Subtarefa de Corrigir bug de login/ })).toHaveAttribute("href", `/session?id=${SESSION_ID}`);
    const failedCard = page.locator(".board-card").filter({ hasText: "Validar fluxo de login no CI" });
    await expect(failedCard).toContainText("Subtarefa falhou");
    const parentCard = page.locator(".board-card").filter({ hasText: "Corrigir bug de login" }).filter({ hasNotText: "Subtarefa de" });
    await expect(parentCard).toContainText("3 delegados");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axeViolations(page)).toEqual([]);
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "after-board-delegation-desktop.png") });

    await page.goto("/inbox");
    await expect(page.locator("#inbox-list")).toContainText("Subtarefa de \"Corrigir bug de login\" concluída");
    await expect(page.locator("#inbox-list")).toContainText("Cookie renovado com SameSite=Lax");
    await expect(page.locator("#inbox-list")).toContainText("Subtarefa de \"Corrigir bug de login\" falhou");
    await expect(page.locator("#inbox-list .inbox-item").filter({ hasText: "Revisar cookie de sessão" }).getByRole("link", { name: "Ver resultado" })).toBeVisible();
  });

  test("mobile 390x844: painel Delegado cabe sem overflow e ações têm alvo de 44 px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openParent(page);
    await expect(page.locator("#delegation-panel")).toBeVisible();
    await expect(page.locator("#delegation-status")).toContainText("1 ativa");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const open = page.locator(`[data-delegation-id="${CHILD_DONE}"]`).getByRole("link", { name: "Abrir sessão" });
    await expect(open).toBeVisible();
    const box = await open.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(await axeViolations(page)).toEqual([]);
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, "after-session-delegation-mobile.png") });
  });
});
