import { describe, expect, test } from "bun:test";
import type { InboxItem } from "../src/server/inbox";
import {
  INBOX_DISMISSED_STORAGE_KEY,
  hiddenDismissedCount,
  inboxSeverityCounts,
  loadDismissed,
  matchesInboxQuery,
  parseDismissed,
  presentDismissedCount,
  saveDismissed,
  serializeDismissed,
  toggleDismissedSet,
  visibleInboxItems,
} from "../src/web/pages/inboxView";

const item = (overrides: Partial<InboxItem> & Pick<InboxItem, "id">): InboxItem => ({
  type: "session_waiting",
  severity: "warning",
  title: "Sessão parada",
  description: "Aguardando você em acme/site",
  sessionId: "s1",
  repository: "https://github.com/acme/site.git",
  createdAt: "2026-12-17T12:00:00Z",
  actionLabel: "Retomar",
  ...overrides,
});

const ITEMS: InboxItem[] = [
  item({ id: "err", type: "session_error", severity: "critical", title: "Falha no pod", description: "Pod não subiu", actionLabel: "Abrir sessão" }),
  item({ id: "wait", severity: "warning", title: "Atualizar documentação", description: "Sessão parada aguardando você em acme/docs" }),
  item({ id: "pr", type: "pr_review", severity: "success", title: "Revisar login", description: "PR #9 pronto para revisão" }),
  item({ id: "run", type: "session_running", severity: "info", title: "Corrigir bug de login", description: "Execução ativa em acme/site" }),
];

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    raw: data,
  };
}

describe("inbox triage state", () => {
  test("parses, serializes and persists dismissed ids defensively", () => {
    expect([...parseDismissed(null)]).toEqual([]);
    expect([...parseDismissed("not json")]).toEqual([]);
    expect([...parseDismissed('{"id":"x"}')]).toEqual([]);
    expect([...parseDismissed('["a", 3, "", null, "b"]')]).toEqual(["a", "b"]);
    expect(serializeDismissed(new Set(["b", "a"]))).toBe('["a","b"]');

    const store = memoryStore();
    saveDismissed(new Set(["wait", "err"]), store);
    expect(store.raw.get(INBOX_DISMISSED_STORAGE_KEY)).toBe('["err","wait"]');
    expect([...loadDismissed(store)]).toEqual(["err", "wait"]);
    expect([...loadDismissed(memoryStore({ [INBOX_DISMISSED_STORAGE_KEY]: "broken" }))]).toEqual([]);
  });

  test("toggleDismissedSet adds and removes without mutating the input", () => {
    const before = new Set(["a"]);
    const added = toggleDismissedSet(before, "b");
    expect([...added]).toEqual(["a", "b"]);
    expect([...before]).toEqual(["a"]);
    expect([...toggleDismissedSet(added, "a")]).toEqual(["b"]);
  });

  test("matches queries ignoring accents and searching description or repository", () => {
    expect(matchesInboxQuery(ITEMS[1]!, "documentacao")).toBe(true);
    expect(matchesInboxQuery(ITEMS[1]!, "ACME/DOCS")).toBe(true);
    expect(matchesInboxQuery(ITEMS[0]!, "nao subiu")).toBe(true);
    expect(matchesInboxQuery(ITEMS[0]!, "pod sqlite")).toBe(false);
    expect(matchesInboxQuery(ITEMS[0]!, "   ")).toBe(true);
  });

  test("filters by dismissal visibility, severity and query together", () => {
    const dismissed = new Set(["err"]);
    expect(visibleInboxItems(ITEMS, { severity: "all", query: "", dismissed, showDismissed: false }).map(i => i.id)).toEqual(["wait", "pr", "run"]);
    expect(visibleInboxItems(ITEMS, { severity: "all", query: "", dismissed, showDismissed: true }).map(i => i.id)).toEqual(["err", "wait", "pr", "run"]);
    expect(visibleInboxItems(ITEMS, { severity: "warning", query: "docs", dismissed, showDismissed: false }).map(i => i.id)).toEqual(["wait"]);
    expect(visibleInboxItems(ITEMS, { severity: "critical", query: "", dismissed, showDismissed: false })).toEqual([]);
    expect(visibleInboxItems(ITEMS, { severity: "all", query: "login", dismissed, showDismissed: false }).map(i => i.id)).toEqual(["pr", "run"]);
  });

  test("counts follow dismissal visibility and report hidden dismissed items", () => {
    const dismissed = new Set(["err", "gone"]);
    expect(inboxSeverityCounts(ITEMS, dismissed, false)).toEqual({ all: 3, critical: 0, warning: 1, success: 1, info: 1 });
    expect(inboxSeverityCounts(ITEMS, dismissed, true)).toEqual({ all: 4, critical: 1, warning: 1, success: 1, info: 1 });
    expect(hiddenDismissedCount(ITEMS, dismissed, false)).toBe(1);
    expect(hiddenDismissedCount(ITEMS, dismissed, true)).toBe(0);
    expect(presentDismissedCount(ITEMS, dismissed)).toBe(1);
  });
});
