import { readdirSync } from "node:fs";
import type { SQL } from "bun";

const directory = new URL("../../migrations/", import.meta.url);

/** Every migration in the directory, in order; a hand-written list once left a table out of new installations. */
export const migrationFiles = () => readdirSync(directory).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort();

/** Migrations are idempotent and run together under a lock, so two managers can start at the same time. */
export async function applyMigrations(db: SQL): Promise<void> {
  await db.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(814321926)`;
    for (const name of migrationFiles()) await tx.unsafe(await Bun.file(new URL(name, directory)).text()).simple();
  });
}
