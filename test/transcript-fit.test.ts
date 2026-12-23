import { SQL } from "bun";
import { describe, expect, test } from "bun:test";
import { Sessions, type Executor } from "../src/server/sessions";
import { fitTranscript, TRANSCRIPT_LIMIT_BYTES } from "../src/server/transcript-fit";

const message = (i: number, text: string) => ({ info: { id: `m${i}`, role: "assistant" }, parts: [{ type: "text", text }] });
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

describe("fitTranscript", () => {
  test("leaves a transcript under the limit untouched", () => {
    const transcript = [message(0, "oi"), message(1, "tudo certo")];
    expect(fitTranscript(transcript)).toEqual({ transcript, cutStrings: 0, droppedMessages: 0 });
  });

  test("cuts long outputs first and keeps every message when that is enough", () => {
    const transcript = Array.from({ length: 90 }, (_, i) => message(i, "x".repeat(100_000)));
    const fitted = fitTranscript(transcript)!;
    expect(fitted.droppedMessages).toBe(0);
    expect(fitted.cutStrings).toBe(90);
    expect(fitted.transcript).toHaveLength(90);
    expect(size(fitted.transcript)).toBeLessThanOrEqual(TRANSCRIPT_LIMIT_BYTES);
    const text = (fitted.transcript[0] as ReturnType<typeof message>).parts[0]!.text;
    // Only as much as needed: the 100 KB outputs keep their first 64 KiB.
    expect(text.split("\n")[0]).toBe("x".repeat(64 * 1024));
    expect(text).toContain("KiB omitidos");
  });

  test("drops the oldest messages, never the newest, when cutting is not enough", () => {
    const transcript = Array.from({ length: 300 }, (_, i) => message(i, "y".repeat(60_000)));
    const fitted = fitTranscript(transcript, 1024 * 1024)!;
    expect(fitted.droppedMessages).toBeGreaterThan(0);
    expect(size(fitted.transcript)).toBeLessThanOrEqual(1024 * 1024);
    expect((fitted.transcript.at(-1) as { info: { id: string } }).info.id).toBe("m299");
    expect((fitted.transcript[0] as { info: { id: string } }).info.id).toBe(`m${fitted.droppedMessages}`);
  });

  test("never splits a surrogate pair and gives up only when the newest message cannot fit", () => {
    const emoji = "a".repeat(16 * 1024 - 1) + "😀".repeat(40_000);
    const fitted = fitTranscript([message(0, emoji)], 20 * 1024)!;
    const text = (fitted.transcript[0] as ReturnType<typeof message>).parts[0]!.text;
    expect(text.split("\n")[0]!.length).toBe(16 * 1024 - 1);
    expect(fitTranscript([message(0, "z".repeat(10_000))], 1024)).toBeNull();
  });
});

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const executor: Executor = {
  async ensureVolume() {}, async getPod() { return undefined; }, async createPod() {}, async stopPod() {},
  async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
};

test.skipIf(!testUrl)("a conversation past 8 MiB keeps a saved transcript instead of deleting it", async () => {
  const db = new SQL(testUrl!);
  const environment = `transcript-${crypto.randomUUID()}`;
  const service = new Sessions(db, environment, executor);
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const name of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "014_session_failure_code.sql", "020_board_lanes.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${name}`, import.meta.url)).text()).simple();
      }
    });
    await service.initialize(1);
    const session = await service.create(crypto.randomUUID(), "Longa");
    await service.saveTranscript(session.id, "local", Array.from({ length: 80 }, (_, i) => message(i, "x".repeat(100_000))));
    expect(await service.readTranscript(session.id, "local")).toHaveLength(80);
    // The next history poll brings one more long tool output and crosses 8 MiB.
    await service.saveTranscript(session.id, "local", Array.from({ length: 90 }, (_, i) => message(i, "x".repeat(100_000))));
    const saved = await service.readTranscript(session.id, "local") as ReturnType<typeof message>[];
    expect(saved).toHaveLength(90);
    expect(saved.at(-1)!.info.id).toBe("m89");
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 30000);
