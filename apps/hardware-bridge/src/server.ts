import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { type Clock, newSecret, Pairing, Verifier } from './auth.js';
import type { BridgeConfig, ConfigStore } from './config.js';
import { DRAWER_KICK, send } from './transports.js';

export const VERSION = '0.1.0';
const MAX_BODY = 1024 * 1024;

export interface Bridge {
  server: Server;
  pairing: Pairing;
  config: BridgeConfig;
  /** Starts listening on 127.0.0.1 only. Resolves with the port. */
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
}

type Json = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The bridge's HTTP API, on 127.0.0.1 only:
 *   GET  /status                public: version, whether this origin is paired, printer names
 *   POST /pair                  { code, name } → { clientId, secret }
 *   POST /print                 signed: { printer, data (base64) }
 *   POST /drawer                signed: { printer }
 * Browsers reach it from an allowed origin with CORS and Private Network Access headers.
 */
export function createBridge(
  config: BridgeConfig,
  store: ConfigStore | null,
  opts: { now?: Clock } = {},
): Bridge {
  const pairing = new Pairing(opts.now);
  const verifier = new Verifier(opts.now);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A page that rebinds its own domain to 127.0.0.1 still sends its own Host: refuse it.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost')
      throw new HttpError(403, 'host_not_allowed', 'Use 127.0.0.1.');
    const origin = req.headers.origin;
    // Requests without an Origin come from local programs, not web pages; they may only read status.
    const allowed = origin !== undefined && config.allowedOrigins.includes(origin);
    if (origin !== undefined && !allowed)
      throw new HttpError(403, 'origin_not_allowed', 'This site may not use the bridge.');
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Bridge-Client, X-Bridge-Timestamp, X-Bridge-Nonce, X-Bridge-Signature',
      );
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.headers['access-control-request-private-network'] === 'true')
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.writeHead(204).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const body = await readBody(req);

    if (req.method === 'GET' && url.pathname === '/status') {
      return json(res, 200, {
        name: 'abos-hardware-bridge',
        version: VERSION,
        paired: origin !== undefined && config.clients.some((c) => c.origin === origin),
        printers: Object.entries(config.printers).map(([name, p]) => ({ name, drawer: p.drawer })),
      });
    }
    if (req.method !== 'POST') throw new HttpError(404, 'not_found', 'Not found.');
    if (!allowed) throw new HttpError(403, 'origin_not_allowed', 'Open the till in an allowed site.');

    if (url.pathname === '/pair') {
      const b = parse(body);
      const code = typeof b.code === 'string' ? b.code.trim() : '';
      const name = typeof b.name === 'string' ? b.name.trim().slice(0, 80) : '';
      if (!/^\d{6}$/.test(code) || !name)
        throw new HttpError(400, 'validation_failed', 'Send the six-digit code and a name.');
      if (!pairing.redeem(code))
        throw new HttpError(403, 'pairing_failed', 'That code is wrong or has expired.');
      const client = {
        id: randomUUID(),
        name,
        origin: origin!,
        secret: newSecret(),
        pairedAt: new Date().toISOString(),
      };
      config.clients.push(client);
      await store?.save(config);
      return json(res, 201, { clientId: client.id, secret: client.secret });
    }

    // Signed jobs.
    const client = config.clients.find((c) => c.id === req.headers['x-bridge-client'] && c.origin === origin);
    if (!client) throw new HttpError(401, 'not_paired', 'Pair this till with the bridge first.');
    const verdict = verifier.verify(
      client.secret,
      {
        timestamp: header(req, 'x-bridge-timestamp'),
        nonce: header(req, 'x-bridge-nonce'),
        signature: header(req, 'x-bridge-signature'),
      },
      body,
    );
    if (verdict !== 'ok') throw new HttpError(401, verdict, 'The request signature was not accepted.');

    const b = parse(body);
    const name = typeof b.printer === 'string' ? b.printer : '';
    const printer = config.printers[name];
    if (!printer)
      throw new HttpError(404, 'printer_not_found', `No printer named ${name || '(none)'} on this bridge.`);

    if (url.pathname === '/print') {
      if (typeof b.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.data) || b.data.length === 0)
        throw new HttpError(400, 'validation_failed', 'data must be base64.');
      await deliver(printer.transport, Buffer.from(b.data, 'base64'));
      return json(res, 200, { status: 'printed' });
    }
    if (url.pathname === '/drawer') {
      if (!printer.drawer) throw new HttpError(400, 'no_drawer', 'No cash drawer is set up on that printer.');
      await deliver(printer.transport, DRAWER_KICK);
      return json(res, 200, { status: 'opened' });
    }
    throw new HttpError(404, 'not_found', 'Not found.');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const err =
        e instanceof HttpError ? e : new HttpError(500, 'bridge_error', 'The bridge could not do that.');
      if (!(e instanceof HttpError)) console.error(e);
      if (!res.headersSent) json(res, err.status, { error: { code: err.code, message: err.message } });
      else res.end();
    });
  });

  return {
    server,
    pairing,
    config,
    listen: (port = config.port) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const a = server.address();
          resolve(typeof a === 'object' && a ? a.port : port);
        });
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function deliver(t: Parameters<typeof send>[0], bytes: Buffer) {
  try {
    await send(t, bytes);
  } catch (e) {
    throw new HttpError(
      502,
      'printer_unreachable',
      e instanceof Error ? e.message : 'The printer did not answer.',
    );
  }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'too_large', 'The job is too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parse(body: Buffer): Json {
  try {
    const v: unknown = JSON.parse(body.toString('utf8') || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'validation_failed', 'Send a JSON object.');
}

function json(res: ServerResponse, status: number, body: unknown) {
  res
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(body));
}
