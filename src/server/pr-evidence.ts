import type { ValidationCommandResult, ValidationRunResult } from "./validation";

function oneLine(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function durationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0.0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function commandLine(result: ValidationCommandResult): string {
  const icon = result.passed ? "✓" : "✗";
  const command = `\`${oneLine(result.command, 160).replaceAll("`", "'")}\``;
  const outcome = result.passed
    ? durationLabel(result.durationMs)
    : `exit ${result.exitCode} · ${durationLabel(result.durationMs)} — ${oneLine(result.reason, 240)}`;
  return `- ${icon} **${oneLine(result.name, 60)}** ${command} (${outcome})`;
}

function isVerifySource(source: string | undefined): boolean {
  return typeof source === "string" && /(?:^|\/)verify\.md$/i.test(source);
}

function verifyBlock(result: ValidationRunResult): string[] {
  const lines: string[] = [];
  if (isVerifySource(result.source)) {
    lines.push(`**Validação via verify.md:** \`${oneLine(result.source!, 80)}\``);
  }
  if (result.previewUrl) lines.push(`**Preview:** \`${oneLine(result.previewUrl, 200)}\``);
  if (result.healthcheckPath) lines.push(`**Healthcheck:** \`${oneLine(result.healthcheckPath, 120)}\``);
  if (result.checklist?.length) {
    const maxItems = 8;
    lines.push(`**Checklist do verify.md (${result.checklist.length}):**`);
    for (const item of result.checklist.slice(0, maxItems)) lines.push(`- ${oneLine(item, 180)}`);
    if (result.checklist.length > maxItems) lines.push(`- _…e mais ${result.checklist.length - maxItems} itens._`);
  }
  return lines;
}

function phaseBlock(title: string, result: ValidationRunResult, maxLines = 12): string[] {
  if (result.skipped) {
    return [`**${title}:** não executada — ${oneLine(result.summary, 240)}`];
  }
  const status = result.passed ? "aprovada" : "falhou";
  const lines = [
    `**${title}:** ${status} (${durationLabel(result.durationMs)}) — ${oneLine(result.summary, 300)}`,
    ...verifyBlock(result),
  ];
  for (const item of result.results.slice(0, maxLines)) lines.push(commandLine(item));
  if (result.results.length > maxLines) lines.push(`- _…e mais ${result.results.length - maxLines} comando(s)._`);
  return lines;
}

/** Markdown evidence generated from real validation output, never from agent prose. */
export function formatValidationEvidence(validation: ValidationRunResult, baseline?: ValidationRunResult): string {
  const parts = ["## Evidências de validação", "", ...phaseBlock("Validação determinística", validation)];
  if (baseline) parts.push("", ...phaseBlock("Baseline antes do agente", baseline, 4));
  return parts.join("\n");
}

/** Adds evidence to the PR body while respecting the provider body limit. */
export function appendEvidenceToPrBody(body: string, evidence: string, maxBody: number): string {
  const cleanEvidence = evidence.trim();
  if (!cleanEvidence) return body.slice(0, maxBody);
  const separator = body.trim() ? "\n\n---\n\n" : "";
  if (body.length + separator.length + cleanEvidence.length <= maxBody) {
    return `${body}${separator}${cleanEvidence}`;
  }
  const trimmedEvidence = cleanEvidence.length > maxBody
    ? `${cleanEvidence.slice(0, Math.max(0, maxBody - 1)).trimEnd()}…`
    : cleanEvidence;
  const reserve = trimmedEvidence.length + (body.trim() ? separator.length : 0);
  const room = Math.max(0, maxBody - reserve);
  if (room <= 1) return trimmedEvidence.slice(0, maxBody);
  const trimmedBody = `${body.slice(0, room - 1).trimEnd()}…`;
  return `${trimmedBody}${separator}${trimmedEvidence}`.slice(0, maxBody);
}
