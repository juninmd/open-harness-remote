export type ReviewSeverity = "blocker" | "warning" | "suggestion";
export type ReviewVerdict = "approve" | "comment" | "request_changes";
export type ValidationStatus = "passed" | "failed" | "pending" | "skipped" | (string & {});

export interface ReviewFinding {
  severity: ReviewSeverity;
  path: string;
  line?: number;
  message: string;
}

export interface PrReviewResult {
  headSha: string;
  findings: ReviewFinding[];
  changedFiles: string[];
  /** Binary or too large to send to the model. */
  unreviewedFiles: string[];
  /** Findings dropped because the code they quoted is not in the diff. */
  discarded: number;
  diffLines: number;
  summary: string;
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
  unreviewedFiles?: string[];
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
  const unreviewed = input.unreviewedFiles ?? [];
  if (unreviewed.length > 0) {
    reasons.push(`Files the review could not read: ${unreviewed.join(", ")}.`);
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

