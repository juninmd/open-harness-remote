import type { SessionItem } from "./SessionCard";

export const PINNED_STORAGE_KEY = "harness.pinnedSessions";

const normalize = (value: string) =>
  value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

const STATE_TERMS: Record<string, string[]> = {
  starting: ["iniciando", "starting"],
  running: ["em execucao", "executando", "ativa", "running"],
  stopping: ["parando", "stopping"],
  stopped: ["parada", "parado", "stopped"],
  archiving: ["arquivando", "archiving"],
  archived: ["arquivada", "arquivado", "archived"],
};

export function parsePinned(raw: string | null): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function serializePinned(pinned: ReadonlySet<string>): string {
  return JSON.stringify([...pinned]);
}

export function loadPinned(): ReadonlySet<string> {
  try {
    return parsePinned(localStorage.getItem(PINNED_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

export function savePinned(pinned: ReadonlySet<string>): void {
  try {
    localStorage.setItem(PINNED_STORAGE_KEY, serializePinned(pinned));
  } catch {
    // Private mode: the preference only lasts for this visit.
  }
}

function searchableText(session: SessionItem): string {
  return normalize([
    session.title,
    session.repository_url ?? "",
    session.work_branch ?? "",
    session.default_branch ?? "",
    session.state,
    ...(STATE_TERMS[session.state] ?? []),
    session.github_pr_number ? `pr #${session.github_pr_number}` : "",
  ].join(" "));
}

/** Every search token must match title, repository, branch or state (accent-insensitive). */
export function matchesSessionQuery(session: SessionItem, query: string): boolean {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = searchableText(session);
  return tokens.every(token => haystack.includes(token));
}

/** Pinned sessions keep their relative order and appear before the rest. */
export function orderSessions(sessions: readonly SessionItem[], pinned: ReadonlySet<string>): SessionItem[] {
  const fixed = sessions.filter(session => pinned.has(session.id));
  const rest = sessions.filter(session => !pinned.has(session.id));
  return [...fixed, ...rest];
}

export function togglePinnedSet(pinned: ReadonlySet<string>, id: string, on?: boolean): Set<string> {
  const next = new Set(pinned);
  const shouldPin = on ?? !next.has(id);
  if (shouldPin) next.add(id);
  else next.delete(id);
  return next;
}

export function setPinnedMany(pinned: ReadonlySet<string>, ids: Iterable<string>, on: boolean): Set<string> {
  const next = new Set(pinned);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}
