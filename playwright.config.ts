import { defineConfig } from "@playwright/test";

/**
 * Browser E2E and visual/accessibility audit against the real Vite client with
 * mocked `/api/**` fixtures (no database, cluster or OpenCode pod required).
 *
 * Run: bun run test:e2e (or `bun run audit:visual` for only axe/overflow checks).
 */
const WEB_PORT = Number(process.env.HARNESS_E2E_WEB_PORT ?? 5189);
const EXTERNAL = process.env.HARNESS_E2E_BASE_URL;
const baseURL = EXTERNAL ?? `http://127.0.0.1:${WEB_PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testIgnore: ["real-stack/**"],
  outputDir: "test-results/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: process.env.HARNESS_E2E_SCREENSHOT === "on" ? "on" : "only-on-failure",
    // Optional local/CI system Chrome; otherwise Playwright's installed Chromium is used.
    launchOptions: process.env.HARNESS_E2E_CHROME ? {
      executablePath: process.env.HARNESS_E2E_CHROME,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    } : undefined,
  },
  webServer: EXTERNAL ? undefined : {
    command: `bunx vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
