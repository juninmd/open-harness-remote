import { SQL } from "bun";
import { describe, expect, test } from "bun:test";
import { CheckpointConflict } from "../src/server/checkpoints";
import { parseTurnInput, PgTurnStore, resolveTurnRange, SessionTurns, type Turn, type TurnStore } from "../src/server/session-turns";
import { SessionError, type Session } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

function memoryStore(initial: Turn[] = []) {
  const turns = [...initial];
  const store: TurnStore = {
    async insert(turn) { turns.push({ ...turn }); },
    async list(sessionId, owner) {
      return turns.filter(turn => turn.session_id === sessionId && turn.owner_id === owner)
        .sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id))
        .map(turn => ({ ...turn }));
    },
    async setMessageId(id, owner, messageId) {
      const turn = turns.find(item => item.id === id && item.owner_id === owner);
      if (turn) turn.message_id = messageId;
    },
    async remove(id, owner) {
      const index = turns.findIndex(item => item.id === id && item.owner_id === owner);
      if (index >= 0) turns.splice(index, 1);
    },
    async markRewound(sessionId, owner, ids) {
      for (const id of ids) {
        const turn = turns.find(item => item.id === id && item.session_id === sessionId && item.owner_id === owner);
        if (turn) turn.rewound_at = new Date().toISOString();
      }
    },
  };
  return { store, turns };
}

const session: Session = {
  id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
  title: "Example", state: "running", pod_uid: "pod-a", last_error: null,
};

const turn = (id: string, checkpoint: string | null, messageId: string | null, started: string, rewound: string | null = null): Turn => ({
  id,
  session_id: session.id,
  owner_id: "owner",
  prompt: `prompt ${id}`,
  checkpoint,
  base_head: "b".repeat(40),
  message_id: messageId,
  started_at: started,
  rewound_at: rewound,
});

describe("SessionTurns", () => {
  test("captures a checkpoint before inserting and still records a turn when capture fails", async () => {
    const { store, turns } = memoryStore();
    const calls: string[] = [];
    const service = new SessionTurns({
      ...store,
      async insert(item) { calls.push("insert"); await store.insert(item); },
    }, {
      async captureCheckpoint() { calls.push("capture"); return { checkpoint: "c".repeat(40), baseHead: "b".repeat(40) }; },
    }, async () => {});
    const first = await service.begin(session, "owner", "fix it");
    expect(calls).toEqual(["capture", "insert"]);
    expect(first.checkpoint).toBe("c".repeat(40));

    const failing = new SessionTurns(store, {
      async captureCheckpoint() { throw new Error("git failed"); },
    }, async () => {});
    const second = await failing.begin(session, "owner", "still sends");
    expect(second.checkpoint).toBeNull();
    expect(turns.map(item => item.prompt)).toEqual(["fix it", "still sends"]);
  });

  test("attaches valid OpenCode message ids and discards failed prompts", async () => {
    const { store, turns } = memoryStore();
    const service = new SessionTurns(store, {}, async () => {});
    const created = await service.begin(session, "owner", "hello");
    await service.attachMessage(created.id, "owner", "msg_123");
    await service.attachMessage(created.id, "owner", "bad/id");
    expect(turns[0]?.message_id).toBe("msg_123");
    await service.discard(created.id, "owner");
    expect(turns).toEqual([]);
  });

  test("resolves a turn range against the next active checkpoint or the working tree", () => {
    const turns = [
      turn("t1", "c1".repeat(20), "m1", "2026-01-01T10:00:00Z"),
      turn("t2", "c2".repeat(20), "m2", "2026-01-01T11:00:00Z"),
      turn("t3", "c3".repeat(20), "m3", "2026-01-01T12:00:00Z", "2026-01-01T12:30:00Z"),
    ];
    expect(resolveTurnRange(turns, "t1")).toEqual({ ok: true, from: "c1".repeat(20), to: "c2".repeat(20) });
    expect(resolveTurnRange(turns, "t2")).toEqual({ ok: true, from: "c2".repeat(20), to: null });
    expect(resolveTurnRange(turns, "t3")).toMatchObject({ ok: false, status: 409, error: "already_rewound" });
    expect(resolveTurnRange(turns, "missing")).toMatchObject({ ok: false, status: 404 });
    expect(resolveTurnRange([turn("a", null, "m", "1"), turn("b", "c".repeat(40), "mb", "2")], "a")).toMatchObject({ status: 409, error: "no_checkpoint" });
  });

  test("rewinds a turn: restores files, truncates the conversation and marks the turn and later ones", async () => {
    const turns = [
      turn("t1", "c1".repeat(20), "m1", "2026-01-01T10:00:00Z"),
      turn("t2", "c2".repeat(20), "m2", "2026-01-01T11:00:00Z"),
      turn("t3", "c3".repeat(20), "m3", "2026-01-01T12:00:00Z"),
    ];
    const { store } = memoryStore(turns);
    const restored: string[] = [];
    const reverted: string[] = [];
    const service = new SessionTurns(store, {
      async restoreCheckpoint(_id, _uid, checkpoint, baseHead) { restored.push(`${checkpoint}:${baseHead}`); },
    }, async (_session, messageId) => { reverted.push(messageId); });

    const outcome = await service.rewind(session, "owner", "t2");
    expect(outcome).toEqual({ ok: true, rewound: ["t2", "t3"], message: "prompt t2" });
    expect(restored).toEqual([`${"c2".repeat(20)}:${"b".repeat(40)}`]);
    expect(reverted).toEqual(["m2"]);
    expect(turns.map(item => Boolean(item.rewound_at))).toEqual([false, true, true]);
    expect((await service.rewind(session, "owner", "t2"))).toMatchObject({ ok: false, status: 409, error: "already_rewound" });
    expect((await service.rewind(session, "owner", "missing"))).toMatchObject({ ok: false, status: 404 });
  });

  test("rejects first turns, missing checkpoints/messages and checkpoint conflicts without side effects", async () => {
    const turns = [
      turn("t1", "c1".repeat(20), "m1", "2026-01-01T10:00:00Z"),
      turn("t2", "c2".repeat(20), "m2", "2026-01-01T11:00:00Z"),
      turn("t3", null, "m3", "2026-01-01T12:00:00Z"),
      turn("t4", "c4".repeat(20), null, "2026-01-01T13:00:00Z"),
    ];
    const { store } = memoryStore(turns);
    const calls: string[] = [];
    const service = new SessionTurns(store, {
      async restoreCheckpoint() { calls.push("restore"); throw new CheckpointConflict("moved"); },
    }, async () => { calls.push("revert"); });

    expect(await service.rewind(session, "owner", "t1")).toMatchObject({ ok: false, status: 400, error: "first_turn" });
    expect(await service.rewind(session, "owner", "t4")).toMatchObject({ ok: false, status: 409, error: "no_message" });
    expect(calls).toEqual([]);

    const conflict = await service.rewind(session, "owner", "t2");
    expect(conflict).toMatchObject({ ok: false, status: 409, error: "checkpoint_conflict" });
    expect(calls).toEqual(["restore"]);

    const noCheckpoint = new SessionTurns(memoryStore([
      turn("a", "a".repeat(40), "ma", "2026-01-01T10:00:00Z"),
      turn("b", null, "mb", "2026-01-01T11:00:00Z"),
      turn("c", "c".repeat(40), "mc", "2026-01-01T12:00:00Z"),
    ]).store, { async restoreCheckpoint() {} }, async () => {});
    expect(await noCheckpoint.rewind(session, "owner", "b")).toMatchObject({ ok: false, status: 409, error: "no_checkpoint" });
    expect(await noCheckpoint.rewind({ ...session, state: "stopped" }, "owner", "c")).toMatchObject({ status: 409, error: "invalid_state" });
  });

  test("puts the files back when the conversation refuses to rewind", async () => {
    const turns = [turn("t1", "c1".repeat(20), "m1", "2026-01-01T10:00:00Z"), turn("t2", "c2".repeat(20), "m2", "2026-01-01T11:00:00Z")];
    const { store } = memoryStore(turns);
    const restored: string[] = [];
    const service = new SessionTurns(store, {
      async captureCheckpoint() { return { checkpoint: "f".repeat(40), baseHead: "b".repeat(40) }; },
      async restoreCheckpoint(_id, _uid, checkpoint) { restored.push(checkpoint.slice(0, 2)); },
    }, async () => { throw new SessionError(409, "O turno não está mais disponível na conversa do OpenCode."); });
    await expect(service.rewind(session, "owner", "t2")).rejects.toThrow("não está mais disponível");
    // Rewound to the turn, then straight back to the files as they were.
    expect(restored).toEqual(["c2", "ff"]);
    expect(turns.every(item => !item.rewound_at)).toBe(true);

    const stuck = new SessionTurns(memoryStore(turns).store, {
      async captureCheckpoint() { return { checkpoint: "f".repeat(40), baseHead: "b".repeat(40) }; },
      async restoreCheckpoint(_id, _uid, checkpoint) { if (checkpoint.startsWith("f")) throw new Error("pod gone"); },
    }, async () => { throw new Error("revert failed"); });
    await expect(stuck.rewind(session, "owner", "t2")).rejects.toThrow(`commit ${"f".repeat(40)}`);

    const restoredAfterCut: string[] = [];
    const cut = new SessionTurns(memoryStore(turns).store, {
      async captureCheckpoint() { return { checkpoint: "f".repeat(40), baseHead: "b".repeat(40) }; },
      async restoreCheckpoint(_id, _uid, checkpoint) { restoredAfterCut.push(checkpoint.slice(0, 2)); if (checkpoint.startsWith("c2")) throw new Error("exec timeout"); },
    }, async () => {});
    expect(await cut.rewind(session, "owner", "t2")).toMatchObject({ ok: false, status: 502, error: "restore_failed" });
    expect(restoredAfterCut).toEqual(["c2", "ff"]);

    const noSnapshot = new SessionTurns(memoryStore(turns).store, {
      async captureCheckpoint() { throw new Error("exec failed"); },
      async restoreCheckpoint() { throw new Error("must not run"); },
    }, async () => {});
    expect(await noSnapshot.rewind(session, "owner", "t2")).toMatchObject({ ok: false, status: 502, error: "restore_failed" });
  });

  test("parses turnId or runId and rejects malformed input", () => {
    const id = "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc";
    expect(parseTurnInput({ turnId: id })).toEqual({ ok: true, turnId: id });
    expect(parseTurnInput({ runId: id })).toEqual({ ok: true, turnId: id });
    expect(parseTurnInput({ turnId: "nope" })).toEqual({ ok: false });
    expect(parseTurnInput(null)).toEqual({ ok: false });
  });
});

test.skipIf(!testUrl)("PgTurnStore persists checkpoints, message ids and rewind marks", async () => {
  const db = new SQL(testUrl!);
  const environment = `turns-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessionId = crypto.randomUUID();
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "016_session_turns.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await db`INSERT INTO harness_environments (id, capacity) VALUES (${environment}, 1)`;
    await db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state)
      VALUES (${sessionId}, ${environment}, ${owner}, ${crypto.randomUUID()}, 'Turns', 'running')`;
    const store = new PgTurnStore(db);
    await store.insert({
      id: crypto.randomUUID(), session_id: sessionId, owner_id: owner, prompt: "first",
      checkpoint: "a".repeat(40), base_head: "b".repeat(40), message_id: null,
      started_at: new Date(Date.now() - 1000).toISOString(), rewound_at: null,
    });
    const secondId = crypto.randomUUID();
    await store.insert({
      id: secondId, session_id: sessionId, owner_id: owner, prompt: "second",
      checkpoint: "c".repeat(40), base_head: "b".repeat(40), message_id: null,
      started_at: new Date().toISOString(), rewound_at: null,
    });
    await store.setMessageId(secondId, owner, "msg_456");
    const listed = await store.list(sessionId, owner);
    expect(listed.map(item => item.prompt)).toEqual(["first", "second"]);
    expect(listed[1]?.message_id).toBe("msg_456");
    expect(resolveTurnRange(listed, listed[0]!.id)).toEqual({ ok: true, from: "a".repeat(40), to: "c".repeat(40) });
    await store.markRewound(sessionId, owner, [listed[1]!.id]);
    const after = await store.list(sessionId, owner);
    expect(after[1]?.rewound_at).toBeTruthy();
    await store.remove(listed[0]!.id, owner);
    expect((await store.list(sessionId, owner)).map(item => item.id)).toEqual([secondId]);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
});
