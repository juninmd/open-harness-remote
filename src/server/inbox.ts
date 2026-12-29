import type { LaneSyncStatus } from "./lanes";
import {
  inboxText,
  isInboxId,
  normalizeInboxPermission,
  normalizeInboxQuestion,
  INBOX_LIMITS,
  type InboxPermission,
  type InboxQuestion,
} from "./inbox-collect";

export type { InboxPermission, InboxQuestion } from "./inbox-collect";
export { collectPendingAttention, collectPendingPermissions, INBOX_LIMITS } from "./inbox-collect";

export type InboxSeverity = "info" | "warning" | "critical" | "success";

export type InboxSecretRequest = {
  id: string;
  name: string;
  reason: string;
};

export type InboxItem = {
  id: string;
  type: "session_error" | "session_waiting" | "session_running" | "pr_review" | "lane_sync" | "permission" | "question" | "secret_request" | "delegation_result" | "delegation_failed";
  severity: InboxSeverity;
  title: string;
  description: string;
  sessionId: string | null;
  sessionTitle?: string | null;
  repository: string | null;
  createdAt: string;
  actionLabel: string;
  permission?: InboxPermission;
  question?: InboxQuestion;
  secretRequest?: InboxSecretRequest;
};

export type InboxSession = {
  id: string;
  title: string;
  state: string;
  pod_uid?: string | null;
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

const MAX_QUESTION_DESCRIPTION = 240;
const MAX_SECRET_NAME = 80;
const MAX_SECRET_REASON = 500;
const MAX_SECRET_REQUESTS_PER_SESSION = 5;

function repoName(url: string | null | undefined): string {
  return url ? url.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "") : "workspace sem repositório";
}

function normalizeSecretRequest(
  raw: Partial<InboxSecretRequest> | undefined,
  redact?: (value: string) => string,
): InboxSecretRequest | undefined {
  if (!raw || !isInboxId(raw.id)) return undefined;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_SECRET_NAME) : "";
  if (!name) return undefined;
  return {
    id: raw.id,
    name,
    reason: inboxText(raw.reason, MAX_SECRET_REASON, "O agente pediu uma variável de ambiente para continuar.", redact),
  };
}

/**
 * Unified attention inbox derived from real session state: pending agent approvals, questions
 * and secret requests first, then failures, stopped sessions waiting for the operator, PRs
 * ready for review, active runs and lane sync errors.
 */
export function buildInbox(
  sessions: InboxSession[],
  options: {
    laneStatus?: LaneSyncStatus;
    permissionsBySession?: ReadonlyMap<string, readonly InboxPermission[]>;
    questionsBySession?: ReadonlyMap<string, readonly InboxQuestion[]>;
    secretRequestsBySession?: ReadonlyMap<string, readonly InboxSecretRequest[]>;
    redact?: (value: string) => string;
    now?: Date;
  } = {},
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
    if (parentTitle && session.delegation_status === "cancelled") continue;
    if (parentTitle && (session.delegation_status === "failed" || session.last_error)) {
      items.push({
        ...base,
        id: `delegation_failed:${session.id}`,
        type: "delegation_failed",
        severity: "warning",
        title: session.title,
        description: `${parentNote} falhou: ${session.delegation_error ?? session.last_error ?? "erro desconhecido."} (${repository})`,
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
    const pendingPermissions = session.state === "running"
      ? (options.permissionsBySession?.get(session.id) ?? [])
        .map(permission => normalizeInboxPermission(permission, options.redact))
        .filter((permission): permission is InboxPermission => Boolean(permission))
        .slice(0, INBOX_LIMITS.permissionsPerSession)
      : [];
    const pendingQuestions = session.state === "running"
      ? (options.questionsBySession?.get(session.id) ?? [])
        .map(question => normalizeInboxQuestion(question, options.redact))
        .filter((question): question is InboxQuestion => Boolean(question))
        .slice(0, INBOX_LIMITS.questionsPerSession)
      : [];
    const pendingSecretRequests = session.state === "running"
      ? (options.secretRequestsBySession?.get(session.id) ?? [])
        .map(request => normalizeSecretRequest(request, options.redact))
        .filter((request): request is InboxSecretRequest => Boolean(request))
        .slice(0, MAX_SECRET_REQUESTS_PER_SESSION)
      : [];
    if (pendingPermissions.length || pendingQuestions.length || pendingSecretRequests.length) {
      for (const permission of pendingPermissions) {
        items.push({
          ...base,
          id: `permission:${session.id}:${permission.id}`,
          type: "permission",
          severity: "critical",
          title: `Autorização necessária · ${permission.action}`,
          description: `A sessão “${session.title}” aguarda sua autorização para ${permission.action}.`,
          sessionTitle: session.title,
          permission,
          actionLabel: "Abrir sessão",
        });
      }
      for (const question of pendingQuestions) {
        items.push({
          ...base,
          id: `question:${session.id}:${question.id}`,
          type: "question",
          severity: "critical",
          title: "O agente tem uma pergunta",
          description: inboxText(question.text, MAX_QUESTION_DESCRIPTION, "O agente aguarda sua resposta para continuar."),
          sessionTitle: session.title,
          question: { id: question.id, text: question.text },
          actionLabel: "Responder",
        });
      }
      for (const request of pendingSecretRequests) {
        items.push({
          ...base,
          id: `secret_request:${session.id}:${request.id}`,
          type: "secret_request",
          severity: "critical",
          title: `Segredo solicitado · ${request.name}`,
          description: request.reason,
          sessionTitle: session.title,
          secretRequest: { ...request },
          actionLabel: "Responder segredo",
        });
      }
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
  const isBlocking = (item: InboxItem) => item.type === "permission" || item.type === "question" || item.type === "secret_request";
  const rank = (item: InboxItem) => isBlocking(item) ? 0 : SEVERITY_RANK[item.severity] + 1;
  const keyed = items.map(item => {
    const parsed = Date.parse(item.createdAt);
    return { item, rank: rank(item), time: Number.isFinite(parsed) ? parsed : 0 };
  });
  keyed.sort((a, b) => a.rank - b.rank || b.time - a.time);
  return keyed.slice(0, 50).map(entry => entry.item);
}
