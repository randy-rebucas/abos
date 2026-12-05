'use client';

import { TANK_PURPOSES, type Tank, type TankPurpose } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { type TankDraft, TankForm, tankBody } from '@/components/tank-form';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatQty } from '@/lib/format';
import { useLivestockAccess, WATER_TYPES } from '@/lib/livestock';
import { useWarehouses } from '@/lib/queries';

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
    mutationFn: ({ tank, draft }: { tank: Tank | null; draft: TankDraft }) => {
      const body = tankBody(draft, tank);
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
        description="Tanks and the livestock in them. Open a tank for its water tests, safe ranges and maintenance."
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
                  <Td>
                    <Link
                      href={`/tanks/${t.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {t.code}
                    </Link>
                  </Td>
                  <Td>
                    {t.name}
                    {t.profileName && <div className="text-xs text-ink-muted">{t.profileName}</div>}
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
