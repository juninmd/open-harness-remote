import { SQL } from "bun";
import { expect, test } from "bun:test";
import { Delegations } from "../src/server/delegations";
import { applyMigrations } from "../src/server/migrations";
import { SessionError, Sessions, type Executor } from "../src/server/sessions";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

const noPods: Executor = {
  async ensureVolume() {},
  async getPod() { return undefined; },
  async createPod() {},
  async stopPod() {},
  async checkWorkspaceForArchive() { return undefined; },
  async archiveSession() { return true; },
};

test.skipIf(!testUrl)("migration 032 is idempotent, links children and enforces depth, capacity and result delivery", async () => {
  const db = new SQL(testUrl!);
  const environment = `delegation-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, noPods);
  const delegations = new Delegations(db, environment, sessions, undefined, 2);
  const makeRunning = async (id: string, pod = `pod-${id.slice(0, 8)}`) => {
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = ${pod} WHERE id = ${id}`;
  };
  try {
    await applyMigrations(db);
    await applyMigrations(db);
    await sessions.initialize(4);
    const root = await sessions.create(crypto.randomUUID(), "Sessão pai", owner, { url: "https://github.com/acme/site.git", defaultBranch: "main" });
    await expect(delegations.delegate(root.id, owner, { task: "Antes de rodar" })).rejects.toMatchObject({ status: 409 });
    await makeRunning(root.id, "pod-parent");

    const key = crypto.randomUUID();
    const first = await delegations.delegate(root.id, owner, { task: "Revisar o login" }, key);
    const retry = await delegations.delegate(root.id, owner, { task: "Revisar o login" }, key);
    expect(retry.id).toBe(first.id);
    expect(first).toMatchObject({
      parent_session_id: root.id,
      delegation_depth: 1,
      delegation_status: "pending",
      delegation_task: "Revisar o login",
      repository_url: "https://github.com/acme/site.git",
      default_branch: "main",
    });

    const second = await delegations.delegate(root.id, owner, { task: "Auditar o logout", title: "Filha 2" });
    expect(second).toMatchObject({ title: "Filha 2", delegation_depth: 1, delegation_status: "pending" });
    const view = await delegations.list(root.id, owner);
    expect(view).toMatchObject({ capacity: 4, maxDepth: 2, maxConcurrentChildren: 3, activeCount: 2 });
    expect(view.children.map(item => item.id).sort()).toEqual([first.id, second.id].sort());
    await expect(delegations.list(root.id, `github:other-${crypto.randomUUID()}`)).rejects.toMatchObject({ status: 404 });

    await makeRunning(first.id);
    const grandchild = await delegations.delegate(first.id, owner, { task: "Testar a renovação", inheritRepository: true });
    expect(grandchild).toMatchObject({ parent_session_id: first.id, delegation_depth: 2, repository_url: "https://github.com/acme/site.git" });
    await expect(delegations.delegate(first.id, owner, { task: "Não cabe" })).rejects.toMatchObject({ status: 409 });
    await makeRunning(grandchild.id);
    await expect(delegations.delegate(grandchild.id, owner, { task: "Neto demais" }))
      .rejects.toMatchObject({ status: 409, message: "Profundidade máxima de delegação atingida." });

    // Self-parenting is rejected at the database boundary too.
    await expect(db`UPDATE harness_sessions SET parent_session_id = id WHERE id = ${second.id}`).rejects.toThrow();
    const [selfParented] = await db<{ parent_session_id: string | null }[]>`SELECT parent_session_id FROM harness_sessions WHERE id = ${second.id}`;
    expect(selfParented?.parent_session_id).toBe(root.id);

    // Result delivery happens once and records the timestamp.
    const sent: Array<{ id: string; text: string }> = [];
    await delegations.completeChild(first.id, "Cookie corrigido com teste de regressão.");
    expect(await delegations.deliverResult(first.id, async (target, text) => { sent.push({ id: target.id, text }); })).toBe("delivered");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: root.id });
    expect(sent[0]!.text).toContain("Resultado da sessão delegada");
    expect(sent[0]!.text).toContain("Cookie corrigido com teste de regressão.");
    expect(sent[0]!.text).toContain(`/session?id=${first.id}`);
    expect(await delegations.deliverResult(first.id, async (_target, text) => { sent.push({ id: "again", text }); })).toBe("already");
    expect(sent).toHaveLength(1);
    const [delivered] = await db<{ delegation_result_delivered_at: string | null }[]>`
      SELECT delegation_result_delivered_at FROM harness_sessions WHERE id = ${first.id}`;
    expect(delivered?.delegation_result_delivered_at).not.toBeNull();

    // A stopped parent defers delivery until it runs again and does not occupy pendingDeliveries().
    await delegations.completeChild(second.id, "Logout invalidando o cache.");
    await db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL WHERE id = ${root.id}`;
    expect((await delegations.pendingDeliveries()).map(item => item.id)).not.toContain(second.id);
    const deferred: string[] = [];
    expect(await delegations.deliverResult(second.id, async (_target, text) => { deferred.push(text); })).toBe("deferred");
    expect(deferred).toEqual([]);
    await makeRunning(root.id, "pod-parent-2");
    expect((await delegations.pendingDeliveries()).map(item => item.id)).toContain(second.id);
    expect(await delegations.deliverResult(second.id, async (_target, text) => { deferred.push(text); })).toBe("delivered");
    expect(deferred).toHaveLength(1);

    // Free slots, then check cancellation and explicit child result reporting.
    await db`UPDATE harness_sessions SET state = 'stopped', pod_uid = NULL WHERE id IN (${first.id}, ${second.id})`;
    const third = await delegations.delegate(root.id, owner, { task: "Relatar explicitamente" });
    const reported = await delegations.reportResult(third.id, owner, { summary: "  Resumo do filho  " });
    expect(reported).toMatchObject({ delegation_status: "completed", delegation_result: "Resumo do filho" });
    await expect(delegations.reportResult(root.id, owner, { summary: "Não é filha" })).rejects.toMatchObject({ status: 409 });
    await expect(delegations.cancel(root.id, grandchild.id, owner)).rejects.toMatchObject({ status: 404 });
    const cancelled = await delegations.cancel(first.id, grandchild.id, owner);
    expect(cancelled).toMatchObject({ delegation_status: "cancelled", delegation_error: "Cancelada pelo usuário." });
    await expect(delegations.cancel(root.id, "99999999-2222-4333-8444-555555555555", owner)).rejects.toMatchObject({ status: 404 });
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 30_000);

test.skipIf(!testUrl)("delegation concurrency is bounded by HARNESS_CAPACITY-derived slots", async () => {
  const db = new SQL(testUrl!);
  const environment = `delegation-cap-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, noPods);
  const delegations = new Delegations(db, environment, sessions, undefined, 2);
  try {
    await applyMigrations(db);
    await sessions.initialize(2);
    const root = await sessions.create(crypto.randomUUID(), "Pai", owner);
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod-root' WHERE id = ${root.id}`;
    const child = await delegations.delegate(root.id, owner, { task: "Primeira" });
    expect(child.delegation_depth).toBe(1);
    let failure: unknown;
    try { await delegations.delegate(root.id, owner, { task: "Segunda" }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(SessionError);
    expect(failure).toMatchObject({ status: 409, capacityExceeded: true, message: "Todas as vagas estão ocupadas." });
    expect((await delegations.limits()).maxConcurrentChildren).toBe(1);
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 30_000);

test.skipIf(!testUrl)("capacity 1 admits no child even when the parent is running", async () => {
  const db = new SQL(testUrl!);
  const environment = `delegation-one-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const sessions = new Sessions(db, environment, noPods);
  const delegations = new Delegations(db, environment, sessions, undefined, 2);
  try {
    await applyMigrations(db);
    await sessions.initialize(1);
    const root = await sessions.create(crypto.randomUUID(), "Pai", owner);
    await db`UPDATE harness_sessions SET state = 'running', pod_uid = 'pod-root' WHERE id = ${root.id}`;
    let failure: unknown;
    try { await delegations.delegate(root.id, owner, { task: "Sem vaga" }); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ status: 409, capacityExceeded: true });
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
}, 30_000);
