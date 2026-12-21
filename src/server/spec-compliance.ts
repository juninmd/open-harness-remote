import { extractJsonObject, type LlmFn } from "./llm";

export interface CriterionResult {
  criterion: string;
  met: boolean;
  evidence: string;
}

export interface SpecComplianceResult {
  success: boolean;
  unmetCriteria: string[];
  allResults: CriterionResult[];
}

const escapeCell = (value: unknown) =>
  String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");

export function formatSpecCompliance(results: CriterionResult[]): string {
  const met = results.filter(result => result.met).length;
  const rows = results.map(
    result => `| ${escapeCell(result.criterion)} | ${result.met ? "Met" : "Not Met"} | ${escapeCell(result.evidence)} |`,
  );
  return [
    "",
    "---",
    "## Spec Compliance",
    "",
    `**${met}/${results.length} criteria met**`,
    "",
    "| Criterion | Status | Evidence |",
    "|-----------|--------|----------|",
    ...rows,
  ].join("\n");
}

/** Pulls acceptance criteria from `- [ ]` items or an "Acceptance Criteria"/"Critérios de aceite" section. */
export function extractAcceptanceCriteria(description: string): string[] {
  const out: string[] = [];
  for (const match of description.matchAll(/^[\t ]*- \[ \]\s*(.+)$/gm)) {
    if (match[1]) out.push(match[1].trim());
  }
  if (out.length > 0) return out;
  const heading = /(?:acceptance criteria|crit[ée]rios de aceite|expected behavior)[:\s]*\n/i.exec(description);
  if (!heading) return out;
  for (const line of description.slice(heading.index + heading[0].length).split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#") || trimmed.startsWith("---")) break;
    const match = /^[-*]\s+(.+)$/.exec(trimmed) ?? /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (match?.[1]) out.push(match[1].trim());
  }
  return out;
}

export function buildCompliancePrompt(title: string, criteria: string[], diff: string): string {
  const list = criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n");
  return `You are a spec compliance validator. Check if the implementation satisfies the acceptance criteria. Do NOT modify files or run commands.

## Task
${title}

## Acceptance Criteria
${list}

## Implementation (git diff)
\`\`\`diff
${diff.slice(0, 100_000)}
\`\`\`

Respond with ONLY a JSON object:
{"criteria":[{"criterion":"text","met":true,"evidence":"why"}],"summary":"X/Y criteria met","passed":false}`;
}

export function buildComplianceRecoveryPrompt(
  title: string,
  unmet: { criterion: string; evidence: string }[],
): string {
  const list = unmet
    .map((item, index) => `${index + 1}. **${item.criterion}**\n   Reason: ${item.evidence}`)
    .join("\n\n");
  return `You are continuing work on: "${title}".
These acceptance criteria were NOT met:

${list}

Fix ONLY these, commit on the current branch, and leave the workspace clean. The harness publishes the branch; do not run git push and do not create a new branch or a PR.`;
}

export async function verifySpecCompliance(
  title: string,
  description: string,
  diff: string,
  llm?: LlmFn,
): Promise<SpecComplianceResult> {
  const criteria = extractAcceptanceCriteria(description);
  if (criteria.length === 0) return { success: true, unmetCriteria: [], allResults: [] };
  const fail = (evidence: string, message: string): SpecComplianceResult => ({
    success: false,
    unmetCriteria: [message],
    allResults: criteria.map(criterion => ({ criterion, met: false, evidence })),
  });
  if (!diff.trim()) return fail("Diff is empty", "Diff is empty, cannot verify criteria");
  if (!llm) return fail("LLM unavailable", "Failed to verify criteria: LLM unavailable");
  const content = await llm(
    buildCompliancePrompt(title, criteria, diff),
    "You return JSON objects representing spec compliance results.",
  );
  if (!content) return fail("LLM unavailable", "Failed to verify criteria: LLM unavailable");
  const parsed = extractJsonObject<{ criteria?: CriterionResult[] }>(content, "criteria");
  if (!parsed || !Array.isArray(parsed.criteria)) {
    return fail("Parse error", "Invalid LLM response for spec verification");
  }
  return {
    success: parsed.criteria.every(result => result.met !== false),
    unmetCriteria: parsed.criteria
      .filter(result => result.met === false)
      .map(result => `${result.criterion}: ${result.evidence}`),
    allResults: parsed.criteria,
  };
}
