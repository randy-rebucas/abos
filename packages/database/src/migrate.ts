import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDatabase } from './client.js';
import { syncAccessCatalog } from './sync.js';

export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Applies migrations and syncs the access catalog. `ownerUrl` must be the schema owner, never the app role. */
export async function runMigrations(ownerUrl: string): Promise<void> {
  const { db, close } = createDatabase(ownerUrl, { max: 1 });
  try {
    await migrate(db, { migrationsFolder });
    await syncAccessCatalog(db);
  } finally {
    await close();
  }
}
