'use client';

import { TANK_PURPOSES, type Tank, type TankPurpose } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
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
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatQty } from '@/lib/format';
import { parseDecimal, useLivestockAccess, WATER_TYPES } from '@/lib/livestock';
import { useWarehouses } from '@/lib/queries';

type WaterType = keyof typeof WATER_TYPES;

interface Draft {
  code: string;
  name: string;
  warehouseId: string;
  purpose: TankPurpose;
  waterType: WaterType;
  volumeLiters: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  systemGroup: string;
  notes: string;
}

const num = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function toDraft(t: Tank | null): Draft {
  return {
    code: t?.code ?? '',
    name: t?.name ?? '',
    warehouseId: t?.warehouseId ?? '',
    purpose: t?.purpose ?? 'display',
    waterType: t?.waterType ?? 'freshwater',
    volumeLiters: num(t?.volumeLiters),
    lengthCm: num(t?.lengthCm),
    widthCm: num(t?.widthCm),
    heightCm: num(t?.heightCm),
    systemGroup: t?.systemGroup ?? '',
    notes: t?.notes ?? '',
  };
}

function toBody(d: Draft) {
  return {
    code: d.code.trim(),
    name: d.name.trim(),
    purpose: d.purpose,
    waterType: d.waterType,
    volumeLiters: parseDecimal(d.volumeLiters, 'Volume'),
    lengthCm: parseDecimal(d.lengthCm, 'Length'),
    widthCm: parseDecimal(d.widthCm, 'Width'),
    heightCm: parseDecimal(d.heightCm, 'Height'),
    systemGroup: d.systemGroup.trim() || null,
    notes: d.notes.trim() || null,
  };
}

export default function TanksPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState<'active' | 'retired' | ''>('active');
  const [purpose, setPurpose] = useState<TankPurpose | ''>('');
  const [editing, setEditing] = useState<Tank | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tanks = useQuery({
    queryKey: ['tanks', tenantId, warehouseId, status, purpose],
    queryFn: () =>
      api<{ items: Tank[] }>('/tanks', {
        query: {
          warehouseId: warehouseId || undefined,
          status: status || undefined,
          purpose: purpose || undefined,
        },
      }),
  });

  const done = (message: string) => {
    setEditing(null);
    setError(null);
    setNotice(message);
    void qc.invalidateQueries({ queryKey: ['tanks', tenantId] });
  };

  const save = useMutation({
    mutationFn: ({ tank, draft }: { tank: Tank | null; draft: Draft }) => {
      const body = toBody(draft);
      if (tank) return api<Tank>(`/tanks/${tank.id}`, { method: 'PATCH', body });
      if (!draft.warehouseId) throw new Error('Choose a warehouse.');
      return api<Tank>('/tanks', { method: 'POST', body: { ...body, warehouseId: draft.warehouseId } });
    },
    onSuccess: (t, v) => done(v.tank ? `Tank ${t.code} saved.` : `Tank ${t.code} added.`),
    onError: (e) => setError(failureMessage(e)),
  });

  const setStatusOf = useMutation({
    mutationFn: ({ tank, to }: { tank: Tank; to: 'active' | 'retired' }) =>
      api<Tank>(`/tanks/${tank.id}`, { method: 'PATCH', body: { status: to } }),
    onSuccess: (t) =>
      done(t.status === 'retired' ? `Tank ${t.code} retired.` : `Tank ${t.code} back in use.`),
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  const items = tanks.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Tanks"
        description="Tanks and the livestock in them. Water readings and maintenance come in a later release."
        actions={
          access.manageTanks &&
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setError(null);
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden /> New tank
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {editing === null && error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing !== null && (
          <TankForm
            key={editing === 'new' ? 'new' : editing.id}
            tank={editing === 'new' ? null : editing}
            busy={save.isPending}
            error={error}
            onSubmit={(draft) => {
              setError(null);
              try {
                save.mutate({ tank: editing === 'new' ? null : editing, draft });
              } catch (e) {
                setError(failureMessage(e));
              }
            }}
            onCancel={() => {
              setError(null);
              setEditing(null);
            }}
          />
        )}
        <Card>
          <div className="mb-4 flex flex-wrap gap-2">
            <Select
              aria-label="Warehouse"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="w-56"
            >
              <option value="">All warehouses</option>
              {warehouses.data?.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-36"
            >
              <option value="active">Active</option>
              <option value="retired">Retired</option>
              <option value="">All</option>
            </Select>
            <Select
              aria-label="Purpose"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value as TankPurpose | '')}
              className="w-44"
            >
              <option value="">All purposes</option>
              {Object.entries(TANK_PURPOSES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          {tanks.isError ? (
            <Alert>{errorMessage(tanks.error)}</Alert>
          ) : tanks.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No tanks match">
              {access.manageTanks ? 'Add the tanks where you keep livestock.' : undefined}
            </EmptyState>
          ) : (
            <Table
              head={[
                'Code',
                'Name',
                'Warehouse',
                'Purpose',
                'Water',
                'Volume',
                'System',
                'Heads',
                'Status',
                ...(access.manageTanks ? ['Actions'] : []),
              ]}
            >
              {items.map((t) => (
                <tr key={t.id}>
                  <Td className="font-mono text-xs font-medium">{t.code}</Td>
                  <Td>
                    {t.name}
                    {t.notes && <div className="text-xs text-ink-muted">{t.notes}</div>}
                  </Td>
                  <Td className="font-mono text-xs">{t.warehouseCode}</Td>
                  <Td>{TANK_PURPOSES[t.purpose]}</Td>
                  <Td>{WATER_TYPES[t.waterType]}</Td>
                  <Td className="whitespace-nowrap">
                    {t.volumeLiters === null ? '—' : formatQty(t.volumeLiters, 'L')}
                    {t.lengthCm !== null && t.widthCm !== null && t.heightCm !== null && (
                      <div className="text-xs text-ink-muted">
                        {formatQty(t.lengthCm)} × {formatQty(t.widthCm)} × {formatQty(t.heightCm)} cm
                      </div>
                    )}
                  </Td>
                  <Td className="text-xs">{t.systemGroup ?? '—'}</Td>
                  <Td>
                    {t.headCount}
                    {t.batchCount > 0 && (
                      <div className="text-xs text-ink-muted">
                        {t.batchCount} batch{t.batchCount === 1 ? '' : 'es'}
                      </div>
                    )}
                  </Td>
                  <Td>
                    <StatusBadge status={t.status} />
                  </Td>
                  {access.manageTanks && (
                    <Td>
                      <div className="flex gap-1">
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setNotice(null);
                            setError(null);
                            setEditing(t);
                          }}
                        >
                          Edit
                        </Button>
                        {t.status === 'active' ? (
                          <Button
                            variant="ghost"
                            busy={setStatusOf.isPending && setStatusOf.variables?.tank.id === t.id}
                            onClick={() => setStatusOf.mutate({ tank: t, to: 'retired' })}
                          >
                            Retire
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            busy={setStatusOf.isPending && setStatusOf.variables?.tank.id === t.id}
                            onClick={() => setStatusOf.mutate({ tank: t, to: 'active' })}
                          >
                            Reactivate
                          </Button>
                        )}
                      </div>
                    </Td>
                  )}
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

function TankForm({
  tank,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  tank: Tank | null;
  busy: boolean;
  error: string | null;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}) {
  const warehouses = useWarehouses();
  const [d, setD] = useState(() => toDraft(tank));
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
  return (
    <Card title={tank ? `Edit tank ${tank.code}` : 'New tank'}>
      <FormShell onSubmit={() => onSubmit(d)}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Code" hint="Up to 20 letters, digits or hyphens, such as D-01.">
            <Input
              value={d.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              maxLength={20}
              required
            />
          </Field>
          <Field label="Name">
            <Input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} required />
          </Field>
          <Field label="Warehouse" hint={tank ? 'A tank stays in its warehouse.' : undefined}>
            <Select
              value={d.warehouseId}
              onChange={(e) => set({ warehouseId: e.target.value })}
              disabled={!!tank}
              required
            >
              <option value="">Choose…</option>
              {warehouses.data?.items
                .filter((w) => w.status === 'active' || w.id === d.warehouseId)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Purpose">
            <Select value={d.purpose} onChange={(e) => set({ purpose: e.target.value as TankPurpose })}>
              {Object.entries(TANK_PURPOSES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Water type">
            <Select value={d.waterType} onChange={(e) => set({ waterType: e.target.value as WaterType })}>
              {Object.entries(WATER_TYPES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Volume (litres)" hint="Optional, steps of 0.1.">
            <Input
              value={d.volumeLiters}
              onChange={(e) => set({ volumeLiters: e.target.value })}
              inputMode="decimal"
            />
          </Field>
          <Field label="Length (cm)">
            <Input
              value={d.lengthCm}
              onChange={(e) => set({ lengthCm: e.target.value })}
              inputMode="decimal"
            />
          </Field>
          <Field label="Width (cm)">
            <Input value={d.widthCm} onChange={(e) => set({ widthCm: e.target.value })} inputMode="decimal" />
          </Field>
          <Field label="Height (cm)">
            <Input
              value={d.heightCm}
              onChange={(e) => set({ heightCm: e.target.value })}
              inputMode="decimal"
            />
          </Field>
          <Field label="System group" hint="Tanks sharing one filtration system (a sump) share a name.">
            <Input
              value={d.systemGroup}
              onChange={(e) => set({ systemGroup: e.target.value })}
              maxLength={60}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes">
              <Textarea
                value={d.notes}
                onChange={(e) => set({ notes: e.target.value })}
                maxLength={1000}
                rows={2}
              />
            </Field>
          </div>
        </div>
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {tank ? 'Save' : 'Add tank'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </Card>
  );
}
