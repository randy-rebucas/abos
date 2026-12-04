import { resetTestDatabase } from '../src/testing.js';

export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_OWNER_URL;
  if (!url) throw new Error('TEST_DATABASE_OWNER_URL is not set');
  await resetTestDatabase(url);
}
