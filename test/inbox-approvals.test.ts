import { describe, expect, test } from "bun:test";
import { buildInbox, collectPendingPermissions, type InboxPermission, type InboxSession } from "../src/server/inbox";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";

const session = (over: Partial<InboxSession> & Pick<InboxSession, "id">): InboxSession => ({
  title: "Sessão",
  state: "running",
  pod_uid: "pod-1",
  repository_url: "https://github.com/acme/site.git",
  last_activity_at: "2026-12-17T10:00:00Z",
  ...over,
});

const permission = (over: Partial<InboxPermission> & Pick<InboxPermission, "id">): InboxPermission => ({
  action: "shell",
  resources: ["git push origin main"],
  ...over,
});

const fakeGitHubToken = ["ghp", "_", "123456789012345678901234567890123456"].join("");

describe("inbox approvals", () => {
  test("builds permission items at the top with session title, action and resources", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const items = buildInbox([
      session({ id: "run", title: "Corrigir login", last_activity_at: "2026-12-17T09:00:00Z" }),
      session({ id: "fail", title: "Falha", state: "stopped", last_error: "Pod não subiu", last_activity_at: "2026-12-17T11:00:00Z" }),
      session({ id: "arch", title: "Arquivada", state: "archived" }),
    ], {
      now,
      permissionsBySession: new Map([
        ["run", [permission({ id: "perm-1", action: "shell", resources: ["git push origin main", "npm test"] })]],
        ["arch", [permission({ id: "perm-arch" })]],
      ]),
    });
    expect(items[0]).toMatchObject({
      id: "permission:run:perm-1",
      type: "permission",
      severity: "critical",
      sessionId: "run",
      sessionTitle: "Corrigir login",
      actionLabel: "Abrir sessão",
      permission: { id: "perm-1", action: "shell", resources: ["git push origin main", "npm test"] },
    });
    expect(items[0]!.title).toBe("Autorização necessária · shell");
    expect(items[0]!.description).toContain("Corrigir login");
    expect(items.some(item => item.id === "session_running:run")).toBe(false);
    expect(items.some(item => item.sessionId === "arch")).toBe(false);
    expect(items.map(item => item.type)).toEqual(["permission", "session_error"]);
  });

  test("orders several approvals newest first and truncates oversized resources", () => {
    const long = "x".repeat(400);
    const items = buildInbox([
      session({ id: "old", title: "Antiga", last_activity_at: "2026-12-17T08:00:00Z" }),
      session({ id: "new", title: "Nova", last_activity_at: "2026-12-17T11:00:00Z" }),
    ], {
      permissionsBySession: new Map([
        ["old", [permission({ id: "p-old", resources: [long] })]],
        ["new", [permission({ id: "p-1", resources: ["one"] }), permission({ id: "p-2", resources: ["two"] })]],
      ]),
    });
    expect(items.map(item => item.id)).toEqual([
      "permission:new:p-1",
      "permission:new:p-2",
      "permission:old:p-old",
    ]);
    expect(items[2]!.permission?.resources[0]).toHaveLength(300);
  });

  test("collects permissions only from running pods, redacting values and isolating failures", async () => {
    const sessions = [
      session({ id: "a" }),
      session({ id: "b" }),
      session({ id: "c" }),
      session({ id: "fail" }),
      session({ id: "slow" }),
      session({ id: "stopped", state: "stopped", pod_uid: null }),
      session({ id: "no-pod", pod_uid: null }),
    ];
    let active = 0;
    let maxActive = 0;
    const seen: string[] = [];
    const pending = await collectPendingPermissions(sessions, async current => {
      seen.push(current.id);
      if (current.id === "fail") throw new Error("pod down");
      if (current.id === "slow") {
        await Bun.sleep(120);
        return { permissions: [permission({ id: "late" })] };
      }
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Bun.sleep(15);
      active -= 1;
      return {
        permissions: [
          permission({ id: "valid", action: "shell token=supersecret", resources: [`git push https://${fakeGitHubToken}`] }),
          permission({ id: "bad/id" }),
        ],
      };
    }, { concurrency: 2, timeoutMs: 40, redact: value => value.replace(/supersecret/g, "[REDACTED]") });

    expect(seen.sort()).toEqual(["a", "b", "c", "fail", "slow"]);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(pending.size).toBe(3);
    expect(pending.get("a")?.[0]).toEqual({
      id: "valid",
      action: "shell token=[REDACTED]",
      resources: [`git push https://${fakeGitHubToken}`],
    });
    expect(pending.has("fail")).toBe(false);
    expect(pending.has("slow")).toBe(false);
  });

  test("only needs one read per running session and skips when none are running", async () => {
    let calls = 0;
    const empty = await collectPendingPermissions(
      [session({ id: "stopped", state: "stopped", pod_uid: null })],
      async () => { calls += 1; return { permissions: [] }; },
    );
    expect(empty.size).toBe(0);
    expect(calls).toBe(0);
  });

  test("suppresses cancelled delegations even when last_error is present and falls back on missing error text", () => {
    const items = buildInbox([
      session({ id: "parent", title: "Pai" }),
      session({
        id: "cancelled",
        title: "Cancelada",
        parent_session_id: "parent",
        delegation_status: "cancelled",
        last_error: "erro antigo antes do cancelamento",
      }),
      session({
        id: "failed-empty",
        title: "Falha sem detalhe",
        parent_session_id: "parent",
        delegation_status: "failed",
        delegation_error: null,
        last_error: null,
        last_activity_at: "not-a-date",
      }),
    ]);
    expect(items.some(item => item.sessionId === "cancelled")).toBe(false);
    const failed = items.find(item => item.sessionId === "failed-empty");
    expect(failed?.type).toBe("delegation_failed");
    expect(failed?.description).toContain("erro desconhecido.");
  });
});

describe("permission reply handling", () => {
  const base: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
    state: "running",
    title: "Example",
    pod_uid: "pod-a",
    last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";

  test("forwards the reply enum and rejects unknown values before reaching the pod", async () => {
    const calls: { path: string; body?: object }[] = [];
    const openCode = new OpenCode(async (_id, _uid, path, body) => {
      calls.push({ path, body });
      if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
      return { status: 200, body: "{}" };
    });
    await expect(openCode.handle(base, "reply", { permissionId: "perm_1", reply: "maybe" })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
    await openCode.handle(base, "reply", { permissionId: "perm_1", reply: "always" });
    expect(calls.at(-1)).toEqual({ path: `/api/session/${managedId}/permission/perm_1/reply`, body: { decision: "always" } });
  });

  test("maps a stale permission conflict to a clear pt-BR message", async () => {
    const openCode = new OpenCode(async (_id, _uid, path) => {
      if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
      return { status: 409, body: "{}" };
    });
    await expect(openCode.handle(base, "reply", { permissionId: "perm_1", reply: "once" })).rejects.toMatchObject({
      status: 409,
      message: "O estado da conversa mudou. Consulte o histórico antes de tentar novamente.",
    });
  });
});
