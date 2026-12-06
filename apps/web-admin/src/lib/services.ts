'use client';

import type { Customer, CustomerSummary, Member, ServiceAquarium } from '@abos/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';

/** What the member may do in the aquarium services screens (the API checks the same; ADR-038). */
export function useServicesAccess() {
  const auth = useAuth();
  const inPlan = auth.has('services');
  const manage = inPlan && auth.can('services.manage');
  const perform = inPlan && auth.can('services.perform');
  return {
    inPlan,
    read: inPlan && (auth.can('services.read') || manage || perform),
    /** Requests, quotations, scheduling, contracts, aquariums, bills and sync issues. */
    manage,
    /** Technicians: their own jobs (photos from here; the work itself in the staff app). */
    perform,
    /** Bills are also read by cashiers. */
    bills: inPlan && (auth.can('services.read') || manage || perform || auth.can('pos.sell')),
    /** Pickers that need other modules. */
    customers: auth.can('customers.read') || auth.can('customers.manage'),
    members: auth.can('members.read') || auth.can('members.manage'),
  };
}

/** A cursor-paged services list; empty filter values are left out of the query. */
export function usePagedList<T>(name: string, path: string, filters: Record<string, string | undefined>) {
  const tenantId = useAuth().tenant?.tenant.id;
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(filters)) if (v) query[k] = v;
  const list = useInfiniteQuery({
    queryKey: [name, tenantId, 'list', query],
    queryFn: ({ pageParam }) =>
      api<{ items: T[]; nextCursor: string | null }>(path, {
        query: { ...query, limit: 50, ...(pageParam ? { cursor: pageParam } : {}) },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  return { ...list, items: list.data?.pages.flatMap((p) => p.items) ?? [] };
}

/** Customers matching a search, for pickers (needs customers.read). */
export function useCustomerSearch(q: string, enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['customers', tenantId, 'search', q],
    queryFn: () =>
      api<{ items: CustomerSummary[] }>('/customers', { query: { q, status: 'active', limit: 10 } }),
    enabled: enabled && q.length > 0,
  });
}

/** One customer with addresses, for the address picker. */
export function useCustomer(id: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['customer', tenantId, id],
    queryFn: () => api<Customer>(`/customers/${id}`),
    enabled: !!id,
  });
}

/** The customer's service aquariums (active), for pickers. */
export function useServiceAquariums(customerId: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['service-aquariums', tenantId, 'customer', customerId],
    queryFn: () =>
      api<{ items: ServiceAquarium[] }>('/service-aquariums', {
        query: { customerId: customerId!, status: 'active', limit: 100 },
      }),
    enabled: !!customerId,
  });
}

/** Active members who can be assigned as technicians (needs members.read). */
export function useTechnicians(enabled = true) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  return useQuery({
    queryKey: ['members', tenantId],
    queryFn: () => api<{ items: Member[] }>('/members'),
    enabled: enabled && (auth.can('members.read') || auth.can('members.manage')),
    select: (d) => d.items.filter((m) => m.status === 'active'),
  });
}

/** An ISO time → the value of a datetime-local input, in the browser's time zone. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A datetime-local value → ISO time; null when empty or invalid. */
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

/** A date in a few days, as YYYY-MM-DD in the browser's time zone. */
export function isoInDays(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
