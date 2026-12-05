'use client';

import type { Branch, Terminal } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { posErrorMessage, usePosAccess, useTerminals } from '@/lib/pos';
import { useWarehouses } from '@/lib/queries';

interface Form {
  code: string;
  name: string;
  branchId: string;
  warehouseId: string;
  machineId: string;
  serialNumber: string;
  ptuNumber: string;
  ptuDate: string;
}

const EMPTY: Form = {
  code: '',
  name: '',
  branchId: '',
  warehouseId: '',
  machineId: '',
  serialNumber: '',
  ptuNumber: '',
  ptuDate: '',
};

const orNull = (s: string) => s.trim() || null;

export default function TerminalsPage() {
  const access = usePosAccess();
  const terminals = useTerminals();
  const [editing, setEditing] = useState<Terminal | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Terminals"
        description="Each terminal is a BIR-registered machine: it sells from one warehouse of its branch and keeps its own invoice, return and Z reading numbers."
        actions={
          access.manage &&
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden /> Add terminal
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing && (
          <TerminalForm
            key={editing === 'new' ? 'new' : editing.id}
            terminal={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onSaved={(t, created) => {
              setEditing(null);
              setNotice(created ? `Terminal ${t.code} added.` : `Terminal ${t.code} saved.`);
            }}
          />
        )}
        <Card>
          {terminals.isError ? (
            <Alert>{errorMessage(terminals.error)}</Alert>
          ) : terminals.isLoading ? (
            <Loading />
          ) : !terminals.data?.items.length ? (
            <EmptyState title="No terminals yet" />
          ) : (
            <Table
              head={['Terminal', 'Branch', 'Warehouse', 'MIN / serial', 'PTU', 'Last numbers', 'Status', '']}
            >
              {terminals.data.items.map((t) => (
                <tr key={t.id}>
                  <Td>
                    <div className="font-medium">{t.name}</div>
                    <div className="font-mono text-xs text-ink-muted">{t.code}</div>
                  </Td>
                  <Td>{t.branchName}</Td>
                  <Td className="font-mono text-xs">{t.warehouseCode}</Td>
                  <Td className="font-mono text-xs">
                    {t.machineId ?? '—'}
                    <span className="block text-ink-muted">{t.serialNumber ?? '—'}</span>
                  </Td>
                  <Td className="text-xs">
                    {t.ptuNumber ?? '—'}
                    {t.ptuDate && <span className="block text-ink-muted">{formatDate(t.ptuDate)}</span>}
                  </Td>
                  <Td className="text-xs">
                    Invoice {t.lastInvoiceNo} · Return {t.lastReturnNo} · Z {t.lastZNo}
                  </Td>
                  <Td>
                    <StatusBadge status={t.status} />
                  </Td>
                  <Td>
                    {access.manage && (
                      <Button
                        variant="ghost"
                        aria-label={`Edit ${t.code}`}
                        onClick={() => {
                          setNotice(null);
                          setEditing(t);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden />
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

function TerminalForm({
  terminal,
  onCancel,
  onSaved,
}: {
  terminal: Terminal | null;
  onCancel: () => void;
  onSaved: (t: Terminal, created: boolean) => void;
}) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const branches = useQuery({
    queryKey: ['branches', tenantId],
    queryFn: () => api<{ items: Branch[] }>('/branches'),
  });
  const warehouses = useWarehouses();
  const [form, setForm] = useState<Form>(() =>
    terminal
      ? {
          code: terminal.code,
          name: terminal.name,
          branchId: terminal.branchId,
          warehouseId: terminal.warehouseId,
          machineId: terminal.machineId ?? '',
          serialNumber: terminal.serialNumber ?? '',
          ptuNumber: terminal.ptuNumber ?? '',
          ptuDate: terminal.ptuDate ?? '',
        }
      : EMPTY,
  );
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const branchWarehouses = (warehouses.data?.items ?? []).filter(
    (w) => w.branchId === form.branchId && (w.status === 'active' || w.id === form.warehouseId),
  );

  const save = useMutation({
    mutationFn: (status: 'active' | 'retired') => {
      const fields = {
        name: form.name.trim(),
        warehouseId: form.warehouseId,
        machineId: orNull(form.machineId),
        serialNumber: orNull(form.serialNumber),
        ptuNumber: orNull(form.ptuNumber),
        ptuDate: form.ptuDate || null,
      };
      return terminal
        ? api<Terminal>(`/pos/terminals/${terminal.id}`, { method: 'PATCH', body: { ...fields, status } })
        : api<Terminal>('/pos/terminals', {
            method: 'POST',
            body: { ...fields, code: form.code.trim(), branchId: form.branchId },
          });
    },
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: ['pos-terminals', tenantId] });
      void qc.invalidateQueries({ queryKey: ['pos-terminal', tenantId, t.id] });
      onSaved(t, !terminal);
    },
    onError: (e) => setError(posErrorMessage(e)),
  });

  return (
    <Card title={terminal ? `Edit ${terminal.code}` : 'Add a terminal'}>
      <form
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          if (!form.warehouseId) return setError('Choose the warehouse this terminal sells from.');
          save.mutate(terminal?.status ?? 'active');
        }}
      >
        <Field label="Code" hint={terminal ? 'The code cannot change.' : 'For example POS1.'}>
          <Input
            value={form.code}
            onChange={(e) => set({ code: e.target.value })}
            required
            maxLength={20}
            disabled={!!terminal}
          />
        </Field>
        <Field label="Name">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} required maxLength={80} />
        </Field>
        <Field label="Branch" hint={terminal ? 'A terminal stays in its branch.' : undefined}>
          <Select
            value={form.branchId}
            onChange={(e) => set({ branchId: e.target.value, warehouseId: '' })}
            required
            disabled={!!terminal}
          >
            <option value="">Choose a branch</option>
            {branches.data?.items
              .filter((b) => b.status === 'active' || b.id === form.branchId)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field
          label="Sells from warehouse"
          hint={
            form.branchId && branchWarehouses.length === 0
              ? 'This branch has no active warehouse.'
              : undefined
          }
        >
          <Select
            value={form.warehouseId}
            onChange={(e) => set({ warehouseId: e.target.value })}
            required
            disabled={!form.branchId}
          >
            <option value="">Choose a warehouse</option>
            {branchWarehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Machine ID (MIN)">
          <Input value={form.machineId} onChange={(e) => set({ machineId: e.target.value })} maxLength={40} />
        </Field>
        <Field label="Serial number">
          <Input
            value={form.serialNumber}
            onChange={(e) => set({ serialNumber: e.target.value })}
            maxLength={60}
          />
        </Field>
        <Field label="PTU number" hint="BIR permit to use">
          <Input value={form.ptuNumber} onChange={(e) => set({ ptuNumber: e.target.value })} maxLength={60} />
        </Field>
        <Field label="PTU date">
          <Input type="date" value={form.ptuDate} onChange={(e) => set({ ptuDate: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit" busy={save.isPending && save.variables !== 'retired'}>
            {terminal ? 'Save' : 'Add terminal'}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          {terminal && (
            <Button
              type="button"
              variant={terminal.status === 'active' ? 'danger' : 'secondary'}
              className="ml-auto"
              busy={
                save.isPending && save.variables === (terminal.status === 'active' ? 'retired' : 'active')
              }
              onClick={() => {
                setError(null);
                if (terminal.status === 'active') {
                  if (confirm(`Retire ${terminal.code}? It will no longer sell. Its numbers are kept.`))
                    save.mutate('retired');
                } else save.mutate('active');
              }}
            >
              {terminal.status === 'active' ? 'Retire terminal' : 'Reactivate terminal'}
            </Button>
          )}
        </div>
      </form>
      {error && (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
