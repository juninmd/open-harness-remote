// Quote a passage of an answer into the composer.
const MAX_QUOTE = 4_000;

/** Markdown blockquote of the selected text, ready to precede the person's reply. */
export function buildQuote(selected: string): string {
  const text = selected.replace(/\r\n?/g, "\n").trim();
  if (!text) return "";
  const clipped = text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE).trimEnd()}…` : text;
  return `${clipped
    .split("\n")
    .map(line => (line.trim() ? `> ${line}` : ">"))
    .join("\n")}\n\n`;
}

/** Appends a quote to what is already typed, separated by a blank line. */
export function appendQuote(draft: string, quote: string): string {
  return draft.trim() ? `${draft.trimEnd()}\n\n${quote}` : quote;
}
