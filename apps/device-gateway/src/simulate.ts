import { parseArgs } from 'node:util';
import { type CommandAck, type CommandMessage, commandMessage, deviceTopic } from '@abos/contracts';
import mqtt from 'mqtt';

/**
 * A development tool that acts as one device with a real credential (no fake sign-in): it sends
 * readings over MQTT through EMQX, or over HTTP to the API, so the pipeline can be tried without
 * hardware. Values start at `--set metric=value` and move by `--drift metric=delta` each message.
 *
 *   pnpm --filter @abos/device-gateway simulate -- --tenant <id> --device <id> --secret <secret> \
 *     --set temperature=25.5 --set ph=7.1 --drift temperature=0.4 --every 10 --count 20
 *   ... --http http://127.0.0.1:4200/api/v1   (HTTP instead of MQTT; --tenant not needed)
 *
 * Commands (Milestone 12b): `--output light-1 --output feeder-1` names the outputs it has (their keys in
 * ABOS); it reports them in its status and answers every command it gets (MQTT: on its commands topic;
 * HTTP: polling every 2 s). `--override light-1` reports that output as under a manual switch and
 * rejects commands for it; `--reject` rejects every command; `--silent` answers none (to see expiry).
 */
const { values } = parseArgs({
  options: {
    tenant: { type: 'string' },
    device: { type: 'string' },
    secret: { type: 'string' },
    url: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://127.0.0.1:57883' },
    http: { type: 'string' },
    set: { type: 'string', multiple: true, default: [] },
    drift: { type: 'string', multiple: true, default: [] },
    every: { type: 'string', default: '10' },
    count: { type: 'string', default: '0' },
    firmware: { type: 'string', default: 'sim-1.0.0' },
    output: { type: 'string', multiple: true, default: [] },
    override: { type: 'string', multiple: true, default: [] },
    reject: { type: 'boolean', default: false },
    silent: { type: 'boolean', default: false },
  },
});

function pairs(list: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of list) {
    const [k, v] = p.split('=');
    if (!k || v === undefined || !Number.isFinite(Number(v)))
      throw new Error(`Expected metric=number, got "${p}"`);
    out.set(k, Number(v));
  }
  return out;
}

const device = values.device;
const secret = values.secret;
if (!device || !secret)
  throw new Error('--device and --secret are required (issue a credential in web-admin).');
const current = pairs(values.set);
if (current.size === 0) current.set('temperature', 25);
const drift = pairs(values.drift);
const everyMs = Math.max(1, Number(values.every)) * 1000;
const count = Number(values.count);

function nextMessage() {
  const out: Record<string, number> = {};
  for (const [k, v] of current) {
    const next = v + (drift.get(k) ?? 0);
    current.set(k, next);
    out[k] = k === 'leak' ? (next >= 0.5 ? 1 : 0) : Math.round(next * 1000) / 1000;
  }
  return { at: new Date().toISOString(), values: out };
}

// Output state as the device sees it, reported in every status message.
const outputs = new Map<string, { on: boolean; brightness?: number; override?: boolean }>();
for (const key of values.output) outputs.set(key, { on: false });
for (const key of values.override)
  outputs.set(key, { ...(outputs.get(key) ?? { on: false }), override: true });
let configVersion = 0;

function statusMessage(online: boolean) {
  return {
    online,
    firmware: values.firmware,
    ...(outputs.size > 0 ? { outputs: Object.fromEntries(outputs), configVersion } : {}),
  };
}

/** Acts on one command the way a device would; returns its answer, or null to stay silent. */
function act(raw: unknown): CommandAck | null {
  const parsed = commandMessage.safeParse(raw);
  if (!parsed.success) {
    console.error('ignored a malformed command');
    return null;
  }
  const c: CommandMessage = parsed.data;
  console.log(`command ${c.id}: ${c.kind} ${c.output ?? ''} ${JSON.stringify(c.params)}`);
  if (values.silent) return null;
  if (Date.parse(c.expiresAt) < Date.now()) return { id: c.id, result: 'rejected', reason: 'expired' };
  if (values.reject) return { id: c.id, result: 'rejected', reason: 'simulator --reject' };
  if (c.kind === 'config.apply') {
    configVersion = Number(c.params.version) || configVersion;
    return { id: c.id, result: 'done' };
  }
  const out = c.output ? outputs.get(c.output) : undefined;
  if (!c.output || !out) return { id: c.id, result: 'rejected', reason: 'unknown output' };
  if (out.override) return { id: c.id, result: 'rejected', reason: 'manual override' };
  if (c.kind === 'feeder.dispense') {
    console.log(`  dispensed ${String(c.params.portions)} portion(s)`);
    return { id: c.id, result: 'done' };
  }
  out.on = c.params.on === true;
  if (c.kind === 'light.set' && typeof c.params.brightness === 'number') out.brightness = c.params.brightness;
  return {
    id: c.id,
    result: 'done',
    state: { on: out.on, ...(out.brightness !== undefined ? { brightness: out.brightness } : {}) },
  };
}

let sent = 0;
async function run(send: (body: string) => Promise<void>, done: () => void) {
  const tick = async () => {
    const body = JSON.stringify(nextMessage());
    try {
      await send(body);
      console.log(`sent ${body}`);
    } catch (err) {
      console.error(`failed: ${err instanceof Error ? err.message : err}`);
    }
    sent += 1;
    if (count > 0 && sent >= count) return done();
    setTimeout(() => void tick(), everyMs);
  };
  await tick();
}

if (values.http) {
  const url = `${values.http.replace(/\/$/, '')}/devices/${device}/telemetry`;
  const auth = `Basic ${Buffer.from(`${device}:${secret}`).toString('base64')}`;
  const base = `${values.http.replace(/\/$/, '')}/devices/${device}`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: auth },
      body: JSON.stringify(body),
    });
  void post('/status', statusMessage(true)).then((r) => console.log(`status → ${r.status}`));
  if (outputs.size > 0) {
    const pollCommands = async () => {
      try {
        const res = await fetch(`${base}/commands/pending`, { headers: { authorization: auth } });
        if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
        const { items } = (await res.json()) as { items: unknown[] };
        for (const item of items) {
          const ack = act(item);
          if (!ack) continue;
          const { id, ...rest } = ack;
          const r = await post(`/commands/${id}/ack`, rest);
          console.log(`  ack ${ack.result} → ${await r.text()}`);
        }
        if (items.length > 0) await post('/status', statusMessage(true));
      } catch (err) {
        console.error(`command poll failed: ${err instanceof Error ? err.message : err}`);
      }
      setTimeout(() => void pollCommands(), 2000);
    };
    void pollCommands();
  }
  void run(
    async (body) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: auth },
        body,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${res.status} ${text}`);
      console.log(`  → ${text}`);
    },
    () => (outputs.size > 0 ? undefined : process.exit(0)),
  );
} else {
  if (!values.tenant) throw new Error('--tenant is required for MQTT (it is part of the topic).');
  const statusTopic = deviceTopic(values.tenant, device, 'status');
  const client = mqtt.connect(values.url, {
    clientId: device,
    username: device,
    password: secret,
    protocolVersion: 5,
    will: {
      topic: statusTopic,
      payload: Buffer.from(JSON.stringify({ online: false })),
      qos: 1,
      retain: false,
    },
  });
  client.on('error', (err) => console.error(`MQTT error: ${err.message}`));
  client.on('message', (_topic, payload) => {
    let body: unknown;
    try {
      body = JSON.parse(payload.toString('utf8'));
    } catch {
      return console.error('ignored a command that is not JSON');
    }
    const ack = act(body);
    if (!ack) return;
    client.publish(deviceTopic(values.tenant!, device, 'commands/ack'), JSON.stringify(ack), { qos: 1 });
    client.publish(statusTopic, JSON.stringify(statusMessage(true)), { qos: 1 });
    console.log(`  ack ${ack.result}`);
  });
  client.once('connect', () => {
    console.log(`connected to ${values.url}`);
    client.publish(statusTopic, JSON.stringify(statusMessage(true)), { qos: 1 });
    if (outputs.size > 0) client.subscribe(deviceTopic(values.tenant!, device, 'commands'), { qos: 1 });
    void run(
      (body) =>
        new Promise((resolve, reject) =>
          client.publish(deviceTopic(values.tenant!, device, 'telemetry'), body, { qos: 1 }, (err) =>
            err ? reject(err) : resolve(),
          ),
        ),
      () => (outputs.size > 0 ? undefined : client.end(false, {}, () => process.exit(0))),
    );
  });
}
