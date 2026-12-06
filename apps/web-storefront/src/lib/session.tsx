'use client';

import type { LoginResponse, MeResponse } from '@abos/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError, refreshSession, session } from './api';

export type Buyer = MeResponse['user'];

interface SessionValue {
  /** undefined while the stored session is checked; null when signed out. */
  buyer: Buyer | null | undefined;
  signIn(email: string, password: string): Promise<void>;
  signUp(name: string, email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  reload(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession outside Providers');
  return v;
}

function SessionProvider({ children }: { children: ReactNode }) {
  const [buyer, setBuyer] = useState<Buyer | null | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const me = await api<MeResponse>('/auth/me');
      setBuyer(me.user);
    } catch {
      setBuyer(null);
    }
  }, []);
  useEffect(() => {
    void (async () => {
      if (await refreshSession()) await load();
      else setBuyer(null);
    })();
  }, [load]);

  const value: SessionValue = {
    buyer,
    async signIn(email, password) {
      const res = await api<LoginResponse>('/auth/login', { method: 'POST', body: { email, password } });
      if (res.mfaRequired)
        throw new ApiError(
          403,
          'forbidden',
          'This account uses two-step verification. Sign in to the ABOS business app instead, or use a shopping account.',
        );
      session.setAccessToken(res.accessToken);
      await load();
    },
    async signUp(name, email, password) {
      await api('/auth/register', { method: 'POST', body: { name, email, password } });
      await value.signIn(email, password);
    },
    async signOut() {
      await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
      session.setAccessToken(null);
      setBuyer(null);
    },
    reload: load,
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <SessionProvider>{children}</SessionProvider>
    </QueryClientProvider>
  );
}
