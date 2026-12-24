import type { Audit } from "./audit";
import { evaluateApprovalPolicy, PrReviewEngine } from "./pr-review-core";
import { formatReviewBody, type PrReviewPublisher, type ReviewTarget } from "./pr-review-adapters";
import type { ApprovalPolicyDecision, PrReviewResult, ReviewPolicyOptions, ValidationStatus } from "./pr-review-core";

export interface PrReviewRunner {
  review(input: ReviewPullRequestInput): Promise<PrReviewOutcome>;
}

export interface ReviewPullRequestInput {
  target: ReviewTarget;
  headSha: string;
  diff: string;
  validationStatus?: ValidationStatus;
  policy?: ReviewPolicyOptions;
}

export interface PrReviewOutcome {
  duplicate: boolean;
  headSha: string;
  review?: PrReviewResult;
  policy?: ApprovalPolicyDecision;
  published?: boolean;
}

export interface PrReviewServiceOptions {
  engine?: PrReviewEngine;
  publisher?: PrReviewPublisher;
  audit?: Pick<Audit, "record">;
  defaults?: ReviewPolicyOptions;
}

/** Runs the review engine, approval policy, publication adapters and audit trail as one unit. */
export class PrReviewService implements PrReviewRunner {
  private readonly engine: PrReviewEngine;

  constructor(private readonly options: PrReviewServiceOptions = {}) {
    this.engine = options.engine ?? new PrReviewEngine();
  }

  reset(targetId: string): void { this.engine.forget(targetId); }

  async review(input: ReviewPullRequestInput): Promise<PrReviewOutcome> {
    const key = input.target.id || input.target.prUrl;
    const run = this.engine.review({ key, headSha: input.headSha, diff: input.diff });
    if (run.duplicate || !run.result) {
      return { duplicate: true, headSha: input.headSha, review: run.result };
    }
    const review = run.result;
    const validationStatus = input.validationStatus ?? "pending";
    const autoApprove = input.policy?.autoApprove ?? this.options.defaults?.autoApprove ?? false;
    const policy = evaluateApprovalPolicy({
      autoApprove,
      validationStatus,
      allowedPaths: input.policy?.allowedPaths ?? this.options.defaults?.allowedPaths,
      blockedPaths: input.policy?.blockedPaths ?? this.options.defaults?.blockedPaths,
      maxLines: input.policy?.maxLines ?? this.options.defaults?.maxLines,
      findings: review.findings,
      changedFiles: review.changedFiles,
      diffLines: review.diffLines,
    });
    const body = formatReviewBody(review, policy, validationStatus);
    const target = input.target;
    const auditTarget = target.prUrl || `${target.repositoryUrl}#${target.prNumber}`;
    await this.options.audit?.record(target.owner, "pr.review", auditTarget, {
      sessionId: target.id,
      headSha: input.headSha,
      verdict: policy.decision,
      engineVerdict: review.verdict,
      findings: review.findings.length,
      blockers: review.findings.filter(finding => finding.severity === "blocker").length,
      warnings: review.findings.filter(finding => finding.severity === "warning").length,
      suggestions: review.findings.filter(finding => finding.severity === "suggestion").length,
      changedFiles: review.changedFiles.length,
      diffLines: review.diffLines,
    });
    await this.options.audit?.record(target.owner, "pr.approval", auditTarget, {
      sessionId: target.id,
      headSha: input.headSha,
      decision: policy.decision,
      approved: policy.approved,
      autoApprove,
      validationStatus,
      reasons: policy.reasons,
    });
    let published = false;
    if (this.options.publisher) {
      try {
        const result = await this.options.publisher.post({
          target,
          headSha: input.headSha,
          verdict: policy.decision,
          body,
          findings: review.findings,
        });
        published = result !== null && result !== undefined;
      } catch {
        published = false;
      }
    }
    return { duplicate: false, headSha: input.headSha, review, policy, published };
  }
}
