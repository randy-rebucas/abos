import type { MeResponse } from '@abos/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, client, onSessionEnded, setTenant } from './api';
import { ApiError } from './client';
import { readJson, removeFile, SESSION_FILE, writeJson } from './storage';

type Status = 'loading' | 'signed_out' | 'signed_in' | 'unreachable';

/** What the app remembers about the signed-in technician, so it opens without a connection. */
export interface Profile {
  userId: string;
  name: string;
  email: string;
  shops: { tenantId: string; name: string }[];
  tenantId: string | null;
}

type LoginAnswer =
  | { mfaRequired: false; accessToken: string; accessTokenExpiresAt: string; refreshToken?: string }
  | { mfaRequired: true; mfaToken: string };
type TokenAnswer = { accessToken: string; accessTokenExpiresAt: string; refreshToken?: string };

interface AuthState {
  status: Status;
  /** False while the server could not be reached at start-up: the saved pack and outbox still work. */
  online: boolean;
  profile: Profile | null;
  /** 'ok', or the token for the second sign-in step. */
  signIn(email: string, password: string): Promise<'ok' | { mfaToken: string }>;
  verifyMfa(mfaToken: string, answer: { code: string } | { recoveryCode: string }): Promise<void>;
  chooseShop(tenantId: string): void;
  /** Ends the session on the server and forgets the profile (the caller deals with unsent work). */
  signOut(): Promise<void>;
  /** Tries the server again (start-up without a connection, or after reconnecting). */
  retry(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

function profileFrom(me: MeResponse, previous: Profile | null): Profile {
  const shops = me.memberships
    .filter((m) => m.tenantStatus === 'active')
    .map((m) => ({ tenantId: m.tenantId, name: m.tenantName }));
  const kept = previous?.userId === me.user.id ? previous.tenantId : null;
  const tenantId =
    kept && shops.some((s) => s.tenantId === kept) ? kept : shops.length === 1 ? shops[0]!.tenantId : null;
  return { userId: me.user.id, name: me.user.name, email: me.user.email, shops, tenantId };
}

/**
 * The signed-in technician (an ordinary ABOS staff account). The refresh token stays in the
 * device's secure storage; the profile (who, which shops, the chosen shop) in a file, so a
 * technician can open the app and record work with no connection at all.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [online, setOnline] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);

  const keep = useCallback((p: Profile | null) => {
    setProfile(p);
    setTenant(p?.tenantId ?? null);
    if (p) writeJson(SESSION_FILE, p);
    else removeFile(SESSION_FILE);
  }, []);

  const loadMe = useCallback(async () => {
    const me = await api<MeResponse>('/auth/me');
    keep(profileFrom(me, readJson<Profile>(SESSION_FILE)));
    setOnline(true);
    setStatus('signed_in');
  }, [keep]);

  const start = useCallback(async () => {
    const saved = readJson<Profile>(SESSION_FILE);
    try {
      if (await client.restore()) await loadMe();
      else {
        keep(null);
        setStatus('signed_out');
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'network_error') {
        if (saved?.userId) {
          // Offline start: work from the saved pack; requests refresh the session once back online.
          setProfile(saved);
          setTenant(saved.tenantId);
          setOnline(false);
          setStatus('signed_in');
        } else setStatus('unreachable');
      } else {
        keep(null);
        setStatus('signed_out');
      }
    }
  }, [loadMe, keep]);

  useEffect(() => {
    onSessionEnded(() => {
      // The server refused the session. Unsent work stays on the device for this person's next sign-in.
      keep(null);
      qc.clear();
      setStatus('signed_out');
    });
    void start();
  }, [start, keep, qc]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      online,
      profile,
      async signIn(email, password) {
        const res = await api<LoginAnswer>('/auth/login', {
          method: 'POST',
          body: { email, password, tokenDelivery: 'body' },
          anonymous: true,
        });
        if (res.mfaRequired) return { mfaToken: res.mfaToken };
        await client.signedIn(res);
        await loadMe();
        return 'ok';
      },
      async verifyMfa(mfaToken, answer) {
        const res = await api<TokenAnswer>('/auth/mfa/verify', {
          method: 'POST',
          body: { mfaToken, ...answer, tokenDelivery: 'body' },
          anonymous: true,
        });
        await client.signedIn(res);
        await loadMe();
      },
      chooseShop(tenantId) {
        if (!profile) return;
        qc.clear();
        keep({ ...profile, tenantId });
      },
      async signOut() {
        await client.signOut();
        qc.clear();
        keep(null);
        setStatus('signed_out');
      },
      async retry() {
        if (status === 'signed_in') {
          try {
            await loadMe();
          } catch {
            // Still offline, or the session ended (handled by onSessionEnded).
          }
          return;
        }
        setStatus('loading');
        await start();
      },
    }),
    [status, online, profile, loadMe, start, keep, qc],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
