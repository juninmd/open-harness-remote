import { describe, expect, test } from "bun:test";
import { appendEvidenceToPrBody, formatValidationEvidence } from "../src/server/pr-evidence";
import type { ValidationRunResult } from "../src/server/validation";

const result = (over: Partial<ValidationRunResult> = {}): ValidationRunResult => ({
  passed: true,
  skipped: false,
  summary: "lint=passed, test=passed",
  commands: ["bun run lint", "bun run test"],
  results: [
    { name: "lint", command: "bun run lint", source: "package_json", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 120 },
    { name: "test", command: "bun run test", source: "package_json", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 1500 },
  ],
  durationMs: 1620,
  ranAt: new Date().toISOString(),
  ...over,
});

describe("PR validation evidence", () => {
  test("formats real command results, durations and failure reasons", () => {
    const failed = result({
      passed: false,
      summary: "lint=passed, test=failed(2)",
      results: [
        { name: "lint", command: "bun run lint", source: "package_json", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 120 },
        { name: "test", command: "bun run test", source: "package_json", exitCode: 2, stdout: "", stderr: "FAIL 1 test", passed: false, reason: "exit 2 — FAIL 1 test", durationMs: 1500 },
      ],
    });
    const evidence = formatValidationEvidence(failed, result({ passed: false, summary: "typecheck=failed(1)" }));
    expect(evidence).toContain("## Evidências de validação");
    expect(evidence).toContain("**Validação determinística:** falhou");
    expect(evidence).toContain("✓ **lint** `bun run lint`");
    expect(evidence).toContain("✗ **test** `bun run test` (exit 2");
    expect(evidence).toContain("FAIL 1 test");
    expect(evidence).toContain("**Baseline antes do agente:** falhou");
  });

  test("marks skipped validation instead of pretending commands ran", () => {
    const evidence = formatValidationEvidence(result({ skipped: true, passed: true, summary: "No validation commands discovered", commands: [], results: [] }));
    expect(evidence).toContain("não executada");
    expect(evidence).toContain("No validation commands discovered");
    expect(evidence).not.toContain("✓");
  });

  test("surfaces verify.md source, checklist, preview and healthcheck metadata", () => {
    const verifyResult = result({
      source: "verify.md",
      checklist: ["empty payload", "unicode input"],
      previewUrl: "http://localhost:3000",
      healthcheckPath: "/healthz",
      summary: "verify_1=passed",
      commands: ["bun run check"],
      results: [
        { name: "verify_1", command: "bun run check", source: "verify", exitCode: 0, stdout: "", stderr: "", passed: true, reason: "passed", durationMs: 90 },
      ],
    });
    const evidence = formatValidationEvidence(verifyResult);
    expect(evidence).toContain("**Validação via verify.md:** `verify.md`");
    expect(evidence).toContain("**Preview:** `http://localhost:3000`");
    expect(evidence).toContain("**Healthcheck:** `/healthz`");
    expect(evidence).toContain("**Checklist do verify.md (2):**");
    expect(evidence).toContain("- empty payload");
    expect(evidence).toContain("- unicode input");
  });

  test("appends evidence and trims the original body to stay within the provider limit", () => {
    const evidence = formatValidationEvidence(result());
    const short = appendEvidenceToPrBody("Resumo do agente.", evidence, 8000);
    expect(short).toStartWith("Resumo do agente.");
    expect(short).toContain("## Evidências de validação");
    expect(short).toContain("✓ **test**");

    const long = appendEvidenceToPrBody("x".repeat(7900), evidence, 8000);
    expect(long.length).toBeLessThanOrEqual(8000);
    expect(long).toContain("## Evidências de validação");
    expect(long).toContain("…");
    expect(appendEvidenceToPrBody("", "", 8000)).toBe("");
  });
});
