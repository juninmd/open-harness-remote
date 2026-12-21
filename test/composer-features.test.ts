import { describe, expect, test } from "bun:test";
import { imageProblem, MAX_IMAGE_BYTES, MAX_IMAGES, PROBLEM_TEXT, withImageReferences } from "../src/web/pages/session/imageAttachments";
import { enqueue, loadQueue, move, parseQueue, QUEUE_LIMIT, queueKey, removeAt, saveQueue, toFront, updateMessage } from "../src/web/pages/session/messageQueueState";
import {
  caretAtEdge,
  DRAFT_LIMIT,
  DRAFTS_KEY,
  HISTORY_KEY,
  HISTORY_LIMIT,
  draftStore,
  loadDraft,
  promptHistory,
  pruneDrafts,
  recordPrompt,
  saveDraft,
  stepHistory,
} from "../src/web/pages/session/composerHistory";
import {
  addStashEntry,
  loadStash,
  parseStash,
  removeStashEntry,
  restoreStashEntry,
  STASH_LIMIT,
  STASH_STORAGE_KEY,
  saveStash,
  stashSnippet,
} from "../src/web/pages/session/promptStashStore";
import { pasteTargetsComposer } from "../src/web/pages/session/pasteToFocus";
import { FIND_LIMIT, formatFindCount, lowerWithMap, matchOffsets, stepIndex } from "../src/web/pages/session/chatFind";
import { appendQuote, buildQuote } from "../src/web/pages/session/quoteState";
import {
  INITIAL_ATTENTION,
  attentionAfterContent,
  attentionAfterScroll,
  conversationContentSize,
  extractTurnMinimapEntries,
  isAtBottom,
  keepsFollowing,
} from "../src/web/pages/session/chatView";
import type { Message } from "../src/web/pages/session/types";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

describe("composer image attachments", () => {
  test("accepts raster images only and enforces size and count", () => {
    expect(imageProblem({ type: "image/png", size: 10 }, 0)).toBeNull();
    expect(imageProblem({ type: "image/jpeg", size: 10 }, 3)).toBeNull();
    expect(imageProblem({ type: "image/svg+xml", size: 10 }, 0)).toBe("type");
    expect(imageProblem({ type: "image/png", size: MAX_IMAGE_BYTES + 1 }, 0)).toBe("size");
    expect(imageProblem({ type: "image/png", size: 1 }, MAX_IMAGES)).toBe("limit");
    expect(PROBLEM_TEXT.size).toContain("5 MB");
    expect(PROBLEM_TEXT.limit).toContain("4");
  });

  test("references saved image paths in the prompt text", () => {
    expect(withImageReferences("olha isto\n", [".harness/attachments/a.png"])).toBe(
      "olha isto\n\nImagens anexadas (abra cada arquivo para vê-las):\n- .harness/attachments/a.png",
    );
    expect(withImageReferences("oi", [])).toBe("oi");
  });
});

describe("message queue", () => {
  const q = enqueue(enqueue(enqueue([], "a", "1"), "b", "2"), "c", "3");

  test("ignores blanks, keeps order and bounds the queue", () => {
    expect(enqueue(q, "  ", "x")).toBe(q);
    expect(q.map(message => message.text)).toEqual(["a", "b", "c"]);
    let full = q;
    for (let index = 0; index < QUEUE_LIMIT + 5; index++) full = enqueue(full, `m${index}`, `id-${index}`);
    expect(full).toHaveLength(QUEUE_LIMIT);
    expect(full[0]!.id).toBe("id-5");
  });

  test("moves within bounds, edits in place, removes and promotes to front", () => {
    expect(move(q, "3", -1).map(message => message.id)).toEqual(["1", "3", "2"]);
    expect(move(q, "1", -1)).toBe(q);
    expect(move(q, "3", 1)).toBe(q);
    expect(updateMessage(q, "2", "  novo  ").find(message => message.id === "2")?.text).toBe("novo");
    expect(updateMessage(q, "2", "   ").map(message => message.id)).toEqual(["1", "3"]);
    expect(removeAt(q, "2").map(message => message.id)).toEqual(["1", "3"]);
    expect(toFront(q, "3").map(message => message.id)).toEqual(["3", "1", "2"]);
  });

  test("recovers from corrupt storage and is isolated per session", () => {
    expect(parseQueue("{x")).toEqual([]);
    expect(parseQueue('[{"id":"1","text":"a"},{"id":2,"text":"b"},{"id":"3","text":" "}]')).toEqual([{ id: "1", text: "a" }]);
    const store = memory();
    saveQueue("s1", q, store);
    expect(loadQueue("s1", store)).toEqual(q);
    expect(loadQueue("s2", store)).toEqual([]);
    expect(store.data.has(queueKey("s1"))).toBe(true);
    store.setItem(queueKey("s1"), "not json");
    expect(loadQueue("s1", store)).toEqual([]);
  });
});

describe("prompt history and drafts", () => {
  test("records newest first without duplicates or blanks, capped", () => {
    expect(recordPrompt(["b", "a"], "  a ")).toEqual(["a", "b"]);
    expect(recordPrompt(["a"], "   ")).toEqual(["a"]);
    expect(recordPrompt(["c", "b", "a"], "d", 3)).toEqual(["d", "c", "b"]);
    expect(recordPrompt(Array.from({ length: HISTORY_LIMIT }, (_, index) => `p${index}`), "novo")).toHaveLength(HISTORY_LIMIT);
  });

  test("steps through history and back to the live draft", () => {
    const history = ["newest", "older"];
    expect(stepHistory(history, -1, "older", "rascunho")).toEqual({ position: 0, text: "newest" });
    expect(stepHistory(history, 0, "older", "rascunho")).toEqual({ position: 1, text: "older" });
    expect(stepHistory(history, 1, "older", "rascunho")).toBeNull();
    expect(stepHistory(history, 0, "newer", "rascunho")).toEqual({ position: -1, text: "rascunho" });
    expect(stepHistory(history, -1, "newer", "rascunho")).toBeNull();
    expect(stepHistory([], -1, "older", "")).toBeNull();
  });

  test("caretAtEdge keeps arrows for multi-line editing and selections", () => {
    const text = "linha 1\nlinha 2";
    expect(caretAtEdge(text, 3, 3, "older")).toBe(true);
    expect(caretAtEdge(text, 10, 10, "older")).toBe(false);
    expect(caretAtEdge(text, 10, 10, "newer")).toBe(true);
    expect(caretAtEdge(text, 3, 3, "newer")).toBe(false);
    expect(caretAtEdge("abc", 0, 2, "older")).toBe(false);
  });

  test("persists history and per-session drafts with bounded pruning", () => {
    const store = memory();
    promptHistory.save(["um"], store);
    expect(promptHistory.load(store)).toEqual(["um"]);
    saveDraft("s1", "rascunho", store);
    expect(loadDraft("s1", store)).toBe("rascunho");
    expect(loadDraft("s2", store)).toBe("");
    saveDraft("s1", "   ", store);
    expect(loadDraft("s1", store)).toBe("");
    for (let index = 0; index < DRAFT_LIMIT + 1; index++) saveDraft(`s${index}`, `texto ${index}`, store);
    expect(Object.keys(draftStore.load(store))).toHaveLength(DRAFT_LIMIT);
    expect(loadDraft("s0", store)).toBe("");
    saveDraft("s1", "recente", store);
    expect(Object.keys(draftStore.load(store))).toContain("s1");
    expect(pruneDrafts({ a: "1", b: " ", c: "3", d: "4" }, 2)).toEqual({ c: "3", d: "4" });
  });

  test("recovers from malformed storage instead of throwing", () => {
    const store = memory();
    store.setItem(DRAFTS_KEY, '{"session":"keep","broken":null}');
    store.setItem(HISTORY_KEY, "null");
    expect(draftStore.load(store)).toEqual({ session: "keep" });
    expect(promptHistory.load(store)).toEqual([]);
    store.setItem(HISTORY_KEY, "{}");
    expect(promptHistory.load(store)).toEqual([]);
  });
});

describe("prompt stash", () => {
  test("formats previews, deduplicates text and enforces the cap", () => {
    expect(stashSnippet("  linha 1\n\tlinha 2  ")).toBe("linha 1 linha 2");
    expect(stashSnippet("   ")).toBe("(vazio)");
    expect(stashSnippet("a".repeat(120), 20)).toBe(`${"a".repeat(19)}…`);
    let entries = addStashEntry([], "primeiro", "1", "2026-06-01T10:00:00Z");
    entries = addStashEntry(entries, "segundo", "2", "2026-06-01T10:01:00Z");
    entries = addStashEntry(entries, "primeiro", "3", "2026-06-01T10:02:00Z");
    expect(entries.map(entry => entry.id)).toEqual(["3", "2"]);
    let many = entries;
    for (let index = 0; index < STASH_LIMIT + 5; index++) many = addStashEntry(many, `item ${index}`, `id-${index}`, "2026-06-01T10:03:00Z");
    expect(many).toHaveLength(STASH_LIMIT);
    expect(removeStashEntry(entries, "2").map(entry => entry.id)).toEqual(["3"]);
  });

  test("restores without losing a non-empty current draft", () => {
    const initial = addStashEntry([], "rascunho guardado", "1", "2026-06-01T10:00:00Z");
    const result = restoreStashEntry(initial, "1", "rascunho atual", "swap-1", "2026-06-01T10:05:00Z");
    expect(result.restoredText).toBe("rascunho guardado");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ id: "swap-1", text: "rascunho atual" });
    expect(restoreStashEntry(initial, "gone", "", "swap", "2026-06-01T10:05:00Z").restoredText).toBeNull();
  });

  test("persists to storage and survives corrupt entries", () => {
    const store = memory();
    const entries = addStashEntry([], "persistido", "1", "2026-06-01T10:00:00Z");
    saveStash(entries, store);
    expect(store.data.get(STASH_STORAGE_KEY)).toContain("persistido");
    expect(loadStash(store)).toEqual(entries);
    store.setItem(STASH_STORAGE_KEY, "not json");
    expect(loadStash(store)).toEqual([]);
    expect(parseStash('[{"id":"1","text":"ok","createdAt":"x"},{"id":2}]')).toEqual([{ id: "1", text: "ok", createdAt: "x" }]);
  });
});

describe("paste to focus", () => {
  const doc = { querySelector: () => null } as unknown as Document;
  test("takes plain text pasted with nothing focused", () => {
    expect(pasteTargetsComposer({ tagName: "BODY" } as unknown as EventTarget, "hello", doc)).toBe(true);
    expect(pasteTargetsComposer({ tagName: "BODY" } as unknown as EventTarget, "  ", doc)).toBe(false);
  });
  test("leaves fields, terminals and open dialogs alone", () => {
    expect(pasteTargetsComposer({ tagName: "INPUT" } as unknown as EventTarget, "hello", doc)).toBe(false);
    expect(pasteTargetsComposer({ tagName: "TEXTAREA" } as unknown as EventTarget, "hello", doc)).toBe(false);
    expect(pasteTargetsComposer({ isContentEditable: true, tagName: "DIV" } as unknown as EventTarget, "hello", doc)).toBe(false);
    expect(pasteTargetsComposer({ tagName: "DIV", closest: () => ({}) } as unknown as EventTarget, "hello", doc)).toBe(false);
    const modalDoc = { querySelector: () => ({}) } as unknown as Document;
    expect(pasteTargetsComposer({ tagName: "BODY" } as unknown as EventTarget, "hello", modalDoc)).toBe(false);
  });
});

describe("conversation find", () => {
  test("maps lowered offsets back when lowercasing changes text length", () => {
    const source = "İstanbul teste";
    const { text, toOriginal } = lowerWithMap(source);
    expect(text.length).toBeGreaterThan(source.length);
    const at = text.indexOf("teste");
    expect(source.slice(toOriginal(at), toOriginal(at + 5))).toBe("teste");
  });

  test("finds case-insensitive offsets in order", () => {
    const text = "Erro no Build. outro erro";
    expect(matchOffsets(text, "ERRO")).toEqual([
      { start: 0, end: 4 },
      { start: 21, end: 25 },
    ]);
    expect(matchOffsets(text, "  ")).toEqual([]);
    expect(matchOffsets("İİ erro", "erro")).toHaveLength(1);
  });

  test("steps and formats counts wrapping at both ends", () => {
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
    expect(formatFindCount(-1, 0, "  ")).toBe("");
    expect(formatFindCount(-1, 0, "x")).toBe("Nenhum resultado");
    expect(formatFindCount(1, 4, "x")).toBe("2 de 4");
    expect(formatFindCount(0, FIND_LIMIT, "x")).toBe(`1 de ${FIND_LIMIT}+`);
  });
});

describe("quote selection", () => {
  test("prefixes every line and keeps blank lines inside the quote", () => {
    expect(buildQuote("a\r\n\r\nb")).toBe("> a\n>\n> b\n\n");
    expect(buildQuote("  \n ")).toBe("");
    expect(buildQuote("x".repeat(5000)).length).toBeLessThan(4010);
  });
  test("appends a quote after what was typed", () => {
    expect(appendQuote("ok, mas\n", "> a\n\n")).toBe("ok, mas\n\n> a\n\n");
    expect(appendQuote("", "> a\n\n")).toBe("> a\n\n");
  });
});

describe("conversation view state", () => {
  const user = (id: string, text: string): Message => ({ info: { id, role: "user" }, parts: [{ type: "text", text }] });
  const assistant = (id: string, text: string): Message => ({ info: { id, role: "assistant" }, parts: [{ type: "text", text }] });

  test("extracts turn minimap entries with prompt and reply previews", () => {
    const entries = extractTurnMinimapEntries([
      user("u1", "Corrige o **login**\n```ts\nconst x = 1\n```"),
      assistant("a1", "Feito: `login.ts` atualizado"),
      assistant("a2", "Testes passaram"),
      user("u2", ""),
      assistant("a3", "Resposta"),
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      key: "u1",
      index: 0,
      promptPreview: "Corrige o **login**",
      replyPreview: "Feito: login.ts atualizado Testes passaram",
    });
    expect(entries[1]).toMatchObject({ key: "u2", index: 1, promptPreview: "Mensagem do usuário", replyPreview: "Resposta" });
    expect(extractTurnMinimapEntries([])).toEqual([]);
  });

  test("content size grows while text streams into the same message", () => {
    const before = [user("u1", "oi"), assistant("a1", "começando")];
    const after = [user("u1", "oi"), assistant("a1", "começando a responder")];
    expect(conversationContentSize(after)).toBeGreaterThan(conversationContentSize(before));
    expect(conversationContentSize(before)).toBe(conversationContentSize([user("u1", "oi"), assistant("a1", "começando")]));
  });

  test("unseen content is only flagged when the reader is away from the bottom", () => {
    expect(isAtBottom({ scrollTop: 920, scrollHeight: 1000, clientHeight: 100 })).toBe(true);
    expect(isAtBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 100 })).toBe(false);
    let state = INITIAL_ATTENTION;
    expect(attentionAfterContent(state, true)).toEqual(INITIAL_ATTENTION);
    state = attentionAfterScroll(state, false);
    expect(state).toEqual({ behind: true, unseen: false });
    expect(attentionAfterContent(state, false)).toBe(state);
    state = attentionAfterContent(state, true);
    expect(state).toEqual({ behind: true, unseen: true });
    expect(attentionAfterScroll(state, true)).toEqual(INITIAL_ATTENTION);
  });

  test("late content growth keeps following the end; only scrolling up stops it", () => {
    expect(keepsFollowing(true, false, 900, 900)).toBe(true);
    expect(keepsFollowing(true, false, 700, 900)).toBe(false);
    expect(keepsFollowing(false, false, 950, 900)).toBe(false);
    expect(keepsFollowing(false, true, 900, 700)).toBe(true);
  });
});
