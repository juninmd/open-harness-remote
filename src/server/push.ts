import type { SQL } from "bun";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";
import {
  createWebPushSender,
  generateVapidKeys,
  isUsableSubscriptionKey,
  type PushSubscriptionRecord,
  type VapidKeys,
  type WebPushOutcome,
  type WebPushSender,
} from "./web-push";

export type PushPayload = {
  title: string;
  body: string;
  /** Collapses repeated notifications for the same session in the tray. */
  tag: string;
  url: string;
  kind: "approval" | "question" | "completed" | "pull-request" | "test";
  /** A single pending approval the notification buttons can answer (`once` or `reject`). */
  permission?: { sessionId: string; id: string };
  /**
   * Text for channels without end-to-end encryption (Telegram). Web Push is encrypted to the
   * device, so only it carries the command the agent wants to run.
   */
  plainBody?: string;
};

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string; userAgent?: string };

const ENDPOINT_MAX = 2_000;

/** Only https push endpoints are accepted; the payload goes to the browser vendor's push service. */
export function isValidPushEndpoint(endpoint: string): boolean {
  if (!endpoint || endpoint.length > ENDPOINT_MAX) return false;
  try { return new URL(endpoint).protocol === "https:"; } catch { return false; }
}

export function parseSubscriptionInput(body: unknown, userAgent?: string): PushSubscriptionInput | undefined {
  if (!body || typeof body !== "object") return undefined;
  const { endpoint, keys } = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || !isValidPushEndpoint(endpoint)) return undefined;
  if (typeof keys?.p256dh !== "string" || typeof keys.auth !== "string" || !isUsableSubscriptionKey(keys.p256dh, keys.auth)) return undefined;
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: userAgent?.slice(0, 300) };
}

function keyCipher(secret: string) {
  return createHmac("sha256", secret).update("harness-remote/push-vapid/v1").digest();
}

export class PushService {
  private keys: VapidKeys | undefined;
  private sender: WebPushSender | undefined;

  constructor(
    private readonly db: SQL,
    private readonly secret: string,
    private readonly publicUrl: URL,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly makeSender: (keys: VapidKeys, subject: string) => WebPushSender = (keys, subject) => createWebPushSender({ keys, subject }),
    private readonly extraNotifier?: (owner: string, payload: PushPayload) => Promise<unknown>,
  ) {}

  get enabled() { return this.env.HARNESS_PUSH_ENABLED !== "0"; }

  /** A secondary channel (Telegram) can still deliver attention events with Web Push disabled. */
  get attentionEnabled() { return this.enabled || Boolean(this.extraNotifier); }

  /** VAPID pair: environment wins; otherwise one persisted pair (private half encrypted when a secret exists). */
  async initialize(): Promise<void> {
    if (!this.enabled) return;
    const publicKey = this.env.HARNESS_PUSH_VAPID_PUBLIC?.trim();
    const privateKey = this.env.HARNESS_PUSH_VAPID_PRIVATE?.trim();
    if (publicKey && privateKey) this.keys = { publicKey, privateKey };
    else this.keys = await this.loadOrCreateKeys();
    const subject = this.env.HARNESS_PUSH_SUBJECT?.trim() || this.publicUrl.origin;
    this.sender = this.makeSender(this.keys, subject);
  }

  private async loadOrCreateKeys(): Promise<VapidKeys> {
    const canEncrypt = Buffer.byteLength(this.secret) >= 32;
    const rows = await this.db`SELECT public_key, private_key, encrypted FROM harness_push_keys WHERE id = 1`;
    const row = rows[0] as { public_key: string; private_key: string; encrypted: boolean } | undefined;
    if (row) {
      if (!row.encrypted) return { publicKey: row.public_key, privateKey: row.private_key };
      if (canEncrypt) {
        try {
          const raw = Buffer.from(row.private_key, "base64url");
          const decipher = createDecipheriv("aes-256-gcm", keyCipher(this.secret), raw.subarray(0, 12), { authTagLength: 16 });
          decipher.setAuthTag(raw.subarray(12, 28));
          const privateKey = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
          return { publicKey: row.public_key, privateKey };
        } catch { /* Secret rotated: fall through and replace the pair (old subscriptions are dropped below). */ }
      }
      await this.db`DELETE FROM harness_push_subscriptions`;
    }
    const keys = generateVapidKeys();
    let stored = keys.privateKey;
    if (canEncrypt) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keyCipher(this.secret), iv);
      const ciphertext = Buffer.concat([cipher.update(keys.privateKey, "utf8"), cipher.final()]);
      stored = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
    }
    await this.db`INSERT INTO harness_push_keys (id, public_key, private_key, encrypted)
      VALUES (1, ${keys.publicKey}, ${stored}, ${canEncrypt})
      ON CONFLICT (id) DO UPDATE SET public_key = EXCLUDED.public_key, private_key = EXCLUDED.private_key, encrypted = EXCLUDED.encrypted`;
    return keys;
  }

  publicKey(): string | undefined { return this.keys?.publicKey; }

  async subscribe(owner: string, input: PushSubscriptionInput) {
    await this.db`INSERT INTO harness_push_subscriptions (owner_id, endpoint, p256dh, auth, user_agent)
      VALUES (${owner}, ${input.endpoint}, ${input.p256dh}, ${input.auth}, ${input.userAgent ?? null})
      ON CONFLICT (endpoint) DO UPDATE SET owner_id = EXCLUDED.owner_id, p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, failures = 0`;
  }

  async unsubscribe(owner: string, endpoint: string) {
    await this.db`DELETE FROM harness_push_subscriptions WHERE owner_id = ${owner} AND endpoint = ${endpoint}`;
  }

  async count(owner: string): Promise<number> {
    const rows = await this.db`SELECT count(*)::int AS total FROM harness_push_subscriptions WHERE owner_id = ${owner}`;
    return (rows[0] as { total: number }).total;
  }

  async sendToOwner(owner: string, payload: PushPayload) {
    const totals: Record<WebPushOutcome, number> = { sent: 0, expired: 0, failed: 0 };
    if (this.sender) {
      const rows = await this.db`SELECT id, endpoint, p256dh, auth FROM harness_push_subscriptions WHERE owner_id = ${owner}`;
      for (const row of rows as (PushSubscriptionRecord)[]) {
        let outcome: WebPushOutcome;
        try { outcome = await this.sender.send(row, payload); } catch { outcome = "failed"; }
        totals[outcome] += 1;
        if (outcome === "expired") await this.db`DELETE FROM harness_push_subscriptions WHERE id = ${row.id}`;
        else if (outcome === "sent") await this.db`UPDATE harness_push_subscriptions SET last_success_at = now(), failures = 0 WHERE id = ${row.id}`;
        else await this.db`UPDATE harness_push_subscriptions SET failures = failures + 1 WHERE id = ${row.id}`;
      }
    }
    if (this.extraNotifier) {
      const { permission: _permission, plainBody, ...rest } = payload;
      try { await this.extraNotifier(owner, { ...rest, body: plainBody ?? payload.body }); } catch { /* A failing secondary channel never blocks Web Push. */ }
    }
    return totals;
  }
}

export type PendingQuestion = { id: string; text: string };
export type PendingPermission = { id: string; action: string; resources: string[] };
/** `questions` and `permissions` are optional so callers that only track ids keep compiling. */
export type SessionSnapshot = { working: boolean; permissionIds: string[]; questions?: PendingQuestion[]; permissions?: PendingPermission[] };

/** Push bodies stay short (lock-screen size) and never carry a secret the agent echoed. */
const BODY_MAX = 200;
function notificationBody(display: string, detail: string): string {
  const clean = redactSecrets(detail.replace(/\s+/g, " ").trim());
  if (!clean) return display;
  // Code points, not UTF-16 units: a split emoji leaves a lone surrogate that Telegram rejects.
  const chars = Array.from(`${display} · ${clean}`);
  return chars.length > BODY_MAX ? `${chars.slice(0, BODY_MAX - 1).join("")}…` : chars.join("");
}

/**
 * What the agent wants to do, so the person can decide from the lock screen. Buttons only when exactly one
 * approval is pending: with several, the notification cannot say which one a tap would answer.
 */
function approvalPayload(sessionId: string, display: string, url: string, snapshot: SessionSnapshot): PushPayload {
  const base = { kind: "approval" as const, title: "Aprovação necessária", tag: `approval-${sessionId}`, url };
  const details = snapshot.permissions ?? [];
  if (snapshot.permissionIds.length > 1) return { ...base, body: notificationBody(display, `${snapshot.permissionIds.length} autorizações pendentes`) };
  const only = details.length === 1 && details[0]!.id === snapshot.permissionIds[0] ? details[0]! : undefined;
  if (!only) return { ...base, body: display };
  return {
    ...base,
    body: notificationBody(display, only.resources.length ? `${only.action}: ${only.resources.join(" · ")}` : only.action),
    plainBody: notificationBody(display, only.action),
    permission: { sessionId, id: only.id },
  };
}

/**
 * Turns snapshots of a running session into notifications: a new pending permission, a new
 * question from the agent, or the agent going from working to idle with nothing pending.
 * The first observation never notifies.
 */
export class AttentionTracker {
  private readonly seen = new Map<string, { working: boolean; permissions: Set<string>; questions: Set<string> }>();

  observe(sessionId: string, title: string, snapshot: SessionSnapshot): PushPayload[] {
    const previous = this.seen.get(sessionId);
    const permissions = new Set(snapshot.permissionIds);
    const pendingQuestions = snapshot.questions ?? [];
    const questions = new Set(pendingQuestions.map(question => question.id));
    this.seen.set(sessionId, { working: snapshot.working, permissions, questions });
    if (!previous) return [];
    const url = `/session?id=${encodeURIComponent(sessionId)}`;
    const display = title.trim() || "Sessão sem título";
    const out: PushPayload[] = [];
    const approval = [...permissions].some(id => !previous.permissions.has(id));
    // OpenCode keeps the session "running" while a form waits, so the other rules would never fire.
    const asked = pendingQuestions.find(question => !previous.questions.has(question.id));
    if (approval) out.push(approvalPayload(sessionId, display, url, snapshot));
    if (asked) out.push({ kind: "question", title: "O agente fez uma pergunta", body: notificationBody(display, asked.text), tag: `question-${sessionId}`, url });
    if (!approval && !asked && previous.working && !snapshot.working && permissions.size === 0 && questions.size === 0) {
      out.push({ kind: "completed", title: "Turno concluído", body: display, tag: `run-${sessionId}`, url });
    }
    return out;
  }

  /** Forget sessions that are no longer running so a resumed one starts from a clean baseline. */
  retainOnly(activeIds: Set<string>) {
    for (const id of this.seen.keys()) if (!activeIds.has(id)) this.seen.delete(id);
  }
}

type Watched = Pick<Session, "id" | "title"> & { owner_id: string };

/** Polls running sessions on an interval and pushes attention events to their owners. */
export class SessionWatcher {
  private readonly tracker = new AttentionTracker();
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  constructor(
    private readonly push: PushService,
    private readonly listRunning: () => Promise<Watched[]>,
    private readonly peek: (id: string, owner: string) => Promise<SessionSnapshot>,
    private readonly intervalMs = 6_000,
  ) {}

  start(force = false) {
    if (this.timer || (!this.push.attentionEnabled && !force)) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const running = await this.listRunning();
      this.tracker.retainOnly(new Set(running.map(session => session.id)));
      await Promise.all(running.map(async session => {
        try {
          const snapshot = await this.peek(session.id, session.owner_id);
          for (const payload of this.tracker.observe(session.id, session.title, snapshot)) await this.push.sendToOwner(session.owner_id, payload);
        } catch { /* A pod that is starting or restarting is simply skipped this round. */ }
      }));
    } finally { this.busy = false; }
  }
}
