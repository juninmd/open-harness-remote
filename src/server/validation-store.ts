import type { SQL } from "bun";
import type { ValidationRunResult } from "./validation";

export type ValidationPhase = "baseline" | "validation";

export type ValidationRecord = ValidationRunResult & {
  id: string;
  session_id: string;
  phase: ValidationPhase;
  created_at: string;
};

type StoredRow = {
  id: string;
  session_id: string;
  phase: ValidationPhase;
  result: ValidationRunResult;
  created_at: string;
};

function toRecord(row: StoredRow): ValidationRecord {
  return {
    ...row.result,
    id: row.id,
    session_id: row.session_id,
    phase: row.phase,
    created_at: row.created_at,
  };
}

export class ValidationStore {
  constructor(private readonly db: SQL) {}

  /** Stores one structured result for the session timeline. */
  async record(sessionId: string, owner: string, phase: ValidationPhase, result: ValidationRunResult): Promise<ValidationRecord> {
    const id = crypto.randomUUID();
    const [row] = await this.db<StoredRow[]>`
      INSERT INTO harness_session_validations
        (id, session_id, owner_id, phase, passed, skipped, summary, result, duration_ms)
      VALUES (
        ${id}, ${sessionId}, ${owner}, ${phase}, ${result.passed}, ${result.skipped},
        ${result.summary.slice(0, 500)}, ${this.db.json(result)}, ${Math.max(0, Math.round(result.durationMs))}
      )
      RETURNING id, session_id, phase, result, created_at::text AS created_at`;
    if (!row) throw new Error("Validation result was not stored.");
    return toRecord(row);
  }

  async latest(sessionId: string, owner: string, phase: ValidationPhase): Promise<ValidationRecord | null> {
    const [row] = await this.db<StoredRow[]>`
      SELECT id, session_id, phase, result, created_at::text AS created_at
      FROM harness_session_validations
      WHERE session_id = ${sessionId} AND owner_id = ${owner} AND phase = ${phase}
      ORDER BY created_at DESC
      LIMIT 1`;
    return row ? toRecord(row) : null;
  }

  async latestBoth(sessionId: string, owner: string): Promise<{ baseline: ValidationRecord | null; validation: ValidationRecord | null }> {
    const rows = await this.db<StoredRow[]>`
      SELECT DISTINCT ON (phase) id, session_id, phase, result, created_at::text AS created_at
      FROM harness_session_validations
      WHERE session_id = ${sessionId} AND owner_id = ${owner}
      ORDER BY phase, created_at DESC`;
    const baseline = rows.find(row => row.phase === "baseline");
    const validation = rows.find(row => row.phase === "validation");
    return {
      baseline: baseline ? toRecord(baseline) : null,
      validation: validation ? toRecord(validation) : null,
    };
  }
}
