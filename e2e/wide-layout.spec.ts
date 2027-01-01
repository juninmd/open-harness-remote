import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

async function openSession(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await mockApi(page, createMockState());
  await page.goto(`/session?id=${SESSION_ID}`);
  await expect(page.locator("#messages")).toContainText("Qual é o erro?");
}

test("a small laptop keeps the session title readable", async ({ page }) => {
  await openSession(page, 1024, 768);
  expect((await page.locator("#title").boundingBox())!.width).toBeGreaterThan(100);
  expect((await page.locator(".conversation-topbar").boundingBox())!.height).toBeLessThan(90);
});

test("a tablet can still reach every session view", async ({ page }) => {
  await openSession(page, 820, 1180);
  for (const id of ["#preview-mode", "#diff-mode", "#artifacts-mode"]) {
    await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
  }
});

test("the composer stays inside the chat when a side panel opens", async ({ page }) => {
  await openSession(page, 1280, 800);
  await page.locator("#diff-mode").click();
  const chat = (await page.locator("#chat-pane").boundingBox())!;
  const send = (await page.locator("#send").boundingBox())!;
  expect(send.x + send.width).toBeLessThanOrEqual(chat.x + chat.width);
});

test("the header keeps secondary actions in one menu", async ({ page }) => {
  await openSession(page, 1440, 900);
  await expect(page.locator("#inspector")).toBeHidden();
  await expect(page.locator("#conversation-view-mode")).toBeHidden();
  await page.locator("#session-menu-toggle").click();
  await expect(page.locator("#session-menu #conversation-view-mode")).toBeVisible();
  await expect(page.locator("#session-menu #export-conversation")).toBeVisible();
  // Every menu entry is named, never icon-only.
  expect((await page.locator("#session-menu #open-pr span").boundingBox())!.width).toBeGreaterThan(20);
});
