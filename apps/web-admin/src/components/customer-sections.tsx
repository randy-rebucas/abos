'use client';

import type { Customer, CustomerAddress, Sale } from '@abos/contracts';
import { formatAddress } from '@abos/contracts';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import {
  AddressFields,
  type AddressValues,
  addressBody,
  CustomerFields,
  customerBody,
  customerFormValues,
  EMPTY_ADDRESS,
  FormShell,
} from './customer-form';
import { StatusBadge } from './status-badge';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, Loading, Select, Table, Td } from './ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CHANNEL_LABELS, useCrmAccess, usePriceLists } from '@/lib/crm';
import { formatDateTime, formatMoney } from '@/lib/format';

// Profile -----------------------------------------------------------------------------------------

export function ProfileSection({
  customer: c,
  onSaved,
}: {
  customer: Customer;
  onSaved: (c: Customer) => void;
}) {
  const access = useCrmAccess();
  const priceLists = usePriceLists('active', access.priceLists);
  const [values, setValues] = useState(() => customerFormValues(c));
  const [priceListId, setPriceListId] = useState(c.priceListId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<Customer>(`/customers/${c.id}`, {
        method: 'PATCH',
        body: {
          ...customerBody(values),
          ...(access.priceLists ? { priceListId: priceListId || null } : {}),
        },
      }),
    onSuccess: (next) => {
      onSaved(next);
      setError(null);
      setNotice('Saved.');
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });
  const status = useMutation({
    mutationFn: (s: 'active' | 'archived') =>
      api<Customer>(`/customers/${c.id}`, { method: 'PATCH', body: { status: s } }),
    onSuccess: (next) => {
      onSaved(next);
      setError(null);
      setNotice(next.status === 'archived' ? 'Archived.' : 'Restored.');
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <Card
      title="Profile"
      description={
        c.marketingOptIn
          ? `Agreed to receive offers and news on ${formatDateTime(c.marketingOptInAt)} · prefers ${CHANNEL_LABELS[c.preferredChannel].toLowerCase()}`
          : 'Has not agreed to receive offers and news.'
      }
      actions={
        access.manage && (
          <Button
            variant="secondary"
            busy={status.isPending}
            onClick={() => {
              const next = c.status === 'active' ? 'archived' : 'active';
              if (next === 'active' || confirm(`Archive ${c.name}? They no longer appear at the till.`))
                status.mutate(next);
            }}
          >
            {c.status === 'active' ? 'Archive' : 'Restore'}
          </Button>
        )
      }
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        <CustomerFields value={values} onChange={setValues} disabled={!access.manage} />
        {access.wholesale && (
          <Field
            label="Price list"
            hint={
              access.priceLists
                ? 'Prices from this list apply at the till when the customer is on the sale.'
                : 'Changing the price list needs price_lists.manage.'
            }
          >
            <Select
              value={priceListId}
              onChange={(e) => setPriceListId(e.target.value)}
              disabled={!access.priceLists || !access.manage}
              className="max-w-sm"
            >
              <option value="">Normal prices</option>
              {c.priceListId && !priceLists.data?.items.some((p) => p.id === c.priceListId) && (
                <option value={c.priceListId}>{c.priceListName ?? 'Current list'}</option>
              )}
              {priceLists.data?.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {access.manage && (
          <Button type="submit" busy={save.isPending}>
            Save profile
          </Button>
        )}
      </FormShell>
    </Card>
  );
}

// Addresses ---------------------------------------------------------------------------------------

function toValues(a: CustomerAddress): AddressValues {
  return {
    label: a.label ?? '',
    line1: a.line1,
    line2: a.line2 ?? '',
    city: a.city ?? '',
    province: a.province ?? '',
    postalCode: a.postalCode ?? '',
    country: a.country,
  };
}

export function AddressesSection({
  customer: c,
  onSaved,
}: {
  customer: Customer;
  onSaved: (c?: Customer) => void;
}) {
  const access = useCrmAccess();
  const [editing, setEditing] = useState<{
    id: string | null;
    values: AddressValues;
    isDefault: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (message: string) => (next?: Customer) => {
    onSaved(next);
    setEditing(null);
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };

  const save = useMutation({
    mutationFn: (e: NonNullable<typeof editing>) => {
      const body = { ...addressBody(e.values), isDefault: e.isDefault };
      return e.id
        ? api<Customer>(`/customers/${c.id}/addresses/${e.id}`, { method: 'PATCH', body })
        : api<Customer>(`/customers/${c.id}/addresses`, { method: 'POST', body });
    },
    onSuccess: done('Address saved.'),
    onError: fail,
  });
  const makeDefault = useMutation({
    mutationFn: (addressId: string) =>
      api<Customer>(`/customers/${c.id}/addresses/${addressId}`, {
        method: 'PATCH',
        body: { isDefault: true },
      }),
    onSuccess: done('Default address changed.'),
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (addressId: string) =>
      api<void>(`/customers/${c.id}/addresses/${addressId}`, { method: 'DELETE' }),
    onSuccess: () => done('Address removed.')(),
    onError: fail,
  });

  return (
    <Card
      title="Addresses"
      description="The default address is printed on invoices when the customer is on a sale."
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {c.addresses.length === 0 ? (
          <EmptyState title="No addresses" />
        ) : (
          <Table head={['Label', 'Address', 'Country', '']}>
            {c.addresses.map((a) => (
              <tr key={a.id}>
                <Td>
                  {a.label ?? '—'} {a.isDefault && <Badge tone="brand">default</Badge>}
                </Td>
                <Td>{formatAddress(a)}</Td>
                <Td>{a.country}</Td>
                <Td className="whitespace-nowrap text-right">
                  {access.manage && (
                    <>
                      {!a.isDefault && (
                        <Button
                          variant="ghost"
                          className="px-2 py-1"
                          busy={makeDefault.isPending && makeDefault.variables === a.id}
                          onClick={() => makeDefault.mutate(a.id)}
                        >
                          Make default
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className="px-2 py-1"
                        onClick={() => setEditing({ id: a.id, values: toValues(a), isDefault: a.isDefault })}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        className="px-2 py-1"
                        aria-label={`Remove address ${formatAddress(a)}`}
                        onClick={() => {
                          if (confirm('Remove this address?')) remove.mutate(a.id);
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {access.manage &&
          (editing ? (
            <FormShell
              className="space-y-4 rounded-md border border-line p-4"
              onSubmit={() => {
                setError(null);
                save.mutate(editing);
              }}
            >
              <p className="text-sm font-medium">{editing.id ? 'Edit address' : 'New address'}</p>
              <AddressFields
                value={editing.values}
                onChange={(values) => setEditing({ ...editing, values })}
              />
              <Checkbox
                label="Default address"
                checked={editing.isDefault}
                onChange={(e) => setEditing({ ...editing, isDefault: e.target.checked })}
              />
              <div className="flex gap-2">
                <Button type="submit" busy={save.isPending}>
                  Save address
                </Button>
                <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </div>
            </FormShell>
          ) : (
            <Button
              variant="secondary"
              onClick={() =>
                setEditing({ id: null, values: EMPTY_ADDRESS, isDefault: c.addresses.length === 0 })
              }
            >
              Add address
            </Button>
          ))}
      </div>
    </Card>
  );
}

// Purchases ---------------------------------------------------------------------------------------

type SaleRow = Pick<
  Sale,
  'id' | 'invoiceNumber' | 'createdAt' | 'terminalCode' | 'total' | 'returnedTotal' | 'status' | 'currency'
>;

export function PurchasesSection({ customer: c }: { customer: Customer }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const list = useInfiniteQuery({
    queryKey: ['pos-sales', tenantId, 'customer', c.id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SaleRow[]; nextCursor: string | null }>('/sales', {
        query: { customerId: c.id, cursor: pageParam, limit: 25 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card
      title="Purchases"
      description="Sales with this customer on them, newest first."
      actions={
        <Link href={`/pos/sales?customer=${c.id}`} className="text-sm text-brand-700 hover:underline">
          Open in Sales
        </Link>
      }
    >
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : list.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState title="No purchases yet" />
      ) : (
        <>
          <Table head={['Invoice', 'Date', 'Terminal', 'Total', 'Returned', 'Status']}>
            {items.map((s) => (
              <tr key={s.id} className="hover:bg-canvas">
                <Td>
                  <Link
                    href={`/pos/sales/${s.id}`}
                    className="font-mono text-xs font-medium text-brand-700 hover:underline"
                  >
                    {s.invoiceNumber}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(s.createdAt)}</Td>
                <Td className="font-mono text-xs">{s.terminalCode}</Td>
                <Td className="whitespace-nowrap font-medium">{formatMoney(s.total, s.currency)}</Td>
                <Td className="whitespace-nowrap text-xs">
                  {s.returnedTotal > 0 ? formatMoney(s.returnedTotal, s.currency) : '—'}
                </Td>
                <Td>
                  <StatusBadge status={s.status} />
                </Td>
              </tr>
            ))}
          </Table>
          {list.hasNextPage && (
            <div className="mt-4">
              <Button variant="secondary" onClick={() => list.fetchNextPage()} busy={list.isFetchingNextPage}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
