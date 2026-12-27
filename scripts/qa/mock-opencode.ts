// Deterministic OpenCode 2.x API stub for the real-stack suite (manager + real frontend + Postgres).
import { readFileSync, writeFileSync } from "node:fs";

const PORT = Number(process.env.HARNESS_REAL_STACK_OPENCODE_PORT ?? "4497");
const STATE_FILE = process.env.HARNESS_REAL_STACK_OPENCODE_STATE ?? "";

type Permission = { id: string; action: string; resources: string[] };
type Form = { id: string; sessionID: string; title: string; fields: { key: string; type: "string" | "multiselect"; title: string; description: string; options: { label: string; value: string }[] }[] };
type Conversation = {
  id: string;
  title: string;
  working: boolean;
  messages: unknown[];
  permissions: Permission[];
  forms: Form[];
};
type State = { conversations: Record<string, Conversation> };

function load(): State {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
  } catch {
    return { conversations: {} };
  }
}

const state = load();

function save() {
  if (!STATE_FILE) return;
  try {
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch { /* best effort for the local stub */ }
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const messageId = () => `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

function appendAssistant(conv: Conversation, text: string) {
  conv.messages.push({
    info: {
      id: messageId(),
      role: "assistant",
      time: { created: Date.now() },
      tokens: { input: 12000, output: 900, cache: { read: 4000, write: 0 } },
      model: { providerID: "mock", modelID: "mock-echo" },
    },
    parts: [{ type: "text", text }],
  });
}

function appendUser(conv: Conversation, text: string) {
  conv.messages.push({
    info: { id: messageId(), role: "user", time: { created: Date.now() } },
    parts: [{ type: "text", text }],
  });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === "/api/event" && method === "GET") {
      const encoder = new TextEncoder();
      let timer: ReturnType<typeof setInterval> | undefined;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(": connected\n\n"));
          timer = setInterval(() => {
            try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { /* closed */ }
          }, 15_000);
        },
        cancel() {
          if (timer) clearInterval(timer);
        },
      }), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" } });
    }

    if (path === "/api/session/active" && method === "GET") {
      const data: Record<string, unknown> = {};
      for (const [id, conv] of Object.entries(state.conversations)) {
        data[id] = conv.working ? { type: "running" } : { type: "idle" };
      }
      return json({ data });
    }

    if (path === "/api/session" && method === "POST") {
      const body = await request.json().catch(() => ({})) as { id?: string; title?: string };
      if (!body.id) return json({ error: "missing id" }, 400);
      if (!state.conversations[body.id]) {
        state.conversations[body.id] = {
          id: body.id,
          title: body.title ?? "Nova sessão",
          working: false,
          messages: [],
          permissions: [],
          forms: [],
        };
        save();
      }
      return json({ data: { id: body.id, title: state.conversations[body.id]!.title } });
    }

    if (path === "/api/command" && method === "GET") {
      return json({ data: [
        { name: "init", description: "Inicializar instruções do projeto" },
        { name: "review", description: "Revisar as alterações" },
      ] });
    }
    if (path === "/api/agent" && method === "GET") {
      return json({ data: [
        { name: "build", description: "Agente padrão", mode: "primary", builtin: true },
        { name: "plan", description: "Planeja sem editar", mode: "primary", builtin: true },
      ] });
    }
    if (path === "/api/mcp" && method === "GET") {
      return json({ data: [{ name: "harness", status: { status: "connected" } }] });
    }
    if (path === "/api/skill" && method === "GET") {
      return json({ data: [
        { id: "qa/frontend-design", name: "frontend-design", description: "Design de interfaces React e acessibilidade" },
      ] });
    }
    if (path === "/api/model" && method === "GET") {
      return json({ data: [
        { id: "mock-echo", providerID: "mock", limit: { context: 128000, input: 120000 } },
      ] });
    }
    if (path === "/api/config" && method === "GET") {
      return json([{ type: "document", info: { compaction: { auto: true, buffer: "20%" } } }]);
    }
    if (path === "/api/fs/find" && method === "GET") {
      return json({ data: [] });
    }
    if (path === "/api/info" && method === "GET") {
      return json({ data: { version: "2.4.5" } });
    }

    const exp = /^\/api\/experimental\/session\/([^/]+)\/export$/.exec(path);
    if (exp && method === "GET") {
      const conv = state.conversations[decodeURIComponent(exp[1]!)];
      return conv ? json({ data: conv.messages }) : json({ error: "not found" }, 404);
    }

    const m = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const rest = m[2] ?? "";
      const conv = state.conversations[id];
      if (!conv) return json({ error: "not found" }, 404);
      if (rest === "" && method === "GET") return json({ data: { id: conv.id, title: conv.title } });
      if (rest === "export" && method === "GET") return json({ data: conv.messages });
      if (rest === "message" && method === "GET") return json({ data: conv.messages });
      if (rest === "permission" && method === "GET") return json({ data: conv.permissions });
      if (rest === "form" && method === "GET") return json({ data: conv.forms });
      if (rest === "prompt" && method === "POST") {
        const body = await request.json().catch(() => ({})) as { text?: string };
        const text = body.text ?? "";
        appendUser(conv, text);
        conv.working = true;
        save();
        setTimeout(() => {
          conv.working = false;
          appendAssistant(conv, `Recebi seu pedido: "${text.slice(0, 120)}". Nada mais a fazer neste stub.`);
          save();
        }, 50);
        return json({ data: { id: messageId() } });
      }
      if (rest === "command" && method === "POST") {
        appendAssistant(conv, "Comando executado no stub.");
        return json({ data: { id: messageId() } });
      }
      if (rest === "interrupt" && method === "POST") {
        conv.working = false;
        save();
        return json({ data: {} });
      }
      if (rest === "model" && method === "POST") return json({ data: {} });
      if (/^permission\/[^/]+\/reply$/.test(rest) && method === "POST") {
        const pid = decodeURIComponent(rest.split("/")[1]!);
        const body = await request.json().catch(() => ({})) as { decision?: string };
        conv.permissions = conv.permissions.filter(item => item.id !== pid);
        appendAssistant(conv, `Permissão ${pid} respondida com ${body.decision ?? "?"}.`);
        save();
        return json({ data: {} });
      }
      if (/^form\/[^/]+\/reply$/.test(rest) && method === "POST") {
        const fid = decodeURIComponent(rest.split("/")[1]!);
        conv.forms = conv.forms.filter(item => item.id !== fid);
        appendAssistant(conv, `Resposta da pergunta ${fid} recebida.`);
        save();
        return json({ data: {} });
      }
      if (/^form\/[^/]+$/.test(rest)) {
        const fid = decodeURIComponent(rest.split("/")[1]!);
        if (method === "DELETE") {
          conv.forms = conv.forms.filter(item => item.id !== fid);
          save();
          return json({ data: {} });
        }
        if (method === "GET") {
          const found = conv.forms.find(item => item.id === fid);
          return found ? json({ data: found }) : json({ error: "not found" }, 404);
        }
      }
      if (/^revert\/(stage|commit)$/.test(rest) && method === "POST") return json({ data: {} });
      return json({ data: {} });
    }

    return json({ error: "not found" }, 404);
  },
});

console.log(`mock OpenCode ready on http://127.0.0.1:${server.port}`);
