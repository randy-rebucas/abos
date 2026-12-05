'use client';

import type { Category, Supplier, Warehouse } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { useAuth } from './auth';

/** Stock locations the caller can see. */
export function useWarehouses() {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['warehouses', tenantId],
    queryFn: () => api<{ items: Warehouse[] }>('/warehouses'),
  });
}

export function useCategories() {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['categories', tenantId],
    queryFn: () => api<{ items: Category[] }>('/product-categories'),
  });
}

/** Active suppliers, for pickers. Only requested when the caller can read procurement. */
export function useSuppliers(enabled = true) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  return useQuery({
    queryKey: ['suppliers', tenantId, '', 'active'],
    queryFn: () => api<{ items: Supplier[] }>('/suppliers', { query: { status: 'active' } }),
    enabled: enabled && auth.can('procurement.read') && auth.has('procurement'),
  });
}

/**
 * One idempotency key per intended write: kept across retries of the same submission, renewed
 * once it succeeds (call the returned reset).
 */
export function useIdempotencyKey(): [string, () => void] {
  const [key, setKey] = useState(() => crypto.randomUUID());
  return [key, () => setKey(crypto.randomUUID())];
}
