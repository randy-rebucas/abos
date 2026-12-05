'use client';

import type { Customer, CustomerAccount, CustomerPayment, OpenItem, Statement } from '@abos/contracts';
import { AGING_BUCKETS, COLLECTION_METHODS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { FormShell } from './customer-form';
import { CollectionsTable } from './customer-payments';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  Select,
  Table,
  Td,
} from './ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  AGING_LABELS,
  type CollectionMethod,
  COLLECTION_LABELS,
  ENTRY_KIND_LABELS,
  useCrmAccess,
  wholeNumber,
} from '@/lib/crm';
import { formatDate, formatDateTime, formatMoney, moneyInput, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

function openItemLabel(i: OpenItem): string {
  return i.invoiceNumber ?? i.reason ?? ENTRY_KIND_LABELS[i.kind];
}

/**
 * A customer's account (wholesale): credit terms, what they owe and how old it is, the open items,
 * a statement, payments received, and adjustments.
 */
export function AccountSection({
  customer: c,
  onChanged,
}: {
  customer: Customer;
  onChanged: (c?: Customer) => void;
}) {
  const auth = useAuth();
  const access = useCrmAccess();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const money = (v: number | null) => formatMoney(v, currency);
  const [asOf, setAsOf] = useState('');
  const key = ['customer-account', tenantId, c.id];
  const account = useQuery({
    queryKey: [...key, asOf],
    queryFn: () => api<CustomerAccount>(`/customers/${c.id}/account`, { query: { asOf: asOf || undefined } }),
  });
  const refresh = (next?: Customer) => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['customer-statement', tenantId, c.id] });
    void qc.invalidateQueries({ queryKey: ['customer-payments', tenantId] });
    void qc.invalidateQueries({ queryKey: ['receivables-aging', tenantId] });
    onChanged(next);
  };
  const a = account.data;

  return (
    <div className="space-y-6">
      <Card
        title="Balance"
        actions={
          <label className="flex items-center gap-2 whitespace-nowrap text-sm text-ink-muted">
            As of
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="w-40" />
          </label>
        }
      >
        {account.isError ? (
          <Alert>{errorMessage(account.error)}</Alert>
        ) : !a ? (
          <Loading />
        ) : (
          <div className="space-y-5">
            <Facts
              items={[
                ['Owed', <span className="font-semibold">{money(a.credit.balance)}</span>],
                ['Credit limit', a.credit.creditLimit === null ? 'No credit' : money(a.credit.creditLimit)],
                ['Available', a.credit.available === null ? '—' : money(a.credit.available)],
                [
                  'Overdue',
                  <span className={a.credit.overdue > 0 ? 'font-medium text-danger' : undefined}>
                    {money(a.credit.overdue)}
                  </span>,
                ],
                [
                  'Terms',
                  a.credit.paymentTermsDays === 0 ? 'Due on purchase' : `${a.credit.paymentTermsDays} days`,
                ],
                ['On hold', a.credit.creditHold ? 'Yes: no new charges' : 'No'],
              ]}
            />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
              {AGING_BUCKETS.map((b) => (
                <div key={b} className="rounded-md border border-line px-3 py-2">
                  <p className="text-xs text-ink-muted">{AGING_LABELS[b]}</p>
                  <p
                    className={`font-medium tabular-nums ${b !== 'current' && a.aging[b] > 0 ? 'text-danger' : ''}`}
                  >
                    {money(a.aging[b])}
                  </p>
                </div>
              ))}
              <div className="rounded-md border border-line bg-canvas px-3 py-2">
                <p className="text-xs text-ink-muted">Total</p>
                <p className="font-semibold tabular-nums">{money(a.aging.total)}</p>
              </div>
            </div>
            <OpenItems items={a.openItems} money={money} />
          </div>
        )}
      </Card>

      {access.collect && a && a.openItems.length > 0 && (
        <PaymentForm customer={c} openItems={a.openItems} money={money} onDone={() => refresh()} />
      )}
      {access.credit && <CreditForm customer={c} onDone={refresh} />}
      {access.credit && a && (
        <AdjustmentForm customer={c} openItems={a.openItems} money={money} onDone={() => refresh()} />
      )}
      <StatementCard customer={c} money={money} />
      <Card title="Payments received">
        <CollectionsTable filter={{ customerId: c.id }} showCustomer={false} onVoided={() => refresh()} />
      </Card>
    </div>
  );
}

function OpenItems({ items, money }: { items: OpenItem[]; money: (v: number) => string }) {
  if (items.length === 0) return <EmptyState title="Nothing owed" />;
  return (
    <Table head={['Item', 'Date', 'Due', 'Amount', 'Still owed', 'Overdue']}>
      {items.map((i) => (
        <tr key={i.entryId}>
          <Td>
            {i.saleId ? (
              <Link
                href={`/pos/sales/${i.saleId}`}
                className="font-mono text-xs text-brand-700 hover:underline"
              >
                {i.invoiceNumber ?? 'Sale'}
              </Link>
            ) : (
              ENTRY_KIND_LABELS[i.kind]
            )}
            {i.reason && <div className="text-xs text-ink-muted">{i.reason}</div>}
          </Td>
          <Td className="whitespace-nowrap text-xs">{formatDate(i.createdAt)}</Td>
          <Td className="whitespace-nowrap text-xs">{i.dueDate ? formatDate(i.dueDate) : '—'}</Td>
          <Td className="whitespace-nowrap tabular-nums">{money(i.amount)}</Td>
          <Td className="whitespace-nowrap font-medium tabular-nums">{money(i.open)}</Td>
          <Td className={`text-xs ${i.daysOverdue > 0 ? 'text-danger' : 'text-ink-muted'}`}>
            {i.daysOverdue > 0 ? `${i.daysOverdue} days` : 'not yet due'}
          </Td>
        </tr>
      ))}
    </Table>
  );
}

/** Oldest first: what the API does without allocations, shown so the cashier can change it. */
function oldestFirst(items: OpenItem[], amount: number): Record<string, string> {
  const sorted = [...items].sort(
    (x, y) =>
      (x.dueDate ?? x.createdAt.slice(0, 10)).localeCompare(y.dueDate ?? y.createdAt.slice(0, 10)) ||
      x.createdAt.localeCompare(y.createdAt),
  );
  const out: Record<string, string> = {};
  let left = amount;
  for (const i of sorted) {
    const take = Math.min(left, i.open);
    out[i.entryId] = take > 0 ? moneyInput(take) : '';
    left -= take;
  }
  return out;
}

function PaymentForm({
  customer: c,
  openItems,
  money,
  onDone,
}: {
  customer: Customer;
  openItems: OpenItem[];
  money: (v: number) => string;
  onDone: () => void;
}) {
  const owed = openItems.reduce((s, i) => s + i.open, 0);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<CollectionMethod>('cash');
  const [reference, setReference] = useState('');
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [note, setNote] = useState('');
  const [choose, setChoose] = useState(false);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();
  const auth = useAuth();

  const record = useMutation({
    mutationFn: () => {
      const v = parseMoney(amount);
      if (v === null || v <= 0) throw new Error('Enter the amount received.');
      if (v > owed) throw new Error(`The customer owes ${money(owed)}; a payment cannot be more than that.`);
      let allocations: { entryId: string; amount: number }[] | null = null;
      if (choose) {
        allocations = [];
        for (const i of openItems) {
          const text = alloc[i.entryId]?.trim();
          if (!text) continue;
          const n = parseMoney(text);
          if (n === null) throw new Error(`${openItemLabel(i)}: enter an amount such as 500.00.`);
          if (n === 0) continue;
          if (n > i.open) throw new Error(`${openItemLabel(i)}: at most ${money(i.open)} is owed on it.`);
          allocations.push({ entryId: i.entryId, amount: n });
        }
        const sum = allocations.reduce((s, x) => s + x.amount, 0);
        if (sum !== v)
          throw new Error(`The amounts applied (${money(sum)}) must add up to the payment (${money(v)}).`);
      }
      return api<CustomerPayment>('/customer-payments', {
        method: 'POST',
        idempotencyKey: idemKey,
        body: {
          customerId: c.id,
          amount: v,
          method,
          reference: reference.trim() || null,
          receivedOn: receivedOn || null,
          branchId: auth.branchId ?? null,
          note: note.trim() || null,
          allocations,
        },
      });
    },
    onSuccess: (p) => {
      renewKey();
      setAmount('');
      setReference('');
      setNote('');
      setChoose(false);
      setAlloc({});
      setError(null);
      setNotice(`Payment ${p.number} recorded: ${money(p.amount)}.`);
      onDone();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <Card
      title="Record a payment"
      description={`What the customer paid against their account. Owed now: ${money(owed)}. Without a choice below it settles the oldest items first.`}
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          record.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Amount">
            <Input
              inputMode="decimal"
              value={amount}
              placeholder={moneyInput(owed)}
              onChange={(e) => {
                setAmount(e.target.value);
                const v = parseMoney(e.target.value);
                if (choose && v !== null) setAlloc(oldestFirst(openItems, v));
              }}
            />
          </Field>
          <Field label="Method">
            <Select value={method} onChange={(e) => setMethod(e.target.value as CollectionMethod)}>
              {COLLECTION_METHODS.map((m) => (
                <option key={m} value={m}>
                  {COLLECTION_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reference" hint="Check number, bank or wallet reference">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Received on">
            <Input type="date" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
          </Field>
        </div>
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <Checkbox
          label="Choose which items it pays"
          description="Starts oldest first; change the amounts as the customer asks."
          checked={choose}
          onChange={(e) => {
            setChoose(e.target.checked);
            if (e.target.checked) setAlloc(oldestFirst(openItems, parseMoney(amount) ?? 0));
          }}
        />
        {choose && (
          <Table head={['Item', 'Due', 'Still owed', 'Apply']}>
            {openItems.map((i) => (
              <tr key={i.entryId}>
                <Td>{openItemLabel(i)}</Td>
                <Td className="whitespace-nowrap text-xs">{i.dueDate ? formatDate(i.dueDate) : '—'}</Td>
                <Td className="whitespace-nowrap tabular-nums">{money(i.open)}</Td>
                <Td>
                  <Input
                    aria-label={`Amount applied to ${openItemLabel(i)}`}
                    inputMode="decimal"
                    value={alloc[i.entryId] ?? ''}
                    onChange={(e) => setAlloc({ ...alloc, [i.entryId]: e.target.value })}
                    className="w-32"
                  />
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Button type="submit" busy={record.isPending}>
          Record payment
        </Button>
      </FormShell>
    </Card>
  );
}

function CreditForm({ customer: c, onDone }: { customer: Customer; onDone: (c: Customer) => void }) {
  const [limit, setLimit] = useState(moneyInput(c.credit.creditLimit));
  const [terms, setTerms] = useState(String(c.credit.paymentTermsDays));
  const [hold, setHold] = useState(c.credit.creditHold);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      let creditLimit: number | null = null;
      if (limit.trim()) {
        creditLimit = parseMoney(limit);
        if (creditLimit === null)
          throw new Error('Credit limit: enter an amount such as 20000, or leave it empty.');
      }
      return api<Customer>(`/customers/${c.id}/credit`, {
        method: 'PUT',
        body: {
          creditLimit,
          paymentTermsDays: wholeNumber(terms, 'Payment terms', 0, 365),
          creditHold: hold,
        },
      });
    },
    onSuccess: (next) => {
      setError(null);
      setNotice('Credit terms saved.');
      onDone(next);
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });
  return (
    <Card
      title="Credit terms"
      description="A credit limit lets the customer charge purchases to their account at the till."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Credit limit" hint="Leave empty for no credit">
            <Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </Field>
          <Field label="Payment terms (days)" hint="0: due on the day of purchase">
            <Input type="number" min={0} max={365} value={terms} onChange={(e) => setTerms(e.target.value)} />
          </Field>
          <div className="pt-7">
            <Checkbox
              label="Credit on hold"
              description="No new charges until released"
              checked={hold}
              onChange={(e) => setHold(e.target.checked)}
            />
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Button type="submit" busy={save.isPending}>
          Save credit terms
        </Button>
      </FormShell>
    </Card>
  );
}

function AdjustmentForm({
  customer: c,
  openItems,
  money,
  onDone,
}: {
  customer: Customer;
  openItems: OpenItem[];
  money: (v: number) => string;
  onDone: () => void;
}) {
  const [direction, setDirection] = useState<'debit' | 'credit'>('debit');
  const [kind, setKind] = useState<'adjustment' | 'opening'>('adjustment');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [entryId, setEntryId] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();
  const target = openItems.find((i) => i.entryId === entryId);

  const post = useMutation({
    mutationFn: () => {
      const v = parseMoney(amount);
      if (v === null || v <= 0) throw new Error('Enter an amount above zero.');
      if (!reason.trim()) throw new Error('Enter the reason.');
      if (direction === 'credit') {
        if (!target) throw new Error('Choose the open item this credit reduces.');
        if (v > target.open) throw new Error(`At most ${money(target.open)} is owed on that item.`);
      }
      return api<CustomerAccount>(`/customers/${c.id}/account/adjustments`, {
        method: 'POST',
        idempotencyKey: idemKey,
        body:
          direction === 'debit'
            ? { kind, amount: v, reason: reason.trim(), dueDate: dueDate || null, appliesToEntryId: null }
            : {
                kind: 'adjustment',
                amount: -v,
                reason: reason.trim(),
                dueDate: null,
                appliesToEntryId: entryId,
              },
      });
    },
    onSuccess: () => {
      renewKey();
      setAmount('');
      setReason('');
      setDueDate('');
      setEntryId('');
      setError(null);
      setNotice('Adjustment posted.');
      onDone();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <Card
      title="Adjust the account"
      description="A debit adds an amount owed (e.g. an opening balance or a charge outside the POS). A credit reduces one open item (e.g. a write-off)."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          post.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Type">
            <Select value={direction} onChange={(e) => setDirection(e.target.value as 'debit' | 'credit')}>
              <option value="debit">Debit: customer owes more</option>
              <option value="credit" disabled={openItems.length === 0}>
                Credit: reduce an open item
              </option>
            </Select>
          </Field>
          {direction === 'debit' ? (
            <>
              <Field label="Kind">
                <Select value={kind} onChange={(e) => setKind(e.target.value as 'adjustment' | 'opening')}>
                  <option value="adjustment">Adjustment</option>
                  <option value="opening">Opening balance</option>
                </Select>
              </Field>
              <Field label="Due date" hint="Empty: due by the payment terms">
                <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </Field>
            </>
          ) : (
            <Field label="Open item">
              <Select value={entryId} onChange={(e) => setEntryId(e.target.value)}>
                <option value="">Choose…</option>
                {openItems.map((i) => (
                  <option key={i.entryId} value={i.entryId}>
                    {openItemLabel(i)} · {money(i.open)} owed
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Amount">
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
        <Field label="Reason">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Button type="submit" busy={post.isPending}>
          Post adjustment
        </Button>
      </FormShell>
    </Card>
  );
}

function monthStart(): string {
  return `${todayIso().slice(0, 8)}01`;
}

function StatementCard({ customer: c, money }: { customer: Customer; money: (v: number) => string }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIso());
  const statement = useQuery({
    queryKey: ['customer-statement', tenantId, c.id, from, to],
    queryFn: () =>
      api<Statement>(`/customers/${c.id}/account/statement`, {
        query: { from: from || undefined, to: to || undefined },
      }),
  });
  const s = statement.data;
  return (
    <Card
      title="Statement"
      actions={
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <label className="flex items-center gap-2">
            From
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
          </label>
          <label className="flex items-center gap-2">
            To
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
          </label>
        </div>
      }
    >
      {statement.isError ? (
        <Alert>{errorMessage(statement.error)}</Alert>
      ) : !s ? (
        <Loading />
      ) : (
        <div className="space-y-3">
          <Table head={['Date', 'Entry', 'Reference', 'Due', 'Charges', 'Credits', 'Balance']}>
            <tr className="bg-canvas">
              <Td className="text-xs">{s.from ? formatDate(s.from) : ''}</Td>
              <Td className="font-medium">Opening balance</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td className="whitespace-nowrap font-medium tabular-nums">{money(s.openingBalance)}</Td>
            </tr>
            {s.entries.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(e.createdAt)}</Td>
                <Td>
                  {ENTRY_KIND_LABELS[e.kind]}
                  {e.reason && <div className="text-xs text-ink-muted">{e.reason}</div>}
                </Td>
                <Td className="font-mono text-xs">
                  {e.saleId ? (
                    <Link href={`/pos/sales/${e.saleId}`} className="text-brand-700 hover:underline">
                      {e.invoiceNumber ?? 'Sale'}
                    </Link>
                  ) : e.returnId ? (
                    <Link href={`/pos/returns/${e.returnId}`} className="text-brand-700 hover:underline">
                      Return
                    </Link>
                  ) : (
                    (e.paymentNumber ?? '—')
                  )}
                </Td>
                <Td className="whitespace-nowrap text-xs">{e.dueDate ? formatDate(e.dueDate) : ''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{e.amount > 0 ? money(e.amount) : ''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{e.amount < 0 ? money(-e.amount) : ''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{money(e.balanceAfter)}</Td>
              </tr>
            ))}
            <tr className="bg-canvas">
              <Td className="text-xs">{s.to ? formatDate(s.to) : ''}</Td>
              <Td className="font-medium">Closing balance</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td className="whitespace-nowrap font-semibold tabular-nums">{money(s.closingBalance)}</Td>
            </tr>
          </Table>
          {s.entries.length === 0 && <p className="text-sm text-ink-muted">No entries in this period.</p>}
        </div>
      )}
    </Card>
  );
}
