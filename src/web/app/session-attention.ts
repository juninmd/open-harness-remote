// Presence-aware "unseen" markers for the session list, kept per browser.
export const UNSEEN_SESSIONS_KEY = "harness.unseen-sessions";

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function storage<T extends ReadStore | WriteStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

export function loadUnseenSessions(store?: ReadStore): Set<string> {
  const target = store ?? storage<ReadStore>();
  if (!target) return new Set();
  try {
    const parsed: unknown = JSON.parse(target.getItem(UNSEEN_SESSIONS_KEY) ?? "[]");
    return new Set(Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 100)
      : []);
  } catch { return new Set(); }
}

const listeners = new Set<() => void>();

export function subscribeUnseenSessions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function saveUnseenSessions(ids: ReadonlySet<string>, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try {
    target.setItem(UNSEEN_SESSIONS_KEY, JSON.stringify([...ids].slice(0, 100)));
  } catch { /* Storage unavailable: markers last for this visit. */ return; }
  for (const listener of listeners) listener();
}

export function clearUnseenSession(id: string, store?: ReadStore & WriteStore): void {
  if (!id) return;
  const current = loadUnseenSessions(store);
  if (!current.delete(id)) return;
  saveUnseenSessions(current, store);
}

export type SessionSignal = { id: string; state: string; title: string; last_activity_at?: string | null };

export function sessionSignature(session: Pick<SessionSignal, "state" | "title" | "last_activity_at">): string {
  return JSON.stringify([session.state, session.title, session.last_activity_at ?? ""]);
}

export function sameSessionSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(id => b.has(id));
}

/**
 * Marks sessions whose visible summary changed since the previous poll as unseen, ignoring the
 * first observation of each session and clearing the one currently being viewed.
 */
export function changedSessions(
  previous: ReadonlyMap<string, string>,
  sessions: ReadonlyArray<SessionSignal>,
  viewingSessionId: string | null,
  currentUnseen: ReadonlySet<string> = new Set(),
): { snapshot: Map<string, string>; unseen: Set<string> } {
  const snapshot = new Map<string, string>();
  const unseen = new Set(currentUnseen);
  for (const session of sessions) {
    const signature = sessionSignature(session);
    snapshot.set(session.id, signature);
    const before = previous.get(session.id);
    if (session.id === viewingSessionId) unseen.delete(session.id);
    else if (before !== undefined && before !== signature) unseen.add(session.id);
  }
  const known = new Set(sessions.map(session => session.id));
  for (const id of [...unseen]) if (!known.has(id)) unseen.delete(id);
  return { snapshot, unseen };
}
