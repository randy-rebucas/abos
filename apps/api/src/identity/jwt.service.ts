import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import { CONFIG } from '../common/tokens.js';

export const ACCESS_TOKEN_SECONDS = 15 * 60;
const MFA_TOKEN_SECONDS = 5 * 60;
const ISSUER = 'abos';

export interface AccessClaims {
  userId: string;
  sessionId: string;
  mfaVerified: boolean;
}

/** Short-lived HS256 tokens. Access tokens are also checked against the session row on every request. */
@Injectable()
export class JwtService {
  private readonly key: Uint8Array;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.key = new TextEncoder().encode(config.JWT_SECRET);
  }

  async signAccess(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + ACCESS_TOKEN_SECONDS * 1000);
    const token = await new SignJWT({ sid: claims.sessionId, mfa: claims.mfaVerified })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience('abos-api')
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.key);
    return { token, expiresAt };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience: 'abos-api',
        algorithms: ['HS256'],
      });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') throw new Error('claims');
      return { userId: payload.sub, sessionId: payload.sid, mfaVerified: payload.mfa === true };
    } catch {
      throw new AppError('session_expired');
    }
  }

  /** Proof that the password step passed; exchanged for tokens once the second factor is checked. */
  async signMfaChallenge(
    userId: string,
    sessionHints: { ip: string | null; userAgent: string | null },
  ): Promise<string> {
    return new SignJWT({ ip: sessionHints.ip, ua: sessionHints.userAgent })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setAudience('abos-mfa')
      .setIssuedAt()
      .setExpirationTime(`${MFA_TOKEN_SECONDS}s`)
      .sign(this.key);
  }

  async verifyMfaChallenge(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience: 'abos-mfa',
        algorithms: ['HS256'],
      });
      if (typeof payload.sub !== 'string') throw new Error('claims');
      return payload.sub;
    } catch {
      throw new AppError('token_invalid', 'The sign-in attempt has expired. Start again.');
    }
  }
}
