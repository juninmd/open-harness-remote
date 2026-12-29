import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createMockState, mockApi, SESSION_ID } from "./fixtures";

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve("axe-core/axe.min.js");
const OUT = join(process.cwd(), "test-results", "visual-audit");

const SCREENS: Array<{ id: string; path: string; waitFor: (page: Page) => Promise<void> }> = [
  {
    id: "sessions",
    path: "/",
    waitFor: async page => { await expect(page.locator("#sessions")).toContainText("Corrigir bug de login"); },
  },
  {
    id: "session",
    path: `/session?id=${SESSION_ID}`,
    waitFor: async page => {
      await expect(page.locator("#messages")).toContainText("Qual é o erro?");
      await expect(page.locator("#approvals")).toContainText("Autorização necessária");
    },
  },
  {
    id: "settings",
    path: "/settings",
    waitFor: async page => { await expect(page.locator("#provider-form")).toBeVisible(); },
  },
  {
    id: "inbox",
    path: "/inbox",
    waitFor: async page => {
      await expect(page.locator("#inbox-list")).toContainText("Autorização necessária");
      await expect(page.locator("#inbox-list")).toContainText("O agente tem uma pergunta");
      await expect(page.locator("#inbox-list")).toContainText("Segredo solicitado");
    },
  },
];

type AuditResult = {
  screen: string;
  viewport: string;
  horizontalOverflow: number;
  clipped: Array<{ tag: string; cls: string; right: number; text: string }>;
  axe: Array<{ id: string; impact?: string; nodes: number; help: string }>;
  ok: boolean;
};

async function measure(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
    };
    const clipped: Array<{ tag: string; cls: string; right: number; text: string }> = [];
    for (const element of document.querySelectorAll("body *")) {
      if (!visible(element) || element.closest(".xterm")) continue;
      const rect = element.getBoundingClientRect();
      if (rect.right > window.innerWidth + 1 && rect.left < window.innerWidth) {
        let parent = element.parentElement;
        let scrollable = false;
        while (parent) {
          if (/(auto|scroll)/.test(getComputedStyle(parent).overflowX)) { scrollable = true; break; }
          parent = parent.parentElement;
        }
        if (!scrollable) clipped.push({
          tag: element.tagName.toLowerCase(),
          cls: String((element as HTMLElement).className).slice(0, 60),
          right: Math.round(rect.right),
          text: (element.textContent ?? "").trim().slice(0, 40),
        });
      }
    }
    return { horizontalOverflow: doc.scrollWidth - doc.clientWidth, clipped: clipped.slice(0, 6) };
  });
}

async function runAxe(page: Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: Array<{ id: string; impact?: string; help: string; nodes: unknown[] }> }> } }).axe;
    const result = await axe.run(
      { exclude: [["svg"], [".xterm"]] },
      { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } },
    );
    return result.violations.map(violation => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.length,
    }));
  });
}

test.describe("auditoria visual e acessibilidade", () => {
  test.beforeAll(() => { mkdirSync(OUT, { recursive: true }); });

  for (const [viewportName, viewport] of [
    ["desktop", { width: 1440, height: 900 }],
    ["phone", { width: 390, height: 844 }],
  ] as const) {
    test(`1440/390 sem overflow, clipping ou violações axe (${viewportName})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const state = createMockState();
      state.secretRequests = [{
        id: "77777777-7777-4777-8777-777777777777",
        name: "STRIPE_API_KEY",
        reason: "Consultar cobranças de teste no ambiente de staging",
        requestedAt: new Date().toISOString(),
        replaces: false,
      }];
      await mockApi(page, state);
      const results: AuditResult[] = [];
      for (const screen of SCREENS) {
        await page.goto(screen.path);
        await screen.waitFor(page);
        const top = await measure(page);
        const axe = await runAxe(page);
        await page.screenshot({ path: join(OUT, `${viewportName}-${screen.id}.png`), fullPage: true });
        const ok = top.horizontalOverflow <= 1 && top.clipped.length === 0 && axe.length === 0;
        const row = { screen: screen.id, viewport: viewportName, horizontalOverflow: top.horizontalOverflow, clipped: top.clipped, axe, ok };
        results.push(row);
        expect(top.horizontalOverflow, `${screen.id} horizontal overflow`).toBeLessThanOrEqual(1);
        expect(top.clipped, `${screen.id} clipped elements`).toEqual([]);
        expect(axe, `${screen.id} axe violations`).toEqual([]);
      }
      writeFileSync(join(OUT, `${viewportName}-report.json`), JSON.stringify(results, null, 2));
    });
  }
});
