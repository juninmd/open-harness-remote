import { SQL } from "bun";
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { Sessions, type Executor } from "../src/server/sessions";
import { canAutoArchiveSession } from "../src/shared/session-retention";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

const executor: Executor = {
  async ensureVolume() {}, async getPod() { return undefined; }, async createPod() {}, async stopPod() {},
  async checkWorkspaceForArchive() { return undefined; }, async archiveSession() { return true; },
};

async function migrate(db: SQL) {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const migration of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
      await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
    }
  });
}

/** A stopped session whose PR was opened two hours ago, resumed once and stopped again. */
async function resumedAfterPullRequest(automatic: boolean, check: (sessions: Sessions, id: string, owner: string, db: SQL) => Promise<void>) {
  const db = new SQL(testUrl!);
  const environment = `retention-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, executor);
  try {
    await migrate(db);
    await sessions.initialize(1);
    const id = crypto.randomUUID();
    await db`INSERT INTO harness_sessions (id, request_id, environment_id, owner_id, title, state, github_pr_number, github_pr_url, pull_request_created_at, last_activity_at)
      VALUES (${id}, ${crypto.randomUUID()}, ${environment}, ${owner}, 'Corrigir login', 'stopped', 7, 'https://github.com/o/r/pull/7', now() - interval '2 hours', now() - interval '2 hours')`;
    await sessions.saveTranscript(id, owner, []);
    await sessions.change(id, "resume", owner, automatic);
    await db`UPDATE harness_sessions SET state = 'stopped' WHERE id = ${id}`;
    await check(sessions, id, owner, db);
  } finally {
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.end();
  }
}

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000);

test.skipIf(!testUrl)("a session resumed by PR automation is archived after a day without activity", async () => {
  await resumedAfterPullRequest(true, async (sessions, id, owner) => {
    expect(canAutoArchiveSession(await sessions.get(id, owner))).toBe(true);
    expect(await sessions.archiveExpiredPullRequests(hoursFromNow(23))).toEqual([]);
    expect(await sessions.archiveExpiredPullRequests(hoursFromNow(25))).toEqual([{ id, state: "archiving" }]);
  });
});

test.skipIf(!testUrl)("a session its owner resumed after the PR stays, even when automation resumes it later", async () => {
  await resumedAfterPullRequest(false, async (sessions, id, owner, db) => {
    const kept = (await sessions.get(id, owner)).last_resumed_at;
    await sessions.change(id, "resume", owner, true);
    await db`UPDATE harness_sessions SET state = 'stopped' WHERE id = ${id}`;
    expect((await sessions.get(id, owner)).last_resumed_at).toEqual(kept);
    expect(await sessions.archiveExpiredPullRequests(hoursFromNow(48))).toEqual([]);
  });
});
