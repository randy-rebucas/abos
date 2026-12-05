'use client';

import type { Expense } from '@abos/contracts';
import { EXPENSE_RECEIPT_MAX_BYTES, EXPENSE_RECEIPT_TYPES } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { AccountSelect, useCurrency } from '@/components/finance-fields';
import { ReasonAction } from '@/components/reason-action';
import { StatusBadge } from '@/components/status-badge';
import { Alert, BackLink, Button, Card, Facts, Field, Input, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cashAccounts, useFinanceAccess, useGlAccounts } from '@/lib/finance';
import { formatDate, formatDateTime, formatMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

export default function ExpensePage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const qc = useQueryClient();
  const key = ['expense', tenantId, id];
  const doc = useQuery({
    queryKey: key,
    queryFn: () => api<Expense>(`/expenses/${id}`),
    enabled: access.expensesRead,
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = (x: Expense, message: string) => {
    qc.setQueryData(key, x);
    void qc.invalidateQueries({ queryKey: ['expenses', tenantId] });
    void qc.invalidateQueries({ queryKey: ['payables-aging', tenantId] });
    void qc.invalidateQueries({ queryKey: ['gl-accounts', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };

  const [voidKey, renewVoidKey] = useIdempotencyKey();
  const voidIt = useMutation({
    mutationFn: (reason: string) =>
      api<Expense>(`/expenses/${id}/void`, { method: 'POST', idempotencyKey: voidKey, body: { reason } }),
    onSuccess: (x) => {
      renewVoidKey();
      apply(x, 'Expense voided; its journal entries were reversed.');
    },
    onError: fail,
  });
  const attach = useMutation({
    mutationFn: (file: File) => {
      if (!(EXPENSE_RECEIPT_TYPES as readonly string[]).includes(file.type))
        throw new Error(
          'Choose a JPEG, PNG or WebP photo. (iPhone HEIC photos: set the camera to "Most compatible".)',
        );
      if (file.size > EXPENSE_RECEIPT_MAX_BYTES) throw new Error('The photo can be at most 5 MB.');
      return upload<Expense>(`/expenses/${id}/receipt`, file);
    },
    onSuccess: (x) => apply(x, 'Receipt photo saved.'),
    onError: fail,
  });

  if (!access.expensesRead) return <Alert>Your role does not include expenses.</Alert>;
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const x = doc.data;

  return (
    <>
      <BackLink href="/finance/expenses">Expenses</BackLink>
      <PageHeader
        title={`Expense ${x.number}`}
        description={x.description}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={x.status} />
            {access.expenses && x.status !== 'voided' && (
              <ReasonAction
                label="Void"
                confirmLabel="Void expense"
                placeholder="Why is this expense voided?"
                busy={voidIt.isPending}
                onConfirm={(reason) => voidIt.mutate(reason)}
              />
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {x.status === 'voided' && (
          <Alert>
            Voided {formatDateTime(x.voidedAt)}
            {x.voidReason ? `: ${x.voidReason}` : '.'}
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              ['Date', formatDate(x.expenseDate)],
              ['Branch', x.branchName ?? '—'],
              ['Category', `${x.categoryName} (${x.accountName})`],
              [
                'Paid to',
                x.supplierId ? (
                  auth.can('procurement.read') ? (
                    <Link href={`/suppliers/${x.supplierId}`} className="text-brand-700 hover:underline">
                      {x.supplierName}
                    </Link>
                  ) : (
                    x.supplierName
                  )
                ) : (
                  (x.payee ?? '—')
                ),
              ],
              ['Reference', x.reference ?? '—'],
              ['Amount', formatMoney(x.amount, currency)],
              ['Input VAT', formatMoney(x.vatAmount, currency)],
              ['Cost before VAT', formatMoney(x.amount - x.vatAmount, currency)],
              [
                'Payment',
                x.status === 'paid' ? (
                  <>
                    Paid {formatDate(x.paidOn)}
                    {x.paidFromAccountName && (
                      <div className="text-xs text-ink-muted">from {x.paidFromAccountName}</div>
                    )}
                  </>
                ) : x.status === 'unpaid' ? (
                  x.dueDate ? (
                    `Unpaid, due ${formatDate(x.dueDate)}`
                  ) : (
                    'Unpaid'
                  )
                ) : (
                  '—'
                ),
              ],
              [
                'Recorded',
                <>
                  {formatDateTime(x.createdAt)}
                  {x.createdByName && <div className="text-xs text-ink-muted">{x.createdByName}</div>}
                </>,
              ],
              [
                'Journal',
                access.read ? (
                  <Link
                    href={`/finance/journals?sourceType=expense&q=${encodeURIComponent(x.number)}`}
                    className="text-brand-700 hover:underline"
                  >
                    See the entries
                  </Link>
                ) : (
                  '—'
                ),
              ],
            ]}
          />
        </Card>
        {access.expenses && x.status === 'unpaid' && (
          <PayForm expense={x} onPaid={(e) => apply(e, 'Bill paid.')} />
        )}
        <Card
          title="Receipt"
          description="A photo of the official receipt or invoice, kept with the expense."
        >
          <div className="flex flex-wrap items-start gap-4">
            {x.receiptUrl ? (
              <a href={x.receiptUrl} target="_blank" rel="noreferrer">
                {/* A signed, short-lived link to private object storage. */}
                <img
                  src={x.receiptUrl}
                  alt={`Receipt for ${x.number}`}
                  className="max-h-80 max-w-xs rounded-md border border-line object-contain"
                />
              </a>
            ) : (
              <p className="text-sm text-ink-muted">No photo attached.</p>
            )}
            {access.expenses && x.status !== 'voided' && (
              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-3.5 py-2 text-sm font-medium hover:bg-canvas">
                <Camera className="size-4" aria-hidden />
                {attach.isPending ? 'Uploading…' : x.receiptUrl ? 'Replace photo' : 'Take or choose a photo'}
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  disabled={attach.isPending}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) attach.mutate(f);
                  }}
                />
              </label>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

function PayForm({ expense: x, onPaid }: { expense: Expense; onPaid: (e: Expense) => void }) {
  const accounts = useGlAccounts('active');
  const cash = cashAccounts(accounts.data?.items);
  const [from, setFrom] = useState('');
  const [paidOn, setPaidOn] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const pay = useMutation({
    mutationFn: () => {
      if (!from) throw new Error('Choose the account the bill is paid from.');
      return api<Expense>(`/expenses/${x.id}/pay`, {
        method: 'POST',
        idempotencyKey: key,
        body: { paidFromAccountId: from, paidOn: paidOn || null },
      });
    },
    onSuccess: (e) => {
      renewKey();
      setError(null);
      onPaid(e);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card title="Pay this bill">
      <FormShell
        onSubmit={() => {
          setError(null);
          pay.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
          <Field label="Paid from" hint="Cash on hand, a bank account or an e-wallet">
            <AccountSelect accounts={cash} value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Paid on">
            <Input
              type="date"
              value={paidOn}
              min={x.expenseDate}
              onChange={(e) => setPaidOn(e.target.value)}
            />
          </Field>
        </div>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" busy={pay.isPending}>
          Pay bill
        </Button>
      </FormShell>
    </Card>
  );
}
