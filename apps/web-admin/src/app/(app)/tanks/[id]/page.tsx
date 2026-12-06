'use client';

import { TANK_PURPOSES, type BatchSummary, type Tank } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { BatchStatusBadge } from '@/components/batch-status';
import { StatusBadge } from '@/components/status-badge';
import { TankForm, type TankDraft, tankBody } from '@/components/tank-form';
import { TankMaintenanceSection } from '@/components/tank-maintenance';
import { TankSensorsSection } from '@/components/tank-sensors';
import { TankWaterSection } from '@/components/tank-water';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Facts,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCareAccess } from '@/lib/care';
import { formatDateTime, formatQty } from '@/lib/format';
import { WATER_TYPES } from '@/lib/livestock';

export default function TankPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const access = useCareAccess();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [section, setSection] = useState<'water' | 'maintenance'>('water');

  const doc = useQuery({
    queryKey: ['tank', tenantId, id],
    queryFn: () => api<Tank>(`/tanks/${id}`),
  });

  const save = useMutation({
    mutationFn: ({ tank, draft }: { tank: Tank; draft: TankDraft }) =>
      api<Tank>(`/tanks/${tank.id}`, { method: 'PATCH', body: tankBody(draft, tank) }),
    onSuccess: (t) => {
      qc.setQueryData(['tank', tenantId, id], t);
      void qc.invalidateQueries({ queryKey: ['tanks', tenantId] });
      void qc.invalidateQueries({ queryKey: ['tank-water', tenantId, id] });
      setEditing(false);
      setError(null);
      setNotice(`Tank ${t.code} saved.`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const t = doc.data;

  return (
    <>
      <BackLink href="/tanks">Tanks</BackLink>
      <PageHeader
        title={`Tank ${t.code}`}
        description={t.name}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={t.status} />
            {access.manageTanks && !editing && (
              <Button
                variant="secondary"
                onClick={() => {
                  setNotice(null);
                  setError(null);
                  setEditing(true);
                }}
              >
                Edit
              </Button>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing ? (
          <TankForm
            tank={t}
            busy={save.isPending}
            error={error}
            onSubmit={(draft) => {
              setError(null);
              save.mutate({ tank: t, draft });
            }}
            onCancel={() => {
              setError(null);
              setEditing(false);
            }}
          />
        ) : (
          <Card>
            <Facts
              items={[
                ['Warehouse', t.warehouseCode],
                ['Purpose', TANK_PURPOSES[t.purpose]],
                ['Water type', WATER_TYPES[t.waterType]],
                ['Water profile', t.profileName ?? 'None'],
                ['Volume', t.volumeLiters === null ? '—' : formatQty(t.volumeLiters, 'L')],
                [
                  'Size',
                  t.lengthCm !== null && t.widthCm !== null && t.heightCm !== null
                    ? `${formatQty(t.lengthCm)} × ${formatQty(t.widthCm)} × ${formatQty(t.heightCm)} cm`
                    : '—',
                ],
                ['System group', t.systemGroup ?? '—'],
                ['Animals', `${t.headCount} in ${t.batchCount} batch${t.batchCount === 1 ? '' : 'es'}`],
                ['Updated', formatDateTime(t.updatedAt)],
              ]}
            />
            {t.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{t.notes}</p>}
          </Card>
        )}

        <TankLivestock tank={t} />

        <TankSensorsSection tankId={t.id} />

        <SectionSwitch value={section} onChange={setSection} />
        {section === 'water' ? <TankWaterSection tank={t} /> : <TankMaintenanceSection tank={t} />}
      </div>
    </>
  );
}

/** Water and maintenance on one page: a switch rather than route tabs. */
function SectionSwitch({
  value,
  onChange,
}: {
  value: 'water' | 'maintenance';
  onChange: (v: 'water' | 'maintenance') => void;
}) {
  const items = [
    { key: 'water', label: 'Water' },
    { key: 'maintenance', label: 'Maintenance' },
  ] as const;
  return (
    <div role="tablist" aria-label="Tank sections" className="flex gap-1 border-b border-line">
      {items.map((i) => (
        <button
          key={i.key}
          type="button"
          role="tab"
          aria-selected={value === i.key}
          onClick={() => onChange(i.key)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${
            value === i.key
              ? 'border-brand-600 font-medium text-brand-700'
              : 'border-transparent text-ink-muted hover:text-ink'
          }`}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

/** The live batches in the tank (when the member reads livestock), with health actions. */
function TankLivestock({ tank }: { tank: Tank }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const batches = useQuery({
    queryKey: ['livestock-batches', tenantId, 'tank', tank.id],
    queryFn: () =>
      api<{ items: BatchSummary[] }>('/livestock/batches', {
        query: { tankId: tank.id, status: 'live', limit: 100 },
      }),
    enabled: access.batches,
  });
  if (!access.batches) return null;
  const items = batches.data?.items ?? [];
  return (
    <Card
      title="Livestock in this tank"
      actions={
        access.treat &&
        tank.headCount > 0 && (
          <Link href={`/care/treatments/new?tankId=${tank.id}`}>
            <Button variant="secondary">Treat the whole tank</Button>
          </Link>
        )
      }
    >
      {batches.isError ? (
        <Alert>{errorMessage(batches.error)}</Alert>
      ) : batches.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState title="No animals in this tank" />
      ) : (
        <Table head={['Batch', 'Listing', 'On hand (batch)', 'Status']}>
          {items.map((b) => (
            <tr key={b.id}>
              <Td>
                <Link
                  href={`/livestock/batches/${b.id}`}
                  className="font-mono text-xs font-medium text-brand-700 hover:underline"
                >
                  {b.number}
                </Link>
              </Td>
              <Td>{b.listingName}</Td>
              <Td>{b.onHand}</Td>
              <Td>
                <BatchStatusBadge status={b.status} quarantineUntil={b.quarantineUntil} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
