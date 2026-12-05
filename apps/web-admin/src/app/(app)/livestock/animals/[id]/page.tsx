'use client';

import type { LivestockItem } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { StatusBadge } from '@/components/status-badge';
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
  Select,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, todayIso } from '@/lib/format';
import { SEX_LABELS, useLivestockAccess } from '@/lib/livestock';

interface Draft {
  tag: string;
  name: string;
  sex: LivestockItem['sex'];
  hatchedOn: string;
  sireId: string;
  damId: string;
  notes: string;
}

const toDraft = (i: LivestockItem): Draft => ({
  tag: i.tag,
  name: i.name ?? '',
  sex: i.sex,
  hatchedOn: i.hatchedOn ?? '',
  sireId: i.sireId ?? '',
  damId: i.damId ?? '',
  notes: i.notes ?? '',
});

export default function AnimalPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['livestock-item', tenantId, id],
    queryFn: () => api<LivestockItem>(`/livestock/items/${id}`),
  });
  const others = useQuery({
    queryKey: ['livestock-items', tenantId],
    queryFn: () => api<{ items: LivestockItem[] }>('/livestock/items'),
    enabled: access.manage,
  });
  const [d, setD] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (doc.data && d === null) setD(toDraft(doc.data));
  }, [doc.data, d]);

  const save = useMutation({
    mutationFn: (draft: Draft) =>
      api<LivestockItem>(`/livestock/items/${id}`, {
        method: 'PATCH',
        body: {
          tag: draft.tag.trim(),
          name: draft.name.trim() || null,
          sex: draft.sex,
          hatchedOn: draft.hatchedOn || null,
          sireId: draft.sireId || null,
          damId: draft.damId || null,
          notes: draft.notes.trim() || null,
        },
      }),
    onSuccess: (i) => {
      setError(null);
      setNotice('Animal saved.');
      qc.setQueryData(['livestock-item', tenantId, id], i);
      setD(toDraft(i));
      void qc.invalidateQueries({ queryKey: ['livestock-items', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batch', tenantId, i.batchId] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const it = doc.data;
  const parents = (others.data?.items ?? []).filter((o) => o.id !== it.id);
  const label = (o: LivestockItem) => `${o.tag}${o.name ? ` · ${o.name}` : ''} (${o.listingName})`;

  return (
    <>
      <BackLink href={`/livestock/batches/${it.batchId}`}>Batch {it.batchNumber}</BackLink>
      <PageHeader
        title={it.name ? `${it.name} (${it.tag})` : `Animal ${it.tag}`}
        description={it.listingName}
        actions={<StatusBadge status={it.status} />}
      />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              [
                'Batch',
                <Link
                  key="b"
                  href={`/livestock/batches/${it.batchId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {it.batchNumber}
                </Link>,
              ],
              ['Tank', it.tankCode ?? '—'],
              ['Sex', SEX_LABELS[it.sex]],
              ['Hatched', formatDate(it.hatchedOn)],
              [
                'Sire',
                it.sireId ? (
                  <Link
                    key="s"
                    href={`/livestock/animals/${it.sireId}`}
                    className="font-mono text-brand-700 hover:underline"
                  >
                    {it.sireTag}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              [
                'Dam',
                it.damId ? (
                  <Link
                    key="d"
                    href={`/livestock/animals/${it.damId}`}
                    className="font-mono text-brand-700 hover:underline"
                  >
                    {it.damTag}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              ['Updated', formatDateTime(it.updatedAt)],
            ]}
          />
          {it.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{it.notes}</p>}
        </Card>
        {access.manage && d && (
          <Card title="Edit">
            <FormShell
              onSubmit={() => {
                setError(null);
                setNotice(null);
                save.mutate(d);
              }}
            >
              {error && <Alert>{error}</Alert>}
              {notice && <Alert kind="success">{notice}</Alert>}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Tag" hint="Ring, microchip or photo id: letters, digits and . _ - /">
                  <Input
                    value={d.tag}
                    onChange={(e) => setD({ ...d, tag: e.target.value })}
                    maxLength={40}
                    required
                  />
                </Field>
                <Field label="Name">
                  <Input
                    value={d.name}
                    onChange={(e) => setD({ ...d, name: e.target.value })}
                    maxLength={80}
                  />
                </Field>
                <Field label="Sex">
                  <Select value={d.sex} onChange={(e) => setD({ ...d, sex: e.target.value as Draft['sex'] })}>
                    {Object.entries(SEX_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Hatched on">
                  <Input
                    type="date"
                    value={d.hatchedOn}
                    max={todayIso()}
                    onChange={(e) => setD({ ...d, hatchedOn: e.target.value })}
                  />
                </Field>
                <Field label="Sire (father)">
                  <Select value={d.sireId} onChange={(e) => setD({ ...d, sireId: e.target.value })}>
                    <option value="">Unknown</option>
                    {parents
                      .filter((o) => o.sex !== 'female' || o.id === d.sireId)
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {label(o)}
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field label="Dam (mother)">
                  <Select value={d.damId} onChange={(e) => setD({ ...d, damId: e.target.value })}>
                    <option value="">Unknown</option>
                    {parents
                      .filter((o) => o.sex !== 'male' || o.id === d.damId)
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {label(o)}
                        </option>
                      ))}
                  </Select>
                </Field>
                <div className="sm:col-span-2 lg:col-span-3">
                  <Field label="Notes">
                    <Textarea
                      value={d.notes}
                      onChange={(e) => setD({ ...d, notes: e.target.value })}
                      maxLength={1000}
                      rows={2}
                    />
                  </Field>
                </div>
              </div>
              <Button type="submit" busy={save.isPending}>
                Save
              </Button>
            </FormShell>
          </Card>
        )}
      </div>
    </>
  );
}
