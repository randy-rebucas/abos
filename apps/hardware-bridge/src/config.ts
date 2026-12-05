import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Where a printer's bytes go. */
export type Transport =
  /** A network printer's raw port (usually 9100). */
  | { kind: 'tcp'; host: string; port: number }
  /** A printer shared by Windows, e.g. \\localhost\POS58 (sent with `copy /b`). */
  | { kind: 'windows-share'; share: string }
  /** A device or file path, e.g. /dev/usb/lp0 or a test file. */
  | { kind: 'file'; path: string };

export interface PrinterConfig {
  transport: Transport;
  /** Whether a cash drawer hangs off this printer's drawer port. */
  drawer: boolean;
}

export interface PairedClient {
  id: string;
  name: string;
  origin: string;
  /** Hex HMAC key; the bridge and that browser share it. */
  secret: string;
  pairedAt: string;
}

export interface BridgeConfig {
  port: number;
  /** Web origins allowed to call the bridge, e.g. https://app.example.com. */
  allowedOrigins: string[];
  printers: Record<string, PrinterConfig>;
  clients: PairedClient[];
}

export const DEFAULT_PORT = 57700;

export function defaultConfigPath(): string {
  if (process.env.ABOS_BRIDGE_CONFIG) return process.env.ABOS_BRIDGE_CONFIG;
  const base = process.env.APPDATA ?? join(homedir(), '.config');
  return join(base, 'abos-hardware-bridge', 'config.json');
}

export function emptyConfig(): BridgeConfig {
  return {
    port: DEFAULT_PORT,
    allowedOrigins: ['http://localhost:3210'],
    printers: {},
    clients: [],
  };
}

function check(c: BridgeConfig): BridgeConfig {
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) throw new Error('port must be 1-65535');
  if (!Array.isArray(c.allowedOrigins) || c.allowedOrigins.some((o) => !/^https?:\/\/[^/]+$/.test(o)))
    throw new Error('allowedOrigins must be origins like https://app.example.com (no path)');
  for (const [name, p] of Object.entries(c.printers ?? {})) {
    const t = p.transport;
    const ok =
      (t?.kind === 'tcp' && typeof t.host === 'string' && Number.isInteger(t.port)) ||
      (t?.kind === 'windows-share' && /^\\\\[\w.-]+\\[\w .-]+$/.test(t.share)) ||
      (t?.kind === 'file' && typeof t.path === 'string' && t.path.length > 0);
    if (!ok)
      throw new Error(`printer ${name}: transport must be tcp, windows-share (\\\\host\\share) or file`);
  }
  return { ...c, printers: c.printers ?? {}, clients: c.clients ?? [] };
}

/** The configuration file, created with defaults the first time. */
export class ConfigStore {
  constructor(readonly path: string) {}

  async load(): Promise<BridgeConfig> {
    try {
      return check({ ...emptyConfig(), ...JSON.parse(await readFile(this.path, 'utf8')) });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const c = emptyConfig();
      await this.save(c);
      return c;
    }
  }

  async save(c: BridgeConfig): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
    await rename(tmp, this.path);
  }
}
