import type { SessionItem } from "../pages/sessions/SessionCard";
import { repoLabel } from "./format";

export type SidebarSessionStatus = {
  tone: "live" | "busy" | "paused" | "archived" | "error";
  label: string;
};

export const SIDEBAR_SESSION_LIMIT = 8;

/** Status shown as a subtle dot: running, in transition, attention, stopped or archived. */
export function sidebarSessionStatus(session: Pick<SessionItem, "state" | "last_error" | "failure_code">): SidebarSessionStatus {
  if (session.last_error || session.failure_code) return { tone: "error", label: "Atenção" };
  if (session.state === "running") return { tone: "live", label: "Ativa" };
  if (session.state === "starting" || session.state === "stopping" || session.state === "archiving") {
    return { tone: "busy", label: "Rodando" };
  }
  if (session.state === "archived") return { tone: "archived", label: "Arquivada" };
  if (session.state === "stopped") return { tone: "paused", label: "Parada" };
  return { tone: "error", label: "Atenção" };
}

export function sidebarRepoName(session: Pick<SessionItem, "repository_url">): string {
  return repoLabel(session.repository_url) || "Sem repositório";
}

const activityTime = (session: Pick<SessionItem, "last_activity_at">) => {
  const timestamp = Date.parse(session.last_activity_at ?? "");
  return Number.isFinite(timestamp) ? timestamp : 0;
};

const isActiveState = (state: string) => state === "starting" || state === "running" || state === "stopping" || state === "archiving";

/** Pinned first, then active, then most recent activity; capped for the sidebar. */
export function selectSidebarSessions(
  sessions: readonly SessionItem[],
  pinned: ReadonlySet<string>,
  limit = SIDEBAR_SESSION_LIMIT,
): SessionItem[] {
  return [...sessions]
    .sort((left, right) => {
      const pinnedDiff = Number(pinned.has(right.id)) - Number(pinned.has(left.id));
      if (pinnedDiff) return pinnedDiff;
      const activeDiff = Number(isActiveState(right.state)) - Number(isActiveState(left.state));
      if (activeDiff) return activeDiff;
      return activityTime(right) - activityTime(left);
    })
    .slice(0, Math.max(0, limit));
}
