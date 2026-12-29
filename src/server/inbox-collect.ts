export type InboxPermission = {
  id: string;
  action: string;
  resources: string[];
};

export type InboxQuestion = {
  id: string;
  text: string;
};

export type InboxAttentionSnapshot = {
  permissions?: readonly Partial<InboxPermission>[];
  questions?: readonly Partial<InboxQuestion>[];
};

export type CollectAttentionOptions = {
  concurrency?: number;
  timeoutMs?: number;
  redact?: (value: string) => string;
};

export const INBOX_LIMITS = {
  permissionsPerSession: 20,
  questionsPerSession: 5,
  resources: 5,
  resourceLength: 300,
  actionLength: 80,
  questionLength: 500,
} as const;

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,120}$/;

export function isInboxId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function inboxText(value: unknown, max: number, fallback: string, redact?: (value: string) => string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const safe = raw ? (redact ? redact(raw) : raw) : fallback;
  return safe.slice(0, max);
}

export function normalizeInboxPermission(
  raw: Partial<InboxPermission> | undefined,
  redact?: (value: string) => string,
): InboxPermission | undefined {
  if (!raw || !isInboxId(raw.id)) return undefined;
  const resources = (Array.isArray(raw.resources) ? raw.resources : [])
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, INBOX_LIMITS.resources)
    .map(item => inboxText(item, INBOX_LIMITS.resourceLength, "", redact))
    .filter(Boolean);
  return {
    id: raw.id,
    action: inboxText(raw.action, INBOX_LIMITS.actionLength, "ação do agente", redact),
    resources,
  };
}

export function normalizeInboxQuestion(
  raw: Partial<InboxQuestion> | undefined,
  redact?: (value: string) => string,
): InboxQuestion | undefined {
  if (!raw || !isInboxId(raw.id)) return undefined;
  return {
    id: raw.id,
    text: inboxText(raw.text, INBOX_LIMITS.questionLength, "O agente aguarda sua resposta.", redact),
  };
}

async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("timeout")); }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type PendingAttention = {
  permissions: Map<string, InboxPermission[]>;
  questions: Map<string, InboxQuestion[]>;
};

type ActiveSession = { id: string; state: string; pod_uid?: string | null };

/**
 * Reads pending permissions and agent questions from every running session with bounded
 * concurrency and a per-session timeout. A pod that is starting, restarting or unreachable
 * only omits its own attention items; it never hides the rest of the inbox. The timeout
 * aborts the signal handed to the probe so the underlying `kubectl exec` is not orphaned.
 */
export async function collectPendingAttention<T extends ActiveSession>(
  sessions: readonly T[],
  peek: (session: T, options: { questions: true; signal: AbortSignal }) => Promise<InboxAttentionSnapshot>,
  options: CollectAttentionOptions = {},
): Promise<PendingAttention> {
  const permissions = new Map<string, InboxPermission[]>();
  const questions = new Map<string, InboxQuestion[]>();
  const active = sessions.filter(session => session.state === "running" && Boolean(session.pod_uid));
  if (!active.length) return { permissions, questions };
  const concurrency = Math.min(Math.max(1, Math.trunc(options.concurrency ?? 4) || 1), 8);
  const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? 2_500) || 2_500);
  let cursor = 0;
  const worker = async () => {
    while (cursor < active.length) {
      const session = active[cursor++]!;
      try {
        const snapshot = await withTimeout(signal => peek(session, { questions: true, signal }), timeoutMs);
        const cleanedPermissions = (snapshot.permissions ?? [])
          .map(permission => normalizeInboxPermission(permission as Partial<InboxPermission>, options.redact))
          .filter((permission): permission is InboxPermission => Boolean(permission))
          .slice(0, INBOX_LIMITS.permissionsPerSession);
        if (cleanedPermissions.length) permissions.set(session.id, cleanedPermissions);
        const cleanedQuestions = (snapshot.questions ?? [])
          .map(question => normalizeInboxQuestion(question as Partial<InboxQuestion>, options.redact))
          .filter((question): question is InboxQuestion => Boolean(question))
          .slice(0, INBOX_LIMITS.questionsPerSession);
        if (cleanedQuestions.length) questions.set(session.id, cleanedQuestions);
      } catch { /* Unreachable pods are skipped this round. */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, active.length) }, () => worker()));
  return { permissions, questions };
}

/** Permission-only wrapper kept for callers that do not show agent questions. */
export async function collectPendingPermissions<T extends ActiveSession>(
  sessions: readonly T[],
  peek: (session: T) => Promise<{ permissions?: readonly Partial<InboxPermission>[] }>,
  options: CollectAttentionOptions = {},
): Promise<Map<string, InboxPermission[]>> {
  const { permissions } = await collectPendingAttention(
    sessions,
    session => peek(session) as Promise<InboxAttentionSnapshot>,
    options,
  );
  return permissions;
}
