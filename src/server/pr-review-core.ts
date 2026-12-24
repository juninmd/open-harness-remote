export type ReviewSeverity = "blocker" | "warning" | "suggestion";
export type ReviewVerdict = "approve" | "comment" | "request_changes";
export type ValidationStatus = "passed" | "failed" | "pending" | "skipped" | (string & {});

export interface ReviewFinding {
  severity: ReviewSeverity;
  path: string;
  line?: number;
  message: string;
}

export interface ParsedDiffFile {
  path: string;
  oldPath?: string;
  added: { line: number; text: string }[];
  deleted: number;
  isBinary: boolean;
}

export interface ParsedDiff {
  files: ParsedDiffFile[];
  changedFiles: string[];
  addedLines: number;
  deletedLines: number;
  totalLines: number;
}

export interface PrReviewResult {
  headSha: string;
  findings: ReviewFinding[];
  changedFiles: string[];
  diffLines: number;
  verdict: ReviewVerdict;
  summary: string;
}

export interface PrReviewRun {
  duplicate: boolean;
  headSha: string;
  result?: PrReviewResult;
}

export interface ReviewPolicyOptions {
  autoApprove?: boolean;
  validationStatus?: ValidationStatus;
  allowedPaths?: string[];
  blockedPaths?: string[];
  maxLines?: number;
}

export interface ApprovalPolicyInput extends ReviewPolicyOptions {
  autoApprove?: boolean;
  validationStatus?: ValidationStatus;
  findings?: ReviewFinding[];
  changedFiles?: string[];
  diffLines?: number;
}

export interface ApprovalPolicyDecision {
  decision: ReviewVerdict;
  approved: boolean;
  reasons: string[];
}


export const DEFAULT_BLOCKED_PATHS = [
  ".github/workflows/**",
  "migrations/**",
  "Dockerfile",
  "**/Dockerfile",
  "deploy/**",
];
export const DEFAULT_MAX_DIFF_LINES = 500;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"'\s]{12,}["']/i,
];

const RULES: { severity: ReviewSeverity; pattern: RegExp; message: string }[] = [
  { severity: "blocker", pattern: /^(?:<{7}|={7}|>{7})/, message: "Merge conflict marker committed." },
  ...SECRET_PATTERNS.map(pattern => ({
    severity: "blocker" as const,
    pattern,
    message: "Possible secret or private key committed.",
  })),
  { severity: "blocker", pattern: /\b(?:eval|new Function)\s*\(/, message: "Dynamic code execution is unsafe." },
  { severity: "warning", pattern: /\bdebugger\s*;/ , message: "Remove debugger statement." },
  { severity: "warning", pattern: /(?::\s*any\b|\bas\s+any\b)/, message: "Avoid the `any` type; use a precise type." },
  { severity: "warning", pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, message: "Empty catch swallows errors." },
  { severity: "suggestion", pattern: /\bconsole\.log\s*\(/, message: "Remove debug logging or use structured logging." },
  { severity: "suggestion", pattern: /\b(?:TODO|FIXME)\b/, message: "Resolve or track this TODO/FIXME." },
];

export function parseUnifiedDiff(diff: string): ParsedDiff {
  const files: ParsedDiffFile[] = [];
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  let current: ParsedDiffFile | null = null;
  let inHunk = false;
  let newLine = 0;
  let addedLines = 0;
  let deletedLines = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = { path: match?.[2] ?? "", added: [], deleted: 0, isBinary: false };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) {
      if (line.startsWith("+++ ")) {
        const path = line.slice(4).trim().replace(/^b\//, "");
        current = { path, added: [], deleted: 0, isBinary: false };
        files.push(current);
      }
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("--- ")) {
        const oldPath = line.slice(4).trim().replace(/^a\//, "");
        if (oldPath !== "/dev/null") current.oldPath = oldPath;
      } else if (line.startsWith("+++ ")) {
        const path = line.slice(4).trim();
        if (path !== "/dev/null") current.path = path.replace(/^b\//, "");
      } else if (line.startsWith("@@ ")) {
        const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        newLine = match ? Number(match[1]) : 1;
        inHunk = true;
      } else if (line.startsWith("Binary files ")) {
        current.isBinary = true;
      }
      continue;
    }
    if (line.startsWith("+")) {
      current.added.push({ line: newLine, text: line.slice(1) });
      newLine++;
      addedLines++;
    } else if (line.startsWith("-")) {
      current.deleted++;
      deletedLines++;
    } else if (line.startsWith(" ")) {
      newLine++;
    }
  }

  return {
    files,
    changedFiles: [...new Set(files.map(file => file.path).filter(Boolean))],
    addedLines,
    deletedLines,
    totalLines: addedLines + deletedLines,
  };
}

export function reviewDiff(headSha: string, diff: string): PrReviewResult {
  const parsed = parseUnifiedDiff(diff);
  const findings: ReviewFinding[] = [];
  for (const file of parsed.files) {
    for (const added of file.added) {
      for (const rule of RULES) {
        if (rule.pattern.test(added.text)) {
          findings.push({ severity: rule.severity, path: file.path, line: added.line, message: rule.message });
        }
      }
    }
  }
  const blockers = findings.filter(finding => finding.severity === "blocker").length;
  const warnings = findings.filter(finding => finding.severity === "warning").length;
  const suggestions = findings.filter(finding => finding.severity === "suggestion").length;
  const verdict: ReviewVerdict = blockers > 0 ? "request_changes" : findings.length > 0 ? "comment" : "approve";
  const summary = findings.length === 0
    ? "No findings."
    : `${blockers} ${blockers === 1 ? "blocker" : "blockers"}, ${warnings} ${warnings === 1 ? "warning" : "warnings"}, ${suggestions} ${suggestions === 1 ? "suggestion" : "suggestions"}.`;
  return { headSha, findings, changedFiles: parsed.changedFiles, diffLines: parsed.totalLines, verdict, summary };
}

/** Review engine that never runs twice for the same session and head commit. */
export class PrReviewEngine {
  private readonly reviewed = new Map<string, { headSha: string; result: PrReviewResult }>();

  review(input: { key: string; headSha: string; diff: string }): PrReviewRun {
    const previous = this.reviewed.get(input.key);
    if (previous && previous.headSha === input.headSha) {
      return { duplicate: true, headSha: input.headSha, result: previous.result };
    }
    const result = reviewDiff(input.headSha, input.diff);
    this.reviewed.set(input.key, { headSha: input.headSha, result });
    return { duplicate: false, headSha: input.headSha, result };
  }

  forget(key: string): void { this.reviewed.delete(key); }
  clear(): void { this.reviewed.clear(); }
}

type GlobToken =
  | { kind: "literal"; value: string }
  | { kind: "any" }
  | { kind: "star" }
  | { kind: "globstar" }
  | { kind: "globstarSlash" };

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index++;
        if (pattern[index + 1] === "/") {
          index++;
          tokens.push({ kind: "globstarSlash" });
        } else {
          tokens.push({ kind: "globstar" });
        }
      } else {
        tokens.push({ kind: "star" });
      }
    } else if (char === "?") {
      tokens.push({ kind: "any" });
    } else {
      tokens.push({ kind: "literal", value: char });
    }
  }
  return tokens;
}

/** Minimal glob matcher supporting `**`, `*` and `?` over POSIX paths. */
export function matchesPathPattern(path: string, pattern: string): boolean {
  const normalizedPath = path.replace(/^\.\//, "");
  const normalizedPattern = pattern.replace(/^\.\//, "");
  const tokens = tokenizeGlob(normalizedPattern);
  const length = normalizedPath.length;
  let reachable = new Uint8Array(length + 1);
  reachable[0] = 1;

  for (const token of tokens) {
    const next = new Uint8Array(length + 1);
    if (token.kind === "literal") {
      for (let index = 0; index < length; index++) {
        if (reachable[index] && normalizedPath[index] === token.value) next[index + 1] = 1;
      }
    } else if (token.kind === "any") {
      for (let index = 0; index < length; index++) {
        if (reachable[index] && normalizedPath[index] !== "/") next[index + 1] = 1;
      }
    } else if (token.kind === "star") {
      for (let index = 0; index <= length; index++) {
        if (reachable[index]) next[index] = 1;
        if (next[index] && index < length && normalizedPath[index] !== "/") next[index + 1] = 1;
      }
    } else if (token.kind === "globstar") {
      for (let index = 0; index <= length; index++) {
        if (reachable[index]) next[index] = 1;
        if (next[index] && index < length) next[index + 1] = 1;
      }
    } else {
      let reachableBefore = false;
      for (let index = 0; index <= length; index++) {
        if (index > 0 && normalizedPath[index - 1] === "/" && reachableBefore) next[index] = 1;
        if (reachable[index]) {
          next[index] = 1;
          reachableBefore = true;
        }
      }
    }
    reachable = next;
  }
  return reachable[length] === 1;
}

function matchesAny(path: string, patterns: string[]): boolean {
  return patterns.some(pattern => matchesPathPattern(path, pattern));
}

function isExplicitAllowPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  return trimmed !== "" && trimmed !== "*" && trimmed !== "**" && trimmed !== "**/*" && trimmed !== "./**";
}

/** Evaluates explicit opt-in approval gates; off by default and never approves on any failed gate. */
export function evaluateApprovalPolicy(input: ApprovalPolicyInput): ApprovalPolicyDecision {
  input = input ?? {};
  const findings = input.findings ?? [];
  const changedFiles = input.changedFiles ?? [];
  const diffLines = input.diffLines ?? 0;
  const blockers = findings.filter(finding => finding.severity === "blocker");
  if (blockers.length > 0) {
    return {
      decision: "request_changes",
      approved: false,
      reasons: [`${blockers.length} ${blockers.length === 1 ? "blocker" : "blockers"} must be resolved before approval.`],
    };
  }

  const reasons: string[] = [];
  if (input.autoApprove !== true) {
    reasons.push("Auto-approval is not enabled (explicit opt-in required).");
  }
  if (input.validationStatus !== "passed") {
    reasons.push(`Deterministic validation is ${input.validationStatus ?? "missing"}; it must be passed.`);
  }
  const allowedPaths = input.allowedPaths ?? [];
  if (allowedPaths.length > 0) {
    const outside = changedFiles.filter(file => !matchesAny(file, allowedPaths));
    if (outside.length > 0) {
      reasons.push(`Changed files outside allowedPaths: ${outside.join(", ")}.`);
    }
  }
  const blockedPatterns = input.blockedPaths ?? DEFAULT_BLOCKED_PATHS;
  if (blockedPatterns.length > 0) {
    const explicitlyAllowed = allowedPaths.filter(isExplicitAllowPattern);
    const sensitive = changedFiles.filter(file =>
      matchesAny(file, blockedPatterns) && !matchesAny(file, explicitlyAllowed),
    );
    if (sensitive.length > 0) {
      reasons.push(`Sensitive paths touched without explicit allowlist entry: ${sensitive.join(", ")}.`);
    }
  }
  const maxLines = input.maxLines ?? DEFAULT_MAX_DIFF_LINES;
  if (diffLines > maxLines) {
    reasons.push(`Diff size ${diffLines} lines exceeds maxLines ${maxLines}.`);
  }
  if (reasons.length > 0) {
    return {
      decision: input.validationStatus === "failed" ? "request_changes" : "comment",
      approved: false,
      reasons,
    };
  }
  return { decision: "approve", approved: true, reasons: ["All approval policy gates passed."] };
}

