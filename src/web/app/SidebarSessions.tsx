import { useEffect, useState } from "react";
import type { SessionList } from "../../server/sessions";
import { api } from "./api";
import { pollWhileVisible } from "./poll";
import { Link, useLocation } from "./router";
import { loadPinned } from "../pages/sessions/sessionList";
import {
  selectSidebarSessions,
  SIDEBAR_SESSION_LIMIT,
  sidebarRepoName,
  sidebarSessionStatus,
} from "./sidebarSessionList";

/** Quiet recent-session switcher in the sidebar; failures stay silent so navigation never breaks. */
export function SidebarSessions({ onClose }: { onClose: () => void }) {
  const { pathname, params } = useLocation();
  const [sessions, setSessions] = useState<SessionList["sessions"]>([]);
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => loadPinned());
  const currentId = pathname === "/session" ? params.get("id") : null;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await api<SessionList>("/api/sessions");
        if (!cancelled) setSessions(next.sessions);
      } catch {
        // Unauthenticated or offline: the sidebar keeps its navigation without noisy errors.
      }
    };
    setPinned(loadPinned());
    void load();
    const stop = pollWhileVisible(load, 20_000);
    return () => {
      cancelled = true;
      stop();
    };
  }, [pathname, currentId]);

  const recent = selectSidebarSessions(sessions, pinned, SIDEBAR_SESSION_LIMIT);
  if (!recent.length) return null;

  return (
    <section className="sidebar-sessions" aria-labelledby="sidebar-sessions-title">
      <p id="sidebar-sessions-title" className="sidebar-heading">Sessões recentes</p>
      <ul className="sidebar-session-list">
        {recent.map(session => {
          const status = sidebarSessionStatus(session);
          const current = session.id === currentId;
          const repo = sidebarRepoName(session);
          return (
            <li key={session.id}>
              <Link
                className={`sidebar-session${current ? " is-active" : ""}`}
                href={`/session?id=${encodeURIComponent(session.id)}`}
                aria-current={current ? "page" : undefined}
                title={`${session.title} · ${repo}`}
                onClick={onClose}
              >
                <span className={`sidebar-session-dot tone-${status.tone}`} aria-hidden="true" />
                <span className="sidebar-session-copy">
                  <span className="sidebar-session-title">{session.title}</span>
                  <span className="sidebar-session-repo">
                    {repo}
                    <span className="sr-only"> · {status.label}</span>
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
