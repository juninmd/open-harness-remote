import { useCallback, useEffect, useRef, useState } from "react";
import type { DelegationView } from "../../../server/delegations";
import { api, errorMessage, postJson } from "../../app/api";
import { pollWhileVisible } from "../../app/poll";

/** Delegated children of the open session, refreshed while the tab is visible. */
export function useSessionDelegations(sessionId: string, enabled: boolean) {
  const [view, setView] = useState<DelegationView>();
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const activeGen = generation.current;
    try {
      const next = await api<DelegationView>(`/api/sessions/${sessionId}/delegations`);
      if (generation.current !== activeGen) return;
      setView(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      setError("");
    } catch (failure) {
      if (generation.current !== activeGen) return;
      // Sessions without delegation support (or archived ones) simply hide the panel.
      if (typeof (failure as { status?: number }).status === "number" && (failure as { status: number }).status !== 404) {
        setError(errorMessage(failure, "Não foi possível carregar as subtarefas."));
      }
    }
  }, [sessionId]);

  useEffect(() => {
    generation.current += 1;
    setView(undefined);
    setError("");
    if (!enabled) return;
    void refresh();
    const stop = pollWhileVisible(refresh, 2_000);
    return () => {
      generation.current += 1;
      stop();
    };
  }, [enabled, refresh]);

  const cancel = useCallback(async (childId: string) => {
    const activeGen = generation.current;
    setCancelling(current => new Set(current).add(childId));
    try {
      await postJson(`/api/sessions/${sessionId}/delegations/${childId}/cancel`, {});
      if (generation.current !== activeGen) return;
      setError("");
      await refresh();
    } catch (failure) {
      if (generation.current !== activeGen) return;
      setError(errorMessage(failure, "Não foi possível cancelar a subtarefa."));
    } finally {
      if (generation.current === activeGen) {
        setCancelling(current => {
          const next = new Set(current);
          next.delete(childId);
          return next;
        });
      }
    }
  }, [sessionId, refresh]);

  return { view, error, cancelling, refresh, cancel };
}
