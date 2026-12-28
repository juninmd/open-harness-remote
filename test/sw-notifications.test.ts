import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Runs the real service worker source against a fake ServiceWorkerGlobalScope.
type Listener = (event: Record<string, unknown>) => void;
function loadWorker(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const listeners = new Map<string, Listener>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: "https://harness.example" },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url); } },
    skipWaiting: () => {},
  };
  new Function("self", "caches", "fetch", readFileSync("src/web/public/sw.js", "utf8"))(self, {}, fetchImpl);
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const pending: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
    await Promise.all(pending);
  };
  return { dispatch, shown, opened };
}

const approval = {
  kind: "approval", title: "Aprovação necessária", body: "Tarefa · shell: git push", tag: "approval-s1",
  url: "/session?id=b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
  permission: { sessionId: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", id: "per_1" },
};
const pushEvent = (data: unknown) => ({ data: { json: () => data } });

describe("service worker approval notifications", () => {
  test("adds open-to-allow and reject buttons only to a single, well-formed approval", async () => {
    const worker = loadWorker(async () => new Response(null));
    await worker.dispatch("push", pushEvent(approval));
    await worker.dispatch("push", pushEvent({ ...approval, permission: { sessionId: "not-a-uuid", id: "per_1" } }));
    await worker.dispatch("push", pushEvent({ ...approval, kind: "completed" }));
    expect(worker.shown[0]!.options.actions).toEqual([{ action: "open", title: "Abrir para permitir" }, { action: "reject", title: "Recusar" }]);
    expect(worker.shown[0]!.options.icon).toBe("/icons/icon-192.png");
    expect(worker.shown[1]!.options.actions).toBeUndefined();
    expect(worker.shown[2]!.options.actions).toBeUndefined();
  });

  test("answers from the button through the existing API and confirms in place", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const worker = loadWorker(async (url, init) => { calls.push({ url, init }); return new Response('{"data":true}'); });
    await worker.dispatch("push", pushEvent(approval));
    const notification = { data: worker.shown[0]!.options.data, close: () => {} };
    await worker.dispatch("notificationclick", { action: "reject", notification });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/sessions/b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc/permissions/per_1");
    expect(calls[0]!.init).toMatchObject({ method: "POST", credentials: "same-origin", body: JSON.stringify({ reply: "reject" }) });
    expect(calls[0]!.init.redirect).toBe("manual");
    // A separate tag, so a newer approval of the same session is never replaced by the receipt.
    expect(worker.shown.at(-1)).toMatchObject({ title: "Autorização recusada", options: { tag: "answered-b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc" } });
    expect(worker.opened).toEqual([]);
  });

  test("opens the session when the answer fails, so nothing is lost silently", async () => {
    const failures: (() => Promise<Response>)[] = [
      async () => new Response("expired", { status: 401 }),
      async () => { throw new TypeError("offline"); },
      // What fetch returns for a redirect with redirect: "manual" (e.g. an auth proxy's sign-in page).
      async () => Object.assign(new Response(null), { ok: false, type: "opaqueredirect" }) as Response,
    ];
    for (const failure of failures) {
      const worker = loadWorker(failure);
      await worker.dispatch("push", pushEvent(approval));
      await worker.dispatch("notificationclick", { action: "reject", notification: { data: worker.shown[0]!.options.data, close: () => {} } });
      expect(worker.opened).toEqual(["https://harness.example/session?id=b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc"]);
      expect(worker.shown).toHaveLength(1);
    }
  });

  test("allowing never answers from the notification: it opens the session, which asks to unlock first", async () => {
    const calls: string[] = [];
    const worker = loadWorker(async url => { calls.push(url); return new Response('{"data":true}'); });
    await worker.dispatch("push", pushEvent(approval));
    const data = worker.shown[0]!.options.data;
    // "once" is the old button; a notification shown before the update must not allow either.
    for (const action of ["open", "once"]) await worker.dispatch("notificationclick", { action, notification: { data, close: () => {} } });
    expect(calls).toEqual([]);
    expect(worker.opened).toEqual([
      "https://harness.example/session?id=b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
      "https://harness.example/session?id=b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
    ]);
  });

  test("a tap on the body, or an unknown action, only opens the session and never answers", async () => {
    const calls: string[] = [];
    const worker = loadWorker(async url => { calls.push(url); return new Response(null); });
    await worker.dispatch("push", pushEvent({ ...approval, url: "//evil.example/x" }));
    const data = worker.shown[0]!.options.data;
    await worker.dispatch("notificationclick", { action: "", notification: { data, close: () => {} } });
    await worker.dispatch("notificationclick", { action: "always", notification: { data, close: () => {} } });
    expect(calls).toEqual([]);
    expect(worker.opened).toEqual(["https://harness.example/", "https://harness.example/"]);
  });
});
