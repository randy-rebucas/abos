'use client';

import type { JournalEntry } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { useCurrency } from '@/components/finance-fields';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { journalSourceHref, SOURCE_LABELS, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatDateTime, formatMoney, humanize, todayIso } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

export default function JournalEntryPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const entry = useQuery({
    queryKey: ['journal', tenantId, id],
    queryFn: () => api<JournalEntry>(`/journals/${id}`),
    enabled: access.read,
  });

  if (!access.read) return <Alert>Your role does not include seeing the journals.</Alert>;
  if (entry.isLoading) return <Loading />;
  if (entry.isError || !entry.data) return <Alert>{errorMessage(entry.error)}</Alert>;
  const e = entry.data;
  const money = (v: number) => (v === 0 ? '' : formatMoney(v, currency));
  const sourceHref = journalSourceHref(e);
  const debits = e.lines.reduce((s, l) => s + l.debit, 0);
  const credits = e.lines.reduce((s, l) => s + l.credit, 0);
  const canReverse =
    access.journals && e.sourceType === 'manual' && !e.reversedByEntryId && !e.reversesEntryId;

  return (
    <>
      <BackLink href="/finance/journals">Journals</BackLink>
      <PageHeader title={`Journal entry ${e.number}`} description={e.memo ?? undefined} />
      <div className="space-y-6">
        {e.reversedByEntryId && (
          <Alert kind="info">
            This entry was reversed by{' '}
            <Link href={`/finance/journals/${e.reversedByEntryId}`} className="font-medium underline">
              its reversing entry
            </Link>
            .
          </Alert>
        )}
        {e.reversesEntryId && (
          <Alert kind="info">
            This entry reverses{' '}
            <Link href={`/finance/journals/${e.reversesEntryId}`} className="font-medium underline">
              an earlier entry
            </Link>
            .
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              [
                'Date',
                <>
                  {formatDate(e.entryDate)}
                  {e.originalDate && (
                    <div className="text-xs text-warn">
                      Moved from {formatDate(e.originalDate)}: that month was locked.
                    </div>
                  )}
                </>,
              ],
              [
                'Source',
                <>
                  {SOURCE_LABELS[e.sourceType]} ({humanize(e.sourceEvent)})
                  {e.sourceNumber && <div className="font-mono text-xs">{e.sourceNumber}</div>}
                  {sourceHref && (
                    <Link href={sourceHref} className="text-xs text-brand-700 hover:underline">
                      Open the document
                    </Link>
                  )}
                </>,
              ],
              ['Total', formatMoney(e.total, currency)],
              [
                'Recorded',
                <>
                  {formatDateTime(e.createdAt)}
                  {e.createdByName && <div className="text-xs text-ink-muted">{e.createdByName}</div>}
                </>,
              ],
            ]}
          />
        </Card>
        <Card title="Lines">
          <Table head={['Account', 'Branch', 'Memo', 'Debit', 'Credit']}>
            {e.lines.map((l) => (
              <tr key={l.id}>
                <Td>
                  {access.read ? (
                    <Link
                      href={`/finance/accounts/${l.accountId}`}
                      className="text-brand-700 hover:underline"
                    >
                      <span className="font-mono text-xs">{l.accountCode}</span> {l.accountName}
                    </Link>
                  ) : (
                    `${l.accountCode} ${l.accountName}`
                  )}
                </Td>
                <Td className="text-ink-muted">{l.branchName ?? '—'}</Td>
                <Td className="text-ink-muted">{l.memo ?? ''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{money(l.debit)}</Td>
                <Td className="whitespace-nowrap tabular-nums">{money(l.credit)}</Td>
              </tr>
            ))}
            <tr className="font-medium">
              <Td>Totals</Td>
              <Td>{''}</Td>
              <Td>{''}</Td>
              <Td className="whitespace-nowrap tabular-nums">{formatMoney(debits, currency)}</Td>
              <Td className="whitespace-nowrap tabular-nums">{formatMoney(credits, currency)}</Td>
            </tr>
          </Table>
        </Card>
        {canReverse && <ReverseForm entry={e} />}
      </div>
    </>
  );
}

function ReverseForm({ entry: e }: { entry: JournalEntry }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [memo, setMemo] = useState(`Reversal of ${e.number}`);
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const reverse = useMutation({
    mutationFn: () => {
      if (!memo.trim()) throw new Error('Enter a memo for the reversing entry.');
      return api<JournalEntry>(`/journals/${e.id}/reverse`, {
        method: 'POST',
        idempotencyKey: key,
        body: { entryDate: date || null, memo: memo.trim() },
      });
    },
    onSuccess: (r) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['journals', tenantId] });
      void qc.invalidateQueries({ queryKey: ['journal', tenantId, e.id] });
      void qc.invalidateQueries({ queryKey: ['gl-accounts', tenantId] });
      router.push(`/finance/journals/${r.id}`);
    },
    onError: (x) => setError(failureMessage(x)),
  });
  if (!open) {
    return (
      <Button variant="danger" onClick={() => setOpen(true)}>
        Reverse this entry
      </Button>
    );
  }
  return (
    <Card
      title="Reverse this entry"
      description="Posts an entry with the debits and credits swapped, on a date in an open month. The original stays in the books."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          reverse.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
          <Field label="Date">
            <Input type="date" value={date} onChange={(x) => setDate(x.target.value)} required />
          </Field>
          <Field label="Memo">
            <Input value={memo} onChange={(x) => setMemo(x.target.value)} maxLength={300} required />
          </Field>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" variant="danger" busy={reverse.isPending}>
            Post reversing entry
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </Card>
  );
}
