'use client';

import type { Expense } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { AccountSelect, BranchSelect, useCurrency } from '@/components/finance-fields';
import { Alert, BackLink, Button, Card, Field, Input, Loading, PageHeader, Select } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cashAccounts, useExpenseCategories, useFinanceAccess, useGlAccounts } from '@/lib/finance';
import { formatMoney, moneyInput, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey, useSuppliers } from '@/lib/queries';

export default function NewExpensePage() {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const qc = useQueryClient();
  const router = useRouter();
  const categories = useExpenseCategories();
  const accounts = useGlAccounts('active');
  const suppliers = useSuppliers();
  const canPickSupplier = auth.has('procurement') && auth.can('procurement.read');

  const [expenseDate, setExpenseDate] = useState(todayIso());
  const [branchId, setBranchId] = useState(auth.branchId ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [payee, setPayee] = useState('');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [vat, setVat] = useState('');
  const [paidNow, setPaidNow] = useState(true);
  const [paidFrom, setPaidFrom] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const cash = cashAccounts(accounts.data?.items);
  const activeCategories = (categories.data?.items ?? []).filter((c) => c.status === 'active');

  const save = useMutation({
    mutationFn: () => {
      const a = parseMoney(amount);
      if (a === null || a <= 0) throw new Error('Amount: enter what was paid or is owed, such as 1500.00.');
      const v = vat.trim() === '' ? 0 : parseMoney(vat);
      if (v === null) throw new Error('VAT: enter an amount such as 160.71, or leave it empty.');
      if (v >= a) throw new Error('The VAT must be less than the amount.');
      if (!categoryId) throw new Error('Choose a category.');
      if (paidNow && !paidFrom)
        throw new Error('Choose the account it was paid from, or choose "Pay later".');
      if (!paidNow && dueDate && dueDate < expenseDate)
        throw new Error('The due date is before the expense date.');
      return api<Expense>('/expenses', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          expenseDate,
          branchId: branchId || null,
          categoryId,
          supplierId: supplierId || null,
          payee: payee.trim() || null,
          description: description.trim(),
          reference: reference.trim() || null,
          amount: a,
          vatAmount: v,
          paidFromAccountId: paidNow ? paidFrom : null,
          dueDate: paidNow ? null : dueDate || null,
        },
      });
    },
    onSuccess: (x) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['expenses', tenantId] });
      void qc.invalidateQueries({ queryKey: ['gl-accounts', tenantId] });
      void qc.invalidateQueries({ queryKey: ['payables-aging', tenantId] });
      router.push(`/finance/expenses/${x.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.expenses) return <Alert>Your role does not include recording expenses.</Alert>;
  if (categories.isLoading || accounts.isLoading) return <Loading />;
  if (categories.isError) return <Alert>{errorMessage(categories.error)}</Alert>;
  if (accounts.isError) return <Alert>{errorMessage(accounts.error)}</Alert>;
  const parsedAmount = parseMoney(amount);

  return (
    <>
      <BackLink href="/finance/expenses">Expenses</BackLink>
      <PageHeader
        title="New expense"
        description="Record a cost paid now from cash, bank or an e-wallet, or a bill to pay later. You can attach the receipt photo next."
      />
      {activeCategories.length === 0 ? (
        <Alert>
          There are no active expense categories.{' '}
          {access.accounts ? (
            <Link href="/settings/finance" className="font-medium underline">
              Add one under Settings → Finance
            </Link>
          ) : (
            'Ask someone who manages the chart of accounts to add one.'
          )}
          .
        </Alert>
      ) : (
        <Card>
          <FormShell
            onSubmit={() => {
              setError(null);
              save.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Date">
                <Input
                  type="date"
                  value={expenseDate}
                  onChange={(e) => setExpenseDate(e.target.value)}
                  required
                />
              </Field>
              <Field label="Branch">
                <BranchSelect value={branchId} onChange={(e) => setBranchId(e.target.value)} />
              </Field>
              <Field label="Category">
                <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
                  <option value="">Choose a category</option>
                  {activeCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {canPickSupplier && (
                <Field label="Supplier (optional)" hint="When a supplier in your directory billed it">
                  <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    <option value="">Not a listed supplier</option>
                    {(suppliers.data?.items ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Payee (optional)" hint="Who was paid, e.g. the utility or landlord">
                <Input value={payee} onChange={(e) => setPayee(e.target.value)} maxLength={120} />
              </Field>
              <Field label="Reference (optional)" hint="The OR or invoice number on the receipt">
                <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} />
              </Field>
            </div>
            <Field label="Description">
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={300}
                required
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Amount" hint="The total paid or owed, VAT included">
                <Input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </Field>
              <Field label="Input VAT (optional)" hint="The VAT inside the amount, from a VAT receipt">
                <div className="flex gap-2">
                  <Input inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} />
                  <Button
                    type="button"
                    variant="secondary"
                    className="whitespace-nowrap"
                    disabled={parsedAmount === null || parsedAmount <= 0}
                    onClick={() =>
                      parsedAmount !== null && setVat(moneyInput(Math.round((parsedAmount * 12) / 112)))
                    }
                  >
                    VAT 12% inclusive
                  </Button>
                </div>
              </Field>
              {parsedAmount !== null && parsedAmount > 0 && (
                <div className="pt-7 text-sm text-ink-muted">
                  Cost before VAT: {formatMoney(parsedAmount - (parseMoney(vat || '0') ?? 0), currency)}
                </div>
              )}
            </div>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Payment</legend>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="paid"
                    checked={paidNow}
                    onChange={() => setPaidNow(true)}
                    className="accent-brand-600"
                  />
                  Paid now
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="paid"
                    checked={!paidNow}
                    onChange={() => setPaidNow(false)}
                    className="accent-brand-600"
                  />
                  Pay later (a bill)
                </label>
              </div>
              {paidNow ? (
                <Field label="Paid from" hint="Cash on hand, a bank account or an e-wallet">
                  <AccountSelect
                    accounts={cash}
                    value={paidFrom}
                    onChange={(e) => setPaidFrom(e.target.value)}
                    className="max-w-md"
                  />
                </Field>
              ) : (
                <Field label="Due date (optional)">
                  <Input
                    type="date"
                    value={dueDate}
                    min={expenseDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="max-w-xs"
                  />
                </Field>
              )}
            </fieldset>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" busy={save.isPending}>
              Record expense
            </Button>
          </FormShell>
        </Card>
      )}
    </>
  );
}
