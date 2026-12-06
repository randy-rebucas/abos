'use client';

import type { Branch, Warehouse } from '@abos/contracts';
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
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const KINDS: { value: Warehouse['kind']; label: string }[] = [
  { value: 'store', label: 'Store floor' },
  { value: 'warehouse', label: 'Warehouse' },
  { value: 'van', label: 'Service van' },
  { value: 'breeding', label: 'Breeding facility' },
];

export default function WarehousesPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useQuery({
    queryKey: ['warehouses', tenantId],
    queryFn: () => api<{ items: Warehouse[] }>('/warehouses'),
  });
  const branches = useQuery({
    queryKey: ['branches', tenantId],
    queryFn: () => api<{ items: Branch[] }>('/branches'),
  });
  const canManage = auth.can('warehouses.manage');
  const blank = { code: '', name: '', kind: 'store' as Warehouse['kind'], branchId: '' };
  const [form, setForm] = useState(blank);
  /** The location being edited; the form adds a new one while null. */
  const [editing, setEditing] = useState<Warehouse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['warehouses', tenantId] });

  const save = useMutation({
    mutationFn: () =>
      editing
        ? api<Warehouse>(`/warehouses/${editing.id}`, {
            method: 'PATCH',
            body: { name: form.name, kind: form.kind, branchId: form.branchId || null },
          })
        : api<Warehouse>('/warehouses', {
            method: 'POST',
            body: { ...form, branchId: form.branchId || null },
          }),
    onSuccess: async () => {
      setForm(blank);
      setEditing(null);
      setError(null);
      await refresh();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const setStatus = useMutation({
    mutationFn: (w: Warehouse) =>
      api<Warehouse>(`/warehouses/${w.id}`, {
        method: 'PATCH',
        body: { status: w.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const startEdit = (w: Warehouse) => {
    setEditing(w);
    setForm({ code: w.code, name: w.name, kind: w.kind, branchId: w.branchId ?? '' });
    setError(null);
  };

  const branchName = (id: string | null) =>
    id ? (branches.data?.items.find((b) => b.id === id)?.name ?? 'Another branch') : 'No branch';

  return (
    <>
      <PageHeader
        title="Warehouses"
        description="Places that hold stock: store floors, back rooms, service vans and breeding facilities."
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card title="Stock locations">
          {warehouses.isLoading ? (
            <Loading />
          ) : warehouses.data?.items.length ? (
            <Table head={['Code', 'Name', 'Kind', 'Branch', 'Status', '']}>
              {warehouses.data.items.map((w) => (
                <tr key={w.id}>
                  <Td className="font-mono text-xs">{w.code}</Td>
                  <Td className="font-medium">{w.name}</Td>
                  <Td>{KINDS.find((k) => k.value === w.kind)?.label}</Td>
                  <Td>{branchName(w.branchId)}</Td>
                  <Td>
                    <Badge tone={w.status === 'active' ? 'success' : 'neutral'}>{w.status}</Badge>
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    {canManage && (
                      <div className="flex justify-end gap-2">
                        {w.status === 'active' && (
                          <Button variant="ghost" onClick={() => startEdit(w)}>
                            Edit
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          onClick={() => setStatus.mutate(w)}
                          busy={setStatus.isPending && setStatus.variables?.id === w.id}
                        >
                          {w.status === 'active' ? 'Archive' : 'Restore'}
                        </Button>
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState title="No stock locations you can see" />
          )}
        </Card>
        {canManage && (
          <Card title={editing ? `Edit ${editing.code}` : 'Add a stock location'}>
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                save.mutate();
              }}
              className="grid gap-4 sm:grid-cols-2"
            >
              <Field label="Code">
                <Input
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })}
                  required
                  maxLength={20}
                  disabled={editing !== null}
                />
              </Field>
              <Field label="Name">
                <Input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                />
              </Field>
              <Field label="Kind">
                <Select
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as Warehouse['kind'] })}
                >
                  {KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Branch" hint="Vans and central warehouses may have none">
                <Select
                  value={form.branchId}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                >
                  <option value="">No branch</option>
                  {branches.data?.items
                    .filter((b) => b.status === 'active')
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <div className="flex gap-2">
                <Button type="submit" busy={save.isPending}>
                  {editing ? 'Save changes' : 'Add location'}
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
