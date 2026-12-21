import { useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Icon } from "../../app/Icon";

/** Opens the session's workspace in code-server/VS Code in a new tab. */
export function VsCodeButton({ sessionId, onError }: { sessionId: string; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);

  async function open() {
    if (busy) return;
    // Open the tab inside the click so popup blockers allow it, then point it at the editor.
    const tab = window.open("about:blank", "_blank");
    setBusy(true);
    onError("");
    try {
      const result = await api<{ url: string }>(`/api/sessions/${sessionId}/vscode`, { method: "POST" });
      if (tab) {
        tab.opener = null;
        tab.location.href = result.url;
      } else {
        window.location.assign(result.url);
      }
    } catch (failure) {
      tab?.close();
      onError(errorMessage(failure, "Não foi possível abrir o VS Code na sessão."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      id="open-vscode"
      type="button"
      className="button ghost small"
      disabled={busy}
      title="Abrir o workspace no VS Code do navegador"
      onClick={() => void open()}
    >
      <Icon name={busy ? "loader" : "code"} className={busy ? "icon spin" : "icon"} />
      {busy ? "Abrindo…" : "VS Code"}
    </button>
  );
}
