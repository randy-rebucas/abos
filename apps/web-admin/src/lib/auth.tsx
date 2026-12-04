'use client';

import type { Feature, MeResponse, Permission, TenantContext } from '@abos/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, session } from './api';

type Status = 'loading' | 'signed_out' | 'signed_in';

interface AuthState {
  status: Status;
  me: MeResponse | null;
  tenant: TenantContext | null;
  branchId: string | null;
  /** Call after sign-in with the new access token. */
  signedIn(accessToken: string): Promise<void>;
  signOut(): Promise<void>;
  selectTenant(id: string): Promise<void>;
  selectBranch(id: string | null): void;
  reload(): Promise<void>;
  can(permission: Permission): boolean;
  /** Whether the tenant's plan includes a feature right now (the API enforces the same). */
  has(feature: Feature): boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15_000 } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <AuthProvider onReset={() => client.clear()}>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

function AuthProvider({ children, onReset }: { children: ReactNode; onReset: () => void }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [tenant, setTenant] = useState<TenantContext | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);

  const loadTenant = useCallback(async (id: string | null) => {
    if (!id) {
      session.setTenant(null);
      setTenant(null);
      return;
    }
    session.setTenant(id);
    const ctx = await api<TenantContext>(`/tenants/${id}`, { tenant: false });
    setTenant(ctx);
    const stored = session.storedBranch();
    const branch = ctx.branches.find((b) => b.id === stored)?.id ?? ctx.branches[0]?.id ?? null;
    session.setBranch(branch);
    setBranchId(branch);
  }, []);

  const load = useCallback(async () => {
    const profile = await api<MeResponse>('/auth/me', { tenant: false });
    setMe(profile);
    const stored = session.storedTenant();
    const first = profile.memberships[0]?.tenantId ?? null;
    // A stored tenant outside the memberships is a support-access session (platform staff).
    try {
      await loadTenant(stored ?? first);
    } catch {
      await loadTenant(stored && stored !== first ? first : null);
    }
    setStatus('signed_in');
  }, [loadTenant]);

  const reset = useCallback(() => {
    session.setAccessToken(null);
    setMe(null);
    setTenant(null);
    setStatus('signed_out');
    onReset();
  }, [onReset]);

  useEffect(() => {
    session.onSignedOut(reset);
    refreshSession()
      .then((ok) => (ok ? load() : reset()))
      .catch(reset);
  }, [load, reset]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      tenant,
      branchId,
      async signedIn(token) {
        session.setAccessToken(token);
        await load();
      },
      async signOut() {
        await api('/auth/logout', { method: 'POST', tenant: false }).catch(() => undefined);
        reset();
      },
      async selectTenant(id) {
        onReset();
        await loadTenant(id);
      },
      selectBranch(id) {
        session.setBranch(id);
        setBranchId(id);
        onReset();
      },
      reload: load,
      can(permission) {
        return tenant?.permissions.includes(permission) ?? false;
      },
      has(feature) {
        return tenant?.features.includes(feature) ?? false;
      },
    }),
    [status, me, tenant, branchId, load, loadTenant, reset, onReset],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
