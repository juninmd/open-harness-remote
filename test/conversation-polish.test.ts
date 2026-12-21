import { describe, expect, test } from "bun:test";
import { shouldFoldUserMessage } from "../src/web/pages/session/CollapsibleUserMessage";
import { classifyTool, formatDurationMs, summarizeWork, workEntryFromPart } from "../src/web/pages/session/workEntries";
import { extractTodos, parseTodos, todoProgress } from "../src/web/pages/session/todos";
import type { Message, Part } from "../src/web/pages/session/types";

describe("long conversation polish", () => {
  test("folds only long user messages by character or line count", () => {
    expect(shouldFoldUserMessage("curta")).toBe(false);
    expect(shouldFoldUserMessage("x".repeat(900))).toBe(true);
    expect(shouldFoldUserMessage(Array.from({ length: 14 }, (_, i) => `linha ${i}`).join("\n"))).toBe(true);
  });

  test("classifies tools and summarizes work groups", () => {
    expect(classifyTool("bash").kind).toBe("command");
    expect(classifyTool("read").kind).toBe("read");
    expect(classifyTool("edit").kind).toBe("edit");
    expect(classifyTool("grep").kind).toBe("search");
    expect(classifyTool("webfetch").kind).toBe("web");
    const entries = [
      workEntryFromPart({ type: "tool", name: "bash", state: { status: "completed", input: { command: "npm test" }, output: "ok", time: { start: 1000, end: 2500 } } }),
      workEntryFromPart({ type: "tool", name: "read", state: { status: "completed", input: { filePath: "src/a.ts" } } }),
      workEntryFromPart({ type: "tool", name: "bash", state: { status: "error", input: { command: "false" }, time: { start: 0, end: 420 } } }),
      workEntryFromPart({ type: "tool", name: "edit", state: { status: "completed", input: { filePath: "src/b.ts" } } }),
    ];
    expect(entries[0]).toMatchObject({ kind: "command", detail: "npm test", output: "ok", durationMs: 1500 });
    expect(entries[2]).toMatchObject({ kind: "command", failed: true, durationMs: 420 });
    expect(summarizeWork(entries)).toBe("1 edição · 2 comandos · 1 leitura");
    expect(formatDurationMs(420)).toBe("420ms");
    expect(formatDurationMs(1500)).toBe("1.5s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
  });

  test("extracts the latest agent todo list from todowrite calls or plan metadata", () => {
    const todoPart = (input: unknown): Part => ({ type: "tool", name: "todowrite", state: { input } });
    const rows: Message[] = [
      {
        info: { id: "m1", role: "assistant" },
        parts: [todoPart({ todos: [
          { content: "Investigar", status: "in_progress" },
          { content: "Corrigir", status: "pending" },
        ] })],
      },
      {
        info: { id: "m2", role: "assistant" },
        parts: [todoPart(JSON.stringify({ todos: [
          { content: "Investigar", status: "completed" },
          { content: "Corrigir", status: "completed" },
          { content: "Testar", status: "in_progress" },
          { content: "Revisar", status: "pending" },
          { content: "Entregar", status: "cancelled" },
        ] }))],
      },
    ];
    const todos = extractTodos(rows);
    expect(todos).toHaveLength(5);
    expect(todoProgress(todos)).toEqual({ done: 2, total: 5, percent: 40 });
    expect(extractTodos([{ info: { id: "m3", role: "assistant" }, parts: [{ type: "plan", metadata: { todos: [{ title: "Plano", status: "done" }] } } as Part] }]))
      .toEqual([{ content: "Plano", status: "completed" }]);
    expect(parseTodos([{ content: "", status: "pending" }, { content: "ok", status: "weird" }]))
      .toEqual([{ content: "ok", status: "pending" }]);
  });
});
