import { hostname } from 'node:os';
import { createDatabase } from '@abos/database';
import mqtt from 'mqtt';
import { loadGatewayConfig } from './config.js';
import { createHookServer } from './hooks.js';
import { handleMessage } from './ingest.js';

/**
 * The ABOS device gateway (ADR-002, ADR-041): answers EMQX's login and topic checks, and reads every
 * device's telemetry and status messages from a shared subscription into the database.
 */
const config = loadGatewayConfig();
const { db, close } = createDatabase(config.DATABASE_URL, { max: 8 });
const log = (m: string) => console.log(`[gateway] ${m}`);

const hooks = createHookServer({
  db,
  secret: config.MQTT_HOOK_SECRET,
  gatewayUsername: config.MQTT_GATEWAY_USERNAME,
  gatewayPassword: config.MQTT_GATEWAY_PASSWORD,
  log,
});
hooks.listen(config.MQTT_HOOK_PORT, config.MQTT_HOOK_HOST, () =>
  log(`Hook server on ${config.MQTT_HOOK_HOST}:${config.MQTT_HOOK_PORT}.`),
);

const client = mqtt.connect(config.MQTT_URL, {
  clientId: `abos-gateway-${hostname()}-${process.pid}`,
  username: config.MQTT_GATEWAY_USERNAME,
  password: config.MQTT_GATEWAY_PASSWORD,
  clean: true,
  reconnectPeriod: 5000,
  protocolVersion: 5,
});

client.on('connect', () => {
  const group = `$share/${config.MQTT_SHARE_GROUP}`;
  client.subscribe(
    [`${group}/abos/+/devices/+/telemetry`, `${group}/abos/+/devices/+/status`],
    { qos: 1 },
    (err) => (err ? log(`Subscribe failed: ${err.message}`) : log(`Connected to ${config.MQTT_URL}.`)),
  );
});
// A refused login (for example while EMQX cannot reach the hook server yet) ends mqtt.js's own retries.
let retry: NodeJS.Timeout | undefined;
client.on('error', (err) => {
  log(`MQTT error: ${err.message}`);
  if (!client.connected && !client.reconnecting && !client.disconnecting && !retry)
    retry = setTimeout(() => {
      retry = undefined;
      if (!client.connected && !client.reconnecting) client.reconnect();
    }, 5000);
});
client.on('offline', () => log('MQTT offline; retrying.'));

client.on('message', (topic, payload) => {
  handleMessage(db, topic, payload)
    .then((outcome) => {
      if (outcome.kind === 'refused') log(`Refused a message on ${topic.slice(0, 200)}: ${outcome.reason}.`);
      else if (outcome.kind === 'telemetry' && outcome.rejected.length > 0)
        log(
          `Device ${outcome.deviceId}: ${outcome.accepted} stored, refused ${outcome.rejected
            .map((r) => `${r.metric} (${r.reason})`)
            .join(', ')}.`,
        );
    })
    .catch((err: unknown) =>
      log(`Message on ${topic.slice(0, 200)} failed: ${err instanceof Error ? err.message : err}`),
    );
});

async function shutdown() {
  clearTimeout(retry);
  client.end();
  hooks.close();
  await close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
