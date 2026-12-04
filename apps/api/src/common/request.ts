import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  sessionId: string;
  mfaVerified: boolean;
}

export interface AppRequest extends Request {
  auth?: AuthContext;
}

export function clientIp(req: Request): string | null {
  return req.ip ?? req.socket.remoteAddress ?? null;
}

export function userAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua.slice(0, 400) : null;
}

export function requireAuth(req: AppRequest): AuthContext {
  if (!req.auth) throw new Error('Route reached without authentication; is it marked @Public by mistake?');
  return req.auth;
}
