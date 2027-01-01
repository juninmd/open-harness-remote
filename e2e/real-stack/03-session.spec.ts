import { authenticate, axeViolations, expect, smallTextCount, state, test } from "./fixtures";

test.describe("real-stack session: conversation, approvals, usage popover, view modes, validation and layout", () => {
  test("conversation widgets, tool calls, approvals and question card work end-to-end", async ({ page }) => {
    const s = state();
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${s.ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    if (process.env.HARNESS_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/real-stack-session-desktop-dark.png` });
    }

    await expect(page.locator("#context-meter")).toBeVisible();
    expect(await page.locator("#context-meter").getAttribute("title") ?? "").toContain("tokens");

    const todoPanel = page.locator("#todo-panel");
    await todoPanel.waitFor({ timeout: 8_000 });
    const todoDetails = todoPanel.locator("details").first();
    if (!(await todoDetails.evaluate(element => (element as HTMLDetailsElement).open))) {
      await todoPanel.locator("summary").first().click();
    }
    await expect(todoDetails).toHaveAttribute("open", "");
    await expect(todoPanel).toContainText("Plano do agente");
    await expect(todoPanel).toContainText("Reproduzir a falha de login");
    await expect(todoPanel).toContainText("Corrigir a sessão expirada");

    await page.locator(".worklog-summary").first().click();
    const worklog = page.locator(".worklog-body").first();
    await worklog.waitFor({ timeout: 5_000 });
    await expect(worklog).toContainText(/bun test|12 pass|src\/session\.ts/);

    await expect(page.locator('#messages [data-artifact-slug="dashboard-login"]')).toBeVisible();
    await expect(page.locator("#artifacts-mode .artifact-count")).toHaveText("5");

    const approvals = page.locator("#approvals .approval-card");
    await approvals.first().waitFor({ timeout: 8_000 });
    await expect(approvals).toHaveCount(3);
    const firstApproval = await approvals.first().innerText();
    expect(firstApproval).toContain("Autorização necessária");
    expect(firstApproval).toContain("Permitir uma vez");
    expect(firstApproval).toContain("Permitir sempre");
    expect(firstApproval).toContain("Recusar");
    await approvals.filter({ hasText: "rm -rf /" }).getByRole("button", { name: "Recusar" }).click();
    await expect(approvals).toHaveCount(2);
    expect(await page.locator("#approvals").innerText()).not.toContain("rm -rf /");

    const questionCard = page.locator("#questions .question-card");
    await questionCard.waitFor({ timeout: 8_000 });
    const questionText = await questionCard.innerText();
    expect(questionText).toContain("Qual banco devo usar no teste?");
    expect(questionText).toContain("Postgres");
    expect(questionText).toContain("SQLite");
    await questionCard.getByText("Postgres", { exact: true }).click();
    await questionCard.getByRole("button", { name: "Responder" }).click();
    await expect(page.locator("#questions")).toBeHidden();
  });

  test("usage popover shows model, context window and token breakdown and closes with Escape", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await page.locator("#context-meter").click();
    const popover = page.locator("#context-popover");
    await popover.waitFor({ state: "visible", timeout: 5_000 });
    await expect(popover).toContainText("Janela de contexto");
    await expect(popover).toContainText("Modelo ativo");
    await expect(popover).toContainText("mock/mock-echo");
    await expect(popover).toContainText("Usado");
    await expect(popover).toContainText("Limite");
    await expect(popover).toContainText("Restante");
    await expect(popover).toContainText("Entrada");
    await expect(popover).toContainText("Saída");
    await expect(popover).toContainText("Cache lido");
    await expect(popover).toContainText("Total");
    await expect(popover).toContainText(/turnos?/);
    await expect(popover).toContainText("Ver cota em Configurações");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(page.locator("#context-meter")).toBeFocused();
  });

  test("view modes Resumo/Normal/Detalhado collapse and expand the worklog and persist", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    const pick = async (mode: string) => {
      await page.locator("#session-menu-toggle").click();
      await page.locator(`#conversation-view-mode [data-view-mode="${mode}"]`).click();
    };
    await page.locator("#session-menu-toggle").click();
    const viewMode = page.locator("#conversation-view-mode");
    await expect(viewMode.locator("button")).toHaveCount(3);
    const modes = await viewMode.innerText();
    expect(modes).toContain("Resumo");
    expect(modes).toContain("Normal");
    expect(modes).toContain("Detalhado");

    await viewMode.locator('[data-view-mode="summary"]').click();
    await expect(page.locator(".worklog").first()).toHaveClass(/is-compact/);
    expect(await page.evaluate(() => localStorage.getItem("harness.conversationViewMode"))).toBe("summary");
    await page.reload();
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await expect(page.locator('#conversation-view-mode [data-view-mode="summary"]')).toHaveAttribute("aria-pressed", "true");
    await pick("verbose");
    await expect(page.locator(".worklog").first()).not.toHaveClass(/is-compact/);
    await expect(page.locator(".worklog-body").first()).toBeVisible();
    await pick("normal");
  });

  test("verify.md validation gate runs from the UI and shows approved baseline and commands", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await page.locator("#diff-mode").click();
    await page.locator("#validation-panel").waitFor({ timeout: 8_000 });
    await page.locator("#validation-run").click();
    await expect(page.locator("#validation-status")).toContainText("Validação aprovada", { timeout: 15_000 });
    const status = await page.locator("#validation-status").innerText();
    expect(status).toContain("verify.md");
    const commands = await page.locator("#validation-commands").innerText();
    expect(commands).toContain("bun run check");
    expect(commands).toContain("bun test");
    const baseline = await page.locator("#validation-baseline").innerText().catch(() => "");
    expect(baseline).toContain("aprovado");
  });

  test("typography scale, 13px floor, 3-zone desktop layout and axe AA pass", async ({ page }) => {
    await authenticate(page, "alice", "dark");
    await page.goto(`/session?id=${state().ids.aliceRunning}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    const typography = await page.evaluate(async () => {
      await document.fonts.ready;
      const css = getComputedStyle(document.documentElement);
      const tokens = ["--fs-display", "--fs-h1", "--fs-h2", "--fs-h3", "--fs-body", "--fs-small", "--fs-caption", "--fs-label", "--fs-mono"]
        .map(name => [name, css.getPropertyValue(name).trim()]);
      const bodyFont = getComputedStyle(document.body).fontFamily;
      const title = document.querySelector("#title");
      const titleFont = title ? getComputedStyle(title).fontFamily : "";
      const monoElement = document.querySelector("code, pre, kbd");
      const monoFont = monoElement ? getComputedStyle(monoElement).fontFamily : "";
      const sidebar = document.querySelector(".app-sidebar")?.getBoundingClientRect();
      const chat = document.querySelector("#chat-pane")?.getBoundingClientRect();
      return { tokens, bodyFont, titleFont, monoFont, sidebar: sidebar ? { w: sidebar.width } : null, chat: chat ? { w: chat.width } : null };
    });
    expect(typography.tokens.every(([, value]) => value.length > 0)).toBe(true);
    expect(typography.bodyFont).toContain("Inter");
    expect(typography.titleFont).toContain("Plus Jakarta Sans");
    expect(typography.monoFont).toContain("JetBrains Mono");
    const small = await smallTextCount(page);
    expect(small.count, JSON.stringify(small.sample)).toBe(0);
    expect(typography.sidebar?.w).toBeGreaterThanOrEqual(200);
    expect(typography.sidebar?.w).toBeLessThanOrEqual(300);
    expect(typography.chat?.w).toBeGreaterThan(400);

    if (!(await page.locator("#inspector").isVisible().catch(() => false))) {
      await page.locator("#inspector-toggle").click();
    }
    await expect(page.locator("#inspector")).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
  });
});
