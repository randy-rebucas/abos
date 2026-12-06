import { COMMAND_ACK_SECONDS, type CommandMessage, deviceTopic } from '@abos/contracts';
import { type Database, withAnonymous } from '@abos/database';
import { sql } from 'drizzle-orm';

/** What the publisher needs from an MQTT client (mqtt.js fits; tests pass a fake). */
export interface Publisher {
  connected: boolean;
  publish(topic: string, message: string, options: { qos: 1 }, callback: (error?: Error) => void): unknown;
}

/**
 * Hands pending commands for MQTT devices to the broker (Milestone 12b, ADR-042). Each command is
 * claimed once (app_device_commands_claim marks it sent) and published with QoS 1 to the device's own
 * `…/commands` topic; the device answers on `…/commands/ack`, which handleMessage stores. A command
 * whose publish fails is left as sent and fails when no answer arrives (app_device_commands_expire).
 * Returns how many were published.
 */
export async function publishPending(
  db: Database,
  client: Publisher,
  log: (message: string) => void = () => undefined,
): Promise<number> {
  if (!client.connected) return 0;
  const rows = await withAnonymous(db, (tx) =>
    tx.execute<{
      id: string;
      tenant_id: string;
      device_id: string;
      output: string | null;
      kind: CommandMessage['kind'];
      params: Record<string, unknown>;
      expires_at: string;
    }>(sql`select * from app_device_commands_claim(50)`),
  );
  for (const r of rows) {
    const message: CommandMessage = {
      id: r.id,
      kind: r.kind,
      output: r.output,
      params: r.params,
      expiresAt: new Date(r.expires_at).toISOString(),
    };
    await new Promise<void>((resolve) =>
      client.publish(
        deviceTopic(r.tenant_id, r.device_id, 'commands'),
        JSON.stringify(message),
        { qos: 1 },
        (err) => {
          if (err) log(`Publishing command ${r.id} failed: ${err.message}`);
          resolve();
        },
      ),
    );
  }
  return rows.length;
}

/** Fails sent commands with no answer and expires ones never sent (also run by the worker). */
export async function expireCommands(db: Database): Promise<number> {
  const rows = await withAnonymous(db, (tx) =>
    tx.execute<{ n: number }>(sql`select app_device_commands_expire(${COMMAND_ACK_SECONDS}) as n`),
  );
  return rows[0]!.n;
}
