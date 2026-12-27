import type { Audit } from "./audit";
import type { LlmFn } from "./llm";
import { reviewWithAi } from "./pr-review-ai";
import { evaluateApprovalPolicy } from "./pr-review-core";
import { formatReviewBody, type PrReviewPublisher, type ReviewTarget } from "./pr-review-adapters";
import type { ApprovalPolicyDecision, PrReviewResult, ReviewPolicyOptions, ValidationStatus } from "./pr-review-core";

export interface ReviewDecisionInput {
  target: ReviewTarget;
  review: PrReviewResult;
  validationStatus: ValidationStatus;
  policy?: ReviewPolicyOptions;
}

export interface PrReviewRunner {
  /** Undefined when the account has no model for reviews. Throws when the review could not be completed. */
  analyze(input: { target: ReviewTarget; headSha: string; diff: () => Promise<string> }): Promise<PrReviewResult | undefined>;
  /** Applies the approval gates; cheap enough to repeat whenever the CI status changes. */
  decide(input: ReviewDecisionInput): ApprovalPolicyDecision;
  /** False when the provider did not accept the review. */
  publish(input: ReviewDecisionInput & { decision: ApprovalPolicyDecision }): Promise<boolean>;
}

export interface PrReviewServiceOptions {
  llmFor(owner: string): Promise<LlmFn | undefined>;
  publisher?: PrReviewPublisher;
  audit?: Pick<Audit, "record">;
  defaults?: ReviewPolicyOptions;
}

const auditTarget = (target: ReviewTarget) => target.prUrl || `${target.repositoryUrl}#${target.prNumber}`;

/** AI review, approval policy, publication adapters and audit trail. The caller remembers what was already reviewed. */
export class PrReviewService implements PrReviewRunner {
  constructor(private readonly options: PrReviewServiceOptions) {}

  async analyze(input: { target: ReviewTarget; headSha: string; diff: () => Promise<string> }): Promise<PrReviewResult | undefined> {
    const llm = await this.options.llmFor(input.target.owner);
    if (!llm) return undefined;
    const review = await reviewWithAi({ headSha: input.headSha, title: input.target.title ?? "", diff: await input.diff() }, llm);
    const count = (severity: string) => review.findings.filter(finding => finding.severity === severity).length;
    await this.options.audit?.record(input.target.owner, "pr.review", auditTarget(input.target), {
      sessionId: input.target.id,
      headSha: input.headSha,
      findings: review.findings.length,
      blockers: count("blocker"),
      warnings: count("warning"),
      suggestions: count("suggestion"),
      discarded: review.discarded,
      changedFiles: review.changedFiles.length,
      unreviewedFiles: review.unreviewedFiles.length,
      diffLines: review.diffLines,
    });
    return review;
  }

  private policy(input: ReviewDecisionInput): ReviewPolicyOptions {
    const defaults = this.options.defaults;
    return {
      autoApprove: input.policy?.autoApprove ?? defaults?.autoApprove ?? false,
      allowedPaths: input.policy?.allowedPaths ?? defaults?.allowedPaths,
      blockedPaths: input.policy?.blockedPaths ?? defaults?.blockedPaths,
      maxLines: input.policy?.maxLines ?? defaults?.maxLines,
    };
  }

  decide(input: ReviewDecisionInput): ApprovalPolicyDecision {
    const { findings, changedFiles, unreviewedFiles, diffLines } = input.review;
    return evaluateApprovalPolicy({
      ...this.policy(input), validationStatus: input.validationStatus, findings, changedFiles, unreviewedFiles, diffLines,
    });
  }

  async publish(input: ReviewDecisionInput & { decision: ApprovalPolicyDecision }): Promise<boolean> {
    const { target, review, decision, validationStatus } = input;
    const posted = await this.options.publisher?.post({
      target,
      headSha: review.headSha,
      verdict: decision.decision,
      body: formatReviewBody(review, decision, validationStatus),
      findings: review.findings,
    }).catch(() => null);
    const published = Boolean(posted);
    await this.options.audit?.record(target.owner, "pr.approval", auditTarget(target), {
      sessionId: target.id,
      headSha: review.headSha,
      decision: decision.decision,
      approved: decision.approved,
      autoApprove: this.policy(input).autoApprove,
      validationStatus,
      reasons: decision.reasons,
      published,
    });
    return published;
  }
}
