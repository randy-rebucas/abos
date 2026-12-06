'use client';

import type { CustomerAppSettings, LinkedCustomer } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Input, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';

type Page = { items: LinkedCustomer[]; nextCursor: string | null };

/**
 * The shop's side of the customer app (Milestone 10a, ADR-036): the code customers enter or scan
 * to link to the shop, and the customers who did, with the aquariums they chose to share. Customers
 * own their aquariums; the shop reads shared ones only, and each opening is shown to the customer.
 */
export default function CustomerAppSettingsPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const enabled = auth.has('customer_aquariums');
  const canRead = auth.can('customer_aquariums.read') || auth.can('customer_app.manage');
  const canManage = auth.can('customer_app.manage');
  const [qr, setQr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const settings = useQuery({
    queryKey: ['customer-app-settings', tenantId],
    queryFn: () => api<CustomerAppSettings>('/customer-app/settings'),
    enabled: enabled && canRead,
  });
  const customers = useInfiniteQuery({
    queryKey: ['customer-app-customers', tenantId, q],
    queryFn: ({ pageParam }) =>
      api<Page>('/customer-app/customers', { query: { cursor: pageParam, q: q.trim() || undefined } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: enabled && canRead,
  });

  useEffect(() => {
    const link = settings.data?.link;
    if (link) QRCode.toDataURL(link, { margin: 1, width: 224 }).then(setQr, () => setQr(null));
    else setQr(null);
  }, [settings.data?.link]);

  const rotate = useMutation({
    mutationFn: () => api<CustomerAppSettings>('/customer-app/settings/code', { method: 'POST' }),
    onSuccess: (s, _v) => {
      qc.setQueryData(['customer-app-settings', tenantId], s);
      setMessage({ kind: 'success', text: 'The code is ready. Customers can link with it now.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: failureMessage(e) }),
  });
  const endLink = useMutation({
    mutationFn: (linkId: string) => api<void>(`/customer-app/customers/${linkId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['customer-app-customers', tenantId] });
      void qc.invalidateQueries({ queryKey: ['customer-app-settings', tenantId] });
      setMessage({ kind: 'success', text: 'The link has ended. The customer has been told.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: failureMessage(e) }),
  });

  if (!enabled)
    return (
      <>
        <PageHeader title="Customer app" />
        <Alert kind="info">Customer aquarium profiles are not part of this business&apos;s plan.</Alert>
      </>
    );
  if (!canRead)
    return (
      <>
        <PageHeader title="Customer app" />
        <Alert kind="info">You do not have access to the customer app settings.</Alert>
      </>
    );

  const items = customers.data?.pages.flatMap((p) => p.items) ?? [];
  const s = settings.data;
  return (
    <>
      <PageHeader
        title="Customer app"
        description="Customers keep their own aquariums in the ABOS customer app. They link to your shop with this code and choose which aquariums to share. You can read shared aquariums, never change them, and each time someone here opens one, the customer sees it."
      />
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card title="Link code" description="Show it at the counter or print it on receipts and flyers.">
          {settings.isLoading ? (
            <Loading />
          ) : settings.isError ? (
            <Alert>{errorMessage(settings.error)}</Alert>
          ) : !s?.code ? (
            <div className="space-y-3">
              <p className="text-sm text-ink-muted">
                This shop has no code yet, so no customer can link to it.
              </p>
              {canManage && (
                <Button busy={rotate.isPending} onClick={() => rotate.mutate()}>
                  Create a code
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-4">
                {qr && (
                  <img
                    src={qr}
                    alt={`QR code for ${s.code}`}
                    className="size-40 rounded-md border border-line"
                  />
                )}
                <div>
                  <p className="font-mono text-2xl tracking-widest">{s.code}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {s.activeLinks} linked {s.activeLinks === 1 ? 'customer' : 'customers'} ·{' '}
                    {s.sharedAquariums} shared {s.sharedAquariums === 1 ? 'aquarium' : 'aquariums'}
                  </p>
                  {s.rotatedAt && (
                    <p className="text-xs text-ink-muted">Code since {formatDateTime(s.rotatedAt)}</p>
                  )}
                </div>
              </div>
              {canManage && (
                <div>
                  <Button
                    variant="secondary"
                    busy={rotate.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Replace the code? The old code stops working; customers already linked stay linked.',
                        )
                      )
                        rotate.mutate();
                    }}
                  >
                    Replace the code
                  </Button>
                </div>
              )}
            </div>
          )}
        </Card>

        <Card title="Linked customers" description="Only what each customer chose to share is listed.">
          <div className="mb-3">
            <Input
              type="search"
              placeholder="Search by name or email"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={80}
            />
          </div>
          {customers.isLoading ? (
            <Loading />
          ) : customers.isError ? (
            <Alert>{errorMessage(customers.error)}</Alert>
          ) : items.length === 0 ? (
            <EmptyState title={q ? 'No match' : 'No linked customers yet'}>
              {q ? 'Try another name or email.' : 'Customers appear here after they link with your code.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((c) => (
                <li key={c.linkId} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
                  <div>
                    <p className="font-medium">{c.name}</p>
                    <p className="text-xs text-ink-muted">
                      {c.email} · linked {formatDate(c.linkedAt)}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {c.aquariums.length === 0 ? (
                        <span className="text-xs text-ink-muted">No aquariums shared</span>
                      ) : (
                        c.aquariums.map((a) => (
                          <Badge key={a.id} tone="brand">
                            {a.name}
                          </Badge>
                        ))
                      )}
                    </div>
                  </div>
                  {canManage && (
                    <Button
                      variant="secondary"
                      busy={endLink.isPending && endLink.variables === c.linkId}
                      onClick={() => {
                        if (
                          window.confirm(
                            `End the link with ${c.name}? Their shared aquariums stop being visible here.`,
                          )
                        )
                          endLink.mutate(c.linkId);
                      }}
                    >
                      End link
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {customers.hasNextPage && (
            <div className="mt-3">
              <Button
                variant="secondary"
                busy={customers.isFetchingNextPage}
                onClick={() => void customers.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
