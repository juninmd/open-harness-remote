import { fitSessionPrompt } from "./automation-prompt";
import { buildCiRecoveryPrompt, type CiStatus } from "./ci-monitor";
import type { LlmFn } from "./llm";
import { type ReactionEvent, type ReactionsConfig, ReactionTracker } from "./pr-reactions";
import {
  buildReviewFingerprint,
  buildReviewRecoveryPrompt,
  type ReviewComment,
  type ReviewDecision,
} from "./review-monitor";
import {
  type PrReviewRunner,
  type ReviewPolicyOptions,
  type ValidationStatus,
} from "./pr-review";
import {
  buildComplianceRecoveryPrompt,
  formatSpecCompliance,
  verifySpecCompliance,
} from "./spec-compliance";

export type AutomationSession = {
  id: string;
  owner: string;
  title: string;
  prUrl: string;
  prNumber: number;
  branchName: string;
  repositoryUrl: string;
  description?: string | null;
  state?: string;
};

export type PullRequestSnapshot = {
  headSha?: string;
  ci: { status: CiStatus | "none" | "unavailable"; id: string; logs: string } | null;
  review: { decision: ReviewDecision; comments: ReviewComment[] } | null;
};

export interface PrAutomationGateway {
  snapshot(session: AutomationSession): Promise<PullRequestSnapshot | null>;
  diff(session: AutomationSession): Promise<string>;
}

export interface PrAutomationDeps {
  listSessions(): Promise<AutomationSession[]>;
  gateway: PrAutomationGateway;
  isBusy(session: AutomationSession): boolean | Promise<boolean>;
  relaunch(session: AutomationSession, prompt: string): Promise<void>;
  notify(session: AutomationSession, message: string, kind: "escalation" | "approved" | "info"): Promise<void>;
  reactions?(session: AutomationSession): ReactionsConfig | undefined;
  llmFor?(owner: string): Promise<LlmFn | undefined>;
  reviewer?: PrReviewRunner;
  reviewConfig?(session: AutomationSession): {
    enabled?: boolean;
    validationStatus?: ValidationStatus;
    policy?: ReviewPolicyOptions;
  } | undefined;
  now?(): number;
}

interface Seen {
  headSha?: string;
  ciRun?: string;
  review?: string;
  approved?: boolean;
  specChecked?: boolean;
  autoReviewHead?: string;
}

function validationFromCi(status: CiStatus | "none" | "unavailable" | null | undefined): ValidationStatus {
  if (status === "success") return "passed";
  if (status === "failure") return "failed";
  return "pending";
}

/**
 * Watches PRs belonging to sessions: spec compliance, red CI, review feedback and
 * approval. Retries are bounded per session/event and escalate to the user once
 * the budget is exhausted.
 */
export class PrAutomation {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly seen = new Map<string, Seen>();
  readonly tracker = new ReactionTracker();
  private busy = false;

  constructor(
    private readonly deps: PrAutomationDeps,
    private readonly intervalMs = 60_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const sessions = await this.deps.listSessions();
      const live = new Set(sessions.map(session => session.id));
      for (const session of sessions) {
        try {
          await this.check(session);
        } catch (failure) {
          console.warn(`PR automation [${session.id}]: ${failure instanceof Error ? failure.message : "failed"}`);
        }
      }
      for (const id of [...this.seen.keys()]) {
        if (!live.has(id)) this.forget(id);
      }
    } finally {
      this.busy = false;
    }
  }

  private forget(sessionId: string): void {
    this.seen.delete(sessionId);
    this.tracker.reset(sessionId);
  }

  /** Called when a session's PR is no longer under automation, resetting its retry budget. */
  resetSession(sessionId: string): void {
    this.forget(sessionId);
  }

  private async react(
    session: AutomationSession,
    event: ReactionEvent,
    prompt: string,
    label: string,
  ): Promise<void> {
    const decision = this.tracker.decide(session.id, event, this.deps.reactions?.(session), this.now());
    if (decision.action === "skip") return;
    if (decision.action === "notify") {
      const why = decision.escalate ? " (limite de tentativas atingido — precisa de um humano)" : "";
      await this.deps.notify(
        session,
        `${label}: "${session.title}"${why}\n${session.prUrl}`,
        decision.escalate ? "escalation" : "info",
      );
      return;
    }
    try {
      await this.deps.relaunch(session, fitSessionPrompt(prompt));
    } catch (failure) {
      await this.deps.notify(
        session,
        `${label}: não foi possível retomar a sessão — ${failure instanceof Error ? failure.message : "erro desconhecido"}\n${session.prUrl}`,
        "escalation",
      );
    }
  }

  private async check(session: AutomationSession): Promise<void> {
    if (await this.deps.isBusy(session)) return;
    const snapshot = await this.deps.gateway.snapshot(session);
    if (!snapshot) return;
    const seen = this.seen.get(session.id) ?? {};
    this.seen.set(session.id, seen);

    if (snapshot.headSha && seen.headSha !== snapshot.headSha) {
      if (seen.headSha !== undefined) {
        seen.specChecked = false;
        seen.approved = false;
      }
      seen.headSha = snapshot.headSha;
    }

    // 0. Automated code review (once per head; publication and approval are policy-gated)
    if (this.deps.reviewer && snapshot.headSha && seen.autoReviewHead !== snapshot.headSha) {
      const config = this.deps.reviewConfig?.(session);
      if (config?.enabled !== false) {
        try {
          const diff = await this.deps.gateway.diff(session);
          await this.deps.reviewer.review({
            target: {
              id: session.id,
              owner: session.owner,
              title: session.title,
              prUrl: session.prUrl,
              prNumber: session.prNumber,
              branchName: session.branchName,
              repositoryUrl: session.repositoryUrl,
            },
            headSha: snapshot.headSha,
            diff,
            validationStatus: config?.validationStatus ?? validationFromCi(snapshot.ci?.status),
            policy: config?.policy,
          });
          seen.autoReviewHead = snapshot.headSha;
        } catch (failure) {
          console.warn(`PR review [${session.id}]: ${failure instanceof Error ? failure.message : "failed"}`);
        }
      }
    }

    // 1. Spec compliance (once per head/original review entry when criteria exist)
    if (!seen.specChecked && session.description?.trim()) {
      seen.specChecked = true;
      const llm = await this.deps.llmFor?.(session.owner);
      const diff = await this.deps.gateway.diff(session);
      const spec = await verifySpecCompliance(session.title, session.description, diff, llm);
      if (spec.allResults.length > 0 && !spec.success) {
        const unmet = spec.allResults.filter(result => !result.met);
        await this.react(
          session,
          "validation_failed",
          `${buildComplianceRecoveryPrompt(session.title, unmet)}${formatSpecCompliance(spec.allResults)}`,
          "Critérios de aceite não cumpridos",
        );
        return;
      }
    }

    // 2. CI
    const ci = snapshot.ci;
    if (ci?.status === "failure" && ci.id !== seen.ciRun) {
      seen.ciRun = ci.id;
      const logs = ci.logs.trim() || "CI failed; no failed job details available.";
      await this.react(
        session,
        "ci_failed",
        buildCiRecoveryPrompt(session.title, logs, session.branchName),
        "CI falhou",
      );
      return;
    }
    if (ci?.status === "success") this.tracker.reset(session.id, "ci_failed");

    // 3. Review
    const review = snapshot.review;
    if (review) {
      if (review.decision === "changes_requested") {
        const fingerprint = buildReviewFingerprint(review.comments);
        if (fingerprint && fingerprint !== seen.review) {
          seen.review = fingerprint;
          seen.approved = false;
          await this.react(
            session,
            "changes_requested",
            buildReviewRecoveryPrompt({ id: session.id, title: session.title }, review.comments, session.branchName),
            "Mudanças solicitadas na revisão",
          );
        }
      } else if (review.decision === "approved" && !seen.approved) {
        seen.approved = true;
        await this.react(session, "approved", "", "PR aprovado");
      }
    }
  }
}
