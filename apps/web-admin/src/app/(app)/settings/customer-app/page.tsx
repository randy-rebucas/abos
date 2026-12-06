'use client';

import {
  CRM_LINK_STATUSES,
  CUSTOMER_AI_MAX_CAP,
  type CustomerAppSettingsView,
  type CustomerSummary,
  type LinkedCustomerView,
  type ShopCrmLink,
} from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
} from '@/components/ui';
import { api, ApiError, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';

type Page = { items: LinkedCustomerView[]; nextCursor: string | null };
type Message = { kind: 'error' | 'success'; text: string };

const CRM_TONES: Record<ShopCrmLink['status'], 'neutral' | 'brand' | 'warn' | 'success' | 'danger'> = {
  proposed: 'warn',
  linked: 'success',
  declined: 'neutral',
  withdrawn: 'neutral',
  ended: 'neutral',
};

/**
 * The shop's side of the customer app (Milestone 10a, ADR-036): the code customers enter or scan
 * to link to the shop, and the customers who did, with the aquariums they chose to share. Customers
 * own their aquariums; the shop reads shared ones only, and each opening is shown to the customer.
 * Milestone 10b adds customer AI on the shop's credits and links to the shop's customer records.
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
  const canOpen = auth.can('customer_aquariums.read');
  const canSearchCrm = auth.has('crm') && auth.can('customers.read');
  const [message, setMessage] = useState<Message | null>(null);

  const settings = useQuery({
    queryKey: ['customer-app-settings', tenantId],
    queryFn: () => api<CustomerAppSettingsView>('/customer-app/settings'),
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
    mutationFn: () => api<CustomerAppSettingsView>('/customer-app/settings/code', { method: 'POST' }),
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

  const crmChanged = (text: string) => {
    void qc.invalidateQueries({ queryKey: ['customer-app-customers', tenantId] });
    setMessage({ kind: 'success', text });
  };
  const endCrm = useMutation({
    mutationFn: (id: string) => api<ShopCrmLink>(`/customer-app/crm-links/${id}`, { method: 'DELETE' }),
    onSuccess: (l) =>
      crmChanged(
        l.status === 'withdrawn'
          ? 'The request is withdrawn.'
          : 'The customer record is no longer linked. The customer has been told.',
      ),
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

        {s && (
          <div className="lg:col-span-2 lg:order-last">
            <CustomerAiCard
              settings={s}
              canManage={canManage}
              onSaved={(v) => {
                qc.setQueryData(['customer-app-settings', tenantId], v);
                setMessage({ kind: 'success', text: 'Customer AI settings saved.' });
              }}
              onError={(e) => setMessage({ kind: 'error', text: failureMessage(e) })}
            />
          </div>
        )}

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
                        c.aquariums.map((a) =>
                          canOpen ? (
                            <Link
                              key={a.id}
                              href={`/settings/customer-app/aquariums/${a.id}`}
                              className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 hover:underline"
                            >
                              {a.name}
                            </Link>
                          ) : (
                            <Badge key={a.id} tone="brand">
                              {a.name}
                            </Badge>
                          ),
                        )
                      )}
                    </div>
                    <CrmLinkRow
                      customer={c}
                      canManage={canManage}
                      canSearch={canSearchCrm}
                      ending={endCrm.isPending && endCrm.variables === c.crm?.id}
                      onEnd={(l) => {
                        const question =
                          l.status === 'proposed'
                            ? `Withdraw the request to link ${l.customer.name} (${l.customer.code})?`
                            : `Unlink ${l.customer.name} (${l.customer.code}) from ${c.name}'s app account?`;
                        if (window.confirm(question)) endCrm.mutate(l.id);
                      }}
                      onProposed={() =>
                        crmChanged(`Request sent. ${c.name} approves it in the app before it takes effect.`)
                      }
                    />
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

/** Customer AI on the shop's credits (Milestone 10b): off until switched on, with a monthly cap per customer. */
function CustomerAiCard({
  settings,
  canManage,
  onSaved,
  onError,
}: {
  settings: CustomerAppSettingsView;
  canManage: boolean;
  onSaved: (s: CustomerAppSettingsView) => void;
  onError: (e: unknown) => void;
}) {
  const ai = settings.ai;
  const [enabled, setEnabled] = useState(ai.enabled);
  const [cap, setCap] = useState(String(ai.monthlyCapCredits));
  useEffect(() => {
    setEnabled(ai.enabled);
    setCap(String(ai.monthlyCapCredits));
  }, [ai.enabled, ai.monthlyCapCredits]);
  const capValue = Number(cap);
  const capValid = Number.isInteger(capValue) && capValue >= 1 && capValue <= CUSTOMER_AI_MAX_CAP;
  const dirty = enabled !== ai.enabled || (capValid && capValue !== ai.monthlyCapCredits);
  const save = useMutation({
    mutationFn: () => {
      const body: { aiEnabled?: boolean; aiMonthlyCapCredits?: number } = {};
      if (enabled !== ai.enabled) body.aiEnabled = enabled;
      if (capValue !== ai.monthlyCapCredits) body.aiMonthlyCapCredits = capValue;
      return api<CustomerAppSettingsView>('/customer-app/settings', { method: 'PATCH', body });
    },
    onSuccess: onSaved,
    onError,
  });
  const noCode = !settings.code;
  return (
    <Card
      title="Customer AI"
      description="Linked customers can identify fish, ask care and health questions, and get worded compatibility checks in the app, on this shop's AI credits."
    >
      <div className="space-y-4">
        <p className="text-sm">
          This month: <span className="font-medium tabular-nums">{ai.usedThisMonth}</span>{' '}
          {ai.usedThisMonth === 1 ? 'credit' : 'credits'} used by{' '}
          <span className="font-medium tabular-nums">{ai.customersThisMonth}</span>{' '}
          {ai.customersThisMonth === 1 ? 'customer' : 'customers'}.
        </p>
        <p className="text-xs text-ink-muted">
          Customers&apos; questions, photos and answers stay private to them; the shop sees only the cost.
        </p>
        {canManage ? (
          noCode ? (
            <Alert kind="info">
              Create the code first: customers need to link to the shop to use its AI.
            </Alert>
          ) : (
            <form
              className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto] sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                if (capValid && dirty) save.mutate();
              }}
            >
              <Checkbox
                label="Let linked customers use AI"
                description="Uses this shop's monthly AI credits."
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <Field
                label="Monthly cap per customer"
                hint="Credits"
                error={capValid ? undefined : `A whole number from 1 to ${CUSTOMER_AI_MAX_CAP}.`}
              >
                <Input
                  type="number"
                  min={1}
                  max={CUSTOMER_AI_MAX_CAP}
                  step={1}
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                />
              </Field>
              <div>
                <Button type="submit" busy={save.isPending} disabled={!dirty || !capValid}>
                  Save
                </Button>
              </div>
            </form>
          )
        ) : (
          <p className="text-sm text-ink-muted">
            {ai.enabled
              ? `On, up to ${ai.monthlyCapCredits} credits per customer each month.`
              : 'Off. Linked customers cannot use AI on this shop.'}
          </p>
        )}
      </div>
    </Card>
  );
}

/** The customer record linked to an app customer: status, and propose / withdraw / unlink. */
function CrmLinkRow({
  customer,
  canManage,
  canSearch,
  ending,
  onEnd,
  onProposed,
}: {
  customer: LinkedCustomerView;
  canManage: boolean;
  canSearch: boolean;
  ending: boolean;
  onEnd: (l: ShopCrmLink) => void;
  onProposed: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const crm = customer.crm;
  const open = crm && (crm.status === 'proposed' || crm.status === 'linked');
  return (
    <div className="mt-2 text-xs">
      {crm && (
        <p className="flex flex-wrap items-center gap-1.5">
          <Badge tone={CRM_TONES[crm.status]}>{CRM_LINK_STATUSES[crm.status]}</Badge>
          {canSearch ? (
            <Link href={`/customers/${crm.customer.id}`} className="text-brand-700 hover:underline">
              {crm.customer.code} · {crm.customer.name}
            </Link>
          ) : (
            <span>
              {crm.customer.code} · {crm.customer.name}
            </span>
          )}
          {canManage && open && (
            <Button variant="ghost" className="px-2 py-0.5 text-xs" busy={ending} onClick={() => onEnd(crm)}>
              {crm.status === 'proposed' ? 'Withdraw request' : 'Unlink record'}
            </Button>
          )}
        </p>
      )}
      {canManage && canSearch && !open && (
        <div className="mt-1">
          {picking ? (
            <CrmPicker
              linkId={customer.linkId}
              name={customer.name}
              onCancel={() => setPicking(false)}
              onDone={() => {
                setPicking(false);
                onProposed();
              }}
            />
          ) : (
            <Button variant="ghost" className="px-2 py-0.5 text-xs" onClick={() => setPicking(true)}>
              Link to customer record
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function CrmPicker({
  linkId,
  name,
  onCancel,
  onDone,
}: {
  linkId: string;
  name: string;
  onCancel: () => void;
  onDone: () => void;
}) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const [text, setText] = useState(name);
  const [term, setTerm] = useState(name.trim());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useQuery({
    queryKey: ['crm-picker', tenantId, term],
    queryFn: () =>
      api<{ items: CustomerSummary[] }>('/customers', { query: { q: term, status: 'active', limit: 8 } }),
    enabled: term.length > 0,
  });
  const propose = useMutation({
    mutationFn: (customerId: string) =>
      api<ShopCrmLink>(`/customer-app/customers/${linkId}/crm-link`, {
        method: 'POST',
        body: { customerId },
      }),
    onSuccess: onDone,
    onError: (e) =>
      // crm_link_exists carries the API's own explanation (which record or app account is already linked).
      setError(e instanceof ApiError && e.code === 'crm_link_exists' ? e.message : failureMessage(e)),
  });
  return (
    <div className="mt-1 max-w-md space-y-2 rounded-md border border-line bg-surface p-3">
      <p className="text-ink-muted">
        Choose the record for {name}. They approve it in the app before purchases and points connect.
      </p>
      <Input
        type="search"
        autoFocus
        placeholder="Search customer records"
        value={text}
        maxLength={120}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
      />
      {error && <Alert>{error}</Alert>}
      {results.isLoading && term ? (
        <Loading />
      ) : results.isError ? (
        <Alert>{errorMessage(results.error)}</Alert>
      ) : results.data && results.data.items.length === 0 ? (
        <p className="text-ink-muted">No active customer record matches.</p>
      ) : (
        <ul className="divide-y divide-line">
          {results.data?.items.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
              <span>
                <span className="font-medium">{r.name}</span>{' '}
                <span className="text-ink-muted">
                  {r.code}
                  {r.email ? ` · ${r.email}` : ''}
                  {r.phone ? ` · ${r.phone}` : ''}
                </span>
              </span>
              <Button
                variant="secondary"
                className="px-2 py-1 text-xs"
                busy={propose.isPending && propose.variables === r.id}
                disabled={propose.isPending}
                onClick={() => propose.mutate(r.id)}
              >
                Send request
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
