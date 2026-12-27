import type { SQL } from "bun";
import type { CiFailure } from "./ci-failure";
import type { TrackerSnapshot } from "./pr-reactions";
import type { PrReviewResult } from "./pr-review-core";

/** The automated review of one commit: how far it got and what was already posted. */
export type AutoReviewState = {
  headSha: string;
  attempts: number;
  retryAt: number;
  result?: PrReviewResult;
  posts: number;
  published: boolean;
  approved: boolean;
};

export type PrAutomationState = {
  headSha?: string;
  /** Last CI failure handled and what kind it was. */
  ciRun?: string;
  ciKind?: CiFailure["kind"];
  /** Commit whose owner was already told that CI needs a person. */
  ciNoticeHead?: string;
  review?: string;
  approved?: boolean;
  specChecked?: boolean;
  autoReview?: AutoReviewState;
  attempts?: TrackerSnapshot;
};

export interface PrAutomationStateStore {
  load(sessionId: string): Promise<PrAutomationState | undefined>;
  save(sessionId: string, state: PrAutomationState): Promise<void>;
  remove(sessionId: string): Promise<void>;
}

/** Survives manager restarts, so a deploy never reviews the same commit twice or hands out a new retry budget. */
export class SqlPrAutomationStateStore implements PrAutomationStateStore {
  constructor(private readonly db: SQL) {}

  async load(sessionId: string): Promise<PrAutomationState | undefined> {
    const [row] = await this.db<{ state: PrAutomationState }[]>`
      SELECT state FROM harness_pr_automation_state WHERE session_id = ${sessionId}`;
    return row?.state;
  }

  async save(sessionId: string, state: PrAutomationState): Promise<void> {
    // The session may have been deleted while the check ran; there is nothing left to remember then.
    await this.db`
      INSERT INTO harness_pr_automation_state (session_id, state)
      SELECT id, ${this.db.json(state)} FROM harness_sessions WHERE id = ${sessionId}
      ON CONFLICT (session_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
  }

  async remove(sessionId: string): Promise<void> {
    await this.db`DELETE FROM harness_pr_automation_state WHERE session_id = ${sessionId}`;
  }
}

export class MemoryPrAutomationStateStore implements PrAutomationStateStore {
  private readonly rows = new Map<string, string>();
  async load(sessionId: string) {
    const row = this.rows.get(sessionId);
    return row ? JSON.parse(row) as PrAutomationState : undefined;
  }
  async save(sessionId: string, state: PrAutomationState) { this.rows.set(sessionId, JSON.stringify(state)); }
  async remove(sessionId: string) { this.rows.delete(sessionId); }
}
