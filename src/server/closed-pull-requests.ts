/**
 * Remembers which session PRs are no longer open, so the PR automation and the conflict check stop asking
 * GitHub/GitLab about them every minute until the session is archived.
 *
 * A merged PR is final. A closed one can be reopened, so it is looked at again every `recheckClosedMs`.
 * The memory is per process: after a restart each finished PR costs one more request, then it is skipped again.
 */
export type PullRequestState = "open" | "closed" | "merged";

export class ClosedPullRequests {
  private readonly finished = new Map<string, { prNumber: number; state: "closed" | "merged"; at: number }>();

  constructor(private readonly recheckClosedMs = 30 * 60_000, private readonly now: () => number = Date.now) {}

  record(sessionId: string, prNumber: number, state: PullRequestState): void {
    if (state === "open") this.finished.delete(sessionId);
    else this.finished.set(sessionId, { prNumber, state, at: this.now() });
  }

  /** True while the session's current PR is known to be merged, or closed and not due for a new look. */
  skip(sessionId: string, prNumber: number): boolean {
    const entry = this.finished.get(sessionId);
    if (!entry || entry.prNumber !== prNumber) return false;
    return entry.state === "merged" || this.now() - entry.at < this.recheckClosedMs;
  }

  /** Drops sessions that are no longer candidates (archived, PR removed). */
  retain(sessionIds: Iterable<string>): void {
    const live = new Set(sessionIds);
    for (const id of [...this.finished.keys()]) if (!live.has(id)) this.finished.delete(id);
  }
}

/** Refuses to push automation work onto a PR that was merged or closed while the agent was working. */
export function closedPullRequestMessage(state: PullRequestState): string | null {
  if (state === "merged") return "O PR já foi mesclado; as mudanças ficaram só na sessão, sem push.";
  if (state === "closed") return "O PR foi fechado; as mudanças ficaram só na sessão, sem push.";
  return null;
}

/** The PR rows still worth polling: drops known-finished PRs and forgets sessions that left the list. */
export function pollablePullRequests<T extends { id: string; prNumber: number | null }>(rows: readonly T[], closed: ClosedPullRequests): T[] {
  closed.retain(rows.map(row => row.id));
  return rows.filter(row => row.prNumber === null || !closed.skip(row.id, row.prNumber));
}

/**
 * Before an automation fix (update/conflict) is pushed, checks that its PR is still open. Returns the reason to
 * refuse, or null to push. If the status cannot be read the push goes ahead, as before this check existed.
 */
export async function publishRefusal(
  job: { mode: string },
  session: { id: string; github_pr_number?: number | null },
  status: (prNumber: number) => Promise<{ state: PullRequestState } | null>,
  closed: ClosedPullRequests,
): Promise<string | null> {
  if ((job.mode !== "update" && job.mode !== "conflict") || !session.github_pr_number) return null;
  const current = await status(session.github_pr_number).catch(() => null);
  if (!current) return null;
  closed.record(session.id, session.github_pr_number, current.state);
  return closedPullRequestMessage(current.state);
}
