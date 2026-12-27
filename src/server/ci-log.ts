import { redactSecrets } from "./utils/secret-redactor";

/** Only the end of a job log is kept in memory; the failure is always there. */
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const NOISE = /^##\[(?:group|endgroup|debug|command)\]|^section_(?:start|end):/;
const PASSED = /^\s*(?:\(pass\)|\(skip\)|[✓✔]|ok\b)/;
/** How runners and tools open a failure line; a line that only mentions the word comes later, if there is room. */
const FAILURE = /^##\[error\]|^\s*(?:\S+\s)?(?:error|fatal|[A-Za-z]*(?:Error|Exception)|FAIL(?:ED|URE)?)\b\s*(?:\[?[\w-]*\]?:|\s)|^\s*(?:\(fail\)|[✗✘✕×●])|\berror TS\d+/;
const MENTION = /\b(?:error|exception|panicked|traceback)\b|\bFAIL(?:ED|URE)?\b/i;
const LINES_BEFORE = 10;
const LINES_AFTER = 3;

export async function readLogTail(response: Response, maxBytes = MAX_LOG_BYTES): Promise<string> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    size += chunk.byteLength;
    while (chunks.length > 1 && size - chunks[0]!.byteLength >= maxBytes) size -= chunks.shift()!.byteLength;
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(-maxBytes));
}

/** Output of the step that failed: later lines are clean-up, and the echoed script of a step is not output. */
function failingStep(lines: string[]): string[] {
  const end = lines.findLastIndex(line => line.startsWith("##[error]"));
  const until = end >= 0 ? lines.slice(0, end + 1) : lines;
  const start = until.findLastIndex(line => line.startsWith("##[group]Run "));
  const script = until.findIndex((line, index) => index > start && line.startsWith("##[endgroup]"));
  const step = start >= 0 && script > start ? until.slice(script + 1) : until;
  return step.some(line => line.trim() && !line.startsWith("##[")) ? step : until;
}

/** The lines around each failure, newest first when they do not all fit; credentials are redacted. */
export function excerptLog(raw: string, budget: number): string {
  const lines = raw.split(/\r?\n/)
    .map(line => line.slice(line.lastIndexOf("\r") + 1).replace(ANSI, "").replace(TIMESTAMP, "").trimEnd());
  const body = redactSecrets(failingStep(lines).filter(line => line && !NOISE.test(line) && !PASSED.test(line)).join("\n"))
    .split("\n").filter(Boolean).map(line => line.slice(0, 400));
  const kept = new Set<number>();
  let used = 0;
  const keep = (index: number) => {
    if (index < 0 || index >= body.length || kept.has(index)) return true;
    // Room for the "…" that marks a gap before the line.
    const cost = body[index]!.length + 3;
    if (used + cost > budget) return false;
    used += cost;
    kept.add(index);
    return true;
  };
  // Runners repeat failures in a closing summary; the first mention is the one next to its details.
  const matching = (pattern: RegExp) => body
    .flatMap((line, index) => pattern.test(line) && body.indexOf(line) === index ? [index] : []).reverse();
  const failures = matching(FAILURE);
  for (const index of failures) if (!keep(index)) break;
  for (const index of failures) {
    for (let step = 1; step <= LINES_AFTER; step++) if (!keep(index + step)) break;
    for (let step = 1; step <= LINES_BEFORE; step++) if (!keep(index - step)) break;
  }
  for (const index of matching(MENTION)) if (!keep(index)) break;
  // The end of the output says more than its beginning when nothing else is recognisable.
  for (let index = body.length - 1; index >= 0; index--) if (!keep(index)) break;
  let previous = -1;
  return [...kept].sort((a, b) => a - b).map(index => {
    const gap = index > previous + 1 ? "…\n" : "";
    previous = index;
    return gap + body[index]!;
  }).join("\n");
}
