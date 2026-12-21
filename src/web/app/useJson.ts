import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "./api";

export type JsonState<T> = { data: T | undefined; loading: boolean; error: string; reload: () => void };

/** GET `path` (skipped while undefined), ignoring stale answers when the path changes; `reload` refetches. */
export function useJson<T>(path: string | undefined): JsonState<T> {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(Boolean(path));
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  const loaded = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A refresh keeps the previous answer on screen; only a different path clears it.
    if (loaded.current !== path) { setData(undefined); loaded.current = path; }
    setError("");
    if (!path) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    api<T>(path)
      .then(result => { if (!cancelled) setData(result); })
      .catch((failure: unknown) => { if (!cancelled) setError(errorMessage(failure, "Não foi possível carregar a lista.")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [path, nonce]);
  const reload = useCallback(() => setNonce(value => value + 1), []);
  return { data, loading, error, reload };
}
