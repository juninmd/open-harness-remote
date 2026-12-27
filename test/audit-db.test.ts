import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Admin } from "../src/server/admin";
import { Audit } from "../src/server/audit";
import { PermissionPolicy } from "../src/server/permission-policy";
import { PrReviewService } from "../src/server/pr-review";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const migrations = ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "012_audit_log.sql", "020_board_lanes.sql", "025_audit_detail_jsonb_fix.sql"];
const origin = "https://harness.example.test";

async function migrate(db: SQL) {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const migration of migrations) await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
  });
}

const cleanDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,2 +1,3 @@
 export const app = 1;
+export const fixed = 2;
 export default app;
`;

test.skipIf(!testUrl)("Audit.record persists detail as a JSONB object and admin/list return it structured", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:audit-${crypto.randomUUID()}`;
  const target = `target-${crypto.randomUUID()}`;
  try {
    await migrate(db);
    const audit = new Audit(db, 30);
    await audit.record(owner, "memory.create", target, { scope: "global", nested: { count: 2 }, list: [1, 2] });
    await audit.record(owner, "login");
    const rows = await db<{ action: string; kind: string | null; detail: unknown }[]>`
      SELECT action, jsonb_typeof(detail) AS kind, detail FROM harness_audit_log
      WHERE owner_id = ${owner} ORDER BY id`;
    expect(rows.map(row => ({ action: row.action, kind: row.kind, detail: row.detail }))).toEqual([
      { action: "memory.create", kind: "object", detail: { scope: "global", nested: { count: 2 }, list: [1, 2] } },
      { action: "login", kind: null, detail: null },
    ]);
    const list = await audit.list(10);
    const recorded = list.entries.find(entry => entry.owner_id === owner && entry.action === "memory.create");
    expect(recorded?.detail).toEqual({ scope: "global", nested: { count: 2 }, list: [1, 2] });
    const noDetail = list.entries.find(entry => entry.owner_id === owner && entry.action === "login");
    expect(noDetail?.detail).toBeNull();

    const admin = new Admin(db, audit, new Set([owner]), "env", false);
    const response = await admin.handle(new Request(`${origin}/api/admin/audit?limit=50`), new URL(`${origin}/api/admin/audit?limit=50`), owner);
    expect(response!.status).toBe(200);
    const body = await response!.json() as { entries: Array<{ owner_id: string; action: string; detail: unknown }> };
    expect(body.entries.find(entry => entry.owner_id === owner && entry.action === "memory.create")?.detail)
      .toEqual({ scope: "global", nested: { count: 2 }, list: [1, 2] });
  } finally {
    await db`DELETE FROM harness_audit_log WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("permission.auto audit rows keep structured detail in Postgres", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:perm-${crypto.randomUUID()}`;
  const sessionId = crypto.randomUUID();
  try {
    await migrate(db);
    const audit = new Audit(db, 30);
    const policy = new PermissionPolicy({ audit });
    await policy.evaluate({ action: "shell", resource: "git status", owner, sessionId, permissionId: "p1" });
    await policy.evaluate({ action: "shell", resource: "echo hello", owner, sessionId, permissionId: "p2" });
    const rows = await db<{ kind: string; detail: Record<string, unknown> }[]>`
      SELECT jsonb_typeof(detail) AS kind, detail FROM harness_audit_log
      WHERE owner_id = ${owner} AND action = 'permission.auto' ORDER BY id`;
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.kind === "object")).toBe(true);
    expect(rows[0]!.detail).toMatchObject({ decision: "allow", source: "fast-path", resource: "git status", sessionId, permissionId: "p1" });
    expect(rows[1]!.detail).toMatchObject({ decision: "ask", source: "fail-closed", resource: "echo hello", sessionId, permissionId: "p2" });
    const list = await audit.list(10);
    const entry = list.entries.find(item => item.owner_id === owner && item.action === "permission.auto" && (item.detail as Record<string, unknown>)?.decision === "allow");
    expect(entry?.detail).toMatchObject({ decision: "allow", source: "fast-path" });
  } finally {
    await db`DELETE FROM harness_audit_log WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("pr.review and pr.approval audit rows keep structured detail in Postgres", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:pr-${crypto.randomUUID()}`;
  const prTarget = {
    id: crypto.randomUUID(),
    owner,
    title: "Fix checkout",
    prUrl: `https://github.com/o/r/pull/${Date.now()}`,
    prNumber: 7,
    branchName: "harness/1234abcd",
    repositoryUrl: "https://github.com/o/r.git",
  };
  try {
    await migrate(db);
    const audit = new Audit(db, 30);
    const service = new PrReviewService({
      audit,
      llmFor: async () => async () => '{"summary":"ok","findings":[]}',
      defaults: { autoApprove: true, allowedPaths: ["src/**"], maxLines: 100 },
    });
    const review = await service.analyze({ target: prTarget, headSha: "a".repeat(40), diff: async () => cleanDiff });
    const input = { target: prTarget, review: review!, validationStatus: "passed" };
    const decision = service.decide(input);
    expect(decision.approved).toBe(true);
    await service.publish({ ...input, decision });
    const rows = await db<{ action: string; kind: string; detail: Record<string, unknown> }[]>`
      SELECT action, jsonb_typeof(detail) AS kind, detail FROM harness_audit_log
      WHERE owner_id = ${owner} ORDER BY id`;
    expect(rows.map(row => row.action)).toEqual(["pr.review", "pr.approval"]);
    expect(rows.every(row => row.kind === "object")).toBe(true);
    expect(rows[0]!.detail).toMatchObject({ sessionId: prTarget.id, headSha: "a".repeat(40), findings: 0, blockers: 0 });
    expect(rows[1]!.detail).toMatchObject({ decision: "approve", approved: true, autoApprove: true, validationStatus: "passed" });
    const list = await audit.list(10);
    const approval = list.entries.find(entry => entry.owner_id === owner && entry.action === "pr.approval");
    expect(approval?.detail).toMatchObject({ approved: true, autoApprove: true });
  } finally {
    await db`DELETE FROM harness_audit_log WHERE owner_id = ${owner}`;
    await db.close();
  }
});

test.skipIf(!testUrl)("migration 025 repairs double-encoded audit rows and is idempotent", async () => {
  const db = new SQL(testUrl!);
  const owner = `github:repair-${crypto.randomUUID()}`;
  try {
    await migrate(db);
    await db`INSERT INTO harness_audit_log (owner_id, action, target, detail) VALUES
      (${owner}, 'legacy.object', 'a', to_jsonb('{"approved":true,"n":1}'::text)),
      (${owner}, 'legacy.array', 'b', to_jsonb('[1,2,3]'::text)),
      (${owner}, 'legacy.plain', 'c', to_jsonb('not json'::text)),
      (${owner}, 'legacy.badjson', 'd', to_jsonb('{broken'::text))`;
    const before = await db<{ action: string; kind: string }[]>`
      SELECT action, jsonb_typeof(detail) AS kind FROM harness_audit_log WHERE owner_id = ${owner} ORDER BY id`;
    expect(before.every(row => row.kind === "string")).toBe(true);

    const repair = await Bun.file(new URL("../migrations/025_audit_detail_jsonb_fix.sql", import.meta.url)).text();
    await db.unsafe(repair).simple();
    await db.unsafe(repair).simple();
    const after = await db<{ action: string; kind: string; detail: unknown }[]>`
      SELECT action, jsonb_typeof(detail) AS kind, detail FROM harness_audit_log WHERE owner_id = ${owner} ORDER BY id`;
    expect(after.map(row => ({ action: row.action, kind: row.kind, detail: row.detail }))).toEqual([
      { action: "legacy.object", kind: "object", detail: { approved: true, n: 1 } },
      { action: "legacy.array", kind: "array", detail: [1, 2, 3] },
      { action: "legacy.plain", kind: "string", detail: "not json" },
      { action: "legacy.badjson", kind: "string", detail: "{broken" },
    ]);
  } finally {
    await db`DELETE FROM harness_audit_log WHERE owner_id = ${owner}`;
    await db.close();
  }
});
