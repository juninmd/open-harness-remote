import { useEffect, useRef, useState } from "react";
import { Icon } from "../../app/Icon";
import { buildQuote } from "./quoteState";

const ANSWER = ".message.assistant";

type Pending = { text: string; left: number; top: number };

/** Floating "Citar" button over text selected inside one answer of the conversation. */
export function QuoteSelection({ container, onQuote }: { container: HTMLElement | null; onQuote: (quote: string) => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const frame = useRef(0);

  useEffect(() => {
    if (!container) return;
    const read = () => {
      const selection = window.getSelection();
      const answer = (node: Node | null) =>
        (node instanceof Element ? node : node?.parentElement)?.closest(ANSWER) ?? null;
      const from = selection && !selection.isCollapsed ? answer(selection.anchorNode) : null;
      if (!selection || !from || from !== answer(selection.focusNode) || !container.contains(from)) {
        setPending(null);
        return;
      }
      const quote = buildQuote(selection.toString());
      const rects = selection.getRangeAt(0).getClientRects();
      const last = rects[rects.length - 1];
      if (!quote || !last) {
        setPending(null);
        return;
      }
      setPending({
        text: quote,
        left: Math.max(8, Math.min(last.right - 40, window.innerWidth - 120)),
        top: Math.min(last.bottom + 8, window.innerHeight - 56),
      });
    };
    const onChange = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(read);
    };
    document.addEventListener("selectionchange", onChange);
    container.addEventListener("scroll", onChange, { passive: true });
    return () => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener("selectionchange", onChange);
      container.removeEventListener("scroll", onChange);
    };
  }, [container]);

  if (!pending) return null;
  return (
    <button
      id="quote-selection"
      type="button"
      className="quote-button"
      style={{ left: pending.left, top: pending.top }}
      // Keeps the selection alive until the click lands.
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        onQuote(pending.text);
        window.getSelection()?.removeAllRanges();
        setPending(null);
      }}
    >
      <Icon name="message-square" /> Citar
    </button>
  );
}
