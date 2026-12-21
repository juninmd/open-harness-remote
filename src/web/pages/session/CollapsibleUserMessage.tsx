import { useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown";

export const FOLD_CHAR_THRESHOLD = 900;
export const FOLD_LINE_THRESHOLD = 14;

export function shouldFoldUserMessage(text: string): boolean {
  return text.length >= FOLD_CHAR_THRESHOLD || text.split(/\r?\n/).length >= FOLD_LINE_THRESHOLD;
}

/** Long pasted prompts stay scannable: folded with a soft fade and an inverse expand control. */
export function CollapsibleUserMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const foldable = shouldFoldUserMessage(text);
  const collapsed = foldable && !expanded;
  return (
    <div className="user-message-wrap">
      <div className={`message-text user-message-body${collapsed ? " is-collapsed" : ""}`} data-collapsed={collapsed ? "true" : "false"}>
        <ChatMarkdown text={text} />
      </div>
      {foldable && (
        <button
          type="button"
          className="user-message-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(open => !open)}
        >
          {expanded ? "Mostrar menos" : "Mostrar mais"}
        </button>
      )}
    </div>
  );
}
