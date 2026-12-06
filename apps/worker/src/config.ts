import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  SMTP_URL: z.string().url(),
  MAIL_FROM: z.string().min(3),
  WEB_ADMIN_URL: z.string().url(),
  /** The online store, for links in order emails (ADR-039). */
  STOREFRONT_URL: z.string().url().default('http://localhost:3220'),
  TOKEN_SECRET: z.string().min(32),
  /** How often the relay looks for new outbox events. */
  RELAY_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  /** Voyage AI embeddings for knowledge search (D-7). Unset: chunks are not embedded. */
  VOYAGE_API_KEY: z.string().optional(),
  VOYAGE_MODEL: z.enum(['voyage-3.5', 'voyage-3.5-lite']).default('voyage-3.5'),
  /** How often the embedder looks for chunks to embed. */
  EMBED_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  /** Object storage, for deleting AI photos past their retention (ADR-033). Unset: none are deleted. */
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3).default('abos-dev'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** Push notifications to the customer app through Expo (ADR-036). Unset: in-app list only. */
  PUSH_PROVIDER: z.enum(['expo']).optional(),
  /** Expo access token, when the Expo project requires one for push. */
  EXPO_ACCESS_TOKEN: z.string().optional(),
  /** How often due customer reminders are sent. */
  REMINDER_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  /** Opens shops' PayMongo keys to check checkouts before an order expires. Unset: MFA_ENCRYPTION_KEY. */
  GATEWAY_ENCRYPTION_KEY: z.string().min(40).optional(),
  MFA_ENCRYPTION_KEY: z.string().min(40).optional(),
  PAYMONGO_API_BASE: z.string().url().default('https://api.paymongo.com'),
  /** How often unpaid orders past their hold are expired. */
  ORDER_EXPIRY_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  /** How often the worker looks for new notifications to push (Milestone 11c). */
  PUSH_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  /** How often devices are checked for missing data (Milestone 12a). */
  IOT_FRESHNESS_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  /** Raw device readings are kept this many days; hourly rollups TELEMETRY_HOURLY_DAYS; daily ones always. */
  TELEMETRY_RAW_DAYS: z.coerce.number().int().min(7).default(90),
  TELEMETRY_HOURLY_DAYS: z.coerce.number().int().min(7).default(730),
  /** How often expired AI photos and assistant threads are deleted. */
  PHOTO_PURGE_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1000),
});

export type WorkerConfig = z.infer<typeof schema>;

export function loadWorkerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return parsed.data;
}
