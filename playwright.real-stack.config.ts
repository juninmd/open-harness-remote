import { defineConfig } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Real-stack Playwright E2E: manager + PostgreSQL + built client, with stub
 * OpenCode/kubectl started by `bun run test:real-stack` (scripts/qa/run.ts).
 * Run it through that script so the temporary database and stack are managed.
 */
function baseURL(): string {
  const statePath = process.env.HARNESS_REAL_STACK_STATE;
  if (!statePath) {
    throw new Error("HARNESS_REAL_STACK_STATE is not set. Run the browser phase through `bun run test:real-stack`.");
  }
  return (JSON.parse(readFileSync(statePath, "utf8")) as { baseUrl: string }).baseUrl;
}

export default defineConfig({
  testDir: "./e2e/real-stack",
  outputDir: "test-results/real-stack/playwright",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: resolve("test-results/real-stack/playwright.json") }]],
  use: {
    baseURL: baseURL(),
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: process.env.HARNESS_E2E_SCREENSHOT === "on" ? "on" : "only-on-failure",
    // Optional local/CI system Chrome; otherwise Playwright's installed Chromium is used.
    launchOptions: process.env.HARNESS_E2E_CHROME ? {
      executablePath: process.env.HARNESS_E2E_CHROME,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    } : undefined,
  },
});
