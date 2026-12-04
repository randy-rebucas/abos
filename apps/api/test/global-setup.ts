import { resetTestDatabase } from '@abos/database';
import { Redis } from 'ioredis';

export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_OWNER_URL;
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!url || !redisUrl) throw new Error('TEST_DATABASE_OWNER_URL and TEST_REDIS_URL must be set');
  if (!redisUrl.endsWith('/1')) throw new Error('TEST_REDIS_URL must use Redis database 1');
  await resetTestDatabase(url);
  const redis = new Redis(redisUrl);
  await redis.flushdb();
  redis.disconnect();
}
