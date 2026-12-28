import { SQL } from "bun";
import { readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import { ArtifactStore, artifactSha256 } from "../src/server/artifacts";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("publishes immutable artifact versions, preserves history and isolates owners and archived reads", async () => {
  const db = new SQL(testUrl!);
  const environment = `artifacts-${crypto.randomUUID()}`;
  const owner = `github:${crypto.randomUUID()}`;
  const other = `github:${crypto.randomUUID()}`;
  const runningId = crypto.randomUUID();
  const archivedId = crypto.randomUUID();
  const foreignId = crypto.randomUUID();
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      for (const migration of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
        await tx.unsafe(await Bun.file(new URL(`../migrations/${migration}`, import.meta.url)).text()).simple();
      }
    });
    await db`INSERT INTO harness_environments (id, capacity) VALUES (${environment}, 3)`;
    const insertSession = (id: string, ownerId: string, state: string) =>
      db`INSERT INTO harness_sessions (id, environment_id, owner_id, request_id, title, state)
         VALUES (${id}, ${environment}, ${ownerId}, ${crypto.randomUUID()}, 'Artifacts', ${state})`;
    await insertSession(runningId, owner, "running");
    await insertSession(archivedId, owner, "archived");
    await insertSession(foreignId, other, "running");

    const store = new ArtifactStore(db);
    const first = await store.publish(runningId, owner, {
      slug: "dashboard",
      title: "Dashboard",
      kind: "html",
      content: "<h1>v1</h1>",
      description: "Painel inicial",
      summary: "Versão inicial",
    });
    expect(first).toMatchObject({ slug: "dashboard", version: 1, current_version: 1, version_count: 1, created: true, title: "Dashboard" });
    expect(first.sha256).toBe(artifactSha256("<h1>v1</h1>"));
    expect(first.content_bytes).toBe(Buffer.byteLength("<h1>v1</h1>"));

    // Publishing identical content/metadata is idempotent and creates no extra version.
    const repeated = await store.publish(runningId, owner, {
      slug: "dashboard",
      title: "Dashboard",
      kind: "html",
      content: "<h1>v1</h1>",
      description: "Painel inicial",
      summary: "Versão inicial",
    });
    expect(repeated).toMatchObject({ version: 1, version_count: 1, created: false });

    // A second distinct publish becomes v2 and leaves v1 intact.
    const second = await store.publish(runningId, owner, {
      slug: "dashboard",
      title: "Dashboard atualizado",
      kind: "html",
      content: "<h1>v2</h1>",
      description: "Painel revisado",
      summary: "Nova versão",
    });
    expect(second).toMatchObject({ version: 2, current_version: 2, version_count: 2, created: true, title: "Dashboard atualizado" });

    const latest = await store.detail(runningId, owner, "dashboard");
    expect(latest).toMatchObject({ version: 2, content: "<h1>v2</h1>", summary: "Nova versão" });
    expect(latest!.versions.map(version => version.version)).toEqual([1, 2]);
    const previous = await store.detail(runningId, owner, "dashboard", 1);
    expect(previous).toMatchObject({ version: 1, content: "<h1>v1</h1>", summary: "Versão inicial" });
    expect(previous!.artifact.title).toBe("Dashboard atualizado");

    const listed = await store.list(runningId, owner);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ slug: "dashboard", current_version: 2, version_count: 2, kind: "html" });

    // Publishing into an archived session's persisted artifact set is readable afterwards.
    await store.publish(archivedId, owner, { slug: "spec", title: "Spec", kind: "markdown", content: "# Spec" });
    expect((await store.list(archivedId, owner)).map(item => item.slug)).toEqual(["spec"]);
    expect((await store.detail(archivedId, owner, "spec"))?.content).toBe("# Spec");

    // Cross-owner reads and writes stay scoped.
    expect(await store.list(runningId, other)).toEqual([]);
    expect(await store.detail(runningId, other, "dashboard")).toBeNull();
    expect(await store.detail(foreignId, owner, "dashboard")).toBeNull();
    await expect(store.publish(runningId, other, { slug: "dashboard", kind: "html", content: "stolen" })).rejects.toMatchObject({ status: 409 });
    expect((await store.detail(runningId, owner, "dashboard"))?.content).toBe("<h1>v2</h1>");

    // Invalid versions and unknown slugs do not leak data.
    expect(await store.detail(runningId, owner, "dashboard", 3)).toBeNull();
    expect(await store.detail(runningId, owner, "missing")).toBeNull();
  } finally {
    await db`DELETE FROM harness_sessions WHERE environment_id = ${environment}`.catch(() => {});
    await db`DELETE FROM harness_environments WHERE id = ${environment}`.catch(() => {});
    await db.close();
  }
});
