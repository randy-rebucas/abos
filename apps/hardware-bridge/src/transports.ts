import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Transport } from './config.js';

/** ESC p 0 25 250: pulse the drawer on pin 2 (most drawers). */
export const DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 25, 250]);

const TIMEOUT_MS = 10_000;

/** Sends raw bytes (ESC/POS, ZPL, …) to a printer. */
export async function send(t: Transport, bytes: Buffer): Promise<void> {
  if (t.kind === 'tcp') return sendTcp(t.host, t.port, bytes);
  if (t.kind === 'file') return appendFile(t.path, bytes);
  return sendWindowsShare(t.share, bytes);
}

function sendTcp(host: string, port: number, bytes: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(TIMEOUT_MS, () =>
      socket.destroy(new Error(`printer at ${host}:${port} did not answer`)),
    );
    socket.once('error', reject);
    socket.once('connect', () => socket.end(bytes));
    socket.once('close', (hadError) => {
      if (!hadError) resolve();
    });
  });
}

/** A Windows shared printer takes raw bytes through `copy /b file \\host\share`. */
async function sendWindowsShare(share: string, bytes: Buffer): Promise<void> {
  if (process.platform !== 'win32') throw new Error('windows-share printers work on Windows only');
  const file = join(tmpdir(), `abos-print-${randomUUID()}.bin`);
  await writeFile(file, bytes);
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(
        'cmd.exe',
        ['/d', '/c', 'copy', '/b', file, share],
        { timeout: TIMEOUT_MS, windowsHide: true },
        (err) => (err ? reject(new Error(`could not print to ${share}`)) : resolve()),
      ),
    );
  } finally {
    await rm(file, { force: true });
  }
}
