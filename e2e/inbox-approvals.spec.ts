import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID, type MockApiState } from "./fixtures";

const PENDING = [
  { id: "perm-once", action: "shell", resources: ["bun test"] },
  { id: "perm-always", action: "shell", resources: ["git push origin main"] },
  { id: "perm-reject", action: "edit", resources: ["src/session.ts"] },
];

async function openInbox(page: Page): Promise<MockApiState> {
  const state = createMockState();
  state.permissions = PENDING.map(item => ({ ...item, resources: [...item.resources] }));
  await mockApi(page, state);
  await page.goto("/inbox");
  await expect(page.locator("#inbox-list .inbox-item.is-permission")).toHaveCount(PENDING.length);
  return state;
}

test.describe("aprovações centralizadas no inbox", () => {
  test("mostra autorizações pendentes no topo e responde cada ação ao vivo", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = await openInbox(page);

    const items = page.locator("#inbox-list .inbox-item");
    await expect(items.first()).toHaveClass(/is-permission/);
    const first = items.first();
    await expect(first).toContainText("Autorização pendente");
    await expect(first).toContainText("Autorização necessária · shell");
    await expect(first).toContainText("Corrigir bug de login");
    await expect(first).toContainText("bun test");
    await expect(first.getByRole("button", { name: "Permitir uma vez" })).toBeVisible();
    await expect(first.getByRole("button", { name: "Permitir sempre" })).toBeVisible();
    await expect(first.getByRole("button", { name: "Recusar" })).toBeVisible();
    await expect(first.getByRole("link", { name: "Abrir sessão" })).toHaveAttribute("href", `/session?id=${SESSION_ID}`);

    const expectReply = async (id: string, reply: "once" | "always" | "reject") => {
      const mutation = state.mutations.filter(item => item.path === `/api/sessions/${SESSION_ID}/permissions/${id}`).at(-1);
      expect(mutation).toMatchObject({ method: "POST", body: { reply } });
    };

    await first.getByRole("button", { name: "Permitir uma vez" }).click();
    await expect(page.locator("#inbox-list .inbox-item.is-permission")).toHaveCount(PENDING.length - 1);
    await expect(page.locator("#inbox-list")).not.toContainText("bun test");
    await expect(page.locator("#inbox-status")).toContainText("Autorização respondida.");
    await expectReply("perm-once", "once");

    const alwaysCard = page.locator("#inbox-list .inbox-item", { hasText: "git push origin main" });
    await alwaysCard.getByRole("button", { name: "Permitir sempre" }).click();
    await expect(page.locator("#inbox-list .inbox-item.is-permission")).toHaveCount(1);
    await expectReply("perm-always", "always");

    const rejectCard = page.locator("#inbox-list .inbox-item", { hasText: "src/session.ts" });
    await rejectCard.getByRole("button", { name: "Recusar" }).click();
    await expect(page.locator("#inbox-list .inbox-item.is-permission")).toHaveCount(0);
    await expect(page.locator("#inbox-status")).toContainText("Autorização recusada.");
    await expectReply("perm-reject", "reject");
    await expect(page.locator("#inbox-list")).toContainText("Atualizar documentação");
  });

  test("mostra erro claro e remove o cartão quando a autorização já foi respondida", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = createMockState();
    state.permissions = [{ id: "perm-race", action: "shell", resources: ["git status"] }];
    await mockApi(page, state);
    await page.route(`**/api/sessions/${SESSION_ID}/permissions/perm-race`, async route => {
      if (route.request().method() !== "POST") return route.fallback();
      state.permissions = state.permissions.filter(item => item.id !== "perm-race");
      await route.fulfill({ status: 409, json: { error: "O estado da conversa mudou. Consulte o histórico antes de tentar novamente." } });
    });
    await page.goto("/inbox");
    const card = page.locator("#inbox-list .inbox-item.is-permission");
    await expect(card).toContainText("git status");
    await card.getByRole("button", { name: "Permitir uma vez" }).click();
    await expect(page.locator("#error")).toBeVisible();
    await expect(page.locator("#error")).toContainText("O estado da conversa mudou");
    await expect(page.locator("#inbox-list .inbox-item.is-permission")).toHaveCount(0);
  });

  test("cabe no celular sem overflow e mantém os botões de aprovação com alvo de toque", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openInbox(page);
    await expect(page.locator("#inbox-list .inbox-item.is-permission").first()).toBeVisible();
    await expect(page.locator("#inbox-filters")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ["Permitir uma vez", "Permitir sempre", "Recusar"]) {
      const button = page.locator("#inbox-list .inbox-item.is-permission").first().getByRole("button", { name });
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});
