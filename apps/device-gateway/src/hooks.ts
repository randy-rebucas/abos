import { createServer, type IncomingMessage, type Server } from 'node:http';
import { deviceTopic, uuid } from '@abos/contracts';
import { type Database, withAnonymous } from '@abos/database';
import { hashToken, safeEqual } from '@abos/security';
import { sql } from 'drizzle-orm';

export interface HookOptions {
  db: Database;
  secret: string;
  gatewayUsername: string;
  gatewayPassword: string;
  log?: (message: string) => void;
}

type Verdict = { result: 'allow' | 'deny'; is_superuser?: boolean };

/**
 * EMQX asks this server about every login (POST /mqtt/auth) and every publish or subscribe
 * (POST /mqtt/authz), so device credentials and topic rules live in ABOS, not in the broker (D-6).
 *
 * - The gateway's own login is the only superuser.
 * - A device signs in with its id as both client id and user name, and its secret as the password
 *   (checked as a hash by app_device_authenticate: active credential, active device, active business
 *   with the iot plan feature).
 * - A device may publish only to its own telemetry, status and commands/ack topics, and subscribe only
 *   to its own commands topic (Milestone 12b), so it cannot impersonate another device (spec §17).
 */
export function createHookServer(opts: HookOptions): Server {
  const log = opts.log ?? (() => undefined);
  return createServer((req, res) => {
    const reply = (status: number, body: Verdict | { error: string }) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return reply(200, { result: 'allow' });
    if (req.method !== 'POST' || (req.url !== '/mqtt/auth' && req.url !== '/mqtt/authz'))
      return reply(404, { error: 'not_found' });
    const given = req.headers['x-hook-secret'];
    if (typeof given !== 'string' || !safeEqual(given, opts.secret))
      return reply(401, { error: 'unauthorized' });
    readJson(req)
      .then(async (body) => {
        const verdict =
          req.url === '/mqtt/auth'
            ? await authenticate(opts, body, log)
            : await authorize(opts.db, body, log);
        reply(200, verdict);
      })
      .catch((err: unknown) => {
        log(`Hook error: ${err instanceof Error ? err.message : String(err)}`);
        reply(200, { result: 'deny' });
      });
  });
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export async function authenticate(
  opts: Pick<HookOptions, 'db' | 'gatewayUsername' | 'gatewayPassword'>,
  body: Record<string, unknown>,
  log: (message: string) => void = () => undefined,
): Promise<Verdict> {
  const username = str(body.username);
  const password = str(body.password);
  const clientId = str(body.clientid);
  if (username === opts.gatewayUsername)
    return safeEqual(password, opts.gatewayPassword)
      ? { result: 'allow', is_superuser: true }
      : { result: 'deny' };
  if (
    !uuid.safeParse(username).success ||
    clientId !== username ||
    password.length < 16 ||
    password.length > 200
  ) {
    log(`Refused sign-in for user "${username.slice(0, 40)}" (client "${clientId.slice(0, 40)}").`);
    return { result: 'deny' };
  }
  const tenant = await withAnonymous(opts.db, async (tx) => {
    const rows = await tx.execute<{ tenant: string | null }>(
      sql`select app_device_authenticate(${username}::uuid, ${hashToken(password)}) as tenant`,
    );
    return rows[0]?.tenant ?? null;
  });
  if (!tenant) {
    log(`Refused sign-in for device ${username}.`);
    return { result: 'deny' };
  }
  return { result: 'allow', is_superuser: false };
}

export async function authorize(
  db: Database,
  body: Record<string, unknown>,
  log: (message: string) => void = () => undefined,
): Promise<Verdict> {
  const username = str(body.username);
  const topic = str(body.topic);
  const action = str(body.action);
  if (!uuid.safeParse(username).success) return { result: 'deny' };
  const tenant = await withAnonymous(db, async (tx) => {
    const rows = await tx.execute<{ tenant: string | null }>(
      sql`select app_device_access(${username}::uuid) as tenant`,
    );
    return rows[0]?.tenant ?? null;
  });
  if (!tenant) return { result: 'deny' };
  const allowed =
    action === 'publish'
      ? topic === deviceTopic(tenant, username, 'telemetry') ||
        topic === deviceTopic(tenant, username, 'status') ||
        topic === deviceTopic(tenant, username, 'commands/ack')
      : action === 'subscribe' && topic === deviceTopic(tenant, username, 'commands');
  if (!allowed) log(`Refused ${action} on "${topic.slice(0, 200)}" for device ${username}.`);
  return { result: allowed ? 'allow' : 'deny' };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 16 * 1024) throw new Error('hook body too large');
    chunks.push(chunk as Buffer);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}
