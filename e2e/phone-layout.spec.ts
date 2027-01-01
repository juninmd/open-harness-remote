import { expect, test } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await mockApi(page, createMockState());
  await page.route("**/api/sessions/*/diff**", route => route.fulfill({ json: {
    branch: "harness/x", status: " M src/app.ts", stat: "1 file changed", untracked: [],
    files: [{ path: "src/app.ts", additions: 1, deletions: 0, status: "modified", diff: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n const a = 1;\n+const phoneVisible = true;\n" }],
  } }));
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toBeVisible();
  await expect(page.locator("#diff-chip")).toBeVisible();
});

test("the transcript keeps the screen and every view stays one tap away", async ({ page }) => {
  await expect(page.locator(".session-toolbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Mais ações da sessão" }).click();
  await page.locator("#preview-mode").click();
  await page.getByRole("button", { name: "Voltar para a conversa" }).click();
  await expect(page.locator("#messages")).toBeInViewport();
});

test("the changed code is reachable and readable", async ({ page }) => {
  await page.locator("#diff-chip").click();
  const line = page.getByText("const phoneVisible = true;");
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Lado a lado" })).toBeHidden();
});

test("session actions in the list open on demand", async ({ page }) => {
  await page.goto("/");
  const row = page.locator(".session-card").first();
  await expect(row.locator(".session-card-actions")).toBeHidden();
  await row.locator(".session-more").click();
  await expect(row.locator(".session-card-actions")).toBeVisible();
});

test("a new session can still start from another branch", async ({ page }) => {
  await page.goto("/");
  await page.locator("#base-branch-field summary").click();
  await expect(page.getByRole("combobox", { name: "Branch base" })).toBeInViewport();
});
