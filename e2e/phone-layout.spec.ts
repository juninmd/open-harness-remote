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
  await expect(page.locator("#diff-mode")).toBeVisible();
});

test("the session views fit on one line", async ({ page }) => {
  const hidden = await page.locator(".session-tabs").evaluate(tabs => tabs.scrollWidth - tabs.clientWidth);
  expect(hidden).toBeLessThanOrEqual(0);
});

test("the changed code is reachable and readable", async ({ page }) => {
  await page.locator("#diff-mode").click();
  const line = page.getByText("const phoneVisible = true;");
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Lado a lado" })).toBeHidden();
});
