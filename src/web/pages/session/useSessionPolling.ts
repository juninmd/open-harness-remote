import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../../app/api";
import type { ContextUsage, Message, PendingQuestion, Permission } from "./types";
import { pollWhileVisible } from "../../app/poll";
import { sameRows, stabilizeRows, type RowCache } from "./stable-rows";
import {
  applyLiveEvent,
  conversationIdForSession,
  createLiveState,
  parseSessionEvent,
  withLiveParts,
  type LiveState,
} from "./live-events";

export type SessionSnapshot = { rows: Message[]; permissions: Permission[]; questions: PendingQuestion[]; working: boolean; awaiting: boolean; loaded: boolean };
const EMPTY: SessionSnapshot = { rows: [], permissions: [], questions: [], working: false, awaiting: false, loaded: false };
const FALLBACK_POLL_MS = 1500;
const REFRESH_DEBOUNCE_MS = 120;

/**
 * Loads the conversation once, then follows `/api/sessions/:id/events` (SSE
 * forwarded from the pod's scoped proxy) and fetches history/permissions/status
 * only when an event says something changed. The old 1.5s poll is the fallback
 * when EventSource is missing or disconnected.
 */
export function useSessionPolling(id: string, mode: "off" | "once" | "live", onError: (message: string) => void) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(EMPTY);
  const [liveParts, setLiveParts] = useState<ReadonlyMap<string, import("./live-events").LivePart>>(new Map());
  const polling = useRef(false);
  const queued = useRef(false);
  const signature = useRef("");
  const rowCache = useRef<RowCache>(new Map());
  const published = useRef<Message[] | null>(null);
  const alive = useRef(true);
  const failed = useRef(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const workingRef = useRef(false);
  const liveState = useRef<LiveState>(createLiveState());
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const refresh = useCallback(async () => {
    if (polling.current || !id) { queued.current = true; return; }
    polling.current = true;
    try {
      const [history, permissionData, questionData, status] = await Promise.all([
        api<{ data?: Message[] }>(`/api/sessions/${id}/history`),
        api<{ data?: Permission[] }>(`/api/sessions/${id}/permissions`),
        api<{ data?: PendingQuestion[] }>(`/api/sessions/${id}/questions`).catch(() => ({ data: [] as PendingQuestion[] })),
        api<{ data: { state: "working" | "idle" | "unknown" } }>(`/api/sessions/${id}/status`),
      ]);
      if (!alive.current) return;
      if (failed.current) { failed.current = false; errorRef.current(""); }
      const sorted = (history.data ?? []).slice().sort((a, b) => (a.info?.time?.created ?? 0) - (b.info?.time?.created ?? 0));
      const stable = stabilizeRows(sorted, rowCache.current);
      rowCache.current = stable.cache;
      const rows = stable.rows;
      const permissions = permissionData.data ?? [];
      const questions = questionData.data ?? [];
      const working = status.data.state === "working";
      if (working && !workingRef.current) {
        liveState.current = createLiveState();
        setLiveParts(new Map());
      }
      workingRef.current = working;
      const awaiting = permissions.some(item => typeof item.id === "string") || questions.some(item => typeof item.id === "string");
      const next = JSON.stringify([permissions, questions, working, awaiting]);
      if (next !== signature.current || !published.current || !sameRows(rows, published.current)) {
        signature.current = next;
        published.current = rows;
        setSnapshot({ rows, permissions, questions, working, awaiting, loaded: true });
      }
    } catch (failure) {
      if (alive.current) { failed.current = true; errorRef.current(errorMessage(failure, "Falha ao sincronizar a sessão.")); }
    } finally {
      polling.current = false;
      if (queued.current && alive.current) {
        queued.current = false;
        void refresh();
      }
    }
  }, [id]);

  const scheduleRefresh = useCallback((delay = REFRESH_DEBOUNCE_MS) => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = undefined;
      void refresh();
    }, delay);
  }, [refresh]);

  useEffect(() => {
    alive.current = true;
    if (mode === "off") return () => { alive.current = false; };
    void refresh();
    if (mode !== "live") return () => { alive.current = false; };

    const expected = conversationIdForSession(id);
    let source: EventSource | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let stopped = false;

    const startFallback = () => {
      if (stopped || fallback) return;
      fallback = setInterval(() => { if (!document.hidden) void refresh(); }, FALLBACK_POLL_MS);
    };
    const stopFallback = () => {
      if (fallback) clearInterval(fallback);
      fallback = undefined;
    };
    const closeSource = () => {
      source?.close();
      source = undefined;
    };
    const handleMessage = (raw: string) => {
      const event = parseSessionEvent(raw);
      if (!event) return;
      const result = applyLiveEvent(liveState.current, event, expected);
      liveState.current = result.state;
      if (result.status) {
        const working = result.status === "working";
        if (working && !workingRef.current) {
          liveState.current = createLiveState();
          setLiveParts(new Map());
        }
        workingRef.current = working;
        setSnapshot(current => current.loaded && current.working !== working ? { ...current, working } : current);
      }
      if (result.changed) setLiveParts(result.state.parts);
      if (result.refresh) scheduleRefresh(result.status === "idle" ? 0 : REFRESH_DEBOUNCE_MS);
    };
    const connect = () => {
      if (stopped || document.hidden || typeof EventSource === "undefined") {
        if (typeof EventSource === "undefined") startFallback();
        return;
      }
      closeSource();
      try { source = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events`); }
      catch { startFallback(); return; }
      source.onopen = () => {
        stopFallback();
        void refresh();
      };
      source.onmessage = message => { handleMessage(message.data); };
      source.onerror = () => { if (!document.hidden) startFallback(); };
    };

    connect();
    if (typeof EventSource !== "undefined") {
      const onVisibility = () => {
        if (document.hidden) { closeSource(); stopFallback(); return; }
        void refresh();
        connect();
      };
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        alive.current = false;
        stopped = true;
        if (refreshTimer.current) { clearTimeout(refreshTimer.current); refreshTimer.current = undefined; }
        closeSource();
        stopFallback();
        document.removeEventListener("visibilitychange", onVisibility);
      };
    }
    return () => {
      alive.current = false;
      stopped = true;
      if (refreshTimer.current) { clearTimeout(refreshTimer.current); refreshTimer.current = undefined; }
      stopFallback();
    };
  }, [mode, id, refresh, scheduleRefresh]);

  const rows = useMemo(() => withLiveParts(snapshot.rows, liveParts, snapshot.working), [snapshot.rows, liveParts, snapshot.working]);
  return { ...snapshot, rows, refresh };
}

/** Polls /context every 10s while enabled; null means the provider reported no usage. */
export function useContextUsage(id: string, enabled: boolean) {
  const [usage, setUsage] = useState<ContextUsage | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    if (!id) return;
    try {
      const response = await api<{ data: ContextUsage | null }>(`/api/sessions/${id}/context`);
      if (alive.current) setUsage(response.data ?? null);
    } catch { /* The conversation remains usable if provider usage data is unavailable. */ }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    if (!enabled) return () => { alive.current = false; };
    void refresh();
    const stop = pollWhileVisible(refresh, 10000);
    return () => {
      alive.current = false;
      stop();
    };
  }, [enabled, refresh]);

  return { usage, refresh };
}
