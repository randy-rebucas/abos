'use client';

import type { OpenPayable, SupplierPayables, SupplierPayment } from '@abos/contracts';
import { SUPPLIER_PAYMENT_METHODS } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { FormShell } from './customer-form';
import { AccountSelect, useCurrency } from './finance-fields';
import { ReasonAction } from './reason-action';
import { StatusBadge } from './status-badge';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  Select,
  Table,
  Td,
  Tabs,
} from './ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  accountForMethod,
  cashAccounts,
  PAYABLE_BUCKET_LABELS,
  PAYABLE_BUCKETS,
  SUPPLIER_METHOD_LABELS,
  type SupplierPaymentMethod,
  useFinanceAccess,
  useGlAccounts,
} from '@/lib/finance';
import { formatDate, formatMoney, moneyInput, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

/** Aging, payments and the pay form, as tabs within Finance → Payables. */
export function PayablesNav() {
  const access = useFinanceAccess();
  const items = [
    { label: 'Aging', href: '/finance/payables' },
    { label: 'Supplier payments', href: '/finance/payables/payments' },
    ...(access.pay ? [{ label: 'Pay a supplier', href: '/finance/payables/pay' }] : []),
  ];
  return <Tabs items={items} label="Payables" />;
}

export function useSupplierPayables(supplierId: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useFinanceAccess();
  return useQuery({
    queryKey: ['supplier-payables', tenantId, supplierId],
    queryFn: () => api<SupplierPayables>(`/suppliers/${supplierId}/payables`),
    enabled: Boolean(supplierId) && access.payablesRead,
  });
}

/** Invalidates everything a supplier payment changes. */
function usePaymentRefresh() {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return () => {
    for (const k of [
      'supplier-payments',
      'supplier-payment',
      'supplier-payables',
      'payables-aging',
      'gl-accounts',
    ])
      void qc.invalidateQueries({ queryKey: [k, tenantId] });
    void qc.invalidateQueries({ queryKey: ['supplier-invoices', tenantId] });
  };
}

export interface SupplierPaymentFilter {
  supplierId?: string;
  status?: 'posted' | 'voided';
  from?: string;
  to?: string;
}

/** Supplier payments, newest first, with void for payables.pay. */
export function SupplierPaymentsTable({
  filter,
  showSupplier,
}: {
  filter: SupplierPaymentFilter;
  showSupplier: boolean;
}) {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const refresh = usePaymentRefresh();
  const list = useInfiniteQuery({
    queryKey: ['supplier-payments', tenantId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SupplierPayment[]; nextCursor: string | null }>('/supplier-payments', {
        query: { ...filter, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.payablesRead,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [error, setError] = useState<string | null>(null);
  const [voidKey, renewVoidKey] = useIdempotencyKey();
  const voidPayment = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<SupplierPayment>(`/supplier-payments/${id}/void`, {
        method: 'POST',
        idempotencyKey: voidKey,
        body: { reason },
      }),
    onSuccess: () => {
      renewVoidKey();
      setError(null);
      refresh();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const money = (v: number) => formatMoney(v, currency);
  const head = [
    'Number',
    'Paid',
    ...(showSupplier ? ['Supplier'] : []),
    'Method',
    'Amount',
    'Settled',
    'Status',
  ];
  if (access.pay) head.push('');

  if (list.isError) return <Alert>{errorMessage(list.error)}</Alert>;
  if (list.isLoading) return <Loading />;
  if (items.length === 0) return <EmptyState title="No supplier payments" />;
  return (
    <div className="space-y-3">
      {error && <Alert>{error}</Alert>}
      <Table head={head}>
        {items.map((p) => (
          <tr key={p.id}>
            <Td className="whitespace-nowrap">
              <Link
                href={`/finance/payables/payments/${p.id}`}
                className="font-mono text-xs font-medium text-brand-700 hover:underline"
              >
                {p.number}
              </Link>
            </Td>
            <Td className="whitespace-nowrap text-xs">
              {formatDate(p.paidOn)}
              {p.createdByName && <div className="text-ink-muted">{p.createdByName}</div>}
            </Td>
            {showSupplier && <Td>{p.supplierName}</Td>}
            <Td>
              {SUPPLIER_METHOD_LABELS[p.method]}
              {p.paidFromAccountName && <div className="text-xs text-ink-muted">{p.paidFromAccountName}</div>}
              {p.reference && <div className="font-mono text-xs text-ink-muted">{p.reference}</div>}
            </Td>
            <Td className="whitespace-nowrap tabular-nums">
              <span className="font-medium">{money(p.amount)}</span>
              {p.creditsUsed > 0 && (
                <div className="text-xs text-ink-muted">+ {money(p.creditsUsed)} credits</div>
              )}
            </Td>
            <Td className="text-xs">
              {p.allocations.map((a) => (
                <div key={a.invoiceId} className="whitespace-nowrap">
                  {a.invoiceNumber}: {money(a.amount)}
                </div>
              ))}
            </Td>
            <Td>
              <StatusBadge status={p.status} />
              {p.voidReason && <div className="text-xs text-ink-muted">{p.voidReason}</div>}
            </Td>
            {access.pay && (
              <Td className="whitespace-nowrap">
                {p.status === 'posted' && (
                  <ReasonAction
                    label="Void"
                    confirmLabel="Void payment"
                    placeholder="Why is this payment voided?"
                    busy={voidPayment.isPending && voidPayment.variables?.id === p.id}
                    onConfirm={(reason) => voidPayment.mutate({ id: p.id, reason })}
                  />
                )}
              </Td>
            )}
          </tr>
        ))}
      </Table>
      {list.hasNextPage && (
        <Button variant="secondary" onClick={() => list.fetchNextPage()} busy={list.isFetchingNextPage}>
          Load more
        </Button>
      )}
    </div>
  );
}

/** What is owed to one supplier, for the supplier page. */
export function SupplierPayablesCard({ supplierId }: { supplierId: string }) {
  const access = useFinanceAccess();
  const currency = useCurrency();
  const payables = useSupplierPayables(supplierId);
  if (!access.payablesRead) return null;
  const p = payables.data;
  const money = (v: number) => formatMoney(v, currency);
  return (
    <Card
      title="Payables"
      description="Recorded invoices not yet paid, and credits from purchase returns."
      actions={
        access.pay &&
        p &&
        (p.openInvoices.length > 0 || p.credits.length > 0) && (
          <Link href={`/finance/payables/pay?supplier=${supplierId}`}>
            <Button>Pay supplier</Button>
          </Link>
        )
      }
    >
      {payables.isError ? (
        <Alert>{errorMessage(payables.error)}</Alert>
      ) : payables.isLoading || !p ? (
        <Loading />
      ) : (
        <div className="space-y-5">
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-7">
            {PAYABLE_BUCKETS.map((b) => (
              <div key={b}>
                <dt className="text-xs uppercase tracking-wide text-ink-muted">{PAYABLE_BUCKET_LABELS[b]}</dt>
                <dd
                  className={`mt-0.5 tabular-nums ${b !== 'current' && p.aging[b] > 0 ? 'text-danger' : ''}`}
                >
                  {money(p.aging[b])}
                </dd>
              </div>
            ))}
            <div>
              <dt className="text-xs uppercase tracking-wide text-ink-muted">Credits</dt>
              <dd className="mt-0.5 tabular-nums">{money(p.credits.reduce((s, c) => s + c.open, 0))}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-ink-muted">Balance</dt>
              <dd className="mt-0.5 font-semibold tabular-nums">{money(p.balance)}</dd>
            </div>
          </dl>
          {p.openInvoices.length === 0 ? (
            <EmptyState title="No open invoices" />
          ) : (
            <OpenInvoicesTable invoices={p.openInvoices} money={money} />
          )}
          {p.credits.length > 0 && (
            <Table head={['Credit (purchase return)', 'Date', 'Credit', 'Still open']}>
              {p.credits.map((c) => (
                <tr key={c.returnId}>
                  <Td>
                    <Link
                      href={`/procurement/returns/${c.returnId}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {c.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(c.createdAt)}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(c.amount)}</Td>
                  <Td className="whitespace-nowrap font-medium tabular-nums">{money(c.open)}</Td>
                </tr>
              ))}
            </Table>
          )}
          <Link
            href={`/finance/payables/payments?supplier=${supplierId}`}
            className="text-sm text-brand-700 hover:underline"
          >
            See payments to this supplier
          </Link>
        </div>
      )}
    </Card>
  );
}

function OpenInvoicesTable({ invoices, money }: { invoices: OpenPayable[]; money: (v: number) => string }) {
  return (
    <Table head={['Invoice', 'Date', 'Due', 'Total', 'Still owed', 'Overdue']}>
      {invoices.map((i) => (
        <tr key={i.invoiceId}>
          <Td>
            <Link
              href={`/procurement/invoices/${i.invoiceId}`}
              className="font-mono text-xs text-brand-700 hover:underline"
            >
              {i.number}
            </Link>
          </Td>
          <Td className="whitespace-nowrap text-xs">{formatDate(i.invoiceDate)}</Td>
          <Td className="whitespace-nowrap text-xs">{formatDate(i.dueDate)}</Td>
          <Td className="whitespace-nowrap tabular-nums">{money(i.total)}</Td>
          <Td className="whitespace-nowrap font-medium tabular-nums">{money(i.open)}</Td>
          <Td className={`text-xs ${i.daysOverdue > 0 ? 'text-danger' : 'text-ink-muted'}`}>
            {i.daysOverdue > 0 ? `${i.daysOverdue} days` : 'not yet due'}
          </Td>
        </tr>
      ))}
    </Table>
  );
}

/** Oldest due first: what the API does without allocations, shown so it can be changed. */
function oldestFirst(items: OpenPayable[], amount: number): Record<string, string> {
  const sorted = [...items].sort(
    (x, y) => x.dueDate.localeCompare(y.dueDate) || x.invoiceDate.localeCompare(y.invoiceDate),
  );
  const out: Record<string, string> = {};
  let left = amount;
  for (const i of sorted) {
    const take = Math.min(left, i.open);
    out[i.invoiceId] = take > 0 ? moneyInput(take) : '';
    left -= take;
  }
  return out;
}

/** Pay one supplier: money out of a cash account and/or credits from returns, against open invoices. */
export function PaySupplierForm({
  payables: p,
  onPaid,
}: {
  payables: SupplierPayables;
  onPaid: (payment: SupplierPayment) => void;
}) {
  const currency = useCurrency();
  const money = (v: number) => formatMoney(v, currency);
  const refresh = usePaymentRefresh();
  const accounts = useGlAccounts('active');
  const cash = cashAccounts(accounts.data?.items);
  const owed = p.openInvoices.reduce((s, i) => s + i.open, 0);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<SupplierPaymentMethod>('bank_transfer');
  const [paidFrom, setPaidFrom] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(todayIso());
  const [note, setNote] = useState('');
  const [credits, setCredits] = useState<Record<string, string>>({});
  const [choose, setChoose] = useState(false);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  // The usual account for the method, until one is chosen.
  const fromId = paidFrom ?? accountForMethod(method, cash) ?? '';

  const parsedCredits = () => {
    const out: { returnId: string; amount: number }[] = [];
    for (const c of p.credits) {
      const text = credits[c.returnId]?.trim();
      if (!text) continue;
      const n = parseMoney(text);
      if (n === null) throw new Error(`Credit ${c.number}: enter an amount such as 500.00.`);
      if (n === 0) continue;
      if (n > c.open) throw new Error(`Credit ${c.number}: at most ${money(c.open)} is left on it.`);
      out.push({ returnId: c.returnId, amount: n });
    }
    return out;
  };
  /** Credits entered so far (invalid entries count as zero until submit says why). */
  const creditSum = () => {
    try {
      return parsedCredits().reduce((s, x) => s + x.amount, 0);
    } catch {
      return 0;
    }
  };
  const totalNow = () => (parseMoney(amount) ?? 0) + creditSum();

  const pay = useMutation({
    mutationFn: () => {
      const a = amount.trim() === '' ? 0 : parseMoney(amount);
      if (a === null) throw new Error('Amount: enter an amount such as 5000.00, or 0 to use credits only.');
      const used = parsedCredits();
      const creditTotal = used.reduce((s, x) => s + x.amount, 0);
      if (a === 0 && used.length === 0) throw new Error('Enter the amount paid, or a credit to use.');
      if (a > 0 && !fromId) throw new Error('Choose the account the money is paid from.');
      const total = a + creditTotal;
      if (total > owed)
        throw new Error(`${money(owed)} is owed on open invoices; the payment and credits cannot be more.`);
      let allocations: { invoiceId: string; amount: number }[] | null = null;
      if (choose) {
        allocations = [];
        for (const i of p.openInvoices) {
          const text = alloc[i.invoiceId]?.trim();
          if (!text) continue;
          const n = parseMoney(text);
          if (n === null) throw new Error(`Invoice ${i.number}: enter an amount such as 500.00.`);
          if (n === 0) continue;
          if (n > i.open) throw new Error(`Invoice ${i.number}: at most ${money(i.open)} is owed on it.`);
          allocations.push({ invoiceId: i.invoiceId, amount: n });
        }
        const sum = allocations.reduce((s, x) => s + x.amount, 0);
        if (sum !== total)
          throw new Error(
            `The amounts applied (${money(sum)}) must add up to the payment and credits (${money(total)}).`,
          );
      }
      return api<SupplierPayment>('/supplier-payments', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          supplierId: p.supplierId,
          amount: a,
          method,
          paidFromAccountId: a > 0 ? fromId : null,
          reference: reference.trim() || null,
          paidOn: paidOn || null,
          note: note.trim() || null,
          allocations,
          credits: used,
        },
      });
    },
    onSuccess: (payment) => {
      renewKey();
      setError(null);
      refresh();
      onPaid(payment);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (p.openInvoices.length === 0)
    return (
      <EmptyState title="No open invoices">Nothing is owed to this supplier on recorded invoices.</EmptyState>
    );

  return (
    <FormShell
      onSubmit={() => {
        setError(null);
        pay.mutate();
      }}
    >
      <p className="text-sm text-ink-muted">
        Owed on open invoices: <span className="font-medium text-ink">{money(owed)}</span>. Without a choice
        below, the payment settles the invoices due first.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Amount paid" hint="0 when only credits are used">
          <Input
            inputMode="decimal"
            value={amount}
            placeholder={moneyInput(owed)}
            onChange={(e) => {
              setAmount(e.target.value);
              if (choose)
                setAlloc(
                  oldestFirst(
                    p.openInvoices,
                    Math.min(owed, (parseMoney(e.target.value) ?? 0) + creditSum()),
                  ),
                );
            }}
          />
        </Field>
        <Field label="Method">
          <Select value={method} onChange={(e) => setMethod(e.target.value as SupplierPaymentMethod)}>
            {SUPPLIER_PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {SUPPLIER_METHOD_LABELS[m]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Paid from" hint="Cash, bank or e-wallet account">
          <AccountSelect accounts={cash} value={fromId} onChange={(e) => setPaidFrom(e.target.value)} />
        </Field>
        <Field label="Paid on">
          <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
        <Field label="Reference (optional)" hint="Check, transfer or wallet reference">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
        </Field>
        <div className="sm:col-span-1 lg:col-span-3">
          <Field label="Note (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
        </div>
      </div>
      {p.credits.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Credits to use</h3>
          <Table head={['Credit (purchase return)', 'Date', 'Still open', 'Use']}>
            {p.credits.map((c) => (
              <tr key={c.returnId}>
                <Td className="font-mono text-xs">{c.number}</Td>
                <Td className="whitespace-nowrap text-xs">{formatDate(c.createdAt)}</Td>
                <Td className="whitespace-nowrap tabular-nums">{money(c.open)}</Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`Credit used from ${c.number}`}
                      inputMode="decimal"
                      value={credits[c.returnId] ?? ''}
                      onChange={(e) => setCredits({ ...credits, [c.returnId]: e.target.value })}
                      className="w-32"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setCredits({ ...credits, [c.returnId]: moneyInput(c.open) })}
                    >
                      All
                    </Button>
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <Checkbox
        label="Choose which invoices it pays"
        description="Starts with the invoices due first; change the amounts as needed. They must add up to the amount paid plus credits used."
        checked={choose}
        onChange={(e) => {
          setChoose(e.target.checked);
          if (e.target.checked) setAlloc(oldestFirst(p.openInvoices, Math.min(owed, totalNow())));
        }}
      />
      {choose && (
        <Table head={['Invoice', 'Due', 'Still owed', 'Apply']}>
          {p.openInvoices.map((i) => (
            <tr key={i.invoiceId}>
              <Td className="font-mono text-xs">{i.number}</Td>
              <Td className={`whitespace-nowrap text-xs ${i.daysOverdue > 0 ? 'text-danger' : ''}`}>
                {formatDate(i.dueDate)}
              </Td>
              <Td className="whitespace-nowrap tabular-nums">{money(i.open)}</Td>
              <Td>
                <Input
                  aria-label={`Amount applied to ${i.number}`}
                  inputMode="decimal"
                  value={alloc[i.invoiceId] ?? ''}
                  onChange={(e) => setAlloc({ ...alloc, [i.invoiceId]: e.target.value })}
                  className="w-32"
                />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <p className="text-sm">
        Settles <span className="font-medium">{money(totalNow())}</span> of {money(owed)}.
      </p>
      {error && <Alert>{error}</Alert>}
      <Button type="submit" busy={pay.isPending}>
        Record payment
      </Button>
    </FormShell>
  );
}
