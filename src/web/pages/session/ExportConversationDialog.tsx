import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog } from "@juninmd/sonido";
import { plural } from "../../app/format";
import { conversationFileName, conversationToMarkdown, exportedMessageCount, type ExportableSession } from "./conversation-export";
import type { Message } from "./types";

function downloadMarkdown(markdown: string, filename: string) {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Preview the transcript as Markdown, then copy it or download a `.md` file. */
export function ExportConversationDialog({ session, rows, onClose }: {
  session: ExportableSession | undefined;
  rows: readonly Message[];
  onClose: () => void;
}) {
  const [includeTools, setIncludeTools] = useState(false);
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [exportedAt] = useState(() => new Date());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const markdown = useMemo(
    () => conversationToMarkdown(session, rows, { includeTools, now: exportedAt }),
    [session, rows, includeTools, exportedAt],
  );
  const filename = conversationFileName(session);
  const count = exportedMessageCount(rows);

  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus("idle"), 1600);
  }

  return (
    <Dialog
      open
      onOpenChange={open => { if (!open) onClose(); }}
      title="Exportar conversa"
      description={`Revise o Markdown de ${plural(count, "mensagem", "mensagens")} antes de copiar ou baixar.`}
      className="export-dialog"
      footer={<>
        <Button id="export-cancel" variant="ghost" onClick={onClose}>Cancelar</Button>
        <Button id="export-copy" variant="secondary" onClick={() => void copy()}>Copiar Markdown</Button>
        <Button id="export-download" variant="primary" onClick={() => downloadMarkdown(markdown, filename)}>Baixar .md</Button>
      </>}
    >
      <div id="export-dialog" className="export-body">
        <label className="export-option">
          <input id="export-include-tools" type="checkbox" checked={includeTools} onChange={event => setIncludeTools(event.target.checked)} />
          <span>Incluir atividade de ferramentas</span>
        </label>
        <textarea id="export-preview" className="export-preview" readOnly rows={14} spellCheck={false} aria-label="Prévia do Markdown" value={markdown} />
        <div className="export-foot">
          <p id="export-filename" className="muted">Arquivo: <code>{filename}</code></p>
          <p id="export-status" role="status" className={`export-status${status === "failed" ? " is-error" : ""}`}>
            {status === "copied" ? "Markdown copiado." : status === "failed" ? "Não foi possível copiar." : ""}
          </p>
        </div>
      </div>
    </Dialog>
  );
}
