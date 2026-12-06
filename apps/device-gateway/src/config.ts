import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  /** The broker the gateway reads devices' messages from (EMQX, D-6). */
  MQTT_URL: z.string().url().default('mqtt://127.0.0.1:57883'),
  /** The gateway's own broker login. The hook server lets only this pair in as a superuser. */
  MQTT_GATEWAY_USERNAME: z.string().min(3).default('abos-gateway'),
  MQTT_GATEWAY_PASSWORD: z.string().min(24, 'must be at least 24 characters'),
  /** EMQX calls the hook server to check every login and topic. */
  MQTT_HOOK_HOST: z.string().default('0.0.0.0'),
  MQTT_HOOK_PORT: z.coerce.number().int().default(57710),
  /** EMQX sends it in the x-hook-secret header; anything else is refused. */
  MQTT_HOOK_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Shared subscription group, so several gateways split the messages between them. */
  MQTT_SHARE_GROUP: z.string().min(1).default('abos-gateway'),
});

export type GatewayConfig = z.infer<typeof schema>;

export function loadGatewayConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return parsed.data;
}
