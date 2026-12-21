import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, postJson } from "../../app/api";
import { Icon } from "../../app/Icon";
import { imageProblem, PROBLEM_TEXT, withImageReferences } from "./imageAttachments";

type Attached = { id: string; path: string; preview: string; name: string };

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

/** Images waiting to go with the next message; uploaded to the session workspace as soon as they are picked. */
export function useImageAttachments(sessionId: string, enabled: boolean) {
  const [items, setItems] = useState<Attached[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<Attached[]>([]);
  const inFlight = useRef(0);
  const alive = useRef(true);
  const ready = Boolean(sessionId) && enabled;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const item of live.current) URL.revokeObjectURL(item.preview);
    };
  }, []);

  const add = useCallback(async (files: readonly File[]) => {
    if (!ready || !files.length) return;
    setError(null);
    setBusy(true);
    let reserved = live.current.length;
    for (const file of files) {
      const problem = imageProblem(file, reserved);
      if (problem) { setError(PROBLEM_TEXT[problem]); continue; }
      reserved += 1;
      inFlight.current += 1;
      try {
        const data = await toBase64(file);
        const result = await postJson<{ path?: unknown }>(`/api/sessions/${sessionId}/attachments`, { data });
        if (typeof result?.path !== "string" || !result.path) throw new Error("O servidor não confirmou o caminho da imagem.");
        const item: Attached = {
          id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `image-${Date.now()}`,
          path: result.path,
          preview: URL.createObjectURL(file),
          name: file.name || "imagem",
        };
        if (!alive.current) { URL.revokeObjectURL(item.preview); continue; }
        live.current = [...live.current, item];
        setItems(current => [...current, item]);
      } catch (failure) {
        reserved -= 1;
        if (alive.current) setError(errorMessage(failure, "Não foi possível anexar a imagem."));
      } finally {
        inFlight.current -= 1;
      }
    }
    if (alive.current && inFlight.current === 0) setBusy(false);
  }, [ready, sessionId]);

  const remove = useCallback((id: string) => {
    setItems(current => {
      const gone = current.find(item => item.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      const next = current.filter(item => item.id !== id);
      live.current = next;
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    for (const item of live.current) URL.revokeObjectURL(item.preview);
    live.current = [];
    setItems([]);
    setError(null);
  }, []);

  return {
    items,
    busy,
    error,
    enabled: ready,
    add,
    remove,
    clear,
    withReferences: (text: string) => withImageReferences(text, items.map(item => item.path)),
  };
}

export function ImageStrip({ attachments }: { attachments: ReturnType<typeof useImageAttachments> }) {
  if (!attachments.items.length && !attachments.error && !attachments.busy) return null;
  return (
    <div id="image-strip" className="image-strip">
      {attachments.items.map(item => (
        <span key={item.id} className="image-thumb">
          <img src={item.preview} alt={item.name} />
          <button type="button" aria-label={`Remover ${item.name}`} onClick={() => attachments.remove(item.id)}>
            <Icon name="x" />
          </button>
        </span>
      ))}
      {attachments.busy && <span className="image-status">Enviando imagem…</span>}
      {attachments.error && <span className="image-status is-error" role="alert">{attachments.error}</span>}
    </div>
  );
}
