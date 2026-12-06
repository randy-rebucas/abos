import {
  MAINTENANCE_TASKS,
  type MaintenanceTask,
  nextReminderDue,
  REMINDER_KINDS,
  type ReminderKind,
} from '@abos/contracts';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';

/** One push message to one device (Expo push format). */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
}
/** Per message: ok, or an error such as DeviceNotRegistered. */
export interface PushResult {
  ok: boolean;
  error?: string;
}
export interface PushSender {
  send(messages: PushMessage[]): Promise<PushResult[]>;
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/** Expo's push service (ADR-036). Only used when PUSH_PROVIDER=expo. */
export class ExpoPushSender implements PushSender {
  constructor(
    private readonly accessToken?: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(messages: PushMessage[]): Promise<PushResult[]> {
    const out: PushResult[] = [];
    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      const res = await this.fetchFn(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: JSON.stringify(chunk.map((m) => ({ ...m, sound: 'default' }))),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Expo push answered ${res.status}`);
      const json = (await res.json()) as { data?: { status: string; details?: { error?: string } }[] };
      for (let j = 0; j < chunk.length; j++) {
        const t = json.data?.[j];
        out.push(t?.status === 'ok' ? { ok: true } : { ok: false, error: t?.details?.error ?? 'unknown' });
      }
    }
    return out;
  }
}

type DueRow = {
  id: string;
  user_id: string;
  kind: ReminderKind;
  title: string;
  task: MaintenanceTask | null;
  aquarium_id: string | null;
  aquarium_name: string | null;
  every_days: number;
  times: string[];
  starts_on: string;
  time_zone: string;
  next_due_at: string;
  tokens: string[];
};

/** The text of a reminder's notification. */
export function reminderMessage(r: Pick<DueRow, 'kind' | 'title' | 'task' | 'aquarium_name'>): {
  title: string;
  body: string;
} {
  const what = r.kind === 'maintenance' && r.task ? MAINTENANCE_TASKS[r.task] : REMINDER_KINDS[r.kind];
  return {
    title: r.title,
    body: r.aquarium_name ? `${what} for ${r.aquarium_name}` : `${what} is due`,
  };
}

const BATCH = 200;

/**
 * Sends the reminders that are due (ADR-036): each becomes an in-app notification and moves to its
 * next time in one database call, so a reminder fires once even if two rounds overlap; then, when a
 * push provider is configured, it goes to the owner's devices. Devices Expo no longer knows are
 * switched off. Returns the number of reminders sent.
 */
export async function fireRemindersOnce(
  db: Database,
  push: PushSender | null,
  now = new Date(),
): Promise<number> {
  const due = await db.execute<DueRow>(sql`
    select id, user_id, kind, title, task, aquarium_id, aquarium_name, every_days, times,
           starts_on::text as starts_on, time_zone, next_due_at, tokens
    from app_customer_reminders_due(${BATCH})`);
  let fired = 0;
  const messages: PushMessage[] = [];
  for (const r of due) {
    const next = nextReminderDue(
      { everyDays: r.every_days, times: r.times, startsOn: r.starts_on, timeZone: r.time_zone },
      now,
    );
    const msg = reminderMessage(r);
    const data: Record<string, string> = { reminderId: r.id };
    if (r.aquarium_id) data.aquariumId = r.aquarium_id;
    const rows = await db.execute<{ id: string | null }>(sql`
      select app_customer_reminder_fire(${r.id}::uuid, ${new Date(r.next_due_at).toISOString()}::timestamptz,
        ${next.toISOString()}::timestamptz, ${msg.title}, ${msg.body}, ${JSON.stringify(data)}::jsonb) as id`);
    const notificationId = rows[0]?.id;
    if (!notificationId) continue;
    fired++;
    for (const token of r.tokens)
      messages.push({ to: token, title: msg.title, body: msg.body, data: { ...data, notificationId } });
  }
  if (push && messages.length > 0) {
    const results = await push.send(messages);
    for (let i = 0; i < results.length; i++)
      if (results[i]?.error === 'DeviceNotRegistered')
        await db.execute(sql`select app_push_device_disable(${messages[i]!.to})`);
  }
  return fired;
}

/**
 * Sends other in-app notifications (orders, quotations, reports, links) to the owner's devices
 * (Milestone 11c). Each is claimed once by the database, so overlapping rounds never send twice; a
 * notification whose owner has no device is simply marked. Returns how many were claimed.
 */
export async function pushNotificationsOnce(db: Database, push: PushSender): Promise<number> {
  const rows = await db.execute<{
    id: string;
    title: string;
    body: string;
    data: Record<string, unknown>;
    tokens: string[];
  }>(sql`select id, title, body, data, tokens from app_notifications_push_claim(${BATCH})`);
  const messages: PushMessage[] = [];
  for (const r of rows) {
    const data: Record<string, string> = { notificationId: r.id };
    for (const [k, v] of Object.entries(r.data ?? {})) if (typeof v === 'string') data[k] = v;
    for (const token of r.tokens) messages.push({ to: token, title: r.title, body: r.body, data });
  }
  if (messages.length > 0) {
    const results = await push.send(messages);
    for (let i = 0; i < results.length; i++)
      if (results[i]?.error === 'DeviceNotRegistered')
        await db.execute(sql`select app_push_device_disable(${messages[i]!.to})`);
  }
  return rows.length;
}

/** Deletes notifications older than 90 days. */
export async function purgeNotificationsOnce(db: Database): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`select app_user_notifications_purge(1000) as n`);
  return Number(rows[0]?.n ?? 0);
}
