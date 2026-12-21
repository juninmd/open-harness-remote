import { describe, expect, test } from "bun:test";
import { answerProblem, formAnswer, questionsFromForm, parseAgentQuestions, parseQuestionAnswers, type AgentQuestion } from "../src/shared/questions";
import { answersFromDrafts, emptyDrafts, firstUnanswered, optionForKey } from "../src/web/pages/session/questionDrafts";
import { conversationProxy, conversationRoute } from "../src/server/conversation-proxy";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";

const single: AgentQuestion = {
  question: "Qual banco?",
  header: "Banco",
  options: [
    { label: "SQLite", description: "local" },
    { label: "Postgres", description: "rede" },
  ],
};
const multiple: AgentQuestion = { ...single, question: "Quais extras?", multiple: true };
const closed: AgentQuestion = { ...single, question: "Ambiente?", custom: false };

describe("agent questions", () => {
  test("parses bounded questions and drops altered asks whole", () => {
    expect(parseAgentQuestions([{ question: " Qual? ", header: "H", options: [{ label: "A", description: "d" }], multiple: true, custom: false }]))
      .toEqual([{ question: "Qual?", header: "H", options: [{ label: "A", description: "d" }], multiple: true, custom: false }]);
    expect(parseAgentQuestions([])).toEqual([]);
    expect(parseAgentQuestions([{ question: "", options: [] }])).toEqual([]);
    expect(parseAgentQuestions([{ question: "x", options: [{ label: "" }] }])).toEqual([]);
    expect(parseAgentQuestions(Array.from({ length: 11 }, () => ({ question: "x", options: [] })))).toEqual([]);
  });

  test("validates answers against choice rules and free text", () => {
    expect(answerProblem([single], [["Postgres"]])).toBeUndefined();
    expect(answerProblem([single], [])).toBeDefined();
    expect(answerProblem([single], [[]])).toBeDefined();
    expect(answerProblem([single], [["Postgres", "SQLite"]])).toBeDefined();
    expect(answerProblem([multiple], [["Postgres", "SQLite"]])).toBeUndefined();
    expect(answerProblem([closed], [["MySQL"]])).toBeDefined();
    expect(answerProblem([single], [["MySQL"]])).toBeUndefined();
    expect(answerProblem([single], [["x".repeat(2001)]])).toBeDefined();
    expect(parseQuestionAnswers([["Postgres"]])).toEqual([["Postgres"]]);
    expect(parseQuestionAnswers([[""]])).toBeUndefined();
    expect(parseQuestionAnswers("nope")).toBeUndefined();
  });

  test("builds answers from drafts and drives number shortcuts", () => {
    expect(answersFromDrafts([single, multiple], emptyDrafts([single, multiple]))).toBeUndefined();
    expect(answersFromDrafts([single, multiple], [
      { picked: ["SQLite"], text: "" },
      { picked: ["SQLite", "Postgres"], text: "outro" },
    ])).toEqual([["SQLite"], ["SQLite", "Postgres", "outro"]]);
    expect(answersFromDrafts([single], [{ picked: [], text: "  MySQL " }])).toEqual([["MySQL"]]);
    expect(answersFromDrafts([closed], [{ picked: [], text: "MySQL" }])).toBeUndefined();
    expect(firstUnanswered([single, multiple], [
      { picked: ["SQLite"], text: "" },
      { picked: [], text: "" },
    ])).toBe(1);
    const key = (value: string, extra: Partial<KeyboardEvent> = {}) => ({ key: value, target: null, ...extra }) as KeyboardEvent;
    expect(optionForKey(key("2"), 2)).toBe(1);
    expect(optionForKey(key("9"), 2)).toBeNull();
    expect(optionForKey(key("1", { ctrlKey: true }), 2)).toBeNull();
  });
});

describe("question proxy and OpenCode client", () => {
  // Captured from OpenCode 2.4.5 after the agent called its `question` tool.
  const form = (sessionID: string, id = "frm_1") => ({
    id, sessionID, title: "Questions", metadata: { kind: "question", tool: { messageID: "msg_1", id: "call_1" } },
    fields: [{
      key: "q0", title: "Banco", description: "Qual banco?", type: "string", custom: true,
      options: [{ value: "sqlite", label: "SQLite", description: "local" }, { value: "pg", label: "Postgres", description: "rede" }],
    }],
  });

  test("forwards only scoped form reads, replies and dismissals", async () => {
    expect(conversationRoute("GET", "/api/session/ses_own/form", "ses_own")).toBe("forward");
    expect(conversationRoute("GET", "/api/session/ses_own/form/frm_1", "ses_own")).toBe("forward");
    expect(conversationRoute("POST", "/api/session/ses_own/form/frm_1/reply", "ses_own")).toBe("forward");
    expect(conversationRoute("DELETE", "/api/session/ses_own/form/frm_1", "ses_own")).toBe("forward");
    expect(conversationRoute("POST", "/api/session/ses_own/form", "ses_own")).toBeNull();
    expect(conversationRoute("DELETE", "/api/session/ses_own", "ses_own")).toBeNull();
    expect(conversationRoute("POST", "/api/session/ses_other/form/frm_1/reply", "ses_own")).toBeNull();
    expect(conversationRoute("POST", "/api/session/ses_own/form/bad%2Fid/reply", "ses_own")).toBeNull();

    const seen: { method?: string; path: string; body: unknown }[] = [];
    const handler = conversationProxy(new URL("http://127.0.0.1:4096"), "ses_own", "Basic upstream", (async (url, options) => {
      seen.push({ method: options?.method, path: new URL(String(url)).pathname, body: options?.body ? JSON.parse(String(options.body)) : undefined });
      return new Response(null, { status: 204 });
    }) as typeof fetch);
    const send = (method: string, path: string, body?: object) => handler(new Request("http://127.0.0.1:14100" + path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    expect((await send("POST", "/api/session/ses_own/form/frm_1/reply", { answer: { q0: "pg" } })).status).toBe(204);
    expect(seen.at(-1)).toEqual({ method: "POST", path: "/api/session/ses_own/form/frm_1/reply", body: { answer: { q0: "pg" } } });
    expect((await send("POST", "/api/session/ses_own/form/frm_1/reply", { answer: "bad" })).status).toBe(400);
    expect((await send("DELETE", "/api/session/ses_own/form/frm_1")).status).toBe(204);
    expect(seen.at(-1)).toEqual({ method: "DELETE", path: "/api/session/ses_own/form/frm_1", body: undefined });
    // The TUI answers a permission through the same proxy.
    expect((await send("POST", "/api/session/ses_own/permission/per_1/reply", { decision: "once" })).status).toBe(204);
    expect(seen.at(-1)?.body).toEqual({ decision: "once" });
  });

  test("lists pending questions and sends validated replies through OpenCode", async () => {
    const session: Session = {
      id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc", state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
    };
    const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
    const root = `/api/session/${managedId}`;
    const calls: { path: string; body?: object; method?: string }[] = [];
    const openCode = new OpenCode(async (_id, _uid, path, body, method) => {
      calls.push({ path, body, method });
      if (path === root) return { status: 200, body: "{}" };
      if (path === `${root}/form`) {
        return { status: 200, body: JSON.stringify({ data: [form(managedId), form("ses_other", "frm_2"), form(managedId, "bad/id")] }) };
      }
      if (path === `${root}/form/frm_1` && !method) return { status: 200, body: JSON.stringify({ data: { ...form(managedId), state: { status: "pending" } } }) };
      if (path === `${root}/form/frm_gone`) return { status: 404, body: "" };
      return { status: 204, body: "" };
    });
    expect(await (await openCode.handle(session, "questions")).json()).toEqual({ data: [{ id: "frm_1", questions: [single] }] });
    await expect(openCode.handle(session, "questionReply", { questionId: "frm_1", answers: [["Postgres"]] })).resolves.toMatchObject({ status: 204 });
    expect(calls.at(-1)).toMatchObject({ path: `${root}/form/frm_1/reply`, body: { answer: { q0: "pg" } } });
    await expect(openCode.handle(session, "questionReject", { questionId: "frm_1" })).resolves.toMatchObject({ status: 204 });
    expect(calls.at(-1)).toMatchObject({ path: `${root}/form/frm_1`, method: "DELETE" });
    await expect(openCode.handle(session, "questionReply", { questionId: "frm_gone", answers: [["x"]] })).rejects.toMatchObject({ status: 409 });
    await expect(openCode.handle(session, "questionReply", { questionId: "bad/id", answers: [["x"]] })).rejects.toMatchObject({ status: 400 });
    await expect(openCode.handle(session, "questionReply", { questionId: "frm_1", answers: [["a"], ["b"]] })).rejects.toMatchObject({ status: 400 });
    await expect(openCode.handle(session, "questionReply", { questionId: "frm_1", answers: [[""]] })).rejects.toMatchObject({ status: 400 });
  });

  test("maps closed and multiple choices and leaves other form kinds to the TUI", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    const both = { fields: [
      { key: "one", title: "Um", type: "string", options },
      { key: "many", title: "Vários", type: "multiselect", options, custom: true },
    ] };
    expect(questionsFromForm(both)).toMatchObject([{ question: "Um", custom: false }, { question: "Vários", multiple: true }]);
    expect(formAnswer(both, [["A"], ["B", "outro"]])).toEqual({ answer: { one: "a", many: ["b", "outro"] } });
    expect(formAnswer(both, [["livre"], ["B"]])).toHaveProperty("problem");
    expect(questionsFromForm({ fields: [...both.fields, { key: "n", title: "N", type: "number" }] })).toEqual([]);
    expect(questionsFromForm(undefined)).toEqual([]);
  });

  test("a closed option padded with spaces can be answered and returns its original value", () => {
    const form = { fields: [{ key: "q0", type: "string", title: "Seguir?", options: [{ label: "  Sim  ", value: "  Sim  " }] }] };
    const answers = parseQuestionAnswers([["  Sim  "]])!;
    expect(formAnswer(form, answers)).toEqual({ answer: { q0: "  Sim  " } });
  });

  test("keeps question events scoped to the session", async () => {
    const own = "ses_own";
    const frame = (sessionID: string, id: string) => `data: ${JSON.stringify({ type: "form.created", data: { form: form(sessionID, id) } })}\n\n`;
    const handler = conversationProxy(new URL("http://127.0.0.1:4096"), own, "Basic upstream", (async () =>
      new Response(frame(own, "frm_1") + frame("ses_other", "frm_2"))
    ) as unknown as typeof fetch);
    const text = await (await handler(new Request("http://127.0.0.1:14100/api/event"))).text();
    expect(text).toContain("frm_1");
    expect(text).not.toContain("frm_2");
  });
});
