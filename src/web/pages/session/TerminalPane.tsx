import { useState } from "react";

/** The TUI iframe is only given a src the first time a terminal view is shown. */
export function TerminalPane({ sessionId, wanted }: { sessionId: string; wanted: boolean }) {
  const [loaded, setLoaded] = useState(false);
  if (wanted && !loaded) setLoaded(true);
  return (
    <section id="terminal-pane" className="terminal-pane" aria-label="Terminal TUI">
      <iframe id="terminal-frame" title="Terminal TUI sincronizado" loading="lazy" src={loaded ? `/terminal?id=${encodeURIComponent(sessionId)}` : undefined} />
    </section>
  );
}
