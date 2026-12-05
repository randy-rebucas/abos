'use client';

import type { JournalEntry } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { AccountSelect, BranchSelect, useCurrency } from '@/components/finance-fields';
import { Alert, BackLink, Button, Card, Field, Input, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useFinanceAccess, useFinanceSettings, useGlAccounts } from '@/lib/finance';
import { formatDate, formatMoney, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

interface Line {
  key: number;
  accountId: string;
  branchId: string;
  debit: string;
  credit: string;
  memo: string;
}

let nextKey = 1;
const blank = (): Line => ({ key: nextKey++, accountId: '', branchId: '', debit: '', credit: '', memo: '' });

/** A line's amount: blank is zero, otherwise a valid amount or null. */
function amount(text: string): number | null {
  return text.trim() === '' ? 0 : parseMoney(text);
}

export default function NewJournalPage() {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const qc = useQueryClient();
  const router = useRouter();
  const accounts = useGlAccounts('active');
  const settings = useFinanceSettings();
  const [entryDate, setEntryDate] = useState(todayIso());
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [blank(), blank()]);
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const parsed = lines.map((l) => ({ ...l, d: amount(l.debit), c: amount(l.credit) }));
  const invalid = parsed.some((l) => l.d === null || l.c === null);
  const debits = parsed.reduce((s, l) => s + (l.d ?? 0), 0);
  const credits = parsed.reduce((s, l) => s + (l.c ?? 0), 0);
  const used = parsed.filter((l) => l.accountId || (l.d ?? 0) > 0 || (l.c ?? 0) > 0);
  const complete = used.every((l) => l.accountId && (l.d ?? 0) > 0 !== (l.c ?? 0) > 0);
  const ready =
    !invalid && complete && used.length >= 2 && debits === credits && debits > 0 && memo.trim() !== '';

  const post = useMutation({
    mutationFn: () =>
      api<JournalEntry>('/journals', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          entryDate,
          memo: memo.trim(),
          lines: used.map((l) => ({
            accountId: l.accountId,
            debit: l.d ?? 0,
            credit: l.c ?? 0,
            branchId: l.branchId || null,
            memo: l.memo.trim() || null,
          })),
        },
      }),
    onSuccess: (e) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['journals', tenantId] });
      void qc.invalidateQueries({ queryKey: ['gl-accounts', tenantId] });
      router.push(`/finance/journals/${e.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const update = (k: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));

  if (!access.journals) return <Alert>Your role does not include posting journal entries.</Alert>;
  if (accounts.isLoading) return <Loading />;
  if (accounts.isError) return <Alert>{errorMessage(accounts.error)}</Alert>;
  const locked = settings.data?.lockedThrough;
  const diff = debits - credits;

  return (
    <>
      <BackLink href="/finance/journals">Journals</BackLink>
      <PageHeader
        title="New journal entry"
        description="For what no business document records: opening balances, accruals, depreciation, owner's drawings, corrections."
      />
      <Card>
        <FormShell
          onSubmit={() => {
            setError(null);
            if (ready) post.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
            <Field
              label="Date"
              hint={locked ? `The books are locked through ${formatDate(locked)}.` : undefined}
            >
              <Input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} required />
            </Field>
            <Field label="Memo" hint="What the entry is for; shown in the journal and ledgers">
              <Input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={300} required />
            </Field>
          </div>
          <Table head={['Account', 'Branch', 'Debit', 'Credit', 'Line memo', '']}>
            {parsed.map((l, i) => (
              <tr key={l.key}>
                <Td className="min-w-64">
                  <AccountSelect
                    aria-label={`Line ${i + 1}: account`}
                    accounts={accounts.data?.items ?? []}
                    value={l.accountId}
                    onChange={(e) => update(l.key, { accountId: e.target.value })}
                  />
                </Td>
                <Td className="min-w-36">
                  <BranchSelect
                    aria-label={`Line ${i + 1}: branch`}
                    value={l.branchId}
                    onChange={(e) => update(l.key, { branchId: e.target.value })}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label={`Line ${i + 1}: debit`}
                    inputMode="decimal"
                    value={l.debit}
                    onChange={(e) =>
                      update(l.key, { debit: e.target.value, credit: e.target.value ? '' : l.credit })
                    }
                    className={`w-32 ${l.d === null ? 'border-danger' : ''}`}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label={`Line ${i + 1}: credit`}
                    inputMode="decimal"
                    value={l.credit}
                    onChange={(e) =>
                      update(l.key, { credit: e.target.value, debit: e.target.value ? '' : l.debit })
                    }
                    className={`w-32 ${l.c === null ? 'border-danger' : ''}`}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label={`Line ${i + 1}: memo`}
                    value={l.memo}
                    maxLength={200}
                    onChange={(e) => update(l.key, { memo: e.target.value })}
                  />
                </Td>
                <Td>
                  {lines.length > 2 && (
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
            <tr className="font-medium">
              <Td>Totals</Td>
              <Td>{''}</Td>
              <Td className="whitespace-nowrap tabular-nums">{formatMoney(debits, currency)}</Td>
              <Td className="whitespace-nowrap tabular-nums">{formatMoney(credits, currency)}</Td>
              <Td className={diff === 0 ? 'text-success' : 'text-danger'}>
                {diff === 0
                  ? debits > 0
                    ? 'Balanced'
                    : ''
                  : `Out of balance by ${formatMoney(Math.abs(diff), currency)} (${diff > 0 ? 'more debits' : 'more credits'})`}
              </Td>
              <Td>{''}</Td>
            </tr>
          </Table>
          {lines.length < 200 && (
            <Button type="button" variant="secondary" onClick={() => setLines((ls) => [...ls, blank()])}>
              <Plus className="size-4" aria-hidden /> Add line
            </Button>
          )}
          {invalid && <Alert>Enter amounts such as 1500 or 1,500.00.</Alert>}
          {!invalid && !complete && (
            <Alert kind="info">Each line needs an account and either a debit or a credit, not both.</Alert>
          )}
          {error && <Alert>{error}</Alert>}
          <Button type="submit" busy={post.isPending} disabled={!ready}>
            Post entry
          </Button>
        </FormShell>
      </Card>
    </>
  );
}
