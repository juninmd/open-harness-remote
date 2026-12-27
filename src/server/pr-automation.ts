import { fitSessionPrompt } from "./automation-prompt";
import type { CiFailure } from "./ci-failure";
import { buildCiRecoveryPrompt, type CiRun, type CiStatus } from "./ci-monitor";
import type { LlmFn } from "./llm";
import { runAutoReview } from "./pr-auto-review";
import { MemoryPrAutomationStateStore, type PrAutomationState, type PrAutomationStateStore } from "./pr-automation-state";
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
  ci: { status: CiStatus | "none" | "unavailable"; id: string; failedRuns?: CiRun[] } | null;
  review: { decision: ReviewDecision; comments: ReviewComment[] } | null;
};

export interface PrAutomationGateway {
  snapshot(session: AutomationSession): Promise<PullRequestSnapshot | null>;
  /** Throws when the diff cannot be read. */
  diff(session: AutomationSession): Promise<string>;
  /** Reads why CI failed. Called once per failure; throws when the provider is unreachable. */
  ciFailure(session: AutomationSession, snapshot: PullRequestSnapshot): Promise<CiFailure>;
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
  state?: PrAutomationStateStore;
  now?(): number;
}

function validationFromCi(status: CiStatus | "none" | "unavailable" | null | undefined, kind?: CiFailure["kind"]): ValidationStatus {
  if (status === "success") return "passed";
  if (status === "failure") return kind === "blocked" ? "blocked" : "failed";
  return "pending";
}

/**
 * Watches PRs belonging to sessions: spec compliance, red CI, review feedback and
 * approval. Retries are bounded per session/event and escalate to the user once
 * the budget is exhausted.
 */
export class PrAutomation {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Sessions seen while this process runs, to notice when one leaves the automation. */
  private readonly known = new Set<string>();
  private readonly state: PrAutomationStateStore;
  readonly tracker = new ReactionTracker();
  private busy = false;

  constructor(
    private readonly deps: PrAutomationDeps,
    private readonly intervalMs = 60_000,
  ) {
    this.state = deps.state ?? new MemoryPrAutomationStateStore();
  }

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
      for (const id of [...this.known]) {
        if (!live.has(id)) await this.forget(id);
      }
    } finally {
      this.busy = false;
    }
  }

  private async forget(sessionId: string): Promise<void> {
    await this.state.remove(sessionId);
    this.known.delete(sessionId);
    this.tracker.reset(sessionId);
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
    this.known.add(session.id);
    // A read failure throws and skips this tick: an empty state would repeat everything already done.
    const seen = await this.state.load(session.id) ?? {};
    const before = JSON.stringify(seen);
    this.tracker.restore(session.id, seen.attempts);
    const save = async () => {
      seen.attempts = this.tracker.snapshot(session.id);
      await this.state.save(session.id, seen);
    };
    const snapshot = await this.deps.gateway.snapshot(session);
    if (!snapshot) return;
    try {
      await this.evaluate(session, snapshot, seen, save);
    } finally {
      seen.attempts = this.tracker.snapshot(session.id);
      if (JSON.stringify(seen) !== before) await save();
    }
  }

  private async evaluate(
    session: AutomationSession, snapshot: PullRequestSnapshot, seen: PrAutomationState, save: () => Promise<void>,
  ): Promise<void> {
    if (snapshot.headSha && seen.headSha !== snapshot.headSha) {
      if (seen.headSha !== undefined) {
        seen.specChecked = false;
        seen.approved = false;
      }
      seen.headSha = snapshot.headSha;
    }
    const ci = snapshot.ci;
    const newFailure = ci?.status === "failure" && ci.id !== seen.ciRun;
    const failure = newFailure ? await this.deps.gateway.ciFailure(session, snapshot) : undefined;
    let diff: Promise<string> | undefined;
    const readDiff = () => diff ??= this.deps.gateway.diff(session);

    // 0. Automated code review (publication and approval are policy-gated)
    const config = this.deps.reviewConfig?.(session);
    if (this.deps.reviewer && snapshot.headSha && config?.enabled !== false) {
      seen.autoReview = await runAutoReview(this.deps.reviewer, seen.autoReview, {
        session,
        headSha: snapshot.headSha,
        validationStatus: config?.validationStatus ?? validationFromCi(ci?.status, failure?.kind ?? seen.ciKind),
        policy: config?.policy,
        now: this.now(),
        diff: readDiff,
        save: async state => { seen.autoReview = state; await save(); },
        onFailure: reason => this.deps.notify(
          session, `Revisão automática não concluída: "${session.title}" (${reason})\n${session.prUrl}`, "escalation",
        ),
      });
    }

    // 1. Spec compliance (once per head/original review entry when criteria exist)
    if (!seen.specChecked && session.description?.trim()) {
      const text = await readDiff().catch(() => undefined);
      // Without the diff nothing can be verified; the next tick tries again.
      if (text !== undefined) {
        seen.specChecked = true;
        const llm = await this.deps.llmFor?.(session.owner);
        const spec = await verifySpecCompliance(session.title, session.description, text, llm);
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
    }

    // 2. CI
    if (ci && failure) {
      seen.ciRun = ci.id;
      seen.ciKind = failure.kind;
      if (failure.kind === "code") {
        await this.react(session, "ci_failed", buildCiRecoveryPrompt(session.title, failure.text, session.branchName), "CI falhou");
        return;
      }
      // No agent can fix this, so it costs no attempt and is told once per commit.
      if (seen.ciNoticeHead !== snapshot.headSha) {
        seen.ciNoticeHead = snapshot.headSha;
        const message = failure.kind === "blocked"
          ? `CI não rodou por cobrança ou cota: "${session.title}"\n${failure.text}\nO código não foi testado. ${session.prUrl}`
          : `CI falhou sem detalhes: "${session.title}"\nNão consegui ler os logs; confira se o job foi cancelado ou se o token não lê Actions e Checks. ${session.prUrl}`;
        await this.deps.notify(session, message, "escalation");
      }
    }
    if (ci?.status === "success") this.tracker.reset(session.id, "ci_failed");

    // 3. Review
    const review = snapshot.review;
    if (review) {
      if (review.decision === "changes_requested") {
        const fingerprint = buildReviewFingerprint(review.comments) || `empty:${snapshot.headSha}`;
        if (fingerprint !== seen.review) {
          seen.review = fingerprint;
          seen.approved = false;
          if (review.comments.length) {
            await this.react(
              session,
              "changes_requested",
              buildReviewRecoveryPrompt({ id: session.id, title: session.title }, review.comments, session.branchName),
              "Mudanças solicitadas na revisão",
            );
          } else {
            await this.deps.notify(
              session, `Mudanças solicitadas sem comentário: "${session.title}"\nA revisão não diz o que mudar. ${session.prUrl}`, "escalation",
            );
          }
        }
      } else if (review.decision === "approved" && !seen.approved) {
        seen.approved = true;
        await this.react(session, "approved", "", "PR aprovado");
      }
    }
  }
}
