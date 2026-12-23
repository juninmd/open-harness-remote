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
