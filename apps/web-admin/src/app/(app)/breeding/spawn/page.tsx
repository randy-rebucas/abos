'use client';

import type { FryBatch } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BREEDING_KEYS, pairLabel, useBreedingAccess, usePairs } from '@/lib/breeding';
import { useListings, useTanks } from '@/lib/livestock';
import { parseHeads } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

export default function SpawnPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Spawn />
    </Suspense>
  );
}

function Spawn() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useBreedingAccess();
  const pairs = usePairs('active', access.manage);
  const [pairId, setPairId] = useState(params.get('pairId') ?? '');
  const [kind, setKind] = useState<'eggs' | 'live_birth'>('eggs');
  const [count, setCount] = useState('');
  const [spawnedOn, setSpawnedOn] = useState('');
  const [tankId, setTankId] = useState('');
  const [listingId, setListingId] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const pair = pairs.data?.items.find((p) => p.id === pairId);
  const tanks = useTanks(pair?.warehouseId, !!pair);
  const listings = useListings('', 'active', !!pair);

  const save = useMutation({
    mutationFn: () => {
      if (!pair) throw new Error('Choose the breeding pair.');
      const n = parseHeads(count);
      if (n === null) throw new Error('Count: enter a whole number above zero.');
      return api<FryBatch>('/breeding/events', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          pairId: pair.id,
          kind,
          count: n,
          spawnedOn: spawnedOn || undefined,
          tankId: tankId || undefined,
          listingId: listingId || undefined,
          notes: notes.trim() || null,
        },
      });
    },
    onSuccess: (f) => {
      renewKey();
      for (const k of BREEDING_KEYS) void qc.invalidateQueries({ queryKey: [k, tenantId] });
      router.push(`/breeding/batches/${f.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.manage) return <Alert>Your role does not include recording spawns.</Alert>;

  return (
    <>
      <BackLink href="/breeding">Fry batches</BackLink>
      <PageHeader
        title="Record a spawn"
        description="The eggs or live-born fry start a fry batch in the nursery. They are not stock yet: they cannot be sold until released."
      />
      <FormShell
        className="space-y-6"
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Breeding pair">
              <Select
                value={pairId}
                onChange={(e) => {
                  setPairId(e.target.value);
                  setTankId('');
                  setListingId('');
                }}
                required
              >
                <option value="">{pairs.isLoading ? 'Loading…' : 'Choose…'}</option>
                {pairs.data?.items.map((p) => (
                  <option key={p.id} value={p.id}>
                    {pairLabel(p)} · {p.listingName} ({p.warehouseCode})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Spawned on" hint="Leave empty for today.">
              <Input type="date" value={spawnedOn} onChange={(e) => setSpawnedOn(e.target.value)} />
            </Field>
            <Field label="What came">
              <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="eggs">Eggs (hatched later)</option>
                <option value="live_birth">Fry born alive (livebearers)</option>
              </Select>
            </Field>
            <Field
              label={kind === 'eggs' ? 'Eggs counted' : 'Fry born'}
              hint="An estimate is fine; recount later when you know better."
            >
              <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" required />
            </Field>
            <Field
              label="Kept in tank"
              hint={pair?.tankCode ? `Default: the pair's tank ${pair.tankCode}.` : undefined}
            >
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)} disabled={!pair}>
                <option value="">{pair?.tankCode ? `The pair's tank (${pair.tankCode})` : 'No tank'}</option>
                {tanks.data?.items.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Released as listing" hint="Default: the pair's listing.">
              <Select value={listingId} onChange={(e) => setListingId(e.target.value)} disabled={!pair}>
                <option value="">{pair ? `${pair.listingName} (the pair's)` : 'Choose a pair first'}</option>
                {listings.data?.items
                  .filter((l) => l.id !== pair?.listingId)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} · {l.name}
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
          Record spawn
        </Button>
      </FormShell>
    </>
  );
}
