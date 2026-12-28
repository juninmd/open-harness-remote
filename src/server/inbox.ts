import type { LaneSyncStatus } from "./lanes";

export type InboxSeverity = "info" | "warning" | "critical" | "success";

export type InboxItem = {
  id: string;
  type: "session_error" | "session_waiting" | "session_running" | "pr_review" | "lane_sync" | "delegation_result" | "delegation_failed";
  severity: InboxSeverity;
  title: string;
  description: string;
  sessionId: string | null;
  repository: string | null;
  createdAt: string;
  actionLabel: string;
};

export type InboxSession = {
  id: string;
  title: string;
  state: string;
  repository_url?: string | null;
  last_error?: string | null;
  last_activity_at?: string;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
  issue_url?: string | null;
  parent_session_id?: string | null;
  delegation_depth?: number;
  delegation_status?: string | null;
  delegation_task?: string | null;
  delegation_result?: string | null;
  delegation_error?: string | null;
};

const SEVERITY_RANK: Record<InboxSeverity, number> = {
  critical: 0,
  warning: 1,
  success: 2,
  info: 3,
};

function repoName(url: string | null | undefined): string {
  return url ? url.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "") : "workspace sem repositório";
}

/**
 * Unified attention inbox derived from real session state: failures first, then stopped
 * sessions waiting for the operator, PRs ready for review, active runs and lane sync errors.
 */
export function buildInbox(
  sessions: InboxSession[],
  options: { laneStatus?: LaneSyncStatus; now?: Date } = {},
): InboxItem[] {
  const now = options.now ?? new Date();
  const items: InboxItem[] = [];
  const titles = new Map(sessions.map(session => [session.id, session.title]));
  for (const session of sessions) {
    if (session.state === "archived" || session.state === "archiving") continue;
    const createdAt = session.last_activity_at ?? now.toISOString();
    const repository = repoName(session.repository_url);
    const base = { sessionId: session.id, repository: session.repository_url ?? null, createdAt };
    const parentTitle = session.parent_session_id ? titles.get(session.parent_session_id) ?? "sessão pai" : null;
    const parentNote = parentTitle ? `Subtarefa de "${parentTitle}"` : "";
    if (parentTitle && (session.delegation_status === "failed" || session.last_error)) {
      items.push({
        ...base,
        id: `delegation_failed:${session.id}`,
        type: "delegation_failed",
        severity: "warning",
        title: session.title,
        description: `${parentNote} falhou: ${session.delegation_error ?? session.last_error} (${repository})`,
        actionLabel: "Abrir subtarefa",
      });
      continue;
    }
    if (parentTitle && session.delegation_status === "completed") {
      const summary = (session.delegation_result ?? "Resultado pronto.").replace(/\s+/g, " ").slice(0, 240);
      items.push({
        ...base,
        id: `delegation_result:${session.id}`,
        type: "delegation_result",
        severity: "success",
        title: session.title,
        description: `${parentNote} concluída: ${summary} (${repository})`,
        actionLabel: "Ver resultado",
      });
      continue;
    }
    if (parentTitle && session.delegation_status === "cancelled") continue;
    if (session.last_error) {
      items.push({
        ...base,
        id: `session_error:${session.id}`,
        type: "session_error",
        severity: "critical",
        title: session.title,
        description: `${session.last_error} (${repository})`,
        actionLabel: "Abrir sessão",
      });
      continue;
    }
    if (session.state === "running" || session.state === "starting" || session.state === "stopping") {
      const activity = session.state === "running"
        ? `${parentNote ? `${parentNote} em execução` : "Execução ativa"} em ${repository}.`
        : `Executor ${session.state === "starting" ? "iniciando" : "parando"} em ${repository}.`;
      items.push({
        ...base,
        id: `session_running:${session.id}`,
        type: "session_running",
        severity: "info",
        title: session.title,
        description: activity,
        actionLabel: "Abrir sessão",
      });
      continue;
    }
    if (session.github_pr_url || session.github_pr_number) {
      const number = session.github_pr_number ? `#${session.github_pr_number}` : "";
      items.push({
        ...base,
        id: `pr_review:${session.id}`,
        type: "pr_review",
        severity: "success",
        title: session.title,
        description: `PR ${number} pronto para revisão em ${repository}.`.replace(/\s+/g, " "),
        actionLabel: "Revisar PR",
      });
      continue;
    }
    if (session.state === "stopped") {
      items.push({
        ...base,
        id: `session_waiting:${session.id}`,
        type: "session_waiting",
        severity: "warning",
        title: session.title,
        description: parentTitle
          ? `${parentNote} aguardando você em ${repository}.`
          : `Sessão parada aguardando você em ${repository}.`,
        actionLabel: parentTitle ? "Abrir subtarefa" : "Retomar",
      });
    }
  }
  for (const repo of options.laneStatus?.repos ?? []) {
    if (repo.ok) continue;
    items.push({
      id: `lane_sync:${repo.repository}`,
      type: "lane_sync",
      severity: "warning",
      title: `Sync de labels falhou: ${repo.name}`,
      description: repo.error ?? "Não foi possível sincronizar as colunas do quadro com as issues.",
      sessionId: null,
      repository: repo.repository,
      createdAt: options.laneStatus?.lastSyncAt ?? now.toISOString(),
      actionLabel: "Abrir quadro",
    });
  }
  items.sort((a, b) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return items.slice(0, 50);
}
