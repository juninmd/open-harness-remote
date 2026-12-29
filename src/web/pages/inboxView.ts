import type { InboxItem, InboxSeverity } from "../../server/inbox";

export const INBOX_DISMISSED_STORAGE_KEY = "harness.inboxDismissed";

export type InboxSeverityFilter = "all" | InboxSeverity;

const SEVERITY_LABEL: Record<InboxSeverity, string> = {
  critical: "Crítico",
  warning: "Atenção",
  success: "Revisão",
  info: "Atividade",
};

export function inboxTypeLabel(item: InboxItem): string {
  if (item.type === "permission") return "Autorização pendente";
  if (item.type === "question") return "Pergunta pendente";
  if (item.type === "secret_request") return "Segredo pendente";
  return SEVERITY_LABEL[item.severity];
}

/** Questions and secret requests block the agent and cannot be dismissed locally. */
export function isBlockingInboxRequest(item: InboxItem): boolean {
  return item.type === "question" || item.type === "secret_request";
}

export const INBOX_SEVERITY_FILTERS: { key: InboxSeverityFilter; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "critical", label: "Críticos" },
  { key: "warning", label: "Atenção" },
  { key: "success", label: "Revisão" },
  { key: "info", label: "Atividade" },
];

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function storage<T extends ReadStore | WriteStore>(): T | undefined {
  try { return typeof localStorage === "undefined" ? undefined : (localStorage as unknown as T); } catch { return undefined; }
}

const normalize = (value: string) =>
  value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function parseDismissed(raw: string | null): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0) : []);
  } catch {
    return new Set();
  }
}

export function serializeDismissed(dismissed: ReadonlySet<string>): string {
  return JSON.stringify([...dismissed].sort());
}

export function loadDismissed(store?: ReadStore): ReadonlySet<string> {
  const target = store ?? storage<ReadStore>();
  if (!target) return new Set();
  try { return parseDismissed(target.getItem(INBOX_DISMISSED_STORAGE_KEY)); } catch { return new Set(); }
}

export function saveDismissed(dismissed: ReadonlySet<string>, store?: WriteStore): void {
  const target = store ?? storage<WriteStore>();
  if (!target) return;
  try { target.setItem(INBOX_DISMISSED_STORAGE_KEY, serializeDismissed(dismissed)); } catch { /* Private mode: preference lasts for this visit. */ }
}

export function toggleDismissedSet(dismissed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(dismissed);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Every search token must match title, description, repository, type or action (accent-insensitive). */
export function matchesInboxQuery(item: InboxItem, query: string): boolean {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = normalize([
    item.title,
    item.description,
    item.sessionTitle ?? "",
    item.repository ?? "",
    item.type,
    item.actionLabel,
    item.permission?.action ?? "",
    ...(item.permission?.resources ?? []),
    item.question?.text ?? "",
    item.secretRequest?.name ?? "",
    item.secretRequest?.reason ?? "",
  ].join(" "));
  return tokens.every(token => haystack.includes(token));
}

export type InboxFilterState = {
  severity: InboxSeverityFilter;
  query: string;
  dismissed: ReadonlySet<string>;
  showDismissed: boolean;
};

/** Applies dismissal visibility, severity filter and text search in that order. */
export function visibleInboxItems(items: readonly InboxItem[], filters: InboxFilterState): InboxItem[] {
  return items.filter(item => {
    if (!filters.showDismissed && filters.dismissed.has(item.id)) return false;
    if (filters.severity !== "all" && item.severity !== filters.severity) return false;
    return matchesInboxQuery(item, filters.query);
  });
}

/** Counts for the severity chips; dismissed items leave the counts unless they are being shown. */
export function inboxSeverityCounts(
  items: readonly InboxItem[],
  dismissed: ReadonlySet<string>,
  showDismissed: boolean,
): Record<InboxSeverityFilter, number> {
  const counts: Record<InboxSeverityFilter, number> = { all: 0, critical: 0, warning: 0, success: 0, info: 0 };
  for (const item of items) {
    if (!showDismissed && dismissed.has(item.id)) continue;
    counts.all += 1;
    counts[item.severity] += 1;
  }
  return counts;
}

export function hiddenDismissedCount(items: readonly InboxItem[], dismissed: ReadonlySet<string>, showDismissed: boolean): number {
  if (showDismissed) return 0;
  return items.filter(item => dismissed.has(item.id)).length;
}

/** Dismissed items still present in the current inbox, even when they are hidden. */
export function presentDismissedCount(items: readonly InboxItem[], dismissed: ReadonlySet<string>): number {
  return items.filter(item => dismissed.has(item.id)).length;
}
