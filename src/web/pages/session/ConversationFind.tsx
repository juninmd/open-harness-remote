import { type RefObject, useEffect, useRef, useState } from "react";
import { Icon } from "../../app/Icon";
import { collectMatches, formatFindCount, stepIndex } from "./chatFind";

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

const HighlightImpl = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): HighlightRegistry | undefined =>
  typeof CSS === "undefined" ? undefined : (CSS as unknown as { highlights?: HighlightRegistry }).highlights;

/** Ctrl/Cmd+F over the transcript; the active hit is scrolled into view. */
export function ConversationFind({ root, refreshKey, onClose }: {
  root: RefObject<HTMLElement | null>;
  refreshKey: number;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(-1);
  const [total, setTotal] = useState(0);
  const ranges = useRef<Range[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const element = root.current;
    ranges.current = element ? collectMatches(element, query) : [];
    setTotal(ranges.current.length);
    setIndex(current => ranges.current.length ? Math.min(Math.max(current, 0), ranges.current.length - 1) : -1);
  }, [query, refreshKey, root]);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  useEffect(() => {
    const api = registry();
    if (api && HighlightImpl) {
      if (ranges.current.length) {
        api.set("conversation-find", new HighlightImpl(...ranges.current));
        const active = ranges.current[index];
        if (active) api.set("conversation-find-active", new HighlightImpl(active));
        else api.delete("conversation-find-active");
      } else {
        api.delete("conversation-find");
        api.delete("conversation-find-active");
      }
    }
    const active = ranges.current[index];
    (active?.startContainer.parentElement as HTMLElement | null | undefined)?.scrollIntoView({ block: "center", behavior: "auto" });
  }, [index, total, query, refreshKey]);

  useEffect(() => () => {
    const api = registry();
    api?.delete("conversation-find");
    api?.delete("conversation-find-active");
  }, []);

  const step = (direction: 1 | -1) => setIndex(current => stepIndex(current, total, direction));
  const count = formatFindCount(index, total, query);

  return (
    <div id="conversation-find" className="conversation-find" role="search" data-find-skip aria-label="Buscar na conversa">
      <Icon name="search" />
      <input
        id="conversation-find-input"
        ref={input}
        type="search"
        aria-label="Buscar na conversa"
        placeholder="Buscar na conversa"
        value={query}
        onChange={event => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="find-count" aria-live="polite">{count}</span>
      <button type="button" aria-label="Resultado anterior" disabled={!total} onClick={() => step(-1)}>
        <Icon name="chevron-down" className="icon find-up" />
      </button>
      <button type="button" aria-label="Próximo resultado" disabled={!total} onClick={() => step(1)}>
        <Icon name="chevron-down" />
      </button>
      <button type="button" aria-label="Fechar busca" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  );
}
