/** Presence-aware attention policy: when a background event deserves an in-app or system notice. */
export type AttentionStatus = "approval" | "review" | "failed" | "finished" | (string & {});

export interface AttentionEvent {
  sessionId: string;
  status: AttentionStatus;
}

export type AttentionChannel = "none" | "in-app" | "system";

const ACTIVE = new Set(["working", "running", "starting", "stopping"]);

/** Sessions that left work since the last snapshot; the first snapshot stays quiet. */
export function finishedSessions(
  previous: ReadonlyMap<string, string>,
  sessions: ReadonlyArray<{ id: string; status: string }>,
): AttentionEvent[] {
  return sessions.flatMap(session => {
    const before = previous.get(session.id);
    return before !== undefined && ACTIVE.has(before) && !ACTIVE.has(session.status)
      ? [{ sessionId: session.id, status: session.status }]
      : [];
  });
}

/**
 * Looking at the session already: nothing. App in front but elsewhere: in-app notice.
 * App hidden or unfocused: a system notification, when the browser allows it.
 */
export function attentionChannel(input: {
  sessionId: string;
  viewingSessionId: string | null;
  visible: boolean;
  focused: boolean;
  systemAllowed: boolean;
}): AttentionChannel {
  const present = input.visible && input.focused;
  if (present && input.viewingSessionId === input.sessionId) return "none";
  if (present || !input.systemAllowed) return "in-app";
  return "system";
}

/** Sessions that started waiting for an approval since the last snapshot. */
export function newlyAwaiting(
  previous: ReadonlySet<string>,
  current: ReadonlySet<string>,
): AttentionEvent[] {
  return [...current]
    .filter(id => !previous.has(id))
    .map(sessionId => ({ sessionId, status: "approval" }));
}

export function attentionMessage(status: AttentionStatus): string {
  if (status === "approval") return "precisa da sua aprovação para continuar";
  if (status === "failed") return "precisa de atenção";
  if (status === "review" || status === "completed") return "terminou e está pronta para revisão";
  return "terminou e aguarda sua mensagem";
}

/** Drops ids of sessions that left the list (archived or deleted); same set when nothing left. */
export function keepKnown(ids: ReadonlySet<string>, sessions: ReadonlyArray<{ id: string }>): ReadonlySet<string> {
  const known = new Set(sessions.map(session => session.id));
  const kept = [...ids].filter(id => known.has(id));
  return kept.length === ids.size ? ids : new Set(kept);
}
