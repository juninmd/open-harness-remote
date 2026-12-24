import { test as base, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type RealStackState = {
  baseUrl: string;
  tokens: { alice: string; bob: string; apiToken: string };
  ids: {
    aliceRunning: string;
    aliceStopped: string;
    aliceArchived: string;
    bobRunning: string;
    aliceRoutineEnabled: string;
    bobRoutine: string;
  };
};

let cachedState: RealStackState | undefined;
export function state(): RealStackState {
  if (cachedState) return cachedState;
  const path = process.env.HARNESS_REAL_STACK_STATE;
  if (!path) throw new Error("HARNESS_REAL_STACK_STATE is not set. Run `bun run test:real-stack`.");
  cachedState = JSON.parse(readFileSync(path, "utf8")) as RealStackState;
  return cachedState;
}

const EXPECTED_FAILURES = [/\/auth\/token$/, /example\.com\/qa-leak/];

type PageGuard = {
  cspErrors: string[];
  consoleErrors: string[];
  assertClean(): void;
};

function watchPage(page: Page): PageGuard {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const badResponses: Array<{ status: number; url: string }> = [];
  const failedRequests: Array<{ url: string; failure?: string }> = [];
  const cspErrors: string[] = [];

  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/Content Security Policy|Refused to connect/i.test(text)) {
      cspErrors.push(text.slice(0, 500));
      return;
    }
    if (/example\.com/i.test(text)) return;
    const location = message.location().url;
    if (/status of 401/.test(text) && /\/auth\/token$/.test(location)) return;
    if (/net::ERR_CONNECTION_RESET/.test(text)) return;
    if (/favicon\.ico|Download the React DevTools/i.test(text)) return;
    consoleErrors.push(text.slice(0, 500));
  });
  page.on("pageerror", error => pageErrors.push(error.message.slice(0, 500)));
  page.on("response", response => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    if (EXPECTED_FAILURES.some(pattern => pattern.test(url))) return;
    badResponses.push({ status, url });
  });
  page.on("requestfailed", request => {
    const url = request.url();
    if (EXPECTED_FAILURES.some(pattern => pattern.test(url))) return;
    if (url.includes("/events") || url.includes("example.com") || url.endsWith("/icon.svg")) return;
    const failure = request.failure()?.errorText ?? "";
    if (/ERR_ABORTED/.test(failure)) return;
    if (url.includes("favicon.ico")) return;
    failedRequests.push({ url, failure: request.failure()?.errorText });
  });

  return {
    cspErrors,
    consoleErrors,
    assertClean() {
      expect(consoleErrors, "unexpected console errors").toEqual([]);
      expect(pageErrors, "unexpected page errors").toEqual([]);
      expect(badResponses, "unexpected 4xx/5xx responses").toEqual([]);
      expect(failedRequests, "unexpected failed requests").toEqual([]);
    },
  };
}

export const test = base.extend<{ pageGuard: PageGuard }>({
  pageGuard: [async ({ page }, use) => {
    const guard = watchPage(page);
    await use(guard);
    guard.assertClean();
  }, { auto: true }],
});

export { expect };

export async function setTheme(owner: "alice" | "bob", theme: "dark" | "light"): Promise<void> {
  const s = state();
  const response = await fetch(`${s.baseUrl}/api/settings/providers`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: s.baseUrl, Cookie: `harness_session=${s.tokens[owner]}` },
    body: JSON.stringify({ appTheme: theme }),
  });
  if (!response.ok) throw new Error(`setTheme(${owner}, ${theme}) failed with HTTP ${response.status}: ${await response.text()}`);
  await response.body?.cancel().catch(() => undefined);
}

export async function authenticate(page: Page, owner: "alice" | "bob", theme?: "dark" | "light"): Promise<void> {
  const s = state();
  await page.context().addCookies([{
    name: "harness_session",
    value: s.tokens[owner],
    url: s.baseUrl,
    httpOnly: true,
    sameSite: "Lax",
  }]);
  if (theme) await setTheme(owner, theme);
}

export async function chooseCombobox(page: Page, id: string, optionName: string): Promise<void> {
  await page.locator(`#${id}`).click();
  const option = page.getByRole("option", { name: optionName, exact: false }).first();
  await option.waitFor({ state: "visible", timeout: 5_000 });
  await option.click();
}

export async function axeViolations(page: Page): Promise<Array<{ id: string; help: string; nodes: number }>> {
  const source = readFileSync(resolve(process.cwd(), "node_modules/axe-core/axe.min.js"), "utf8");
  await page.evaluate(script => { new Function(script)(); }, source);
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: Array<unknown> }> }> } }).axe;
    const result = await axe.run({ exclude: [["svg"], [".xterm"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return result.violations.map(item => ({ id: item.id, help: item.help, nodes: item.nodes.length }));
  });
}

export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

export async function smallTextCount(page: Page): Promise<{ count: number; sample: unknown[] }> {
  return page.evaluate(() => {
    const tooSmall: Array<{ tag: string; cls: string; size: number; text: string }> = [];
    for (const element of document.querySelectorAll("body *")) {
      if (!(element instanceof HTMLElement) || element.closest("svg")) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const text = Array.from(element.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent?.trim()).join("");
      if (!text) continue;
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      if (size < 12.99) tooSmall.push({ tag: element.tagName, cls: String(element.className).slice(0, 40), size, text: text.slice(0, 40) });
    }
    return { count: tooSmall.length, sample: tooSmall.slice(0, 10) };
  });
}
