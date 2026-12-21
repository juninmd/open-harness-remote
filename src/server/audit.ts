import type { SQL } from "bun";

export type AuditEntry = { id: number; at: string; owner_id: string; action: string; target: string | null; detail: unknown };

export const AUDIT_PAGE_MAX = 200;

/** Append-only record of account actions. Writing never fails the request it describes. */
export class Audit {
  constructor(private readonly db: SQL, private readonly retentionDays = 90) {
    if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error("Audit retention must be a positive number of days.");
  }

  async record(owner: string, action: string, target?: string, detail?: Record<string, unknown>) {
    try {
      await this.db`INSERT INTO harness_audit_log (owner_id, action, target, detail)
        VALUES (${owner}, ${action}, ${target ?? null}, ${detail === undefined ? null : JSON.stringify(detail)}::jsonb)`;
    } catch {
      console.error("Audit write failed.");
    }
  }

  /** Newest first; `before` is the id of the last row of the previous page. */
  async list(limit: number, before?: number): Promise<{ entries: AuditEntry[]; next?: number }> {
    const size = Math.min(Math.max(Math.trunc(limit) || 50, 1), AUDIT_PAGE_MAX);
    const rows = await this.db<AuditEntry[]>`SELECT id::int AS id, at, owner_id, action, target, detail FROM harness_audit_log
      WHERE (${before ?? null}::bigint IS NULL OR id < ${before ?? null}::bigint)
      ORDER BY id DESC LIMIT ${size + 1}`;
    const entries = rows.slice(0, size);
    return { entries, next: rows.length > size ? entries.at(-1)?.id : undefined };
  }

  async prune() {
    await this.db`DELETE FROM harness_audit_log WHERE at < now() - ${this.retentionDays} * interval '1 day'`;
  }
}
