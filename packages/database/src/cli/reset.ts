import { rebuildDatabase } from '../testing.js';

/**
 * Development only: wipes the local database and migrates it again, so the app starts empty and
 * asks for first-run setup. Refuses production, non-local hosts, and runs without --yes.
 *
 *   pnpm db:reset --yes
 */
const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error('DATABASE_OWNER_URL is not set (see .env.example).');
  process.exit(1);
}
const host = new URL(url).hostname;
if (process.env.NODE_ENV === 'production' || !['127.0.0.1', 'localhost', '::1'].includes(host)) {
  console.error(`Refusing to reset a database on ${host} (NODE_ENV=${process.env.NODE_ENV ?? 'unset'}).`);
  process.exit(1);
}
if (!process.argv.includes('--yes')) {
  console.error(
    `This deletes every record in ${new URL(url).pathname.slice(1)} on ${host}. Run again with --yes.`,
  );
  process.exit(1);
}
await rebuildDatabase(url);
console.log('Database reset and migrated. Start the API to get the first-run setup code.');
