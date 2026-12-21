import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BASELINE_RESULT_MARKER,
  VALIDATION_RESULT_MARKER,
  isValidationRunResult,
  runBaselineCheck,
  verifyWorkspace,
  type ValidationRunResult,
} from "../src/server/validation";

const mode = process.env.HARNESS_VALIDATION_MODE === "baseline" ? "baseline" : "validation";
const workspace = process.env.HARNESS_VALIDATION_DIR || process.cwd();
const timeout = Number(process.env.HARNESS_VALIDATION_TIMEOUT_MS);
const options = {
  log: (line: string) => console.error(line),
  ...(Number.isFinite(timeout) && timeout > 0 ? { timeoutMs: timeout } : {}),
};

async function writeOutput(result: ValidationRunResult) {
  const outputPath = process.env.HARNESS_VALIDATION_OUTPUT;
  if (!outputPath) return;
  await mkdir(dirname(outputPath), { recursive: true });
  await Bun.write(outputPath, JSON.stringify(result));
}

async function readBaseline(): Promise<ValidationRunResult | undefined> {
  const path = process.env.HARNESS_BASELINE_FILE || "/session/.harness/baseline.json";
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return isValidationRunResult(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  if (mode === "baseline") {
    const result = await runBaselineCheck(workspace, options);
    await writeOutput(result);
    console.log(`${BASELINE_RESULT_MARKER}${JSON.stringify(result)}`);
    return;
  }
  const result = await verifyWorkspace(workspace, options);
  const baseline = await readBaseline();
  if (baseline) console.log(`${BASELINE_RESULT_MARKER}${JSON.stringify(baseline)}`);
  await writeOutput(result);
  console.log(`${VALIDATION_RESULT_MARKER}${JSON.stringify(result)}`);
}

main().catch(failure => {
  console.error(failure instanceof Error ? failure.message : String(failure));
  process.exit(1);
});
