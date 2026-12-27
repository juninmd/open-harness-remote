import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

const OUT = join(process.cwd(), "test-results", "environment");

test("tela de configurações do ambiente lista, adiciona e salva variáveis e egress", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await mockApi(page);

  let state = {
    envVars: [
      { name: "APP_ENV", value: "staging", secret: false, configured: true },
      { name: "API_TOKEN", secret: true, configured: true },
    ],
    egressAllowlist: [
      { target: "api.example.com", ports: [443], note: "API externa" },
      { target: "203.0.113.10", ports: [443], note: "Gateway corporativo" },
    ],
    networkPolicyYaml: [
      "apiVersion: networking.k8s.io/v1",
      "kind: NetworkPolicy",
      "metadata:",
      "  name: session-egress-allowlist",
      "  namespace: harness-sessions",
      "spec:",
      "  podSelector: {}",
      "  policyTypes: [\"Egress\"]",
      "  egress:",
      "    - to:",
      "        - ipBlock:",
      "            cidr: 203.0.113.10/32",
      "      ports:",
      "        - { protocol: TCP, port: 443 }",
    ].join("\n"),
    egressSync: {
      applied: true,
      policyName: "session-egress-allowlist-1234567890ab",
      appliedCidrCount: 2,
      resolvedHostCount: 1,
      pendingHostnames: [],
      syncedAt: "2026-12-24T19:00:00.000Z",
    },
    encryptionEnabled: true,
    envVarsUnreadable: false,
    updatedAt: "2026-12-24T19:00:00.000Z",
  };

  await page.route("**/api/environment-settings", async route => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        envVars: Array<{ name: string; value?: string; secret?: boolean; keepExisting?: boolean }>;
        egressAllowlist: Array<{ target: string; ports?: string; note?: string }>;
      };
      const nextRules = body.egressAllowlist.map(rule => ({
        target: rule.target,
        ports: (rule.ports ?? "").split(",").map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0),
        note: rule.note ?? "",
      }));
      state = {
        ...state,
        envVars: body.envVars.map(item => ({
          name: item.name,
          ...(item.secret ? {} : { value: item.value ?? "" }),
          secret: Boolean(item.secret),
          configured: true,
        })),
        egressAllowlist: nextRules,
        egressSync: {
          ...state.egressSync,
          applied: true,
          appliedCidrCount: nextRules.length,
          resolvedHostCount: nextRules.filter(rule => !/^\d/.test(rule.target)).length,
        },
      };
    }
    await route.fulfill({ json: state });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/environment");
  await expect(page.locator("#environment-form")).toBeVisible();
  await expect(page.locator("#env-vars-list")).toContainText("Configurada");
  await expect(page.locator("#egress-sync-status")).toContainText("Sincronização automática ativa no cluster");
  await page.screenshot({ path: join(OUT, "desktop-environment.png"), fullPage: true });

  await page.click("#env-add-var");
  await page.fill("#env-name-2", "LOG_LEVEL");
  await page.fill("#env-value-2", "info");
  await page.click("#egress-add-rule");
  await page.fill("#egress-target-2", "registry.npmjs.org");
  await page.click("#env-save");
  await expect(page.locator("#env-status")).toContainText("Configurações do ambiente salvas");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("#environment-form")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(OUT, "phone-environment.png"), fullPage: true });
});
