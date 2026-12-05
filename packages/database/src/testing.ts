import postgres from 'postgres';
import { runMigrations } from './migrate.js';

/** Drops every table, function and migration record in a database, then migrates it again. */
export async function rebuildDatabase(ownerUrl: string): Promise<void> {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await sql.unsafe('DROP SCHEMA public CASCADE');
    await sql.unsafe('CREATE SCHEMA public');
    // Functions from a previous run were owned by the dropped schema; nothing else to clean.
  } finally {
    await sql.end({ timeout: 5 });
  }
  await runMigrations(ownerUrl);
}

/**
 * Rebuilds a test database. Refuses any database whose name does not end in `_test`, so it cannot
 * wipe a development or production database by mistake.
 */
export async function resetTestDatabase(ownerUrl: string): Promise<void> {
  const name = new URL(ownerUrl).pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error(`Refusing to reset "${name}": not a *_test database`);
  await rebuildDatabase(ownerUrl);
}
