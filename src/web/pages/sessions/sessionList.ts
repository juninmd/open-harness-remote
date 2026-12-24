import type { SessionItem } from "./SessionCard";
import { repoLabel } from "../../app/format";

export const PINNED_STORAGE_KEY = "harness.pinnedSessions";
export const GROUP_BY_REPO_STORAGE_KEY = "harness.groupSessionsByRepo";
export const REPO_FILTER_STORAGE_KEY = "harness.sessionRepoFilter";
export const COLLAPSED_PROJECTS_STORAGE_KEY = "harness.collapsedSessionProjects";
export const ALL_REPOS = "all";

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function storage<T extends ReadStore | WriteStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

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

export type RepositoryOption = { key: string; label: string; count: number };
export type RepositoryGroup = RepositoryOption & { sessions: SessionItem[] };

export function sessionRepoKey(session: Pick<SessionItem, "repository_url">): string {
  return (session.repository_url ?? "").trim();
}

export function repositoryLabel(key: string): string {
  return key ? repoLabel(key) || key : "Sem repositório";
}

/** Repositories present in the list, with total counts, alphabetical and ephemeral last. */
export function repositoryOptions(sessions: readonly SessionItem[]): RepositoryOption[] {
  const options = new Map<string, RepositoryOption>();
  for (const session of sessions) {
    const key = sessionRepoKey(session);
    const existing = options.get(key);
    if (existing) existing.count += 1;
    else options.set(key, { key, label: repositoryLabel(key), count: 1 });
  }
  return [...options.values()].sort((left, right) => {
    if (!left.key !== !right.key) return left.key ? -1 : 1;
    return left.label.localeCompare(right.label, "pt-BR", { sensitivity: "base" }) || left.key.localeCompare(right.key);
  });
}

export function filterSessionsByRepository(sessions: readonly SessionItem[], repoKey: string): SessionItem[] {
  if (!repoKey || repoKey === ALL_REPOS) return [...sessions];
  return sessions.filter(session => sessionRepoKey(session) === repoKey);
}

/** Groups in repository order; pinned sessions stay first inside each group. */
export function groupSessionsByRepository(sessions: readonly SessionItem[], pinned: ReadonlySet<string>): RepositoryGroup[] {
  return repositoryOptions(sessions).map(option => ({
    ...option,
    count: sessions.filter(session => sessionRepoKey(session) === option.key).length,
    sessions: orderSessions(sessions.filter(session => sessionRepoKey(session) === option.key), pinned),
  }));
}

export function parseGroupByRepo(raw: string | null): boolean {
  return raw === "true" || raw === "1";
}

export function loadGroupByRepo(store?: ReadStore): boolean {
  const target = store ?? storage<ReadStore>();
  if (!target) return false;
  try { return parseGroupByRepo(target.getItem(GROUP_BY_REPO_STORAGE_KEY)); } catch { return false; }
}

export function saveGroupByRepo(value: boolean, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(GROUP_BY_REPO_STORAGE_KEY, value ? "true" : "false"); } catch { /* Private mode: preference lasts for this visit. */ }
}

export function parseRepoFilter(raw: string | null): string {
  return raw && raw.trim() ? raw : ALL_REPOS;
}

export function loadRepoFilter(store?: ReadStore): string {
  const target = store ?? storage<ReadStore>();
  if (!target) return ALL_REPOS;
  try { return parseRepoFilter(target.getItem(REPO_FILTER_STORAGE_KEY)); } catch { return ALL_REPOS; }
}

export function saveRepoFilter(repoKey: string, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(REPO_FILTER_STORAGE_KEY, repoKey || ALL_REPOS); } catch { /* Private mode: preference lasts for this visit. */ }
}

/** Repo key can be empty ("Sem repositório"), so any string is a valid collapsed project. */
export function parseCollapsedProjects(raw: string | null): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

export function serializeCollapsedProjects(collapsed: ReadonlySet<string>): string {
  return JSON.stringify([...collapsed].sort());
}

export function loadCollapsedProjects(store?: ReadStore): ReadonlySet<string> {
  const target = store ?? storage<ReadStore>();
  if (!target) return new Set();
  try { return parseCollapsedProjects(target.getItem(COLLAPSED_PROJECTS_STORAGE_KEY)); } catch { return new Set(); }
}

export function saveCollapsedProjects(collapsed: ReadonlySet<string>, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(COLLAPSED_PROJECTS_STORAGE_KEY, serializeCollapsedProjects(collapsed)); } catch { /* Private mode: preference lasts for this visit. */ }
}

export function toggleCollapsedProject(collapsed: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(collapsed);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function setAllProjectsCollapsed(keys: Iterable<string>, collapsed: boolean): Set<string> {
  return collapsed ? new Set(keys) : new Set();
}

export type ProjectGroupSummary = { active: number; stopped: number; attention: number };

/** Compact activity summary shown next to each project heading. */
export function summarizeProjectGroup(sessions: readonly SessionItem[]): ProjectGroupSummary {
  return sessions.reduce<ProjectGroupSummary>((summary, session) => {
    if (session.last_error || session.failure_code) summary.attention += 1;
    if (session.state === "starting" || session.state === "running" || session.state === "stopping") summary.active += 1;
    if (session.state === "stopped") summary.stopped += 1;
    return summary;
  }, { active: 0, stopped: 0, attention: 0 });
}
