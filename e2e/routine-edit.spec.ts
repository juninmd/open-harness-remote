import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 } });

test("rotina existente é editada sem criar outra, e o horário só vai quando muda", async ({ page }) => {
  const state = await mockApi(page);
  const { id, title } = state.routines[0]!;
  const total = state.routines.length;
  await page.goto("/settings#routines-settings");
  const card = page.locator(`[data-routine-id="${id}"]`);
  const editor = card.getByRole("group", { name: `Editar ${title}` });
  const save = async () => {
    const request = page.waitForRequest(item => item.url().endsWith(`/api/routines/${id}`) && item.method() === "PUT");
    await editor.getByRole("button", { name: "Salvar alterações" }).click();
    return (await request).postDataJSON() as Record<string, unknown>;
  };

  await card.getByRole("button", { name: "Editar" }).click();
  await expect(editor.getByLabel("Prompt")).toHaveValue(state.routines[0]!.prompt);
  await editor.getByLabel("Prompt").fill("Novo prompt");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const kept = await save();
  expect(kept).toMatchObject({ title, prompt: "Novo prompt", openPr: true, priority: "medium", maxMinutes: 60, maxTokens: null });
  expect(kept).not.toHaveProperty("cronExpression");
  await expect(editor).toHaveCount(0);

  await card.getByRole("button", { name: "Editar" }).click();
  await editor.getByLabel("Título").fill("");
  await expect(editor.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();
  await editor.getByLabel("Título").fill("Higiene diária");
  await editor.getByLabel("Agendamento").fill("0 9 * * *");
  await editor.getByLabel("Agendamento").press("Enter");
  await expect(card).toContainText("Higiene diária");
  await expect(card).toContainText("0 9 * * *");
  await expect(page.locator("#routines-list [data-routine-id]")).toHaveCount(total);
});
