import { expect, test } from "bun:test";
import { OpenCode, conversationId } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";
import api from "./fixtures/opencode-api.json";

// Fixture: operations and JSON bodies from GET /openapi.json of the OpenCode version pinned in deploy/runner.Dockerfile.
const contract = api as Record<string, { required?: string[]; properties?: string[] }>;

test("every request to OpenCode exists in the pinned version and sends the fields it accepts", async () => {
  const session: Session = { id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "T", pod_uid: "pod", last_error: null };
  const id = conversationId(session.id);
  const calls: { operation: string; body?: object }[] = [];
  let conversation = 200;
  const openCode = new OpenCode(async (_id, _uid, path, body, method) => {
    const operation = `${method ?? (body ? "POST" : "GET")} ${path.split("?")[0]!.replace(id, "{sessionID}").replace("frm_1", "{formID}").replace("per_1", "{requestID}").replace("/mcp/github/", "/mcp/{server}/")}`;
    calls.push({ operation, body });
    if (path === `/api/session/${id}`) return { status: conversation, body: "{}" };
    if (path.endsWith("/form/frm_1")) return { status: 200, body: JSON.stringify({ data: { fields: [{ key: "q0", type: "string", title: "?" }] } }) };
    if (path.includes("/message?")) return { status: 200, body: JSON.stringify({ data: [{ type: "assistant", model: { id: "m", providerID: "p" }, tokens: { input: 1 } }] }) };
    return { status: 200, body: JSON.stringify({ data: path === "/api/session" ? { id } : [] }) };
  });
  const operations: [Parameters<OpenCode["handle"]>[1], object?][] = [
    ["info"], ["history"], ["status"], ["context"], ["permissions"], ["questions"], ["suggestions"], ["files", { query: "a" }],
    ["prompt", { text: "oi" }], ["command", { command: "review", arguments: "" }], ["interrupt"],
    ["reply", { permissionId: "per_1", reply: "once" }], ["questionReply", { questionId: "frm_1", answers: [["x"]] }],
    ["questionReject", { questionId: "frm_1" }], ["model", { providerID: "p", modelID: "m" }],
  ];
  for (const [operation, input] of operations) await openCode.handle(session, operation, input);
  await openCode.catalog(session);
  await openCode.agents(session);
  await openCode.mcpServers(session);
  await openCode.connectMcp(session, "github");
  await openCode.peek(session, { questions: true });
  await openCode.revert(session, "msg_1");
  conversation = 404;
  await openCode.handle(session, "status");

  expect(calls.length).toBeGreaterThan(operations.length);
  for (const { operation, body } of calls) {
    const known = contract[operation];
    expect(known, operation).toBeDefined();
    if (!known?.properties) continue;
    expect(Object.keys(body ?? {}).filter(key => !known.properties!.includes(key)), operation).toEqual([]);
    expect((known.required ?? []).filter(key => !(key in (body ?? {}))), operation).toEqual([]);
  }
});
