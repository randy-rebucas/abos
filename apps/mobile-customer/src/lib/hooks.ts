import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from './client';

/**
 * One button's action: busy while it runs, the error as text the person can read, and the listed
 * queries refreshed when it succeeds. `run` gives { value } on success (value may be undefined for
 * an empty reply) and null on failure.
 */
export function useAction<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  invalidate: readonly (readonly unknown[])[] = [],
) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<{ value: R } | null> => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn(...args);
        await Promise.all(invalidate.map((key) => qc.invalidateQueries({ queryKey: [...key] })));
        return { value: r };
      } catch (e) {
        setError(errorText(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fn, qc, JSON.stringify(invalidate)],
  );
  return { run, busy, error, setError };
}

/** Query keys, so screens refresh each other's data after a change. */
export const keys = {
  aquariums: ['aquariums'] as const,
  aquarium: (id: string) => ['aquariums', id] as const,
  tests: (id: string) => ['aquariums', id, 'tests'] as const,
  maintenance: (id: string) => ['aquariums', id, 'maintenance'] as const,
  reminders: ['reminders'] as const,
  shops: ['shops'] as const,
  access: ['share-access'] as const,
  notifications: ['notifications'] as const,
  purchases: (linkId: string) => ['shops', linkId, 'purchases'] as const,
  purchase: (linkId: string, saleId: string) => ['shops', linkId, 'purchases', saleId] as const,
  loyalty: (linkId: string) => ['shops', linkId, 'loyalty'] as const,
  memberCard: (linkId: string) => ['shops', linkId, 'member-card'] as const,
  services: (linkId: string) => ['shops', linkId, 'services'] as const,
  serviceReport: (id: string) => ['service-reports', id] as const,
  identifications: ['identifications'] as const,
  identification: (id: string) => ['identifications', id] as const,
  careThreads: ['care-threads'] as const,
  careThread: (id: string) => ['care-threads', id] as const,
};

/** The value after it stopped changing for `ms`, for searches as the person types. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
