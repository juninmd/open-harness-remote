import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_VIEW_MODE_KEY,
  DEFAULT_CONVERSATION_VIEW_MODE,
  parseConversationViewMode,
  readConversationViewMode,
  reasoningPresentation,
  toolCardDefaultOpen,
  workLogPresentation,
  writeConversationViewMode,
} from "../src/web/pages/session/conversationViewMode";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

describe("conversation view mode", () => {
  test("defaults to normal and persists valid choices", () => {
    const storage = memoryStorage();
    expect(readConversationViewMode(storage)).toBe(DEFAULT_CONVERSATION_VIEW_MODE);
    expect(DEFAULT_CONVERSATION_VIEW_MODE).toBe("normal");

    writeConversationViewMode("summary", storage);
    expect(storage.getItem(CONVERSATION_VIEW_MODE_KEY)).toBe("summary");
    expect(readConversationViewMode(storage)).toBe("summary");

    writeConversationViewMode("verbose", storage);
    expect(readConversationViewMode(storage)).toBe("verbose");

    writeConversationViewMode("normal", storage);
    expect(readConversationViewMode(storage)).toBe("normal");
  });

  test("parses only known modes and safely falls back on invalid stored values", () => {
    expect(parseConversationViewMode("summary")).toBe("summary");
    expect(parseConversationViewMode("normal")).toBe("normal");
    expect(parseConversationViewMode("verbose")).toBe("verbose");
    for (const invalid of [null, undefined, "", "SUMMARY", "detalhado", "verbose ", 1, {}, []]) {
      expect(parseConversationViewMode(invalid)).toBe("normal");
    }
    expect(readConversationViewMode(memoryStorage({ [CONVERSATION_VIEW_MODE_KEY]: "bogus" }))).toBe("normal");
    expect(readConversationViewMode(memoryStorage({ [CONVERSATION_VIEW_MODE_KEY]: "" }))).toBe("normal");
  });

  test("handles unavailable or throwing storage without breaking the visit", () => {
    expect(readConversationViewMode(null)).toBe("normal");
    expect(() => writeConversationViewMode("verbose", null)).not.toThrow();

    const throwing = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(readConversationViewMode(throwing)).toBe("normal");
    expect(() => writeConversationViewMode("summary", throwing)).not.toThrow();
  });

  test("summary collapses work logs and hides completed reasoning", () => {
    expect(workLogPresentation("summary", false)).toEqual({ compact: true, defaultOpen: false });
    expect(workLogPresentation("summary", true)).toEqual({ compact: true, defaultOpen: false });
    expect(reasoningPresentation("summary", false)).toEqual({ visible: false, defaultOpen: false });
    expect(reasoningPresentation("summary", true)).toEqual({ visible: true, defaultOpen: false });
  });

  test("normal matches the current behavior: live work opens, finished work and reasoning stay collapsed", () => {
    expect(workLogPresentation("normal", false)).toEqual({ compact: false, defaultOpen: false });
    expect(workLogPresentation("normal", true)).toEqual({ compact: false, defaultOpen: true });
    expect(reasoningPresentation("normal", false)).toEqual({ visible: true, defaultOpen: false });
    expect(reasoningPresentation("normal", true)).toEqual({ visible: true, defaultOpen: false });
  });

  test("verbose expands work logs, tool cards and reasoning by default", () => {
    expect(workLogPresentation("verbose", false)).toEqual({ compact: false, defaultOpen: true });
    expect(workLogPresentation("verbose", true)).toEqual({ compact: false, defaultOpen: true });
    expect(reasoningPresentation("verbose", false)).toEqual({ visible: true, defaultOpen: true });
    expect(reasoningPresentation("verbose", true)).toEqual({ visible: true, defaultOpen: true });
    expect(toolCardDefaultOpen("verbose", false)).toBe(true);
    expect(toolCardDefaultOpen("normal", false)).toBe(false);
    expect(toolCardDefaultOpen("summary", false)).toBe(false);
    expect(toolCardDefaultOpen("summary", true)).toBe(true);
  });
});
