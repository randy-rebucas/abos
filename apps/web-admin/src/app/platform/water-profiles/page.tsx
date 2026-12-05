'use client';

import type { WaterProfileRecord } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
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
import { api, errorMessage, failureMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { WATER_TYPES } from '@/lib/livestock';
import { SPECIES_STATUS_TONE } from '@/lib/platform';

type WaterType = keyof typeof WATER_TYPES;

export default function PlatformWaterProfilesPage() {
  const router = useRouter();
  const [status, setStatus] = useState<WaterProfileRecord['status'] | ''>('');
  const [waterType, setWaterType] = useState<WaterType | ''>('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ name: '', waterType: 'freshwater' as WaterType });
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['platform-water-profiles'],
    queryFn: () => api<{ items: WaterProfileRecord[] }>('/platform/water-profiles', { tenant: false }),
  });
  const items = (list.data?.items ?? []).filter(
    (p) => (!status || p.status === status) && (!waterType || p.waterType === waterType),
  );

  const create = useMutation({
    mutationFn: () =>
      api<WaterProfileRecord>('/platform/water-profiles', {
        method: 'POST',
        tenant: false,
        body: { name: draft.name.trim(), waterType: draft.waterType, description: null, ranges: [] },
      }),
    onSuccess: (p) => router.push(`/platform/water-profiles/${p.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Water profiles"
        description="Aquarium types (such as a planted freshwater community or a reef) whose safe water ranges narrow the ranges of the species in a tank. Every range needs a source before publishing; businesses see published versions only."
        actions={!creating && <Button onClick={() => setCreating(true)}>New profile</Button>}
      />
      <div className="space-y-6">
        {creating && (
          <Card title="New water profile" description="Starts as a draft. Add ranges and their sources next.">
            <FormShell
              onSubmit={() => {
                setError(null);
                create.mutate();
              }}
            >
              {error && <Alert>{error}</Alert>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name" hint='Such as "Planted freshwater community".'>
                  <Input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    maxLength={80}
                    required
                  />
                </Field>
                <Field label="Water type">
                  <Select
                    value={draft.waterType}
                    onChange={(e) => setDraft({ ...draft, waterType: e.target.value as WaterType })}
                  >
                    {Object.entries(WATER_TYPES).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="flex gap-2">
                <Button type="submit" busy={create.isPending}>
                  Create draft
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
              </div>
            </FormShell>
          </Card>
        )}
        <Card>
          <div className="mb-4 flex flex-wrap gap-2">
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-40"
            >
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="archived">Archived</option>
            </Select>
            <Select
              aria-label="Water type"
              value={waterType}
              onChange={(e) => setWaterType(e.target.value as WaterType | '')}
              className="w-44"
            >
              <option value="">All water types</option>
              {Object.entries(WATER_TYPES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title={status || waterType ? 'No profiles match' : 'No water profiles yet'}>
              Nothing is seeded: add profiles one at a time, with a source for every range.
            </EmptyState>
          ) : (
            <Table head={['Name', 'Water type', 'Ranges', 'Status', 'Version', 'Updated']}>
              {items.map((p) => (
                <tr key={p.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/platform/water-profiles/${p.id}`}
                      className="text-brand-700 hover:underline"
                    >
                      {p.name}
                    </Link>
                  </Td>
                  <Td>{WATER_TYPES[p.waterType]}</Td>
                  <Td>
                    {p.ranges.length}
                    {p.uncitedParameters.length > 0 && (
                      <div className="text-xs text-warn">{p.uncitedParameters.length} without a source</div>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={SPECIES_STATUS_TONE[p.status]}>{p.status}</Badge>
                    {p.unpublishedChanges && p.status !== 'draft' && (
                      <div className="text-xs text-warn">unpublished changes</div>
                    )}
                  </Td>
                  <Td>{p.publishedVersion ?? '—'}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(p.updatedAt)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
