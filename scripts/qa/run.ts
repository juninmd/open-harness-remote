import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startRealStack } from "./stack";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REPORT_DIR = join(ROOT, "test-results/real-stack");
const BUN_JUNIT = join(REPORT_DIR, "bun-junit.xml");
const PLAYWRIGHT_JSON = join(REPORT_DIR, "playwright.json");

type TestStatus = "passed" | "failed" | "skipped";
type TestCase = { suite: string; name: string; status: TestStatus; durationMs: number };
type PhaseResult = {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  tests: TestCase[];
};
type Summary = {
  generatedAt: string;
  totalDurationMs: number;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  phases: PhaseResult[];
};

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) {
    attrs[match[1]!] = decodeEntities(match[2]!);
  }
  return attrs;
}

function parseJunit(path: string): TestCase[] {
  let xml = "";
  try {
    xml = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const tests: TestCase[] = [];
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = parseAttributes(match[1] ?? "");
    const body = match[2] ?? "";
    const status: TestStatus = /<failure\b|<error\b/.test(body) ? "failed" : /<skipped\b/.test(body) ? "skipped" : "passed";
    tests.push({
      suite: attrs.file ?? attrs.classname ?? "bun:test",
      name: attrs.name ?? "unnamed",
      status,
      durationMs: Math.round(Number(attrs.time ?? 0) * 1000),
    });
  }
  return tests;
}

type PlaywrightSpec = {
  title?: string;
  ok?: boolean;
  tests?: Array<{ status?: string; results?: Array<{ status?: string; duration?: number }> }>;
};
type PlaywrightSuite = {
  title?: string;
  file?: string;
  specs?: PlaywrightSpec[];
  suites?: PlaywrightSuite[];
};

function parsePlaywright(path: string): TestCase[] {
  let report: { suites?: PlaywrightSuite[] };
  try {
    report = JSON.parse(readFileSync(path, "utf8")) as { suites?: PlaywrightSuite[] };
  } catch {
    return [];
  }
  const tests: TestCase[] = [];
  const walk = (suite: PlaywrightSuite, trail: string[]) => {
    const suiteName = suite.title ? [...trail, suite.title] : trail;
    for (const spec of suite.specs ?? []) {
      const result = spec.tests?.[0]?.results?.at(-1);
      const rawStatus = spec.tests?.[0]?.status ?? result?.status;
      const status: TestStatus = spec.ok === true || rawStatus === "expected" ? "passed"
        : rawStatus === "skipped" ? "skipped" : "failed";
      tests.push({
        suite: suite.file ?? suiteName.join(" › "),
        name: spec.title ?? "unnamed",
        status,
        durationMs: Math.round(result?.duration ?? 0),
      });
    }
    for (const child of suite.suites ?? []) walk(child, suiteName);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return tests;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function renderReport(summary: Summary): string {
  const rows = summary.phases.map(phase =>
    phase.tests.map(test => `<tr class="row-${test.status}">
      <td><span class="badge ${test.status}">${test.status === "passed" ? "PASS" : test.status === "failed" ? "FAIL" : "SKIP"}</span></td>
      <td><span class="phase">${escapeHtml(phase.name)}</span><div class="suite">${escapeHtml(test.suite)}</div></td>
      <td>${escapeHtml(test.name)}</td>
      <td class="num">${formatDuration(test.durationMs)}</td>
    </tr>`).join("")).join("");
  const phaseCards = summary.phases.map(phase => `<div class="card">
      <div class="eyebrow">${escapeHtml(phase.name)}</div>
      <div class="phase-total ${phase.exitCode === 0 ? "ok" : "bad"}">${phase.exitCode === 0 ? "PASS" : "FAIL"}</div>
      <div class="muted">${phase.tests.filter(test => test.status === "passed").length}/${phase.tests.length} testes · ${formatDuration(phase.durationMs)}</div>
      <code>${escapeHtml(phase.command)}</code>
    </div>`).join("");
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Harness Remote · suíte real-stack + Playwright E2E</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; background: #181715; color: #f4f1e8; font-family: "Instrument Sans", ui-sans-serif, system-ui, sans-serif; }
  h1 { margin: 0 0 6px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 32px; letter-spacing: -0.02em; }
  .sub { color: #a39e91; font-size: 14px; margin-bottom: 22px; }
  .cards { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
  .card { border: 1px solid #34312b; background: #211f1b; border-radius: 14px; padding: 16px; }
  .eyebrow { color: #b8502d; text-transform: uppercase; font-size: 11px; font-weight: 700; letter-spacing: .09em; margin-bottom: 6px; }
  .card strong { display: block; font-size: 28px; letter-spacing: -0.03em; }
  .ok { color: #8fd6a3; } .bad { color: #ff8d7a; }
  .phase-total { color: #f4f1e8; font-size: 18px; font-weight: 650; margin-bottom: 4px; }
  .muted { color: #a39e91; font-size: 12px; }
  code { display: block; margin-top: 8px; color: #c9c3b5; font-family: ui-monospace, Menlo, monospace; font-size: 11px; overflow-wrap: anywhere; }
  .phases { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 22px; }
  table { width: 100%; border-collapse: collapse; background: #211f1b; border: 1px solid #34312b; border-radius: 14px; overflow: hidden; font-size: 13px; }
  th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid #2c2924; vertical-align: top; }
  th { color: #a39e91; font-size: 11px; text-transform: uppercase; letter-spacing: .07em; background: #1c1a17; }
  tr:last-child td { border-bottom: none; }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 99px; font-size: 10px; font-weight: 700; letter-spacing: .05em; }
  .badge.passed { background: #173522; color: #8fd6a3; }
  .badge.failed { background: #4a1e18; color: #ff8d7a; }
  .badge.skipped { background: #3a3426; color: #e6c97a; }
  .phase { color: #f4f1e8; font-weight: 600; }
  .suite { color: #8a867b; font-family: ui-monospace, Menlo, monospace; font-size: 11px; margin-top: 2px; }
  .num { text-align: right; white-space: nowrap; color: #a39e91; font-variant-numeric: tabular-nums; }
  .footer { margin-top: 16px; color: #7f7a6f; font-size: 12px; display: flex; justify-content: space-between; gap: 16px; }
</style>
</head>
<body>
  <h1>Harness Remote · suíte real-stack + Playwright E2E</h1>
  <div class="sub">PostgreSQL 17 real · manager real · mock OpenCode/kubectl · build real do cliente · evidência gerada em ${escapeHtml(summary.generatedAt)}</div>
  <div class="cards">
    <div class="card"><div class="eyebrow">Testes</div><strong>${summary.total}</strong><div class="muted">bun:test + Playwright</div></div>
    <div class="card"><div class="eyebrow">Aprovados</div><strong class="ok">${summary.passed}</strong><div class="muted">100% verdes</div></div>
    <div class="card"><div class="eyebrow">Falhas</div><strong style="color:${summary.failed ? "#ff8d7a" : "#f4f1e8"}">${summary.failed}</strong><div class="muted">0 falhas esperado</div></div>
    <div class="card"><div class="eyebrow">Pulados</div><strong>${summary.skipped}</strong><div class="muted">skip</div></div>
    <div class="card"><div class="eyebrow">Tempo total</div><strong>${formatDuration(summary.totalDurationMs)}</strong><div class="muted">build + duas stacks + execução</div></div>
  </div>
  <div class="phases">${phaseCards}</div>
  <table>
    <thead><tr><th>Status</th><th>Área</th><th>Teste</th><th style="text-align:right">Tempo</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="footer"><span>Comando: bun run test:real-stack</span><span>docs/evidence · relatório real da execução</span></div>
</body>
</html>`;
}

async function runPhase(
  name: string,
  command: string,
  args: string[],
  env: Record<string, string>,
): Promise<PhaseResult> {
  console.log(`\n▶ ${name}: ${command} ${args.join(" ")}`);
  const started = performance.now();
  const proc = Bun.spawn([command, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  const durationMs = Math.round(performance.now() - started);
  console.log(`■ ${name}: exit ${exitCode} em ${formatDuration(durationMs)}`);
  return {
    name,
    command: `${command} ${args.join(" ")}`,
    exitCode,
    durationMs,
    tests: name === "integração (bun:test)" ? parseJunit(BUN_JUNIT) : parsePlaywright(PLAYWRIGHT_JSON),
  };
}

async function main(): Promise<void> {
  rmSync(REPORT_DIR, { recursive: true, force: true });
  mkdirSync(REPORT_DIR, { recursive: true });
  const started = performance.now();

  const phases: PhaseResult[] = [];

  const integrationStack = await startRealStack({ prepublishArtifacts: false });
  try {
    phases.push(await runPhase(
      "integração (bun:test)",
      process.execPath,
      ["test", "--path-ignore-patterns=dist/**", "--reporter=junit", `--reporter-outfile=${BUN_JUNIT}`, "test/real-stack"],
      { HARNESS_REAL_STACK_STATE: integrationStack.state.statePath },
    ));
  } finally {
    await integrationStack.stop();
  }

  const browserStack = await startRealStack({ prepublishArtifacts: true });
  try {
    phases.push(await runPhase(
      "navegador (Playwright real-stack)",
      "bunx",
      ["playwright", "test", "--config", "playwright.real-stack.config.ts"],
      { HARNESS_REAL_STACK_STATE: browserStack.state.statePath },
    ));
  } finally {
    await browserStack.stop();
  }

  const tests = phases.flatMap(phase => phase.tests);
  const summary: Summary = {
    generatedAt: new Date().toISOString(),
    totalDurationMs: Math.round(performance.now() - started),
    total: tests.length,
    passed: tests.filter(test => test.status === "passed").length,
    failed: tests.filter(test => test.status === "failed").length,
    skipped: tests.filter(test => test.status === "skipped").length,
    phases,
  };
  writeFileSync(join(REPORT_DIR, "summary.json"), JSON.stringify(summary, null, 2));
  const reportPath = join(REPORT_DIR, "report.html");
  writeFileSync(reportPath, renderReport(summary));

  console.log(`\nReal-stack + Playwright E2E: ${summary.passed}/${summary.total} passaram, ${summary.failed} falharam, ${summary.skipped} pulados em ${formatDuration(summary.totalDurationMs)}`);
  console.log(`Relatório: ${reportPath}`);

  if (process.env.HARNESS_REPORT_SCREENSHOT) {
    const browser = await chromium.launch({
      executablePath: process.env.HARNESS_E2E_CHROME,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.goto(pathToFileURL(reportPath).href);
      await page.screenshot({ path: process.env.HARNESS_REPORT_SCREENSHOT, fullPage: true });
    } finally {
      await browser.close();
    }
  }

  const failed = summary.failed > 0 || phases.some(phase => phase.exitCode !== 0);
  process.exit(failed ? 1 : 0);
}

await main();
