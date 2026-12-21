import { type RefObject, useEffect, useRef } from "react";

type ElementLike = {
  tagName?: unknown;
  isContentEditable?: unknown;
  closest?: (selector: string) => unknown;
};

/** Text pasted with no field focused belongs to the composer. */
export function pasteTargetsComposer(target: EventTarget | null, text: string, doc?: Document | null): boolean {
  if (!text.trim()) return false;
  const element = target && typeof target === "object" ? target as ElementLike : null;
  if (element) {
    const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
    if (element.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return false;
    if (typeof element.closest === "function" && element.closest(".xterm, #terminal")) return false;
  }
  const documentRef = doc === undefined ? (typeof document === "undefined" ? null : document) : doc;
  return !documentRef?.querySelector?.('dialog[open], [role="alertdialog"], [role="dialog"][aria-modal="true"]');
}

/** Appends pasted text to the draft and focuses the field when the paste landed on nothing editable. */
export function usePasteToFocus(
  field: RefObject<HTMLTextAreaElement | null>,
  onText: (text: string) => void,
  enabled = true,
) {
  const latest = useRef(onText);
  latest.current = onText;
  useEffect(() => {
    if (!enabled) return;
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!field.current || !pasteTargetsComposer(event.target, text)) return;
      event.preventDefault();
      latest.current(text);
      field.current.focus();
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [enabled, field]);
}
