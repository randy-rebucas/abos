'use client';

import type { Batch } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { BatchPicker } from '@/components/batch-picker';
import { FormShell } from '@/components/customer-form';
import { useBatch } from '@/components/observation-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BREEDING_KEYS, useBreedingAccess } from '@/lib/breeding';
import { formatMoney } from '@/lib/format';
import { parseHeads, SEX_LABELS, useTanks } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

export default function BroodstockPage() {
  return (
    <Suspense fallback={<Loading />}>
      <SetAside />
    </Suspense>
  );
}

function SetAside() {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const access = useBreedingAccess();
  const [batchId, setBatchId] = useState('');
  const source = useBatch(batchId || null);
  const b = source.data;
  const [quantity, setQuantity] = useState('');
  const [fromTank, setFromTank] = useState('');
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [toTankId, setToTankId] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Batch | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const tanks = useTanks(b?.warehouseId, !!b);
  const alive = b?.items.filter((i) => i.status === 'alive') ?? [];

  const save = useMutation({
    mutationFn: () => {
      if (!b) throw new Error('Choose the batch the parents come from.');
      const body: Record<string, unknown> = {
        batchId: b.id,
        toTankId: toTankId || null,
        reason: reason.trim() || null,
      };
      if (b.individualTracking) {
        if (itemIds.length === 0) throw new Error('Choose the animals.');
        body.itemIds = itemIds;
      } else {
        const n = parseHeads(quantity);
        if (n === null) throw new Error('Heads: enter a whole number above zero.');
        body.quantity = n;
        body.fromTankId =
          fromTank === 'none' ? null : fromTank || (b.tanks.length === 1 ? b.tanks[0]!.tankId : null);
      }
      return api<Batch>('/breeding/broodstock', { method: 'POST', idempotencyKey: key, body });
    },
    onSuccess: (nb) => {
      renewKey();
      for (const k of BREEDING_KEYS) void qc.invalidateQueries({ queryKey: [k, tenantId] });
      setCreated(nb);
      setBatchId('');
      setQuantity('');
      setFromTank('');
      setItemIds([]);
      setReason('');
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.manage) return <Alert>Your role does not include managing broodstock.</Alert>;

  return (
    <>
      <BackLink href="/breeding/pairs">Breeding pairs</BackLink>
      <PageHeader
        title="Set aside broodstock"
        description="Part of a batch moves into a new broodstock batch with its share of the batch's value. Broodstock is counted and valued as livestock but never sold. To keep a whole batch for breeding, change its status to broodstock on the batch's page instead."
      />
      {created && (
        <div className="mb-6">
          <Alert kind="success">
            Broodstock batch{' '}
            <Link href={`/livestock/batches/${created.id}`} className="font-medium underline">
              {created.number}
            </Link>{' '}
            created: {created.onHand} heads, {formatMoney(created.value, created.currency)}.{' '}
            <Link href={`/breeding/pairs/new?batchId=${created.id}`} className="font-medium underline">
              Register a pair with it
            </Link>
          </Alert>
        </div>
      )}
      <FormShell
        className="space-y-6"
        onSubmit={() => {
          setError(null);
          setCreated(null);
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card title="From">
          <div className="space-y-4">
            {!access.batches && (
              <Alert kind="info">Choosing a batch needs permission to read livestock.</Alert>
            )}
            <Field label="Batch" hint="Saleable or on-hold animals; never from quarantine or while sick.">
              <BatchPicker
                value={batchId}
                onPick={(x) => {
                  setBatchId(x?.id ?? '');
                  setItemIds([]);
                  setFromTank('');
                  setToTankId('');
                }}
              />
            </Field>
            {source.isError && <Alert>{errorMessage(source.error)}</Alert>}
            {batchId && source.isLoading && <Loading />}
            {b &&
              (b.individualTracking ? (
                <fieldset className="space-y-2">
                  <legend className="mb-1 text-sm font-medium">Animals</legend>
                  {alive.length === 0 ? (
                    <p className="text-sm text-ink-muted">No live animals in this batch.</p>
                  ) : (
                    alive.map((it) => (
                      <Checkbox
                        key={it.id}
                        label={`${it.tag}${it.name ? ` · ${it.name}` : ''}`}
                        description={`${SEX_LABELS[it.sex]}${it.tankCode ? ` · ${it.tankCode}` : ''}`}
                        checked={itemIds.includes(it.id)}
                        onChange={(e) =>
                          setItemIds(
                            e.target.checked ? [...itemIds, it.id] : itemIds.filter((x) => x !== it.id),
                          )
                        }
                      />
                    ))
                  )}
                </fieldset>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Heads" hint={`${b.onHand} on hand.`}>
                    <Input
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      inputMode="numeric"
                      required
                    />
                  </Field>
                  <Field label="Taken from">
                    <Select value={fromTank} onChange={(e) => setFromTank(e.target.value)}>
                      {b.tanks.length !== 1 && <option value="">Choose…</option>}
                      {b.tanks.map((t) => (
                        <option key={t.tankId ?? 'none'} value={t.tankId ?? 'none'}>
                          {t.tankCode ?? 'No tank'} ({t.onHand})
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              ))}
          </div>
        </Card>
        <Card title="To">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Broodstock tank" hint="Usually a breeding tank.">
              <Select value={toTankId} onChange={(e) => setToTankId(e.target.value)} disabled={!b}>
                <option value="">{b ? 'No tank' : 'Choose a batch first'}</option>
                {tanks.data?.items.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Reason (optional)">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
          </div>
        </Card>
        <Button type="submit" busy={save.isPending}>
          Set aside
        </Button>
      </FormShell>
    </>
  );
}
