export type SessionRetentionData = {
  state: string;
  github_pr_number?: number | null;
  pull_request_created_at?: string | null;
  last_resumed_at?: string | null;
};

export function canAutoArchiveSession(session: SessionRetentionData) {
  const pullRequestCreated = Date.parse(session.pull_request_created_at ?? "");
  if (session.state !== "stopped" || !session.github_pr_number || !Number.isFinite(pullRequestCreated)) return false;
  if (session.last_resumed_at == null) return true;
  const lastResumed = Date.parse(session.last_resumed_at);
  return Number.isFinite(lastResumed) && lastResumed < pullRequestCreated;
}
