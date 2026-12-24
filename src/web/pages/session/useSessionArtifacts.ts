import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { pollWhileVisible } from "../../app/poll";
import type { ArtifactSummary, ArtifactVersionMeta } from "../../../shared/artifacts";

export type ArtifactDetailResponse = {
  artifact: ArtifactSummary;
  versions: ArtifactVersionMeta[];
  version: number;
  content: string;
  content_bytes: number;
  sha256: string;
  summary: string;
  created_at: string;
};

const POLL_MS = 5000;

/** Lists session artifacts while visible and loads the selected artifact/version. */
export function useSessionArtifacts(sessionId: string, enabled: boolean, refreshKey?: string | number) {
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedSlug, setSelectedSlug] = useState("");
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [detail, setDetail] = useState<ArtifactDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const selectedRef = useRef(selectedSlug);
  selectedRef.current = selectedSlug;
  const listBusy = useRef(false);
  const listLoaded = useRef(false);
  const detailSeq = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || !sessionId || listBusy.current) return;
    listBusy.current = true;
    if (!listLoaded.current) setLoading(true);
    try {
      const payload = await api<{ artifacts?: ArtifactSummary[] } | ArtifactSummary[]>(`/api/sessions/${sessionId}/artifacts`);
      const list = Array.isArray(payload) ? payload : payload.artifacts ?? [];
      setArtifacts(list);
      setError("");
      const current = selectedRef.current;
      if (!current || !list.some(item => item.slug === current)) {
        const next = list[0]?.slug ?? "";
        if (next !== current) {
          selectedRef.current = next;
          setSelectedSlug(next);
          setSelectedVersion(null);
        }
      }
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar os artefatos da sessão."));
    } finally {
      listBusy.current = false;
      listLoaded.current = true;
      setLoading(false);
    }
  }, [enabled, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    void refresh();
    return pollWhileVisible(() => refresh(), POLL_MS);
  }, [enabled, sessionId, refresh]);

  useEffect(() => {
    if (!enabled || refreshKey === undefined) return;
    void refresh();
  }, [enabled, refreshKey, refresh]);

  useEffect(() => {
    setDetail(null);
    setDetailError("");
  }, [selectedSlug]);

  useEffect(() => {
    if (!enabled || !sessionId || !selectedSlug) {
      setDetail(null);
      setDetailLoading(false);
      setDetailError("");
      return;
    }
    let cancelled = false;
    const seq = ++detailSeq.current;
    setDetailError("");
    setDetailLoading(true);
    const query = selectedVersion === null ? "" : `?version=${selectedVersion}`;
    api<ArtifactDetailResponse>(`/api/sessions/${sessionId}/artifacts/${encodeURIComponent(selectedSlug)}${query}`)
      .then(payload => {
        if (cancelled || seq !== detailSeq.current) return;
        setDetail(payload);
      })
      .catch(failure => {
        if (cancelled || seq !== detailSeq.current) return;
        setDetailError(errorMessage(failure, "Não foi possível carregar o artefato."));
      })
      .finally(() => {
        if (cancelled || seq !== detailSeq.current) return;
        setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, sessionId, selectedSlug, selectedVersion]);

  const selectArtifact = useCallback((slug: string) => {
    if (selectedRef.current === slug) return;
    selectedRef.current = slug;
    setSelectedSlug(slug);
    setSelectedVersion(null);
  }, []);

  const selectVersion = useCallback((version: number) => {
    setSelectedVersion(version);
  }, []);

  return {
    artifacts,
    loading,
    error,
    refresh,
    selectedSlug,
    selectedVersion,
    selectArtifact,
    selectVersion,
    detail,
    detailLoading,
    detailError,
  };
}
