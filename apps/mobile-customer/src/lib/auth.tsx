import type { LoginResponse, MeResponse } from '@abos/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, client, onSessionEnded } from './api';
import { ApiError } from './client';
import { unregisterPush } from './push';

type Status = 'loading' | 'signed_out' | 'signed_in' | 'offline';

interface AuthState {
  status: Status;
  me: MeResponse | null;
  /** Returns 'mfa' when the account needs a second step (finish it on the web for now). */
  signIn(email: string, password: string): Promise<'ok' | 'mfa'>;
  register(name: string, email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  reload(): Promise<void>;
  retry(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * The signed-in customer. A customer is an ordinary ABOS account (the same sign-in as staff); the
 * refresh token is kept in the device's secure storage, so the app stays signed in between launches.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);

  const loadMe = useCallback(async () => {
    setMe(await api<MeResponse>('/auth/me'));
    setStatus('signed_in');
  }, []);

  const start = useCallback(async () => {
    setStatus('loading');
    try {
      if (await client.restore()) await loadMe();
      else setStatus('signed_out');
    } catch (e) {
      setStatus(e instanceof ApiError && e.code === 'network_error' ? 'offline' : 'signed_out');
    }
  }, [loadMe]);

  useEffect(() => {
    onSessionEnded(() => {
      setMe(null);
      setStatus('signed_out');
      qc.clear();
    });
    void start();
  }, [start, qc]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      async signIn(email, password) {
        const res = await api<LoginResponse>('/auth/login', {
          method: 'POST',
          body: { email, password, tokenDelivery: 'body' },
          anonymous: true,
        });
        if (res.mfaRequired) return 'mfa';
        await client.signedIn(res);
        await loadMe();
        return 'ok';
      },
      async register(name, email, password) {
        await api('/auth/register', { method: 'POST', body: { name, email, password }, anonymous: true });
      },
      async signOut() {
        await unregisterPush().catch(() => undefined);
        await client.signOut();
        qc.clear();
        setMe(null);
        setStatus('signed_out');
      },
      reload: loadMe,
      retry: start,
    }),
    [status, me, loadMe, start, qc],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
