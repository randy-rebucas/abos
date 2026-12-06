import { parseArgs } from 'node:util';
import { deviceTopic } from '@abos/contracts';
import mqtt from 'mqtt';

/**
 * A development tool that acts as one device with a real credential (no fake sign-in): it sends
 * readings over MQTT through EMQX, or over HTTP to the API, so the pipeline can be tried without
 * hardware. Values start at `--set metric=value` and move by `--drift metric=delta` each message.
 *
 *   pnpm --filter @abos/device-gateway simulate -- --tenant <id> --device <id> --secret <secret> \
 *     --set temperature=25.5 --set ph=7.1 --drift temperature=0.4 --every 10 --count 20
 *   ... --http http://127.0.0.1:4200/api/v1   (HTTP instead of MQTT; --tenant not needed)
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
    () => process.exit(0),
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
  client.once('connect', () => {
    console.log(`connected to ${values.url}`);
    client.publish(statusTopic, JSON.stringify({ online: true, firmware: values.firmware }), { qos: 1 });
    void run(
      (body) =>
        new Promise((resolve, reject) =>
          client.publish(deviceTopic(values.tenant!, device, 'telemetry'), body, { qos: 1 }, (err) =>
            err ? reject(err) : resolve(),
          ),
        ),
      () => client.end(false, {}, () => process.exit(0)),
    );
  });
}
