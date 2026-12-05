'use client';

import type { BatchSummary, BreedingPair } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { useBatch } from '@/components/observation-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BREEDING_KEYS, useBreedingAccess } from '@/lib/breeding';
import { SEX_LABELS, useTanks } from '@/lib/livestock';

interface ParentDraft {
  batchId: string;
  itemId: string;
}

export default function NewPairPage() {
  return (
    <Suspense fallback={<Loading />}>
      <NewPair />
    </Suspense>
  );
}

/** Broodstock batches, the first 100. */
function useBroodstock(enabled: boolean) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['livestock-batches', tenantId, 'broodstock-picker'],
    queryFn: () =>
      api<{ items: BatchSummary[]; nextCursor: string | null }>('/livestock/batches', {
        query: { status: 'broodstock', limit: 100 },
      }),
    enabled,
  });
}

function NewPair() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useBreedingAccess();
  const broodstock = useBroodstock(access.manage && access.batches);
  const preset = params.get('batchId') ?? '';
  const [kind, setKind] = useState<'pair' | 'group'>('pair');
  const [name, setName] = useState('');
  const [sire, setSire] = useState<ParentDraft>({ batchId: preset, itemId: '' });
  const [dam, setDam] = useState<ParentDraft>({ batchId: preset, itemId: '' });
  const [groupIds, setGroupIds] = useState<string[]>(preset ? [preset] : []);
  const [tankId, setTankId] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const batches = broodstock.data?.items ?? [];
  const first = batches.find((b) => b.id === (kind === 'pair' ? sire.batchId || dam.batchId : groupIds[0]));
  const tanks = useTanks(first?.warehouseId, !!first);

  const save = useMutation({
    mutationFn: () => {
      let parents: { role: 'sire' | 'dam' | 'group'; batchId: string; itemId: string | null }[];
      if (kind === 'pair') {
        if (!sire.batchId || !dam.batchId) throw new Error('Choose the sire and the dam.');
        parents = [
          { role: 'sire', batchId: sire.batchId, itemId: sire.itemId || null },
          { role: 'dam', batchId: dam.batchId, itemId: dam.itemId || null },
        ];
      } else {
        if (groupIds.length === 0) throw new Error('Choose at least one broodstock batch.');
        parents = groupIds.map((id) => ({ role: 'group', batchId: id, itemId: null }));
      }
      return api<BreedingPair>('/breeding/pairs', {
        method: 'POST',
        body: {
          kind,
          name: name.trim() || null,
          tankId: tankId || null,
          parents,
          notes: notes.trim() || null,
        },
      });
    },
    onSuccess: (p) => {
      for (const k of BREEDING_KEYS) void qc.invalidateQueries({ queryKey: [k, tenantId] });
      router.push(`/breeding/pairs/${p.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.manage) return <Alert>Your role does not include registering breeding pairs.</Alert>;

  return (
    <>
      <BackLink href="/breeding/pairs">Breeding pairs</BackLink>
      <PageHeader
        title="Register a pair"
        description="Parents must be broodstock. Set animals aside as broodstock first, or change a whole batch's status to broodstock."
      />
      <FormShell
        className="space-y-6"
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card title="Parents">
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Kind">
              <Button
                type="button"
                variant={kind === 'pair' ? 'primary' : 'secondary'}
                aria-pressed={kind === 'pair'}
                onClick={() => setKind('pair')}
              >
                Sire and dam
              </Button>
              <Button
                type="button"
                variant={kind === 'group' ? 'primary' : 'secondary'}
                aria-pressed={kind === 'group'}
                onClick={() => setKind('group')}
              >
                Spawning group
              </Button>
            </div>
            {!access.batches ? (
              <Alert kind="info">Choosing parents needs permission to read livestock.</Alert>
            ) : broodstock.isError ? (
              <Alert>{errorMessage(broodstock.error)}</Alert>
            ) : broodstock.isLoading ? (
              <Loading />
            ) : batches.length === 0 ? (
              <EmptyState title="No broodstock yet">Set animals aside as broodstock first.</EmptyState>
            ) : kind === 'pair' ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <ParentPicker label="Sire (male)" batches={batches} value={sire} onChange={setSire} />
                <ParentPicker label="Dam (female)" batches={batches} value={dam} onChange={setDam} />
              </div>
            ) : (
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium">Broodstock batches</legend>
                {batches.map((b) => (
                  <Checkbox
                    key={b.id}
                    label={`${b.number} · ${b.listingName}`}
                    description={`${b.onHand} heads (${b.warehouseCode})`}
                    checked={groupIds.includes(b.id)}
                    onChange={(e) =>
                      setGroupIds(e.target.checked ? [...groupIds, b.id] : groupIds.filter((x) => x !== b.id))
                    }
                  />
                ))}
              </fieldset>
            )}
          </div>
        </Card>
        <Card title="Details">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name (optional)" hint='Such as "Red dragon line".'>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
            <Field label="Breeding tank" hint="Spawns are kept here unless you say otherwise.">
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)} disabled={!first}>
                <option value="">{first ? 'No tank' : 'Choose the parents first'}</option>
                {tanks.data?.items.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Notes (optional)">
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={1000}
                  rows={3}
                />
              </Field>
            </div>
          </div>
        </Card>
        <Button type="submit" busy={save.isPending}>
          Register
        </Button>
      </FormShell>
    </>
  );
}

function ParentPicker({
  label,
  batches,
  value,
  onChange,
}: {
  label: string;
  batches: BatchSummary[];
  value: ParentDraft;
  onChange: (v: ParentDraft) => void;
}) {
  const chosen = batches.find((b) => b.id === value.batchId);
  const detail = useBatch(chosen?.individualTracking ? chosen.id : null);
  const alive = detail.data?.items.filter((i) => i.status === 'alive') ?? [];
  return (
    <div className="space-y-3 rounded-md border border-line p-4">
      <Field label={label}>
        <Select
          value={value.batchId}
          onChange={(e) => onChange({ batchId: e.target.value, itemId: '' })}
          required
        >
          <option value="">Choose a broodstock batch…</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.number} · {b.listingName} · {b.onHand} heads
            </option>
          ))}
        </Select>
      </Field>
      {chosen?.individualTracking && (
        <Field label="Animal" hint="Tracked listings name the animal.">
          <Select
            value={value.itemId}
            onChange={(e) => onChange({ ...value, itemId: e.target.value })}
            required
          >
            <option value="">{detail.isLoading ? 'Loading…' : 'Choose…'}</option>
            {alive.map((it) => (
              <option key={it.id} value={it.id}>
                {it.tag}
                {it.name ? ` · ${it.name}` : ''} · {SEX_LABELS[it.sex]}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
}
