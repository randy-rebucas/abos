import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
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
};
