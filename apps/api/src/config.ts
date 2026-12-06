import { z } from 'zod';

const secret = z.string().min(32, 'must be at least 32 characters');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4200),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  WEB_ADMIN_URL: z.string().url().default('http://localhost:3210'),
  /** The public storefront site (Milestone 11b): PayMongo sends buyers back to it after paying. */
  STOREFRONT_URL: z.string().url().default('http://localhost:3220'),
  /**
   * The API's address as PayMongo can reach it, for example https://api.example.com/api/v1. Unset:
   * no webhook is registered and payments are confirmed when the buyer returns and by the worker.
   */
  PUBLIC_API_URL: z.string().url().optional(),
  /**
   * Where devices reach the MQTT broker (Milestone 12a), shown on a device's connection details, for
   * example mqtts://iot.example.com:8883. Unset: no MQTT address is shown.
   */
  MQTT_PUBLIC_URL: z.string().url().optional(),
  /** Encrypts shops' gateway keys (base64, 32 bytes). Unset: MFA_ENCRYPTION_KEY is used. */
  GATEWAY_ENCRYPTION_KEY: z.string().min(40).optional(),
  /** PayMongo's API address (tests and sandboxes); default https://api.paymongo.com. */
  PAYMONGO_API_BASE: z.string().url().optional(),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3210')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  JWT_SECRET: secret,
  TOKEN_SECRET: secret,
  MFA_ENCRYPTION_KEY: z.string().min(40),
  /** Multiplies every rate limit; tests raise it so they are not throttled. */
  RATE_LIMIT_MULTIPLIER: z.coerce.number().positive().default(1),
  /** S3-compatible object storage (product images). Unset: image routes answer provider_not_configured. */
  S3_ENDPOINT: z.string().url().optional(),
  /** Endpoint browsers use for signed image links, when it differs from S3_ENDPOINT. */
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3).default('abos-dev'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /**
   * First-run setup code for the first super admin. Required in production; in development the API
   * makes one and prints it at start-up while setup is needed.
   */
  SETUP_TOKEN: z.string().min(12, 'must be at least 12 characters').optional(),
  /** Claude (D-7). Unset: AI features answer provider_not_configured. */
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_BASE_URL: z.string().url().optional(),
  /** Voyage AI embeddings (D-7). Unset: knowledge search is by words only. */
  VOYAGE_API_KEY: z.string().optional(),
  VOYAGE_MODEL: z.enum(['voyage-3.5', 'voyage-3.5-lite']).default('voyage-3.5'),
  /** Push notifications to the customer app (ADR-036). Unset: notifications stay in the in-app list. */
  PUSH_PROVIDER: z.enum(['expo']).optional(),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
});

export type AppConfig = z.infer<typeof schema> & { cookieSecure: boolean };

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  return { ...c, cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === 'production' };
}
