import type { LaneSyncStatus } from "./lanes";

export type InboxSeverity = "info" | "warning" | "critical" | "success";

export type InboxPermission = {
  id: string;
  action: string;
  resources: string[];
};

export type InboxItem = {
  id: string;
  type: "session_error" | "session_waiting" | "session_running" | "pr_review" | "lane_sync" | "permission" | "delegation_result" | "delegation_failed";
  severity: InboxSeverity;
  title: string;
  description: string;
  sessionId: string | null;
  sessionTitle?: string | null;
  repository: string | null;
  createdAt: string;
  actionLabel: string;
  permission?: InboxPermission;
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

const PERMISSION_ID = /^[a-zA-Z0-9_-]{1,120}$/;
const MAX_RESOURCES = 5;
const MAX_RESOURCE_LENGTH = 300;
const MAX_ACTION_LENGTH = 80;
const MAX_PERMISSIONS_PER_SESSION = 20;

function repoName(url: string | null | undefined): string {
  return url ? url.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "") : "workspace sem repositório";
}

function text(value: unknown, max: number, fallback: string, redact?: (value: string) => string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const safe = raw ? (redact ? redact(raw) : raw) : fallback;
  return safe.slice(0, max);
}

function normalizePermission(
  raw: Partial<InboxPermission> | undefined,
  redact?: (value: string) => string,
): InboxPermission | undefined {
  if (!raw || typeof raw.id !== "string" || !PERMISSION_ID.test(raw.id)) return undefined;
  const resources = (Array.isArray(raw.resources) ? raw.resources : [])
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, MAX_RESOURCES)
    .map(item => text(item, MAX_RESOURCE_LENGTH, "", redact))
    .filter(Boolean);
  return {
    id: raw.id,
    action: text(raw.action, MAX_ACTION_LENGTH, "ação do agente", redact),
    resources,
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Reads pending permissions from every running session with bounded concurrency and a
 * per-session timeout. A pod that is starting, restarting or unreachable only omits its
 * own approvals; it never hides the rest of the inbox.
 */
export async function collectPendingPermissions<T extends InboxSession>(
  sessions: readonly T[],
  peek: (session: T) => Promise<{ permissions?: readonly Partial<InboxPermission>[] }>,
  options: { concurrency?: number; timeoutMs?: number; redact?: (value: string) => string } = {},
): Promise<Map<string, InboxPermission[]>> {
  const active = sessions.filter(session => session.state === "running" && Boolean(session.pod_uid));
  if (!active.length) return new Map();
  const concurrency = Math.min(Math.max(1, Math.trunc(options.concurrency ?? 4) || 1), 8);
  const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? 2_500) || 2_500);
  const pending = new Map<string, InboxPermission[]>();
  let cursor = 0;
  const worker = async () => {
    while (cursor < active.length) {
      const session = active[cursor++]!;
      try {
        const snapshot = await withTimeout(peek(session), timeoutMs);
        const cleaned = (snapshot.permissions ?? [])
          .map(permission => normalizePermission(permission as Partial<InboxPermission>, options.redact))
          .filter((permission): permission is InboxPermission => Boolean(permission))
          .slice(0, MAX_PERMISSIONS_PER_SESSION);
        if (cleaned.length) pending.set(session.id, cleaned);
      } catch { /* Unreachable pods are skipped this round. */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, active.length) }, () => worker()));
  return pending;
}

/**
 * Unified attention inbox derived from real session state: pending agent approvals first,
 * then failures, stopped sessions waiting for the operator, PRs ready for review, active
 * runs and lane sync errors.
 */
export function buildInbox(
  sessions: InboxSession[],
  options: {
    laneStatus?: LaneSyncStatus;
    permissionsBySession?: ReadonlyMap<string, readonly InboxPermission[]>;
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
        .map(permission => normalizePermission(permission))
        .filter((permission): permission is InboxPermission => Boolean(permission))
        .slice(0, MAX_PERMISSIONS_PER_SESSION)
      : [];
    if (pendingPermissions.length) {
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
  const rank = (item: InboxItem) => item.type === "permission" ? 0 : SEVERITY_RANK[item.severity] + 1;
  const keyed = items.map(item => {
    const parsed = Date.parse(item.createdAt);
    return { item, rank: rank(item), time: Number.isFinite(parsed) ? parsed : 0 };
  });
  keyed.sort((a, b) => a.rank - b.rank || b.time - a.time);
  return keyed.slice(0, 50).map(entry => entry.item);
}
