import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  deriveToken,
  encryptSecret,
  hashToken,
  normalizeRecoveryCode,
  recoveryCodes,
} from '../src/index.js';

const key = Buffer.alloc(32, 7).toString('base64');

describe('security', () => {
  it('derives a stable token per purpose and id', () => {
    const a = deriveToken('s'.repeat(32), 'invitation', 'id-1');
    expect(deriveToken('s'.repeat(32), 'invitation', 'id-1')).toBe(a);
    expect(deriveToken('s'.repeat(32), 'password_reset', 'id-1')).not.toBe(a);
    expect(deriveToken('t'.repeat(32), 'invitation', 'id-1')).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips encrypted secrets and rejects tampering', () => {
    const sealed = encryptSecret(key, 'JBSWY3DPEHPK3PXP');
    expect(decryptSecret(key, sealed)).toBe('JBSWY3DPEHPK3PXP');
    const buf = Buffer.from(sealed, 'base64url');
    buf[buf.length - 1] = buf.at(-1)! ^ 1;
    expect(() => decryptSecret(key, buf.toString('base64url'))).toThrow();
  });

  it('refuses a key of the wrong length', () => {
    expect(() => encryptSecret(Buffer.alloc(16).toString('base64'), 'x')).toThrow(/32 bytes/);
  });

  it('makes distinct, normalizable recovery codes', () => {
    const codes = recoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(normalizeRecoveryCode(codes[0]!.toLowerCase().replace('-', ' '))).toBe(codes[0]);
  });
});
