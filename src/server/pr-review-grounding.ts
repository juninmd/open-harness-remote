import type { ReviewFinding, ReviewSeverity } from "./pr-review-core";
import type { ParsedDiffFile } from "./pr-review-diff";
import { redactSecrets } from "./utils/secret-redactor";

const SEVERITIES = new Set<ReviewSeverity>(["blocker", "warning", "suggestion"]);
/** Shorter quotes, such as a lone brace, exist in every file and prove nothing. */
const MIN_QUOTE = 5;

const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function fileFor(files: ParsedDiffFile[], path: string): ParsedDiffFile | undefined {
  const clean = path.trim().replace(/^(?:\.\/|[ab]\/)/, "");
  return files.find(file => file.path === path.trim()) ?? files.find(file => file.path === clean);
}

/** Every position where the quoted lines appear in sequence. */
function occurrences(lines: { line?: number; text: string }[], quote: string[]): (number | undefined)[] {
  const source = lines.map(item => ({ line: item.line, text: compact(item.text) })).filter(item => item.text);
  const found: (number | undefined)[] = [];
  for (let start = 0; start + quote.length <= source.length; start++) {
    if (quote.every((part, offset) => source[start + offset]!.text.includes(part))) found.push(source[start]!.line);
  }
  return found;
}

/**
 * Accepts a finding only when the code it quotes is really in the diff; the line comes from where the quote was found,
 * never from the model.
 */
export function groundFinding(raw: unknown, files: ParsedDiffFile[]): ReviewFinding | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const severity = item.severity as ReviewSeverity;
  const message = typeof item.message === "string" ? redactSecrets(item.message.trim()).slice(0, 1000) : "";
  if (!SEVERITIES.has(severity) || !message || typeof item.path !== "string" || typeof item.evidence !== "string") return null;
  const file = fileFor(files, item.path);
  const quote = item.evidence.split("\n").map(compact).filter(Boolean);
  if (!file || quote.join("").replace(/[^\p{L}\p{N}]/gu, "").length < MIN_QUOTE) return null;

  const current = occurrences(file.lines.filter(line => line.kind !== "removed"), quote) as number[];
  if (current.length) {
    const claimed = typeof item.line === "number" ? item.line : current[0]!;
    const line = current.reduce((best, next) => Math.abs(next - claimed) < Math.abs(best - claimed) ? next : best);
    return { severity, path: file.path, line, message };
  }
  if (!occurrences(file.lines.filter(line => line.kind === "removed"), quote).length) return null;
  // The quoted code is gone from the new version, so it cannot block the merge by itself.
  return { severity: severity === "blocker" ? "warning" : severity, path: file.path, message };
}
