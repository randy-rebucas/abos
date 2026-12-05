'use client';

import type { Branch, InvoiceBlocks, Terminal } from '@abos/contracts';
import { formatDocNo, type numberCancellation } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Pencil, Plus } from 'lucide-react';
import { type FormEvent, Fragment, useState } from 'react';
import type { z } from 'zod';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  Checkbox,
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
import { formatDate, formatDateTime } from '@/lib/format';
import { posErrorMessage, usePosAccess, useTerminals } from '@/lib/pos';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';

interface Form {
  code: string;
  name: string;
  branchId: string;
  warehouseId: string;
  machineId: string;
  serialNumber: string;
  ptuNumber: string;
  ptuDate: string;
  offlineEnabled: boolean;
}

type NumberCancellation = z.infer<typeof numberCancellation>;

const EMPTY: Form = {
  code: '',
  name: '',
  branchId: '',
  warehouseId: '',
  machineId: '',
  serialNumber: '',
  ptuNumber: '',
  ptuDate: '',
  offlineEnabled: false,
};

const orNull = (s: string) => s.trim() || null;

export default function TerminalsPage() {
  const access = usePosAccess();
  const terminals = useTerminals();
  const [editing, setEditing] = useState<Terminal | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [numbersOf, setNumbersOf] = useState<string | null>(null);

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
                <Fragment key={t.id}>
                  <tr>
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
                      {t.offlineEnabled && (
                        <span className="mt-1 block text-xs text-ink-muted">Sells offline</span>
                      )}
                    </Td>
                    <Td>
                      <div className="flex gap-1">
                        {t.offlineEnabled && (access.read || access.manage) && (
                          <Button
                            variant="ghost"
                            aria-label={`Invoice numbers of ${t.code}`}
                            aria-expanded={numbersOf === t.id}
                            onClick={() => setNumbersOf(numbersOf === t.id ? null : t.id)}
                          >
                            <Hash className="size-4" aria-hidden />
                          </Button>
                        )}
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
                      </div>
                    </Td>
                  </tr>
                  {numbersOf === t.id && (
                    <tr>
                      <td colSpan={8} className="bg-canvas px-4 py-4">
                        <InvoiceNumbers terminal={t} canManage={access.manage} />
                      </td>
                    </tr>
                  )}
                </Fragment>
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
          offlineEnabled: terminal.offlineEnabled,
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
        offlineEnabled: form.offlineEnabled,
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
          if (
            terminal?.offlineEnabled &&
            !form.offlineEnabled &&
            !confirm(
              `Stop offline selling on ${terminal.code}? Every unused invoice number in its blocks is cancelled. Sync each till first: sales still kept on a till will be refused afterwards.`,
            )
          )
            return;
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
        <div className="sm:col-span-2 lg:col-span-4">
          <Checkbox
            label="Sells offline"
            description="The till keeps prices and pre-issued invoice numbers so it can keep selling without a connection (up to 72 hours) and sends the sales when it is back online. Every sale on this terminal then takes its number from the till."
            checked={form.offlineEnabled}
            onChange={(e) => set({ offlineEnabled: e.target.checked })}
          />
          {terminal?.offlineEnabled && !form.offlineEnabled && (
            <p className="mt-2 text-sm text-warn">
              Turning this off cancels every unused invoice number in the terminal’s blocks. Make sure each
              till has sent its offline sales first.
            </p>
          )}
        </div>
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

/** Invoice number blocks of a terminal that sells offline, and numbers cancelled on it. */
function InvoiceNumbers({ terminal, canManage }: { terminal: Terminal; canManage: boolean }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const blocks = useQuery({
    queryKey: ['invoice-blocks', tenantId, terminal.id],
    queryFn: () => api<InvoiceBlocks>(`/pos/terminals/${terminal.id}/invoice-blocks`),
  });
  const cancellations = useQuery({
    queryKey: ['number-cancellations', tenantId, terminal.id],
    queryFn: () => api<{ items: NumberCancellation[] }>(`/pos/terminals/${terminal.id}/number-cancellations`),
  });
  const [range, setRange] = useState({ from: '', to: '', reason: '' });
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const cancel = useMutation({
    mutationFn: () => {
      const fromNo = Number(range.from);
      const toNo = Number(range.to || range.from);
      if (!Number.isInteger(fromNo) || fromNo <= 0) throw new Error('Enter the first number to cancel.');
      if (!Number.isInteger(toNo) || toNo < fromNo)
        throw new Error('The last number must not be below the first.');
      if (!range.reason.trim()) throw new Error('Enter why these numbers will never be used.');
      return api<{ cancellationId: string; blocks: InvoiceBlocks }>(
        `/pos/terminals/${terminal.id}/number-cancellations`,
        { method: 'POST', idempotencyKey: key, body: { fromNo, toNo, reason: range.reason.trim() } },
      ).then(() => ({ fromNo, toNo }));
    },
    onSuccess: (c) => {
      renewKey();
      setRange({ from: '', to: '', reason: '' });
      setMessage({
        kind: 'success',
        text:
          c.fromNo === c.toNo
            ? `Invoice number ${c.fromNo} cancelled.`
            : `Invoice numbers ${c.fromNo} to ${c.toNo} cancelled.`,
      });
      void qc.invalidateQueries({ queryKey: ['invoice-blocks', tenantId, terminal.id] });
      void qc.invalidateQueries({ queryKey: ['number-cancellations', tenantId, terminal.id] });
    },
    onError: (e) => setMessage({ kind: 'error', text: posErrorMessage(e) }),
  });

  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Invoice number blocks of {terminal.code}</h3>
        {blocks.isError ? (
          <Alert>{errorMessage(blocks.error)}</Alert>
        ) : blocks.isLoading || !blocks.data ? (
          <Loading />
        ) : blocks.data.blocks.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No blocks yet. The till gets its first block when it opens the sell screen online.
          </p>
        ) : (
          <>
            <p className="mb-2 text-sm text-ink-muted">
              Highest number used or cancelled: {blocks.data.highestUsed || 'none'} · {blocks.data.available}{' '}
              numbers still free
            </p>
            <Table head={['From', 'To', 'Used', 'Cancelled', 'Issued']}>
              {blocks.data.blocks.map((b) => (
                <tr key={b.id}>
                  <Td className="font-mono text-xs">{formatDocNo(b.startNo)}</Td>
                  <Td className="font-mono text-xs">{formatDocNo(b.endNo)}</Td>
                  <Td>{b.usedCount}</Td>
                  <Td>{b.cancelledCount}</Td>
                  <Td className="text-xs">{formatDateTime(b.issuedAt)}</Td>
                </tr>
              ))}
            </Table>
          </>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">Cancelled numbers</h3>
        {cancellations.isError ? (
          <Alert>{errorMessage(cancellations.error)}</Alert>
        ) : cancellations.isLoading || !cancellations.data ? (
          <Loading />
        ) : cancellations.data.items.length === 0 ? (
          <p className="text-sm text-ink-muted">None.</p>
        ) : (
          <Table head={['Numbers', 'Reason', 'Cancelled']}>
            {cancellations.data.items.map((c) => (
              <tr key={c.id}>
                <Td className="font-mono text-xs">
                  {c.fromNo === c.toNo
                    ? formatDocNo(c.fromNo)
                    : `${formatDocNo(c.fromNo)} – ${formatDocNo(c.toNo)}`}
                </Td>
                <Td>{c.reason}</Td>
                <Td className="text-xs">
                  {formatDateTime(c.createdAt)}
                  <span className="block text-ink-muted">{c.createdByName}</span>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </div>
      {canManage && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setMessage(null);
            const to = range.to || range.from;
            if (
              confirm(
                `Cancel invoice number${to !== range.from ? `s ${range.from} to ${to}` : ` ${range.from}`} on ${terminal.code}? Cancelled numbers can never be used.`,
              )
            )
              cancel.mutate();
          }}
        >
          <Field label="From number">
            <Input
              inputMode="numeric"
              value={range.from}
              onChange={(e) => setRange({ ...range, from: e.target.value.replace(/\D/g, '') })}
              className="w-32"
            />
          </Field>
          <Field label="To number" hint="Empty for one number">
            <Input
              inputMode="numeric"
              value={range.to}
              onChange={(e) => setRange({ ...range, to: e.target.value.replace(/\D/g, '') })}
              className="w-32"
            />
          </Field>
          <div className="min-w-60 flex-1">
            <Field label="Reason">
              <Input
                value={range.reason}
                onChange={(e) => setRange({ ...range, reason: e.target.value })}
                maxLength={300}
                placeholder="e.g. till lost, sale refused at sync"
              />
            </Field>
          </div>
          <Button type="submit" variant="danger" busy={cancel.isPending}>
            Cancel numbers
          </Button>
        </form>
      )}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
    </div>
  );
}
