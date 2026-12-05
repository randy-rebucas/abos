'use client';

import type { AccountSubtype, AccountType, GlAccount } from '@abos/contracts';
import { ACCOUNT_SUBTYPES } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { useCurrency } from '@/components/finance-fields';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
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
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ACCOUNT_TYPE_LABELS, useFinanceAccess, useGlAccounts } from '@/lib/finance';
import { formatMoney } from '@/lib/format';

const SUBTYPES = Object.entries(ACCOUNT_SUBTYPES) as [AccountSubtype, { type: AccountType; label: string }][];
const TYPES = Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[];

export default function AccountsPage() {
  const access = useFinanceAccess();
  const currency = useCurrency();
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');
  const accounts = useGlAccounts(status);
  const [editing, setEditing] = useState<GlAccount | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const items = accounts.data?.items ?? [];

  if (!access.chart) return <Alert>Your role does not include the chart of accounts.</Alert>;
  return (
    <>
      <PageHeader
        title="Chart of accounts"
        description="The accounts the books post to, grouped for the reports. System accounts are used by automatic postings: they can be renamed and renumbered but not archived."
        actions={
          access.accounts &&
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden /> New account
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing !== null && (
          <AccountForm
            key={editing === 'new' ? 'new' : editing.id}
            account={editing === 'new' ? null : editing}
            onDone={(message) => {
              setEditing(null);
              setNotice(message);
            }}
            onCancel={() => setEditing(null)}
          />
        )}
        <Card>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-40"
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="">All</option>
            </Select>
            {!access.read && (
              <p className="text-sm text-ink-muted">Balances are shown to members who can see the books.</p>
            )}
          </div>
          {accounts.isError ? (
            <Alert>{errorMessage(accounts.error)}</Alert>
          ) : accounts.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title={status === 'archived' ? 'No archived accounts' : 'No accounts'} />
          ) : (
            <div className="space-y-8">
              {TYPES.map((type) => {
                const ofType = items.filter((a) => a.type === type);
                if (ofType.length === 0) return null;
                return (
                  <section key={type}>
                    <h2 className="mb-2 text-base font-semibold">{ACCOUNT_TYPE_LABELS[type]}</h2>
                    {SUBTYPES.filter(([, s]) => s.type === type).map(([subtype, s]) => {
                      const group = ofType
                        .filter((a) => a.subtype === subtype)
                        .sort((a, b) => a.code.localeCompare(b.code));
                      if (group.length === 0) return null;
                      return (
                        <div key={subtype} className="mb-4">
                          <h3 className="px-3 text-xs font-medium uppercase tracking-wide text-ink-muted">
                            {s.label}
                          </h3>
                          <Table
                            head={[
                              'Code',
                              'Name',
                              ...(access.read ? ['Balance'] : []),
                              'Status',
                              ...(access.accounts ? [''] : []),
                            ]}
                          >
                            {group.map((a) => (
                              <tr key={a.id} className="hover:bg-canvas">
                                <Td className="w-24 font-mono text-xs">{a.code}</Td>
                                <Td>
                                  {access.read ? (
                                    <Link
                                      href={`/finance/accounts/${a.id}`}
                                      className="font-medium text-brand-700 hover:underline"
                                    >
                                      {a.name}
                                    </Link>
                                  ) : (
                                    <span className="font-medium">{a.name}</span>
                                  )}{' '}
                                  {a.systemKey && <Badge tone="brand">System</Badge>}
                                  {a.description && (
                                    <div className="text-xs text-ink-muted">{a.description}</div>
                                  )}
                                </Td>
                                {access.read && (
                                  <Td className="w-40 whitespace-nowrap tabular-nums">
                                    {formatMoney(a.balance, currency)}
                                  </Td>
                                )}
                                <Td className="w-28">
                                  <StatusBadge status={a.status} />
                                </Td>
                                {access.accounts && (
                                  <Td className="w-20">
                                    <Button
                                      variant="ghost"
                                      onClick={() => {
                                        setNotice(null);
                                        setEditing(a);
                                      }}
                                    >
                                      Edit
                                    </Button>
                                  </Td>
                                )}
                              </tr>
                            ))}
                          </Table>
                        </div>
                      );
                    })}
                  </section>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function AccountForm({
  account: a,
  onDone,
  onCancel,
}: {
  account: GlAccount | null;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const [code, setCode] = useState(a?.code ?? '');
  const [name, setName] = useState(a?.name ?? '');
  const [subtype, setSubtype] = useState<AccountSubtype | ''>(a?.subtype ?? '');
  const [description, setDescription] = useState(a?.description ?? '');
  const [error, setError] = useState<string | null>(null);
  // Once lines are posted to an account its type is fixed; it can move between subtypes of that type.
  const subtypes = a?.used ? SUBTYPES.filter(([, s]) => s.type === a.type) : SUBTYPES;

  const done = (x: GlAccount, message: string) => {
    void qc.invalidateQueries({ queryKey: ['gl-accounts', tenantId] });
    onDone(`${x.code} ${x.name}: ${message}`);
  };
  const save = useMutation({
    mutationFn: () => {
      if (!subtype) throw new Error('Choose the group the account belongs to.');
      const body = {
        code: code.trim(),
        name: name.trim(),
        subtype,
        description: description.trim() || null,
      };
      return a
        ? api<GlAccount>(`/gl-accounts/${a.id}`, { method: 'PATCH', body })
        : api<GlAccount>('/gl-accounts', { method: 'POST', body });
    },
    onSuccess: (x) => done(x, a ? 'saved.' : 'added.'),
    onError: (e) => setError(failureMessage(e)),
  });
  const archive = useMutation({
    mutationFn: (status: 'active' | 'archived') =>
      api<GlAccount>(`/gl-accounts/${a!.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: (x) => done(x, x.status === 'archived' ? 'archived.' : 'restored.'),
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <Card title={a ? `Edit ${a.code} ${a.name}` : 'New account'}>
      <FormShell
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-[140px_1fr_1fr]">
          <Field label="Code" hint="Letters, digits, dots or dashes">
            <Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} required />
          </Field>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </Field>
          <Field
            label="Group"
            hint={a?.used ? 'Lines are posted to it, so it stays in the same type' : undefined}
          >
            <Select value={subtype} onChange={(e) => setSubtype(e.target.value as AccountSubtype)} required>
              <option value="">Choose a group</option>
              {TYPES.map((t) => {
                const group = subtypes.filter(([, s]) => s.type === t);
                if (group.length === 0) return null;
                return (
                  <optgroup key={t} label={ACCOUNT_TYPE_LABELS[t]}>
                    {group.map(([k, s]) => (
                      <option key={k} value={k}>
                        {s.label}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </Select>
          </Field>
        </div>
        <Field label="Description (optional)">
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            rows={2}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={save.isPending}>
            {a ? 'Save account' : 'Add account'}
          </Button>
          {a && !a.systemKey && (
            <Button
              type="button"
              variant={a.status === 'active' ? 'danger' : 'secondary'}
              busy={archive.isPending}
              onClick={() => {
                setError(null);
                archive.mutate(a.status === 'active' ? 'archived' : 'active');
              }}
            >
              {a.status === 'active' ? 'Archive' : 'Restore'}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
        {a?.systemKey && (
          <p className="text-xs text-ink-muted">
            A system account: automatic postings use it, so it cannot be archived.
          </p>
        )}
      </FormShell>
    </Card>
  );
}
