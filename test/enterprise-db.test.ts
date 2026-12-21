import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Audit } from "../src/server/audit";
import { Sessions, type Executor } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const migrations = ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "012_audit_log.sql", "020_board_lanes.sql"];

async function migrate(db: SQL) {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const migration of migrations) await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
  });
}

const executor: Executor = {
  async ensureVolume() {},
  async getPod() { return undefined; },
  async createPod() {},
  async stopPod() {},
  async checkWorkspaceForArchive() { return undefined; },
  async archiveSession() { return true; },
};

test.skipIf(!testUrl)("one account cannot take every slot, while another account still can", async () => {
  const db = new SQL(testUrl!);
  const environment = `test-${crypto.randomUUID()}`;
  try {
    await migrate(db);
    const service = new Sessions(db, environment, executor);
    service.maxPerAccount = 2;
    await service.initialize(10);
    await service.create(crypto.randomUUID(), "a1", "github:1");
    const second = await service.create(crypto.randomUUID(), "a2", "github:1");
    await expect(service.create(crypto.randomUUID(), "a3", "github:1")).rejects.toMatchObject({ status: 409 });
    // Another account is unaffected, and stopping frees the quota for resume/create.
    await service.create(crypto.randomUUID(), "b1", "github:2");
    await db`UPDATE harness_sessions SET state = 'stopped' WHERE id = ${second.id}`;
    await service.create(crypto.randomUUID(), "a3", "github:1");
    await expect(service.change(second.id, "resume", "github:1")).rejects.toMatchObject({ status: 409 });
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("the audit log pages newest first and never throws on a bad write", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:${crypto.randomUUID()}`;
  try {
    await migrate(db);
    const audit = new Audit(db, 30);
    for (const action of ["login", "session.create", "session.stop"]) await audit.record(owner, action, "x", { n: 1 });
    const first = await audit.list(2);
    const mine = first.entries.filter(entry => entry.owner_id === owner);
    expect(mine.map(entry => entry.action)).toEqual(["session.stop", "session.create"].slice(0, mine.length));
    expect(first.next).toBeDefined();
    const second = await audit.list(2, first.next);
    expect(second.entries.every(entry => entry.id < first.next!)).toBe(true);
    await new Audit({ ...db, async [Symbol.for("x")]() {} } as unknown as SQL).record(owner, "broken");
    await db`UPDATE harness_audit_log SET at = now() - interval '31 days' WHERE owner_id = ${owner}`;
    await audit.prune();
    const [{ count }] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_audit_log WHERE owner_id = ${owner}`;
    expect(count).toBe(0);
  } finally {
    await db`DELETE FROM harness_audit_log WHERE owner_id = ${owner}`;
    await db.close();
  }
});
