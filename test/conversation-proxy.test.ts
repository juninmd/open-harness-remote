import { expect, test } from "bun:test";
import { conversationProxy } from "../src/server/conversation-proxy";

test("projects only compaction settings from the winning OpenCode config document", async () => {
  const handler = conversationProxy(new URL("http://127.0.0.1:4096"), "ses_own", "Basic upstream",
    (async url => {
      expect(new URL(String(url)).pathname).toBe("/api/config");
      return Response.json([
        { type: "document", info: { compaction: { auto: true, buffer: 1000 } } },
        { type: "document", info: { compaction: { auto: false, buffer: "12.5%" }, provider: { sentinel: "private" } } },
      ]);
    }) as typeof fetch);
  const response = await handler(new Request("http://localhost/api/session/ses_own/compaction-settings"));
  expect(await response.json()).toEqual({ auto: false, buffer: "12.5%" });
  expect((await handler(new Request("http://localhost/api/config", { method: "PATCH" }))).status).toBe(403);
});

test("scopes conversations, prompt inputs and event output", async () => {
  const own = "ses_own";
  const upstream = new URL("http://127.0.0.1:4096");
  const seen: URL[] = [];
  const makeEvent = (sessionID: string) => `data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID } })}\n\n`;
  const handler = conversationProxy(upstream, own, "Basic upstream", (async (url, options) => {
    seen.push(new URL(String(url)));
    expect(new Headers(options?.headers).get("Authorization")).toBe("Basic upstream");
    if (String(url).endsWith("/api/event")) {
      return new Response(makeEvent(own) + makeEvent("ses_other") + 'data: malformed\n\n');
    }
    if (options?.method === "POST") expect(JSON.parse(String(options.body))).toEqual({ text: "hello" });
    return Response.json({ data: { id: own } });
  }) as typeof fetch);
  const request = (path: string, method = "GET", body?: object) =>
    handler(new Request("http://127.0.0.1:14100" + path, { method, body: body ? JSON.stringify(body) : undefined }));
  expect((await request("/api/session", "POST", { title: "Other" })).status).toBe(403);
  expect((await request("/api/session/ses_other/prompt", "POST", { text: "hello" })).status).toBe(403);
  expect((await request("/api/session/ses_own/fork", "POST", {})).status).toBe(403);
  expect((await request("/api/session/ses_own", "DELETE")).status).toBe(403);
  expect((await request("/api/config", "PATCH", {})).status).toBe(403);
  expect(seen).toHaveLength(0);
  expect(await (await request("/api/session?directory=%2Fforeign")).json()).toEqual({ data: [{ id: own }] });
  expect(seen[0].pathname).toBe("/api/session/ses_own");
  expect(seen[0].search).toBe("");
  expect((await request("/api/session/ses_own/prompt", "POST", { text: "hello", sessionID: "ses_other" })).status).toBe(200);
  expect(await (await request("/api/event")).text()).toBe(makeEvent(own));
});

test("allows message, tool and permission events only for the scoped session", async () => {
  const own = "ses_own";
  const frame = (type: string, properties: Record<string, unknown>) => `data: ${JSON.stringify({ type, properties })}\n\n`;
  const stream = [
    frame("message.updated", { sessionID: own, info: { id: "m1", role: "assistant" } }),
    frame("message.part.updated", { part: { id: "p1", sessionID: own, type: "text", text: "oi" } }),
    frame("message.part.updated", { part: { id: "p2", sessionID: "ses_other", type: "text", text: "segredo" } }),
    frame("message.part.updated", { sessionID: own, part: { id: "t1", type: "tool", tool: "bash" } }),
    frame("permission.asked", { sessionID: own, id: "perm_1" }),
    frame("permission.asked", { sessionID: "ses_other", id: "perm_2" }),
    frame("todo.updated", { sessionID: own }),
  ].join("");
  const handler = conversationProxy(new URL("http://127.0.0.1:4096"), own, "Basic upstream", (async () =>
    new Response(stream)
  ) as unknown as typeof fetch);
  const response = await handler(new Request("http://127.0.0.1:14100/api/event"));
  const text = await response.text();
  expect(text).toContain('"id":"m1"');
  expect(text).toContain('"id":"p1"');
  expect(text).toContain('"id":"t1"');
  expect(text).toContain("perm_1");
  expect(text).toContain("todo.updated");
  expect(text).not.toContain("p2");
  expect(text).not.toContain("perm_2");
  expect(text).not.toContain("ses_other");
});

test("flushes an allowed final SSE event at EOF and drops a foreign one", async () => {
  const own = "ses_own";
  const frame = (sessionID: string) => `data: ${JSON.stringify({ type: "session.idle", data: { sessionID } })}`;
  const handler = (data: string) => conversationProxy(new URL("http://127.0.0.1:4096"), own, "Basic upstream", (async () =>
    new Response(data)
  ) as unknown as typeof fetch);
  const allowed = await handler(frame(own))(new Request("http://127.0.0.1:14100/api/event"));
  expect(await allowed.text()).toBe(frame(own));
  const foreign = await handler(frame("ses_other"))(new Request("http://127.0.0.1:14100/api/event"));
  expect(await foreign.text()).toBe("");
});

test("redacts secrets from proxied SSE frames and JSON responses", async () => {
  const own = "ses_own";
  const secret = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
  const frame = `data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: own, delta: `token ${secret}` } })}\n\n`;
  const handler = (path: string) => conversationProxy(new URL("http://127.0.0.1:4096"), own, "Basic upstream", (async (url: string | URL | Request) => {
    if (String(url).endsWith("/api/event")) return new Response(frame);
    return Response.json({ data: { id: own, text: `leak ${secret}` } });
  }) as unknown as typeof fetch);
  const events = await (await handler("/api/event")(new Request("http://127.0.0.1:14100/api/event"))).text();
  expect(events).toContain("[REDACTED]");
  expect(events).not.toContain(secret);
  const json = await (await handler(`/api/session/${own}`)(new Request(`http://127.0.0.1:14100/api/session/${own}`))).text();
  expect(json).toContain("[REDACTED]");
  expect(json).not.toContain(secret);
});

test("the TUI reads the default model from the config, without provider settings", async () => {
  const handler = conversationProxy(new URL("http://127.0.0.1:4096"), "ses_own", "Basic upstream",
    (async () => Response.json([
      { type: "directory", path: "/session/home" },
      { type: "document", info: {
        model: { providerID: "litellm", model: "team/model", apiKey: "private" },
        providers: { litellm: { settings: { apiKey: "private" } } },
      } },
    ])) as unknown as typeof fetch);
  const response = await handler(new Request("http://localhost/api/config?location%5Bdirectory%5D=%2Fetc"));
  expect(await response.json()).toEqual([{ type: "document", info: { model: { providerID: "litellm", model: "team/model" } } }]);
});
