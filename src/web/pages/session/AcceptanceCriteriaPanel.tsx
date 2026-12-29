import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../app/api";

const MAX_LENGTH = 4000;

/** Edits the checklist the PR automation checks against the diff, from the session inspector. */
export function AcceptanceCriteriaPanel({ sessionId, onError }: { sessionId: string; onError: (message: string) => void }) {
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setSaving(false);
    if (!sessionId) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(20_000);
    setLoading(true);
    setStatus("");
    setDraft("");
    setSaved("");
    api<{ criteria: string | null }>(`/api/sessions/${sessionId}/acceptance-criteria`, { signal: AbortSignal.any([controller.signal, timeout]) })
      .then(result => {
        const value = result.criteria ?? "";
        setDraft(value);
        setSaved(value);
      })
      .catch(failure => {
        if (controller.signal.aborted) return;
        onErrorRef.current(errorMessage(failure, "Não foi possível carregar os critérios de aceite."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [sessionId]);

  async function save() {
    if (!sessionId || saving || draft === saved) return;
    const targetId = sessionId;
    setSaving(true);
    setStatus("Salvando…");
    try {
      const result = await api<{ criteria: string | null }>(`/api/sessions/${targetId}/acceptance-criteria`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ criteria: draft.trim() || null }),
      });
      if (!mountedRef.current || sessionRef.current !== targetId) return;
      const value = result.criteria ?? "";
      setDraft(value);
      setSaved(value);
      setStatus("Salvo");
      onError("");
    } catch (failure) {
      if (!mountedRef.current || sessionRef.current !== targetId) return;
      setStatus("");
      onError(errorMessage(failure, "Não foi possível salvar os critérios de aceite."));
    } finally {
      if (mountedRef.current && sessionRef.current === targetId) setSaving(false);
    }
  }

  if (!sessionId) return null;
  return (
    <section id="acceptance-criteria" className="inspector-section acceptance-criteria" aria-labelledby="acceptance-criteria-title">
      <h3 id="acceptance-criteria-title">Critérios de aceite</h3>
      <div className="acceptance-criteria-body">
        <label className="acceptance-criteria-label" htmlFor="acceptance-criteria-input">O que o agente deve entregar</label>
        <textarea
          id="acceptance-criteria-input"
          rows={5}
          aria-describedby="acceptance-criteria-hint acceptance-criteria-count"
          placeholder={"- [ ] Login funciona\n- [ ] Testes passam"}
          value={draft}
          disabled={loading || saving}
          onChange={event => {
            // Clamp in JS instead of maxLength so no browser countdown overlay sits on top of the text.
            setDraft(event.target.value.slice(0, MAX_LENGTH));
            setStatus("");
          }}
        />
        <div className="acceptance-criteria-meta">
          <small id="acceptance-criteria-hint" className="muted">Itens <code>- [ ]</code> são verificados no diff do PR; os não cumpridos voltam ao agente.</small>
          <span id="acceptance-criteria-count" className="acceptance-criteria-count">{draft.length}/{MAX_LENGTH}</span>
        </div>
        <div className="acceptance-criteria-actions">
          <button
            id="acceptance-criteria-save"
            type="button"
            className="button primary"
            disabled={loading || saving || draft === saved}
            onClick={() => void save()}
          >
            {saving ? "Salvando…" : "Salvar critérios"}
          </button>
          <span id="acceptance-criteria-status" className="acceptance-criteria-status" role="status" aria-live="polite">
            {loading ? "Carregando…" : status}
          </span>
        </div>
      </div>
    </section>
  );
}
