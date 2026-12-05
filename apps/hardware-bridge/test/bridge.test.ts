import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAIRING_TTL_MS, sign } from '../src/auth.js';
import { type BridgeConfig, ConfigStore, emptyConfig } from '../src/config.js';
import { type Bridge, createBridge } from '../src/server.js';
import { DRAWER_KICK } from '../src/transports.js';

const ORIGIN = 'https://till.example.test';
let clock = Date.now();
let bridge: Bridge;
let base: string;
let printer: Server;
let received: Buffer[] = [];
let dir: string;
let store: ConfigStore;

beforeAll(async () => {
  // A network printer: a raw TCP port that collects what it is sent.
  printer = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => received.push(Buffer.concat(chunks)));
  });
  await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
  const printerPort = (printer.address() as { port: number }).port;

  dir = await mkdtemp(join(tmpdir(), 'abos-bridge-'));
  store = new ConfigStore(join(dir, 'config.json'));
  const config: BridgeConfig = {
    ...emptyConfig(),
    allowedOrigins: [ORIGIN],
    printers: {
      receipt: { transport: { kind: 'tcp', host: '127.0.0.1', port: printerPort }, drawer: true },
      labels: { transport: { kind: 'file', path: join(dir, 'labels.bin') }, drawer: false },
    },
  };
  await store.save(config);
  bridge = createBridge(await store.load(), store, { now: () => clock });
  base = `http://127.0.0.1:${await bridge.listen(0)}`;
});
afterAll(async () => {
  await bridge.close();
  await new Promise((r) => printer.close(r));
  await rm(dir, { recursive: true, force: true });
});

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  });
}

function signed(
  client: { clientId: string; secret: string },
  path: string,
  body: unknown,
  over: Partial<Record<string, string>> = {},
) {
  const raw = JSON.stringify(body);
  const timestamp = over.timestamp ?? String(clock);
  const nonce = over.nonce ?? randomUUID();
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: ORIGIN,
      'X-Bridge-Client': client.clientId,
      'X-Bridge-Timestamp': timestamp,
      'X-Bridge-Nonce': nonce,
      'X-Bridge-Signature': over.signature ?? sign(client.secret, timestamp, nonce, raw),
    },
    body: raw,
  });
}

async function waitFor(n: number) {
  for (let i = 0; i < 50 && received.length < n; i++) await new Promise((r) => setTimeout(r, 20));
}

describe('hardware bridge', () => {
  let client: { clientId: string; secret: string };

  it('answers browsers only from allowed sites, with Private Network Access', async () => {
    const pre = await fetch(`${base}/print`, {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Private-Network': 'true' },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(pre.headers.get('access-control-allow-private-network')).toBe('true');

    const other = await fetch(`${base}/status`, { headers: { Origin: 'https://evil.example.test' } });
    expect(other.status).toBe(403);
    const status = (await (await fetch(`${base}/status`, { headers: { Origin: ORIGIN } })).json()) as {
      printers: unknown;
    };
    expect(status).toMatchObject({ name: 'abos-hardware-bridge', paired: false });
    expect(status.printers).toEqual([
      { name: 'receipt', drawer: true },
      { name: 'labels', drawer: false },
    ]);
  });

  it('pairs with a code shown on this computer, once, within five minutes', async () => {
    expect((await post('/pair', { code: '000000', name: 'Till 1' })).status).toBe(403);
    const code = bridge.pairing.issue();
    const wrong = code === '123456' ? '654321' : '123456';
    expect((await post('/pair', { code: wrong, name: 'Till 1' })).status).toBe(403);
    const ok = await post('/pair', { code, name: 'Till 1' });
    expect(ok.status).toBe(201);
    client = (await ok.json()) as typeof client;
    expect(client.secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await post('/pair', { code, name: 'Till 2' })).status).toBe(403);

    const late = bridge.pairing.issue();
    clock += PAIRING_TTL_MS + 1;
    expect((await post('/pair', { code: late, name: 'Till 2' })).status).toBe(403);

    // Too many wrong tries kill the code.
    const tried = bridge.pairing.issue();
    for (let i = 0; i < 5; i++)
      await post('/pair', { code: tried === '111111' ? '222222' : '111111', name: 'x' });
    expect((await post('/pair', { code: tried, name: 'Till 3' })).status).toBe(403);

    // The pairing is kept in the configuration file.
    const saved = JSON.parse(await readFile(store.path, 'utf8'));
    expect(saved.clients).toHaveLength(1);
  });

  it('prints signed jobs to a network printer and opens the drawer', async () => {
    received = [];
    const bytes = Buffer.from('\x1b@Hello till\n\x1dV\x00', 'latin1');
    const res = await signed(client, '/print', { printer: 'receipt', data: bytes.toString('base64') });
    expect(res.status).toBe(200);
    await waitFor(1);
    expect(received[0]).toEqual(bytes);

    expect((await signed(client, '/drawer', { printer: 'receipt' })).status).toBe(200);
    await waitFor(2);
    expect(received[1]).toEqual(DRAWER_KICK);
    expect((await signed(client, '/drawer', { printer: 'labels' })).status).toBe(400);

    expect((await signed(client, '/print', { printer: 'labels', data: 'QUJD' })).status).toBe(200);
    expect(await readFile(join(dir, 'labels.bin'), 'utf8')).toBe('ABC');
  });

  it('refuses unsigned, tampered, stale and replayed jobs', async () => {
    const job = { printer: 'receipt', data: 'QUJD' };
    expect((await post('/print', job)).status).toBe(401);
    expect((await signed(client, '/print', job, { signature: 'ab'.repeat(32) })).status).toBe(401);
    expect((await signed(client, '/print', job, { timestamp: String(clock - 61_000) })).status).toBe(401);
    const nonce = randomUUID();
    expect((await signed(client, '/print', job, { nonce })).status).toBe(200);
    const again = await signed(client, '/print', job, { nonce });
    expect(again.status).toBe(401);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('replayed');
    expect((await signed({ ...client, clientId: randomUUID() }, '/print', job)).status).toBe(401);
  });

  it('reports a printer that does not answer', async () => {
    bridge.config.printers.gone = { transport: { kind: 'tcp', host: '127.0.0.1', port: 1 }, drawer: false };
    const res = await signed(client, '/print', { printer: 'gone', data: 'QUJD' });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('printer_unreachable');
  });
});
