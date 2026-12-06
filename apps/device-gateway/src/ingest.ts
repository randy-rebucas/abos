import {
  commandAck,
  DEVICE_TOPIC,
  deviceStatusMessage,
  normalizeTelemetry,
  type RejectReason,
  telemetryMessage,
} from '@abos/contracts';
import { type Database, withAnonymous } from '@abos/database';
import { sql } from 'drizzle-orm';

/** Messages bigger than this are refused unread. */
export const MAX_MESSAGE_BYTES = 64 * 1024;

export type MessageOutcome =
  | {
      kind: 'telemetry';
      deviceId: string;
      accepted: number;
      rejected: { metric: string; reason: RejectReason }[];
    }
  | { kind: 'status'; deviceId: string }
  | { kind: 'ack'; deviceId: string; commandId: string; status: string }
  | { kind: 'refused'; reason: 'topic' | 'device' | 'size' | 'invalid_message' };

/**
 * One MQTT message from a device (spec §12 device architecture: authentication, validation, database,
 * rules). The broker already checked the device's login and that it publishes only under its own
 * topic; this checks again that the topic's business is the device's, validates the message with the
 * same rules as HTTP ingest (normalizeTelemetry), and stores it through app_device_ingest, which also
 * runs the alert rules. Nothing here trusts the payload before the schema has checked it.
 */
export async function handleMessage(
  db: Database,
  topic: string,
  payload: Buffer,
  receivedAt = new Date(),
): Promise<MessageOutcome> {
  const m = DEVICE_TOPIC.exec(topic);
  if (!m) return { kind: 'refused', reason: 'topic' };
  const [, tenantId, deviceId, kind] = m as unknown as [
    string,
    string,
    string,
    'telemetry' | 'status' | 'commands/ack',
  ];
  if (payload.length > MAX_MESSAGE_BYTES) return { kind: 'refused', reason: 'size' };

  return withAnonymous(db, async (tx) => {
    const live = await tx.execute<{ tenant: string | null }>(
      sql`select app_device_access(${deviceId}::uuid) as tenant`,
    );
    if (live[0]?.tenant !== tenantId) return { kind: 'refused', reason: 'device' } as const;

    let body: unknown;
    try {
      body = JSON.parse(payload.toString('utf8'));
    } catch {
      body = undefined;
    }

    if (kind === 'commands/ack') {
      const parsed = commandAck.safeParse(body);
      if (!parsed.success) return { kind: 'refused', reason: 'invalid_message' } as const;
      const rows = await tx.execute<{ status: string }>(sql`
        select app_device_command_ack(${deviceId}::uuid, ${parsed.data.id}::uuid,
          ${JSON.stringify(parsed.data)}::jsonb) as status`);
      return { kind: 'ack', deviceId, commandId: parsed.data.id, status: rows[0]!.status } as const;
    }

    if (kind === 'status') {
      const parsed = deviceStatusMessage.safeParse(body);
      if (!parsed.success) return { kind: 'refused', reason: 'invalid_message' } as const;
      await tx.execute(
        sql`select app_device_report_status(${deviceId}::uuid, ${JSON.stringify(parsed.data)}::jsonb)`,
      );
      return { kind: 'status', deviceId } as const;
    }

    const parsed = telemetryMessage.safeParse(body);
    if (!parsed.success) {
      await tx.execute(sql`
        select app_device_ingest(${deviceId}::uuid, '[]'::jsonb,
          ${JSON.stringify([{ metric: null, reason: 'invalid_message' }])}::jsonb)`);
      return { kind: 'refused', reason: 'invalid_message' } as const;
    }
    const { accepted, rejected } = normalizeTelemetry(parsed.data, receivedAt);
    const rows = await tx.execute<{ r: { accepted: number } }>(sql`
      select app_device_ingest(${deviceId}::uuid, ${JSON.stringify(accepted)}::jsonb,
        ${JSON.stringify(rejected.filter((r) => r.reason !== 'duplicate'))}::jsonb) as r`);
    return { kind: 'telemetry', deviceId, accepted: rows[0]!.r.accepted, rejected } as const;
  });
}
