'use client';

import type { ExpenseCategory, FinanceSettings } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { AccountSelect } from '@/components/finance-fields';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  accountLabel,
  MONTH_NAMES,
  monthEnd,
  monthName,
  useExpenseCategories,
  useFinanceAccess,
  useFinanceSettings,
  useGlAccounts,
} from '@/lib/finance';
import { formatDate, formatDateTime, todayIso } from '@/lib/format';

export default function FinanceSettingsPage() {
  const access = useFinanceAccess();
  const settings = useFinanceSettings();
  if (!access.on) return <EmptyState title="Finance is not part of this business's plan" />;
  return (
    <>
      <PageHeader
        title="Finance"
        description="The month lock, the fiscal year and the categories expenses are recorded under."
      />
      <div className="space-y-6">
        {settings.isError ? (
          <Alert>{errorMessage(settings.error)}</Alert>
        ) : settings.isLoading || !settings.data ? (
          <Loading />
        ) : (
          <>
            <LockCard settings={settings.data} canLock={access.lock} />
            <FiscalYearCard
              key={settings.data.updatedAt ?? 'none'}
              settings={settings.data}
              canEdit={access.accounts}
            />
          </>
        )}
        {access.chart && <CategoriesCard canEdit={access.accounts} />}
      </div>
    </>
  );
}

/** "YYYY-MM" of the last month that has ended. */
function lastEndedMonth(): string {
  const [y, m] = todayIso().split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function LockCard({ settings: s, canLock }: { settings: FinanceSettings; canLock: boolean }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [month, setMonth] = useState(lastEndedMonth());
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useMutation({
    mutationFn: (lockedThrough: string | null) => {
      const reopening =
        s.lockedThrough !== null && (lockedThrough === null || lockedThrough < s.lockedThrough);
      if (reopening && !reason.trim()) throw new Error('Give a reason for reopening months.');
      return api<FinanceSettings>('/finance/lock', {
        method: 'PUT',
        body: { lockedThrough, reason: reason.trim() || null },
      });
    },
    onSuccess: (next) => {
      qc.setQueryData(['finance-settings', tenantId], next);
      setReason('');
      setError(null);
      setNotice(
        next.lockedThrough
          ? `The books are locked through ${formatDate(next.lockedThrough)}.`
          : 'Every month is open.',
      );
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });
  const chosenEnd = month ? monthEnd(month) : null;
  const ended = chosenEnd !== null && chosenEnd < todayIso();
  const reopening = s.lockedThrough !== null && chosenEnd !== null && chosenEnd < s.lockedThrough;

  return (
    <Card
      title="Month lock"
      description="Nothing can be posted on or before the locked date. Documents dated in a locked month post on the first open day, and say so."
    >
      <div className="space-y-4">
        <p className="text-sm">
          {s.lockedThrough ? (
            <>
              Locked through <span className="font-medium">{formatDate(s.lockedThrough)}</span> (
              {monthName(s.lockedThrough)}).
            </>
          ) : (
            'No month is locked.'
          )}
          {s.updatedAt && (
            <span className="text-ink-muted"> Last changed {formatDateTime(s.updatedAt)}.</span>
          )}
        </p>
        {canLock ? (
          <FormShell
            onSubmit={() => {
              setError(null);
              if (chosenEnd && ended) lock.mutate(chosenEnd);
            }}
          >
            <div className="grid gap-4 sm:grid-cols-[200px_1fr]">
              <Field label="Lock through the end of" hint="A month that has ended">
                <Input
                  type="month"
                  value={month}
                  max={lastEndedMonth()}
                  onChange={(e) => setMonth(e.target.value)}
                  required
                />
              </Field>
              <Field
                label={reopening ? 'Reason' : 'Reason (optional)'}
                hint="Required when reopening months; kept in the audit log"
              >
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
              </Field>
            </div>
            {month && !ended && <Alert kind="info">That month has not ended yet.</Alert>}
            {error && <Alert>{error}</Alert>}
            {notice && <Alert kind="success">{notice}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" busy={lock.isPending && lock.variables !== null} disabled={!ended}>
                {chosenEnd
                  ? reopening
                    ? `Reopen: move the lock back to ${monthName(chosenEnd)}`
                    : `Lock through ${monthName(chosenEnd)}`
                  : 'Lock'}
              </Button>
              {s.lockedThrough && (
                <Button
                  type="button"
                  variant="danger"
                  busy={lock.isPending && lock.variables === null}
                  onClick={() => {
                    setError(null);
                    lock.mutate(null);
                  }}
                >
                  Reopen every month
                </Button>
              )}
            </div>
          </FormShell>
        ) : (
          <p className="text-sm text-ink-muted">
            Locking and reopening months needs the periods.lock permission.
          </p>
        )}
      </div>
    </Card>
  );
}

function FiscalYearCard({ settings: s, canEdit }: { settings: FinanceSettings; canEdit: boolean }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [start, setStart] = useState(s.fiscalYearStartMonth);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<FinanceSettings>('/finance/settings', { method: 'PUT', body: { fiscalYearStartMonth: start } }),
    onSuccess: (next) => {
      qc.setQueryData(['finance-settings', tenantId], next);
      setError(null);
      setNotice('Saved.');
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });
  return (
    <Card
      title="Fiscal year"
      description="The month the business's financial year starts; the reports use it."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        <div className="max-w-xs">
          <Field label="First month of the fiscal year">
            <Select value={start} disabled={!canEdit} onChange={(e) => setStart(Number(e.target.value))}>
              {MONTH_NAMES.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {canEdit && (
          <Button type="submit" busy={save.isPending} disabled={start === s.fiscalYearStartMonth}>
            Save
          </Button>
        )}
      </FormShell>
    </Card>
  );
}

function CategoriesCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const categories = useExpenseCategories();
  const accounts = useGlAccounts('active', canEdit);
  const expenseAccounts = (accounts.data?.items ?? []).filter((a) => a.type === 'expense');
  const [editing, setEditing] = useState<ExpenseCategory | 'new' | null>(null);
  const [name, setName] = useState('');
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const done = (c: ExpenseCategory, message: string) => {
    void qc.invalidateQueries({ queryKey: ['expense-categories', tenantId] });
    setEditing(null);
    setError(null);
    setNotice(`${c.name}: ${message}`);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };
  const save = useMutation({
    mutationFn: () => {
      if (!accountId) throw new Error('Choose the expense account it posts to.');
      const body = { name: name.trim(), accountId };
      return editing && editing !== 'new'
        ? api<ExpenseCategory>(`/expense-categories/${editing.id}`, { method: 'PATCH', body })
        : api<ExpenseCategory>('/expense-categories', { method: 'POST', body });
    },
    onSuccess: (c) => done(c, editing === 'new' ? 'added.' : 'saved.'),
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: (c: ExpenseCategory) =>
      api<ExpenseCategory>(`/expense-categories/${c.id}`, {
        method: 'PATCH',
        body: { status: c.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: (c) => done(c, c.status === 'archived' ? 'archived.' : 'restored.'),
    onError: fail,
  });
  const startEdit = (c: ExpenseCategory | 'new') => {
    setEditing(c);
    setName(c === 'new' ? '' : c.name);
    setAccountId(c === 'new' ? '' : c.accountId);
    setError(null);
    setNotice(null);
  };
  const items = categories.data?.items ?? [];

  return (
    <Card
      title="Expense categories"
      description="What expenses are recorded under, and the expense account each posts to."
      actions={
        canEdit &&
        editing === null && (
          <Button variant="secondary" onClick={() => startEdit('new')}>
            Add category
          </Button>
        )
      }
    >
      <div className="space-y-4">
        {editing !== null && (
          <FormShell
            onSubmit={() => {
              setError(null);
              save.mutate();
            }}
            className="space-y-4 rounded-md border border-line p-4"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
              </Field>
              <Field label="Expense account">
                <AccountSelect
                  accounts={expenseAccounts}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                />
              </Field>
            </div>
            <div className="flex gap-2">
              <Button type="submit" busy={save.isPending}>
                {editing === 'new' ? 'Add category' : 'Save category'}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </div>
          </FormShell>
        )}
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {categories.isError ? (
          <Alert>{errorMessage(categories.error)}</Alert>
        ) : categories.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No expense categories" />
        ) : (
          <Table head={['Category', 'Account', 'Status', ...(canEdit ? [''] : [])]}>
            {items.map((c) => (
              <tr key={c.id}>
                <Td className="font-medium">{c.name}</Td>
                <Td className="text-ink-muted">
                  {accountLabel({ code: c.accountCode, name: c.accountName })}
                </Td>
                <Td>
                  <StatusBadge status={c.status} />
                </Td>
                {canEdit && (
                  <Td className="whitespace-nowrap">
                    <Button variant="ghost" onClick={() => startEdit(c)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      busy={archive.isPending && archive.variables?.id === c.id}
                      onClick={() => archive.mutate(c)}
                    >
                      {c.status === 'active' ? 'Archive' : 'Restore'}
                    </Button>
                  </Td>
                )}
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Card>
  );
}
