/**
 * Offline OpenAI-compatible provider used by the minikube homologation stack.
 * It is intentionally small: enough of the chat-completions contract for
 * OpenCode to run a real conversation without external credentials.
 */
const port = Number(process.env.MOCK_PORT ?? "8080");
const encoder = new TextEncoder();

function completionId() {
  return `chatcmpl-mock-${Math.random().toString(36).slice(2)}`;
}

function lastUserText(messages: { role?: string; content?: unknown }[]): string {
  const last = [...messages].reverse().find(message => message.role === "user");
  const raw = last?.content;
  return (typeof raw === "string" ? raw : JSON.stringify(raw ?? "")).replace(/\s+/g, " ").trim().slice(0, 300);
}

function lastUserIndex(messages: { role?: string }[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

function hasToolResult(messages: { role?: string }[]): boolean {
  return messages.slice(lastUserIndex(messages) + 1).some(message => message.role === "tool");
}

function responseText(messages: { role?: string; content?: unknown }[]): string {
  const text = lastUserText(messages) || "Olá do provedor mock.";
  const toolUsed = hasToolResult(messages);
  return [
    "## Resposta do provedor mock",
    "",
    `Recebi sua mensagem: **${text}**`,
    "",
    "- O runner OpenCode está conectado.",
    "- O chat, o histórico e o streaming estão funcionando.",
    ...(toolUsed ? ["- A ferramenta executada retornou ao modelo."] : []),
    "- Este provedor não usa credenciais externas.",
    "",
    "```text",
    "harness-remote + minikube + mock-llm",
    "```",
  ].join("\n");
}

const mockTools: Record<string, { name: string; arguments: object }> = {
  tool: { name: "bash", arguments: { command: "echo harness-tool-ok" } },
  question: {
    name: "question",
    arguments: {
      questions: [{
        header: "Banco",
        question: "Qual banco o serviço deve usar?",
        options: [
          { label: "PostgreSQL", description: "Relacional, já usado pelo gerenciador" },
          { label: "SQLite", description: "Arquivo local, sem servidor" },
        ],
      }],
    },
  },
};

/** `[tool]` and `[question]` in the last user message make the mock call that tool once. */
function requestedTool(messages: { role?: string; content?: unknown }[]) {
  const marker = /\[(tool|question)\]/i.exec(lastUserText(messages))?.[1]?.toLowerCase();
  return marker && !hasToolResult(messages) ? mockTools[marker] : undefined;
}

function toolCallResponse(tool: { name: string; arguments: object }) {
  return {
    id: `call_mock_${tool.name}`,
    type: "function",
    function: { name: tool.name, arguments: JSON.stringify(tool.arguments) },
  };
}

function sseChunk(model: string, delta: Record<string, unknown>, finish: string | null = null) {
  return `data: ${JSON.stringify({
    id: completionId(),
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

function streamResponse(chunks: Record<string, unknown>[], finish: string, model: string) {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sseChunk(model, { role: "assistant", content: "" })));
      for (const chunk of chunks) controller.enqueue(encoder.encode(sseChunk(model, chunk)));
      controller.enqueue(encoder.encode(sseChunk(model, {}, finish)));
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: completionId(), object: "chat.completion.chunk", model, choices: [], usage: { prompt_tokens: 12_400, completion_tokens: 180, total_tokens: 12_580 } })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Bun.serve({
  hostname: "0.0.0.0",
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true });
    if (request.method === "GET" && url.pathname === "/v1/models") {
      return json({
        object: "list",
        data: [{ id: "mock/echo", object: "model", created: 0, owned_by: "harness-local" }],
      });
    }
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      const body = await request.json().catch(() => ({})) as { model?: string; messages?: { role?: string; content?: unknown }[]; stream?: boolean };
      const model = body.model ?? "mock/echo";
      const messages = body.messages ?? [];
      const tool = requestedTool(messages);
      // A new user turn after an earlier tool result can request another tool.
      if (tool) {
        if (body.stream) {
          return streamResponse([{ tool_calls: [toolCallResponse(tool)] }], "tool_calls", model);
        }
        return json({
          id: completionId(),
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{
            index: 0,
            message: { role: "assistant", content: null, tool_calls: [toolCallResponse(tool)] },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
        });
      }
      const text = responseText(messages);
      if (body.stream) {
        const pieces = text.match(/[\s\S]{1,32}/g) ?? [];
        return streamResponse(pieces.map(piece => ({ content: piece })), "stop", model);
      }
      return json({
        id: completionId(),
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 80, total_tokens: 100 },
      });
    }
    return json({ error: { message: "not found" } }, 404);
  },
});
console.log(`mock LLM listening on ${port}`);
