import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  SMTP_URL: z.string().url(),
  MAIL_FROM: z.string().min(3),
  WEB_ADMIN_URL: z.string().url(),
  TOKEN_SECRET: z.string().min(32),
  /** How often the relay looks for new outbox events. */
  RELAY_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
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
