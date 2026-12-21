import { useEffect, useRef, useState } from "react";
import type { Session } from "../../../server/sessions";
import { api } from "../../app/api";
import { pollWhileVisible } from "../../app/poll";

export type AgentPullRequest = { state: "pending" | "failed"; title: string; error: string | null; requested_at: string };
type Reply = { enabled: boolean; request: AgentPullRequest | null };

const POLL_MS = 3000;

/**
 * Follows the pull request the agent asked for through its create_pull_request tool. `enabled` is false when the
 * manager has no way to serve the tool, in which case the manual "Abrir PR" button stays available.
 * `onSettled` fires when a seen request disappears (the PR was opened, or it was dropped).
 */
export function useAgentPullRequest(session: Session | undefined, onSettled: () => void) {
  const [reply, setReply] = useState<Reply>({ enabled: false, request: null });
  const seen = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const id = session?.id;
  const relevant = Boolean(session?.repository_url && !session.github_pr_url && ["running", "stopping", "stopped"].includes(session.state));

  useEffect(() => {
    seen.current = false;
    if (!id || !relevant) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await api<Reply>(`/api/sessions/${id}/pull-request-request`);
        if (cancelled) return;
        setReply(next);
        if (seen.current && !next.request) settled.current();
        seen.current = Boolean(next.request);
      } catch { /* The next tick retries; the manual button covers a long outage. */ }
    };
    void tick();
    const stop = pollWhileVisible(tick, POLL_MS);
    return () => { cancelled = true; stop(); };
  }, [id, relevant]);

  return reply;
}
