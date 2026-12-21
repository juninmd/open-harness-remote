import { useCallback, useEffect, useState } from "react";

export interface ReviewNote {
  id: string;
  path: string;
  side: "new" | "old";
  line: number;
  /** The code line the note is about, so the agent sees it without opening the file. */
  snippet: string;
  text: string;
  resolved: boolean;
}

export const noteKey = (path: string, side: "new" | "old", line: number) => `${path}:${side}:${line}`;

/** The message sent to the agent: open notes only, one block each. */
export function formatNotes(notes: ReviewNote[]): string {
  const open = notes.filter(note => !note.resolved);
  const blocks = open.map(note =>
    `- \`${note.path}:${note.line}\`${note.side === "old" ? " (linha removida)" : ""}: ${note.text}\n  > ${note.snippet.trim()}`);
  return `Notas de revisão do diff (${open.length}):\n\n${blocks.join("\n")}\n\nAplique cada nota e me diga o que mudou.`;
}

export function parseNotes(raw: string | null): ReviewNote[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value)
      ? value.filter((note): note is ReviewNote =>
        note && typeof note === "object" &&
        typeof note.id === "string" && typeof note.path === "string" && typeof note.text === "string" &&
        (note.side === "new" || note.side === "old") && typeof note.line === "number" &&
        typeof note.snippet === "string" && typeof note.resolved === "boolean")
      : [];
  } catch {
    return [];
  }
}

const NOTES_KEY = (sessionId: string) => `harness.diffNotes.${sessionId}`;
const VIEWED_KEY = (sessionId: string) => `harness.diffViewed.${sessionId}`;
const EMPTY_NOTES: ReviewNote[] = [];
const EMPTY_VIEWED: string[] = [];

function usePersisted<T>(key: string | undefined, parse: (raw: string | null) => T, empty: T) {
  const [value, setValue] = useState<T>(empty);
  useEffect(() => {
    try {
      setValue(key ? parse(localStorage.getItem(key)) : empty);
    } catch {
      setValue(empty);
    }
  }, [key, parse, empty]);
  const update = useCallback((change: (current: T) => T) =>
    setValue(current => {
      const next = change(current);
      try {
        if (key) localStorage.setItem(key, JSON.stringify(next));
      } catch { /* Notes then only last until the page closes. */ }
      return next;
    }), [key]);
  return [value, update] as const;
}

const parseViewed = (raw: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
};

/** Review notes and "viewed" marks for one session, kept in this browser. */
export function useDiffReview(sessionId: string | undefined) {
  const [notes, updateNotes] = usePersisted(sessionId ? NOTES_KEY(sessionId) : undefined, parseNotes, EMPTY_NOTES);
  const [viewed, updateViewed] = usePersisted(sessionId ? VIEWED_KEY(sessionId) : undefined, parseViewed, EMPTY_VIEWED);
  return { notes, updateNotes, viewed, updateViewed };
}
