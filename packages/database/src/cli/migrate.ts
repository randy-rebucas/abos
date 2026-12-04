import { runMigrations } from '../migrate.js';

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error('DATABASE_OWNER_URL is not set (see .env.example).');
  process.exit(1);
}

await runMigrations(url);
console.log('Migrations applied and access catalog synced.');
