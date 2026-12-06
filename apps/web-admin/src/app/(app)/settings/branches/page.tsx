'use client';

import type { Branch } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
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
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function BranchesPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['branches', auth.tenant?.tenant.id];
  const branches = useQuery({ queryKey: key, queryFn: () => api<{ items: Branch[] }>('/branches') });
  const canManage = auth.can('branches.manage');
  const blank = { code: '', name: '', address: '', tinBranchCode: '' };
  const [form, setForm] = useState(blank);
  /** The branch being edited; the form adds a new one while null. */
  const [editing, setEditing] = useState<Branch | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => {
      const fields = {
        name: form.name,
        address: form.address || null,
        tinBranchCode: form.tinBranchCode || null,
      };
      return editing
        ? api<Branch>(`/branches/${editing.id}`, { method: 'PATCH', body: fields })
        : api<Branch>('/branches', { method: 'POST', body: { code: form.code, ...fields } });
    },
    onSuccess: async () => {
      setForm(blank);
      setEditing(null);
      setError(null);
      await qc.invalidateQueries({ queryKey: key });
      await auth.reload();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const setStatus = useMutation({
    mutationFn: (b: Branch) =>
      api<Branch>(`/branches/${b.id}`, {
        method: 'PATCH',
        body: { status: b.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: key });
      await auth.reload();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <PageHeader
        title="Branches"
        description="Each branch has its own stock, sales, tanks and BIR registration."
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card title="All branches">
          {branches.isLoading ? (
            <Loading />
          ) : branches.data?.items.length ? (
            <Table head={['Code', 'Name', 'BIR branch code', 'Status', '']}>
              {branches.data.items.map((b) => (
                <tr key={b.id}>
                  <Td className="font-mono text-xs">{b.code}</Td>
                  <Td>
                    <div className="font-medium">{b.name}</div>
                    {b.address && <div className="text-xs text-ink-muted">{b.address}</div>}
                  </Td>
                  <Td>{b.tinBranchCode ?? <span className="text-ink-faint">Not set</span>}</Td>
                  <Td>
                    <Badge tone={b.status === 'active' ? 'success' : 'neutral'}>{b.status}</Badge>
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    {canManage && (
                      <div className="flex justify-end gap-2">
                        {b.status === 'active' && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEditing(b);
                              setForm({
                                code: b.code,
                                name: b.name,
                                address: b.address ?? '',
                                tinBranchCode: b.tinBranchCode ?? '',
                              });
                              setError(null);
                            }}
                          >
                            Edit
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          onClick={() => setStatus.mutate(b)}
                          busy={setStatus.isPending && setStatus.variables?.id === b.id}
                        >
                          {b.status === 'active' ? 'Archive' : 'Restore'}
                        </Button>
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState title="No branches you can see" />
          )}
        </Card>
        {canManage && (
          <Card title={editing ? `Edit ${editing.code}` : 'Add a branch'}>
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                create.mutate();
              }}
              className="grid gap-4 sm:grid-cols-2"
            >
              <Field label="Code" hint="Short, e.g. QC-01">
                <Input
                  value={form.code}
                  onChange={set('code')}
                  required
                  maxLength={20}
                  disabled={editing !== null}
                />
              </Field>
              <Field label="Name">
                <Input value={form.name} onChange={set('name')} required />
              </Field>
              <Field label="Address">
                <Input value={form.address} onChange={set('address')} />
              </Field>
              <Field label="BIR branch code" hint="The last 3–5 digits of the TIN">
                <Input
                  value={form.tinBranchCode}
                  onChange={set('tinBranchCode')}
                  inputMode="numeric"
                  pattern="\d{3,5}"
                />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" busy={create.isPending}>
                  {editing ? 'Save changes' : 'Add branch'}
                </Button>
                {editing && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setEditing(null);
                      setForm(blank);
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
