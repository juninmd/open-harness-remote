// Turn records for a session: each prompt/command snapshots the workspace before
// the agent starts, so the diff and rewind APIs can address one turn at a time.
import type { SQL } from "bun";
import { CheckpointConflict, type Checkpoint } from "./checkpoints";
import { SessionError, type Session } from "./sessions";

export type Turn = {
  id: string;
  session_id: string;
  owner_id: string;
  prompt: string;
  checkpoint: string | null;
  base_head: string;
  message_id: string | null;
  started_at: string;
  rewound_at: string | null;
};

export type TurnStore = {
  insert(turn: Turn): Promise<void>;
  list(sessionId: string, owner: string): Promise<Turn[]>;
  setMessageId(id: string, owner: string, messageId: string): Promise<void>;
  remove(id: string, owner: string): Promise<void>;
  markRewound(sessionId: string, owner: string, ids: readonly string[]): Promise<void>;
};

type PgTurn = Omit<Turn, "started_at" | "rewound_at"> & {
  started_at: Date | string;
  rewound_at: Date | string | null;
};

const iso = (value: Date | string | null) =>
  value === null ? null : value instanceof Date ? value.toISOString() : String(value);

export class PgTurnStore implements TurnStore {
  constructor(private readonly db: SQL) {}

  async insert(turn: Turn) {
    await this.db`INSERT INTO harness_session_turns
      (id, session_id, owner_id, prompt, checkpoint, base_head, message_id, started_at, rewound_at)
      VALUES (${turn.id}, ${turn.session_id}, ${turn.owner_id}, ${turn.prompt}, ${turn.checkpoint}, ${turn.base_head},
        ${turn.message_id}, ${turn.started_at}, ${turn.rewound_at})`;
  }

  async list(sessionId: string, owner: string) {
    const rows = await this.db<PgTurn[]>`SELECT id, session_id, owner_id, prompt, checkpoint, base_head, message_id, started_at, rewound_at
      FROM harness_session_turns
      WHERE session_id = ${sessionId} AND owner_id = ${owner}
      ORDER BY started_at, id`;
    return rows.map(row => ({ ...row, started_at: iso(row.started_at)!, rewound_at: iso(row.rewound_at) }));
  }

  async setMessageId(id: string, owner: string, messageId: string) {
    await this.db`UPDATE harness_session_turns SET message_id = ${messageId}
      WHERE id = ${id} AND owner_id = ${owner}`;
  }

  async remove(id: string, owner: string) {
    await this.db`DELETE FROM harness_session_turns WHERE id = ${id} AND owner_id = ${owner}`;
  }

  async markRewound(sessionId: string, owner: string, ids: readonly string[]) {
    await this.db.begin(async tx => {
      for (const id of ids) {
        await tx`UPDATE harness_session_turns SET rewound_at = now()
          WHERE session_id = ${sessionId} AND owner_id = ${owner} AND id = ${id} AND rewound_at IS NULL`;
      }
    });
  }
}

export type TurnRange =
  | { ok: true; from: string; to: string | null }
  | { ok: false; status: 404 | 409; error: string; message: string };

/** Resolves the checkpoints around a turn; `to` is null while the turn is the newest one. */
export function resolveTurnRange(turns: readonly Turn[], turnId: string): TurnRange {
  const active = turns.filter(turn => !turn.rewound_at);
  const index = active.findIndex(turn => turn.id === turnId);
  const target = active[index];
  if (!target) {
    const old = turns.find(turn => turn.id === turnId);
    return old
      ? { ok: false, status: 409, error: "already_rewound", message: "Este turno já foi desfeito." }
      : { ok: false, status: 404, error: "not_found", message: "Turno não encontrado." };
  }
  if (!target.checkpoint) {
    return { ok: false, status: 409, error: "no_checkpoint", message: "Este turno não tem checkpoint para comparar." };
  }
  const next = active[index + 1];
  if (next && !next.checkpoint) {
    return { ok: false, status: 409, error: "no_checkpoint", message: "O turno seguinte não tem checkpoint para comparar." };
  }
  return { ok: true, from: target.checkpoint, to: next?.checkpoint ?? null };
}

export type RewindOutcome =
  | { ok: true; rewound: string[]; message: string }
  | { ok: false; status: 400 | 404 | 409 | 502; error: string; message: string };

export type CheckpointExecutor = {
  captureCheckpoint?(id: string, uid: string): Promise<Checkpoint>;
  restoreCheckpoint?(id: string, uid: string, checkpoint: string, baseHead: string): Promise<void>;
};

const MESSAGE_ID = /^[a-zA-Z0-9_-]{1,120}$/;

/** Orchestrates checkpoints, turn history and rewind for one session at a time. */
export class SessionTurns {
  constructor(
    private readonly store: TurnStore,
    private readonly executor: CheckpointExecutor,
    private readonly revertConversation: (session: Session, messageId: string) => Promise<void>,
  ) {}

  list(sessionId: string, owner: string) {
    return this.store.list(sessionId, owner);
  }

  /** Records a checkpoint before the agent receives a new prompt/command. */
  async begin(session: Session, owner: string, prompt: string): Promise<Turn> {
    let checkpoint: Checkpoint | undefined;
    if (session.state === "running" && session.pod_uid && this.executor.captureCheckpoint) {
      checkpoint = await this.executor.captureCheckpoint(session.id, session.pod_uid).catch(() => undefined);
    }
    const turn: Turn = {
      id: crypto.randomUUID(),
      session_id: session.id,
      owner_id: owner,
      prompt: prompt.slice(0, 3000),
      checkpoint: checkpoint?.checkpoint ?? null,
      base_head: checkpoint?.baseHead ?? "",
      message_id: null,
      started_at: new Date().toISOString(),
      rewound_at: null,
    };
    await this.store.insert(turn);
    return turn;
  }

  async attachMessage(turnId: string, owner: string, messageId: string) {
    if (!MESSAGE_ID.test(messageId)) return;
    await this.store.setMessageId(turnId, owner, messageId);
  }

  discard(turnId: string, owner: string) {
    return this.store.remove(turnId, owner);
  }

  async range(sessionId: string, owner: string, turnId: string): Promise<TurnRange> {
    return resolveTurnRange(await this.store.list(sessionId, owner), turnId);
  }

  /**
   * Restores the workspace to the checkpoint before `turnId` and truncates the
   * OpenCode conversation at that turn. History commits and later turns stay
   * untouched in Git; the turns are only marked as rewound in our own table.
   */
  async rewind(session: Session, owner: string, turnId: string): Promise<RewindOutcome> {
    if (session.state !== "running" || !session.pod_uid) {
      return { ok: false, status: 409, error: "invalid_state", message: "Inicie a sessão antes de voltar um turno." };
    }
    const turns = await this.store.list(session.id, owner);
    const active = turns.filter(turn => !turn.rewound_at);
    const index = active.findIndex(turn => turn.id === turnId);
    const target = active[index];
    if (!target) {
      const old = turns.find(turn => turn.id === turnId);
      return old
        ? { ok: false, status: 409, error: "already_rewound", message: "Este turno já foi desfeito." }
        : { ok: false, status: 404, error: "not_found", message: "Turno não encontrado." };
    }
    if (index === 0) {
      return { ok: false, status: 400, error: "first_turn", message: "O primeiro turno inicia a sessão; crie uma nova sessão para voltar antes dele." };
    }
    if (!target.checkpoint) {
      return { ok: false, status: 409, error: "no_checkpoint", message: "Este turno não tem checkpoint para voltar." };
    }
    if (!target.message_id) {
      return { ok: false, status: 409, error: "no_message", message: "Este turno não pode ser desfeito na conversa do OpenCode." };
    }
    if (!this.executor.restoreCheckpoint) {
      return { ok: false, status: 409, error: "no_checkpoint", message: "O executor não suporta restaurar checkpoints." };
    }
    // The current files, so a conversation that refuses to rewind does not leave the workspace rewound alone.
    let safety: Checkpoint | undefined;
    try {
      safety = await this.executor.captureCheckpoint?.(session.id, session.pod_uid);
    } catch {
      return { ok: false, status: 502, error: "restore_failed", message: "Não foi possível salvar os arquivos atuais antes de voltar o turno." };
    }
    try {
      await this.executor.restoreCheckpoint(session.id, session.pod_uid, target.checkpoint, target.base_head);
    } catch (failure) {
      if (failure instanceof CheckpointConflict) {
        return { ok: false, status: 409, error: "checkpoint_conflict", message: "Foram feitos commits depois deste ponto; voltar perderia esses commits." };
      }
      // A restore cut short (exec timeout) can leave the files half rewound: put the saved ones back.
      if (safety) await this.executor.restoreCheckpoint(session.id, session.pod_uid, safety.checkpoint, safety.baseHead).catch(() => {});
      return {
        ok: false, status: 502, error: "restore_failed",
        message: failure instanceof Error ? failure.message : "Não foi possível restaurar os arquivos do turno.",
      };
    }
    try {
      await this.revertConversation(session, target.message_id);
    } catch (failure) {
      if (safety) {
        try {
          await this.executor.restoreCheckpoint(session.id, session.pod_uid, safety.checkpoint, safety.baseHead);
        } catch {
          // Say where the files are, instead of a bare error that hides that the workspace moved.
          throw new SessionError(502, `A conversa não voltou e os arquivos não puderam ser devolvidos; o estado anterior está no commit ${safety.checkpoint}.`);
        }
      }
      throw failure;
    }
    const rewound = active.slice(index).map(turn => turn.id);
    await this.store.markRewound(session.id, owner, rewound);
    return { ok: true, rewound, message: target.prompt };
  }
}

export function parseTurnInput(input: unknown): { ok: true; turnId: string } | { ok: false } {
  const fields = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const value = typeof fields.turnId === "string" ? fields.turnId : typeof fields.runId === "string" ? fields.runId : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return { ok: false };
  return { ok: true, turnId: value };
}
