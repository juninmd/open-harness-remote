import { SQL } from "bun";
import { expect, test } from "bun:test";
import { ValidationStore } from "../src/server/validation-store";
import type { ValidationRunResult } from "../src/server/validation";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

const result = (summary: string, passed: boolean): ValidationRunResult => ({
  passed,
  skipped: false,
  summary,
  commands: ["bun run test"],
  results: [],
  durationMs: 25,
  ranAt: new Date().toISOString(),
});

test.skipIf(!testUrl)("stores the latest baseline and validation per owner and keeps history", async () => {
  const db = new SQL(testUrl!);
  const sessionId = crypto.randomUUID();
  const owner = `github:${crypto.randomUUID()}`;
  const other = `github:${crypto.randomUUID()}`;
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "015_session_validation.sql"]) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    const environment = `validation-${crypto.randomUUID()}`;
    await db`INSERT INTO harness_environments (id, capacity) VALUES (${environment}, 1)`;
    await db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state)
      VALUES (${sessionId}, ${environment}, ${owner}, ${crypto.randomUUID()}, 'Validated', 'stopped')`;
    const store = new ValidationStore(db);
    const baseline = await store.record(sessionId, owner, "baseline", result("typecheck=passed", true));
    expect(baseline).toMatchObject({ session_id: sessionId, phase: "baseline", summary: "typecheck=passed", passed: true });
    const first = await store.record(sessionId, owner, "validation", result("lint=failed(1)", false));
    await new Promise(resolve => setTimeout(resolve, 5));
    const second = await store.record(sessionId, owner, "validation", result("lint=passed", true));
    expect((await store.latest(sessionId, owner, "validation"))?.id).toBe(second.id);
    expect((await store.latest(sessionId, other, "validation"))).toBeNull();
    expect(await store.latestBoth(sessionId, owner)).toMatchObject({
      baseline: { id: baseline.id },
      validation: { id: second.id, summary: "lint=passed" },
    });
    expect(first.id).not.toBe(second.id);
  } finally {
    await db`DELETE FROM harness_sessions WHERE id = ${sessionId}`.catch(() => {});
    await db.close();
  }
});
