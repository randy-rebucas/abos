'use client';

import type { Feature, MeResponse, Permission, TenantContext } from '@abos/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, api, refreshSessionResult, session } from './api';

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
  /**
   * The server could not be reached at start, so the last profile seen on this device is shown
   * (for the offline till). Every API call still needs the server, which checks the session.
   */
  offline: boolean;
}

/** The last signed-in profile on this device, used only while the server cannot be reached. */
const PROFILE_KEY = 'abos.offlineProfile';
interface StoredProfile {
  me: MeResponse;
  tenant: TenantContext;
  branchId: string | null;
}

function saveProfile(p: StoredProfile) {
  try {
    if (p.tenant.access === 'support') return localStorage.removeItem(PROFILE_KEY);
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the offline fallback is simply not available.
  }
}

function storedProfile(): StoredProfile | null {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? (JSON.parse(raw) as StoredProfile) : null;
  } catch {
    return null;
  }
}

const isNetworkError = (e: unknown) => e instanceof ApiError && e.code === 'network_error';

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
  const [offline, setOffline] = useState(false);

  const loadTenant = useCallback(async (id: string | null) => {
    if (!id) {
      session.setTenant(null);
      setTenant(null);
      return null;
    }
    session.setTenant(id);
    const ctx = await api<TenantContext>(`/tenants/${id}`, { tenant: false });
    setTenant(ctx);
    const stored = session.storedBranch();
    const branch = ctx.branches.find((b) => b.id === stored)?.id ?? ctx.branches[0]?.id ?? null;
    session.setBranch(branch);
    setBranchId(branch);
    return { ctx, branch };
  }, []);

  const load = useCallback(async () => {
    const profile = await api<MeResponse>('/auth/me', { tenant: false });
    setMe(profile);
    const stored = session.storedTenant();
    const first = profile.memberships[0]?.tenantId ?? null;
    // A stored tenant outside the memberships is a support-access session (platform staff).
    let loaded: Awaited<ReturnType<typeof loadTenant>>;
    try {
      loaded = await loadTenant(stored ?? first);
    } catch (e) {
      if (isNetworkError(e)) throw e;
      loaded = await loadTenant(stored && stored !== first ? first : null);
    }
    if (loaded) saveProfile({ me: profile, tenant: loaded.ctx, branchId: loaded.branch });
    setOffline(false);
    setStatus('signed_in');
  }, [loadTenant]);

  const reset = useCallback(() => {
    localStorage.removeItem(PROFILE_KEY);
    setOffline(false);
    session.setAccessToken(null);
    setMe(null);
    setTenant(null);
    setStatus('signed_out');
    onReset();
  }, [onReset]);

  /** No server: carry on with the profile last seen here, if any, until it can be reached. */
  const resumeStored = useCallback(() => {
    const p = storedProfile();
    if (!p) return reset();
    session.setTenant(p.tenant.tenant.id);
    session.setBranch(p.branchId);
    setMe(p.me);
    setTenant(p.tenant);
    setBranchId(p.branchId);
    setOffline(true);
    setStatus('signed_in');
  }, [reset]);

  const start = useCallback(async () => {
    const r = await refreshSessionResult();
    if (r === 'denied') return reset();
    if (r === 'offline') return resumeStored();
    try {
      await load();
    } catch (e) {
      if (isNetworkError(e)) resumeStored();
      else reset();
    }
  }, [load, reset, resumeStored]);

  useEffect(() => {
    session.onSignedOut(reset);
    void start();
  }, [start, reset]);

  // While on the stored profile, check the server again when the connection returns.
  useEffect(() => {
    if (!offline) return;
    let busy = false;
    const retry = async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await refreshSessionResult();
        if (r === 'denied') reset();
        else if (r === 'ok') await load().catch(() => undefined);
      } finally {
        busy = false;
      }
    };
    window.addEventListener('online', retry);
    const t = setInterval(retry, 30_000);
    return () => {
      window.removeEventListener('online', retry);
      clearInterval(t);
    };
  }, [offline, load, reset]);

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
        const loaded = await loadTenant(id);
        if (loaded && me) saveProfile({ me, tenant: loaded.ctx, branchId: loaded.branch });
      },
      selectBranch(id) {
        session.setBranch(id);
        setBranchId(id);
        if (me && tenant) saveProfile({ me, tenant, branchId: id });
        onReset();
      },
      reload: load,
      can(permission) {
        return tenant?.permissions.includes(permission) ?? false;
      },
      has(feature) {
        return tenant?.features.includes(feature) ?? false;
      },
      offline,
    }),
    [status, me, tenant, branchId, offline, load, loadTenant, reset, onReset],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
