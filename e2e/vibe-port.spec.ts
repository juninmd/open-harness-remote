import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

const DIFF = {
  branch: "harness/11111111",
  status: "",
  stat: "3 files changed",
  files: [
    { path: "src/a.ts", additions: 2, deletions: 1, status: "modified", diff: "@@ -1,2 +1,3 @@\n-old\n+new\n+extra\n tail\n" },
    { path: "src/b.ts", additions: 1, deletions: 0, status: "modified", diff: "@@ -1 +1,2 @@\n keep\n+one\n" },
    { path: "src/c.ts", additions: 1, deletions: 0, status: "added", diff: "@@ -0,0 +1 @@\n+created\n" },
  ],
  untracked: [],
};

async function reviewRoutes(page: Page) {
  await page.route(/\/api\/sessions\/[^/]+\/diff(?:\?.*)?$/, route => route.fulfill({ status: 200, json: DIFF }));
  await page.route(/\/api\/sessions\/[^/]+\/validation$/, route => route.fulfill({ status: 200, json: { baseline: null, validation: null } }));
  await page.route(/\/api\/sessions\/[^/]+\/turns$/, route => route.fulfill({ status: 200, json: { turns: [] } }));
  await page.route("**/api/lanes", route => route.fulfill({ status: 200, json: { enabled: false, status: { repos: [] } } }));
}

function withTable(state: ReturnType<typeof createMockState>) {
  state.history.push({
    info: { id: "msg-table", role: "assistant", time: { created: Date.now() - 5_000 } },
    parts: [{ type: "text", text: "| Campo | Estado |\n| --- | --- |\n| Autenticação | Aprovada |\n| Testes | Passaram |" }],
  });
  return state;
}

test.describe("polimento portado do vibe-code", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("empilha tabela de duas colunas no celular e abre o quadro na coluna com cards", async ({ page }) => {
    const state = withTable(createMockState());
    state.sessions = state.sessions.filter(item => item.id === SESSION_ID);
    await mockApi(page, state);
    await reviewRoutes(page);

    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Autenticação");
    const tableLayout = await page.locator(".md-table").evaluate(element => {
      const table = element.querySelector("table")!;
      const row = element.querySelector("tbody tr")!;
      return { table: getComputedStyle(table).display, row: getComputedStyle(row).display };
    });
    expect(tableLayout).toEqual({ table: "block", row: "grid" });

    await page.goto("/board");
    await expect(page.locator("#board-columns")).toBeVisible();
    await expect.poll(() => page.locator("#board-columns").evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    const running = await page.locator(".board-column.is-in_progress").boundingBox();
    expect(running).not.toBeNull();
    expect(running!.x).toBeLessThan(390);
    expect(running!.x + running!.width).toBeGreaterThan(0);
  });

  test("mostra ajuda de atalhos com ? e pelo menu da paleta", async ({ page }) => {
    await mockApi(page, createMockState());
    await reviewRoutes(page);
    await page.goto(`/session?id=${SESSION_ID}`);
    await expect(page.locator("#messages")).toContainText("Qual é o erro?");
    await page.keyboard.press("?");
    const dialog = page.locator("#shortcuts-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Atalhos de teclado");
    await expect(dialog).toContainText("Marcar visto e avançar");
    await expect(dialog.getByRole("region", { name: "Revisão do diff" })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Fechar atalhos" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await expect(page.locator("#command-palette")).toContainText("Atalhos de teclado");
  });

  test("atalhos do diff marcam visto, avançam e voltam ao próximo não visto", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page, createMockState());
    await reviewRoutes(page);
    await page.goto(`/session?id=${SESSION_ID}`);
    await page.locator("#diff-mode").click();
    await expect(page.locator(".diff-file.is-active")).toHaveAttribute("data-path", "src/a.ts");
    await page.keyboard.press("j");
    await expect(page.locator(".diff-file.is-active")).toHaveAttribute("data-path", "src/b.ts");
    await page.keyboard.press("v");
    await expect(page.locator('.diff-file[data-path="src/b.ts"]')).toHaveClass(/is-viewed/);
    await expect(page.locator(".diff-file.is-active")).toHaveAttribute("data-path", "src/c.ts");
    await page.keyboard.press("u");
    await expect(page.locator(".diff-file.is-active")).toHaveAttribute("data-path", "src/a.ts");
    await expect(page.locator(".diff-shortcuts")).toContainText("visto e próximo");
  });

  test("teclas auxiliares do terminal aparecem no toque e enviam os bytes", async ({ page }) => {
    const sent: string[] = [];
    await mockApi(page, createMockState());
    await page.routeWebSocket(/\/api\/sessions\/[^/]+\/terminal/, ws => {
      ws.onMessage(message => { sent.push(String(message)); });
    });
    await page.goto(`/terminal?id=${SESSION_ID}`);
    await expect(page.locator(".terminal-keys")).toBeVisible();
    await page.getByRole("button", { name: "Escape", exact: true }).click();
    await expect.poll(() => sent.includes("\x1b")).toBe(true);
  });

  test("falha do servidor no login mostra frase, detalhe e tentar de novo", async ({ page }) => {
    await mockApi(page, createMockState());
    let failing = true;
    await page.route("**/api/auth", route => failing
      ? route.fulfill({ status: 503, json: { error: "Servidor em manutenção" } })
      : route.fallback());
    await page.goto("/");
    const alert = page.getByRole("alert").filter({ hasText: "Não consegui falar com o servidor." });
    await expect(alert).toContainText("Confira a conexão e tente de novo.");
    await expect(alert.locator("code")).toContainText("Servidor em manutenção");
    failing = false;
    await alert.getByRole("button", { name: "Tentar de novo" }).click();
    await expect(page.getByRole("heading", { name: "Visão geral" })).toBeVisible();
  });
});
