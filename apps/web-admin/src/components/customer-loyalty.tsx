'use client';

import type { Customer, LoyaltyAccount } from '@abos/contracts';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { FormShell } from './customer-form';
import { Alert, Button, Card, EmptyState, Facts, Field, Input, Loading, Table, Td } from './ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatPoints, LOYALTY_KIND_LABELS, parsePoints, useCrmAccess, useLoyaltySettings } from '@/lib/crm';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

export function LoyaltySection({ customer: c, onChanged }: { customer: Customer; onChanged: () => void }) {
  const auth = useAuth();
  const access = useCrmAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const settings = useLoyaltySettings();
  const key = ['customer-loyalty', tenantId, c.id];
  const account = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<LoyaltyAccount>(`/customers/${c.id}/loyalty`, { query: { cursor: pageParam, limit: 25 } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const first = account.data?.pages[0];
  const items = account.data?.pages.flatMap((p) => p.items) ?? [];

  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();
  const adjust = useMutation({
    mutationFn: () => {
      const n = parsePoints(points, true);
      if (n === null || n === 0)
        throw new Error('Enter the points to add, or a minus sign to take points away.');
      if (!reason.trim()) throw new Error('Enter the reason for the adjustment.');
      return api<LoyaltyAccount>(`/customers/${c.id}/loyalty/adjustments`, {
        method: 'POST',
        idempotencyKey: idemKey,
        body: { points: n, reason: reason.trim() },
      });
    },
    onSuccess: () => {
      renewKey();
      setPoints('');
      setReason('');
      setError(null);
      setNotice('Points adjusted.');
      void account.refetch();
      onChanged();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <div className="space-y-6">
      {settings.data && !settings.data.enabled && (
        <Alert kind="info">
          Loyalty is switched off: customers do not earn or redeem points at the till.{' '}
          <Link href="/settings/loyalty" className="font-medium underline">
            Loyalty settings
          </Link>
        </Alert>
      )}
      <Card title="Points">
        {account.isError ? (
          <Alert>{errorMessage(account.error)}</Alert>
        ) : !first ? (
          <Loading />
        ) : (
          <Facts
            items={[
              ['Available', <span className="font-semibold">{formatPoints(first.points)}</span>],
              ['Worth', formatMoney(first.value, currency)],
              ['Expiring within 30 days', formatPoints(first.expiringSoon)],
            ]}
          />
        )}
      </Card>
      {access.loyalty && (
        <Card
          title="Adjust points"
          description="For corrections and goodwill. Positive adds points; negative (e.g. -50) takes them away."
        >
          <FormShell
            className="flex flex-wrap items-end gap-3"
            onSubmit={() => {
              setError(null);
              adjust.mutate();
            }}
          >
            <Field label="Points">
              <Input
                value={points}
                onChange={(e) => setPoints(e.target.value)}
                inputMode="numeric"
                placeholder="e.g. 100 or -50"
                className="w-40"
              />
            </Field>
            <div className="min-w-64 flex-1">
              <Field label="Reason">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
              </Field>
            </div>
            <Button type="submit" busy={adjust.isPending}>
              Adjust points
            </Button>
          </FormShell>
          {error && (
            <div className="mt-3">
              <Alert>{error}</Alert>
            </div>
          )}
          {notice && (
            <div className="mt-3">
              <Alert kind="success">{notice}</Alert>
            </div>
          )}
        </Card>
      )}
      <Card title="History">
        {account.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No points yet" />
        ) : (
          <>
            <Table head={['Date', 'What', 'Points', 'Sale', 'Expires', 'By']}>
              {items.map((t) => (
                <tr key={t.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(t.createdAt)}</Td>
                  <Td>
                    {LOYALTY_KIND_LABELS[t.kind]}
                    {t.reason && <div className="text-xs text-ink-muted">{t.reason}</div>}
                  </Td>
                  <Td className={`tabular-nums font-medium ${t.points < 0 ? 'text-danger' : 'text-success'}`}>
                    {t.points > 0 ? '+' : ''}
                    {formatPoints(t.points)}
                  </Td>
                  <Td>
                    {t.saleId ? (
                      <Link
                        href={`/pos/sales/${t.saleId}`}
                        className="font-mono text-xs text-brand-700 hover:underline"
                      >
                        {t.invoiceNumber ?? 'Sale'}
                      </Link>
                    ) : (
                      '—'
                    )}
                    {t.returnId && (
                      <Link
                        href={`/pos/returns/${t.returnId}`}
                        className="block text-xs text-brand-700 hover:underline"
                      >
                        Return
                      </Link>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{t.expiresAt ? formatDate(t.expiresAt) : '—'}</Td>
                  <Td className="text-xs">{t.createdByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
            {account.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => account.fetchNextPage()}
                  busy={account.isFetchingNextPage}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
