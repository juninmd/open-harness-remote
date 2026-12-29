import { describe, expect, test } from "bun:test";
import type { InboxItem } from "../src/server/inbox";
import {
  INBOX_DISMISSED_STORAGE_KEY,
  hiddenDismissedCount,
  inboxSeverityCounts,
  inboxTypeLabel,
  isBlockingInboxRequest,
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

  test("searches permission cards by session title, action and resource patterns", () => {
    const approval: InboxItem = item({
      id: "permission:s1:perm-1",
      type: "permission",
      severity: "critical",
      title: "Autorização necessária · shell",
      description: "A sessão “Corrigir login” aguarda sua autorização para shell.",
      sessionTitle: "Corrigir login",
      actionLabel: "Abrir sessão",
      permission: { id: "perm-1", action: "shell", resources: ["git push origin main"] },
    });
    expect(matchesInboxQuery(approval, "corrigir login")).toBe(true);
    expect(matchesInboxQuery(approval, "git push")).toBe(true);
    expect(matchesInboxQuery(approval, "autorizacao shell")).toBe(true);
    expect(matchesInboxQuery(approval, "git pull")).toBe(false);
    expect(visibleInboxItems([approval], { severity: "critical", query: "origin", dismissed: new Set(), showDismissed: false })).toEqual([approval]);
    expect(inboxSeverityCounts([approval], new Set(), false)).toEqual({ all: 1, critical: 1, warning: 0, success: 0, info: 0 });
  });

  test("searches question and secret request cards by type, text and secret name", () => {
    const question = item({
      id: "question:s1:q-1",
      type: "question",
      severity: "critical",
      title: "O agente tem uma pergunta",
      description: "Qual banco devo usar no teste?",
      sessionTitle: "Corrigir login",
      actionLabel: "Responder",
      question: { id: "q-1", text: "Qual banco devo usar no teste?" },
    });
    const secret = item({
      id: "secret_request:s1:s-1",
      type: "secret_request",
      severity: "critical",
      title: "Segredo solicitado · STRIPE_API_KEY",
      description: "Consultar cobranças de teste",
      sessionTitle: "Corrigir login",
      actionLabel: "Responder segredo",
      secretRequest: { id: "s-1", name: "STRIPE_API_KEY", reason: "Consultar cobranças de teste" },
    });
    expect(matchesInboxQuery(question, "question pergunta")).toBe(true);
    expect(matchesInboxQuery(question, "banco")).toBe(true);
    expect(matchesInboxQuery(secret, "secret_request")).toBe(true);
    expect(matchesInboxQuery(secret, "stripe_api_key")).toBe(true);
    expect(matchesInboxQuery(secret, "cobrancas")).toBe(true);
    expect(matchesInboxQuery(secret, "banco")).toBe(false);
    expect(inboxSeverityCounts([question, secret], new Set(), false)).toEqual({ all: 2, critical: 2, warning: 0, success: 0, info: 0 });
    expect(visibleInboxItems([question, secret], { severity: "critical", query: "segredo", dismissed: new Set(), showDismissed: false })).toEqual([secret]);
    expect(inboxTypeLabel(question)).toBe("Pergunta pendente");
    expect(inboxTypeLabel(secret)).toBe("Segredo pendente");
    expect(inboxTypeLabel(ITEMS[2]!)).toBe("Revisão");
    expect(isBlockingInboxRequest(question)).toBe(true);
    expect(isBlockingInboxRequest(secret)).toBe(true);
    expect(isBlockingInboxRequest(ITEMS[0]!)).toBe(false);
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
