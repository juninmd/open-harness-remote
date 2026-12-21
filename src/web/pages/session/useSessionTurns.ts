import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../app/api";
import { pollWhileVisible } from "../../app/poll";

export type TurnRecord = {
  id: string;
  session_id: string;
  owner_id: string;
  prompt: string;
  checkpoint: string | null;
  base_head: string;
  message_id: string | null;
  started_at: string;
  rewound_at: string | null;
};

/** Polls the session turn list while the executor is running; hidden tabs pause. */
export function useSessionTurns(id: string, enabled: boolean) {
  const [turns, setTurns] = useState<TurnRecord[]>([]);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    if (!id) return;
    try {
      const response = await api<{ turns?: TurnRecord[] }>(`/api/sessions/${id}/turns`);
      if (alive.current) setTurns(Array.isArray(response.turns) ? response.turns : []);
    } catch {
      if (alive.current) setTurns([]);
    }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    if (!enabled) { setTurns([]); return () => { alive.current = false; }; }
    void refresh();
    const stop = pollWhileVisible(refresh, 5000);
    return () => {
      alive.current = false;
      stop();
    };
  }, [enabled, refresh]);

  return { turns, refresh };
}
