import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Admin } from "../src/server/admin";
import { Audit } from "../src/server/audit";
import { metricsAuthorized, renderMetrics } from "../src/server/metrics";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;
const migrations = ["001_initial.sql", "002_auth.sql", "003_archive.sql", "005_session_repositories.sql", "006_session_pull_requests.sql", "007_session_activity_retention.sql", "008_session_transcripts.sql", "009_session_resume_retention.sql", "012_audit_log.sql", "020_board_lanes.sql"];
const origin = "https://harness.example.test";

test("only listed accounts (or the operator when auth is off) are admins", () => {
  const db = {} as SQL;
  const audit = new Audit(db);
  const admin = new Admin(db, audit, new Set(["github:1"]), "env", false);
  expect(admin.isAdmin("github:1")).toBe(true);
  expect(admin.isAdmin("github:2")).toBe(false);
  expect(admin.isAdmin(undefined)).toBe(false);
  expect(new Admin(db, audit, new Set(), "env", true).isAdmin("local")).toBe(true);
});

test("the metrics endpoint needs the exact bearer token and never accepts an empty one", () => {
  const request = (value?: string) => new Request(`${origin}/metrics`, { headers: value ? { Authorization: value } : {} });
  expect(metricsAuthorized(request("Bearer s3cret"), "s3cret")).toBe(true);
  expect(metricsAuthorized(request("Bearer wrong"), "s3cret")).toBe(false);
  expect(metricsAuthorized(request(), "s3cret")).toBe(false);
  expect(metricsAuthorized(request("Bearer "), "")).toBe(false);
});

test.skipIf(!testUrl)("admin API: overview and audit for admins, 403 for others, revoke ends only that account's logins", async () => {
  const db = new SQL(testUrl!);
  const environment = `test-${crypto.randomUUID()}`;
  const target = `github:${crypto.randomUUID()}`;
  const keep = `github:${crypto.randomUUID()}`;
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of migrations) await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
    });
    await db`INSERT INTO harness_environments (id, capacity) VALUES (${environment}, 5)`;
    await db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state) VALUES
      (${crypto.randomUUID()}, ${environment}, ${target}, ${crypto.randomUUID()}, 'a', 'running'),
      (${crypto.randomUUID()}, ${environment}, ${target}, ${crypto.randomUUID()}, 'b', 'stopped'),
      (${crypto.randomUUID()}, ${environment}, ${keep}, ${crypto.randomUUID()}, 'c', 'starting')`;
    await db`INSERT INTO harness_logins (token_hash, owner_id, expires_at) VALUES
      (${crypto.randomUUID()}, ${target}, now() + interval '1 hour'), (${crypto.randomUUID()}, ${target}, now() + interval '1 hour'), (${crypto.randomUUID()}, ${keep}, now() + interval '1 hour')`;
    const audit = new Audit(db);
    const admin = new Admin(db, audit, new Set(["github:admin"]), environment, false);
    const call = (method: string, path: string, owner?: string, body?: object) =>
      admin.handle(new Request(`${origin}${path}`, { method, body: body ? JSON.stringify(body) : undefined }), new URL(`${origin}${path}`), owner);

    expect(await call("GET", "/api/sessions", "github:admin")).toBeUndefined();
    expect((await call("GET", "/api/admin/overview"))!.status).toBe(401);
    expect((await call("GET", "/api/admin/overview", "github:2"))!.status).toBe(403);
    const overview = await (await call("GET", "/api/admin/overview", "github:admin"))!.json() as any;
    expect(overview).toMatchObject({ capacity: 5, occupied: 2 });
    expect(overview.accounts.find((item: any) => item.owner_id === target)).toMatchObject({ active: 1, stopped: 1, archived: 0 });
    expect((await call("POST", "/api/admin/accounts/revoke", "github:admin", { owner: "bad owner" }))!.status).toBe(400);
    expect((await call("POST", "/api/admin/accounts/revoke", "github:admin", { owner: "oidc:auth0|abc/123" }))!.status).toBe(200);
    expect(await (await call("POST", "/api/admin/accounts/revoke", "github:admin", { owner: target }))!.json()).toEqual({ revoked: 2 });
    const [{ count }] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM harness_logins WHERE owner_id = ${keep}`;
    expect(count).toBe(1);
    const log = await (await call("GET", "/api/admin/audit?limit=5", "github:admin"))!.json() as any;
    expect(log.entries[0]).toMatchObject({ owner_id: "github:admin", action: "admin.revoke-logins", target });
    expect((await call("GET", "/api/admin/audit?before=abc", "github:admin"))!.status).toBe(400);

    const metrics = await renderMetrics(db, environment);
    expect(metrics).toContain('harness_sessions{state="running"} 1');
    expect(metrics).toContain("harness_capacity_slots 5");
    expect(metrics).toContain("harness_occupied_slots 2");
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`;
    await db`DELETE FROM harness_environments WHERE id = ${environment}`;
    await db`DELETE FROM harness_logins WHERE owner_id IN (${target}, ${keep})`;
    await db`DELETE FROM harness_audit_log WHERE owner_id = 'github:admin'`;
    await db.close();
  }
});
