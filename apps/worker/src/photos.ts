import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { WorkerConfig } from './config.js';

/** Photos deleted per round. */
const BATCH = 100;

export interface PhotoStore {
  remove(key: string): Promise<void>;
}

/** The object store from the worker's configuration, or null when it is not set up. */
export function photoStoreFromConfig(config: WorkerConfig): PhotoStore | null {
  const { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION, S3_BUCKET } = config;
  if (!S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) return null;
  const client = new S3Client({
    endpoint: S3_ENDPOINT,
    region: S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return {
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
    },
  };
}

/**
 * Deletes AI photos past their retention (ADR-033): 90 days after upload once used in an
 * identification, 24 hours if never used. The database marks them deleted first, so a photo is
 * never shown or sent to a model after its time, even if removing the file fails (that is logged;
 * the file is then an orphan in a private bucket). Returns the number of photos marked.
 */
export async function purgePhotosOnce(
  db: Database,
  store: PhotoStore,
  log: (message: string) => void = console.error,
): Promise<number> {
  const rows = await db.execute<{ id: string; storage_key: string }>(
    sql`select id, storage_key from app_ai_photos_claim(${BATCH})`,
  );
  for (const r of rows) {
    try {
      await store.remove(r.storage_key);
    } catch (e) {
      log(`Could not delete expired photo ${r.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return rows.length;
}
