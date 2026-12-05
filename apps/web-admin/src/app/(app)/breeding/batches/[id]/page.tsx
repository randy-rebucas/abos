'use client';

import { FRY_STAGES, type FryBatch, type FryStage } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { AccountSelect } from '@/components/finance-fields';
import { LotSelect } from '@/components/lot-select';
import { StatusBadge } from '@/components/status-badge';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  EmptyState,
  Facts,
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
import {
  BREEDING_KEYS,
  FRY_ENTRY_LABELS,
  pairLabel,
  rate,
  STAGE_TONES,
  useBreedingAccess,
} from '@/lib/breeding';
import { localToIso, useCareAccess } from '@/lib/care';
import { useGlAccounts } from '@/lib/finance';
import { formatDate, formatDateTime, formatMoney, formatQty, parseMoney, parseQty } from '@/lib/format';
import { parseHeads, useListings, useTanks } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

type Action = 'stage' | 'loss' | 'recount' | 'move' | 'growth' | 'feeding' | 'cost' | 'release' | 'close';

const NEXT_STAGE: Record<FryStage, Exclude<FryStage, 'eggs'> | null> = {
  eggs: 'fry',
  fry: 'juvenile',
  juvenile: 'grow_out',
  grow_out: null,
};

export default function FryBatchPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const access = useBreedingAccess();
  const care = useCareAccess();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const doc = useQuery({
    queryKey: ['fry-batch', tenantId, id],
    queryFn: () => api<FryBatch>(`/breeding/batches/${id}`),
    enabled: access.read,
  });
  const done = (f: FryBatch, message: string) => {
    qc.setQueryData(['fry-batch', tenantId, id], f);
    for (const k of BREEDING_KEYS)
      if (k !== 'fry-batch') void qc.invalidateQueries({ queryKey: [k, tenantId] });
    setAction(null);
    setNotice(message);
  };

  if (!access.read) return <Alert>Your role does not include breeding records.</Alert>;
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const f = doc.data;
  const active = f.status === 'active';

  const actions: { key: Action; label: string; allowed: boolean }[] = [
    {
      key: 'stage',
      label:
        f.stage === 'eggs'
          ? 'Record hatching'
          : `Move on to ${NEXT_STAGE[f.stage] ? FRY_STAGES[NEXT_STAGE[f.stage]!].toLowerCase() : ''}`,
      allowed: access.manage && NEXT_STAGE[f.stage] !== null,
    },
    { key: 'loss', label: 'Record a loss', allowed: access.manage && f.count > 0 },
    { key: 'recount', label: 'Recount', allowed: access.manage && f.count > 0 },
    { key: 'move', label: 'Move to another tank', allowed: access.manage },
    { key: 'growth', label: 'Record growth', allowed: access.manage && f.stage !== 'eggs' },
    { key: 'feeding', label: 'Record a feeding', allowed: access.manage && f.stage !== 'eggs' },
    { key: 'cost', label: 'Add a direct cost', allowed: access.costs },
    {
      key: 'release',
      label: 'Release to stock',
      allowed: access.release && f.stage !== 'eggs' && f.count > 0,
    },
    { key: 'close', label: 'Close the batch', allowed: access.manage || access.release },
  ];
  const allowed = actions.filter((a) => a.allowed);

  return (
    <>
      <BackLink href="/breeding">Fry batches</BackLink>
      <PageHeader
        title={`Fry batch ${f.number}`}
        description={`${f.listingName} · spawn ${f.spawnNumber} of ${pairLabel({ number: f.pairNumber, name: f.pairName })}`}
        actions={
          <span className="flex gap-2">
            <Badge tone={STAGE_TONES[f.stage]}>{FRY_STAGES[f.stage]}</Badge>
            <StatusBadge status={f.status} />
          </span>
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        <Card>
          <Facts
            items={[
              [f.stage === 'eggs' ? 'Eggs now' : 'Count now', f.count],
              ['Cost pool', formatMoney(f.value, f.currency)],
              ['Per head', f.count > 0 ? formatMoney(f.unitCost, f.currency) : '—'],
              [
                'Pair',
                <Link key="p" href={`/breeding/pairs/${f.pairId}`} className="text-brand-700 hover:underline">
                  {pairLabel({ number: f.pairNumber, name: f.pairName })}
                </Link>,
              ],
              ['Spawned on', formatDate(f.spawnedOn)],
              ['Spawn', f.kind === 'eggs' ? `${f.eggs} eggs` : `${f.hatched} born alive`],
              ['Tank', f.tankCode ?? 'No tank'],
              ['Warehouse', f.warehouseCode],
              ['Hatch rate', rate(f.hatchRate)],
              ['Survival', rate(f.survivalRate)],
              ['Losses after hatching', f.losses],
              ['Released', f.released],
              ['Added to the pool', formatMoney(f.costIn, f.currency)],
              ['Released value', formatMoney(f.releasedValue, f.currency)],
              [
                'Cost per released',
                f.costPerReleased === null ? '—' : formatMoney(f.costPerReleased, f.currency),
              ],
              [
                'Closed',
                f.closedAt
                  ? `${formatDateTime(f.closedAt)}${f.closeReason ? ` · ${f.closeReason}` : ''}`
                  : '—',
              ],
            ]}
          />
          {f.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{f.notes}</p>}
        </Card>

        {active && allowed.length > 0 && (
          <Card
            title="Record"
            description="Losses and recounts change the count and leave the pool to the survivors; feed, direct costs and treatments add to the pool."
          >
            <div className="flex flex-wrap gap-2">
              {allowed.map((a) => (
                <Button
                  key={a.key}
                  type="button"
                  variant={action === a.key ? 'primary' : 'secondary'}
                  aria-pressed={action === a.key}
                  onClick={() => {
                    setNotice(null);
                    setAction(action === a.key ? null : a.key);
                  }}
                >
                  {a.label}
                </Button>
              ))}
              {care.treat && (
                <Link href={`/care/treatments/new?fryBatchId=${f.id}`}>
                  <Button type="button" variant="ghost">
                    Start a treatment
                  </Button>
                </Link>
              )}
            </div>
            {action && (
              <div className="mt-5 border-t border-line pt-5">
                <ActionForm key={action} action={action} batch={f} onDone={done} />
              </div>
            )}
          </Card>
        )}

        <Card
          title="Releases"
          description="Offspring moved into stock as new livestock batches, with their share of the pool."
        >
          {f.releases.length === 0 ? (
            <EmptyState title="Nothing released yet" />
          ) : (
            <Table
              head={['Release', 'On', 'Heads', 'Value', 'Per head', 'Into batch', 'Status', 'Tank', 'By']}
            >
              {f.releases.map((r) => (
                <tr key={r.id}>
                  <Td className="font-mono text-xs">{r.number}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(r.releasedOn)}</Td>
                  <Td>{r.quantity}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(r.value, f.currency)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(r.unitCost, f.currency)}</Td>
                  <Td>
                    <Link
                      href={`/livestock/batches/${r.batchId}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {r.batchNumber}
                    </Link>
                    <div className="text-xs text-ink-muted">{r.listingName}</div>
                  </Td>
                  <Td>{r.status === 'quarantine' ? 'In quarantine' : 'Saleable'}</Td>
                  <Td className="font-mono text-xs">{r.tankCode ?? '—'}</Td>
                  <Td className="text-xs">{r.createdByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <CostsCard batch={f} onVoided={done} />

        <Card title="Feedings">
          {f.feedings.length === 0 ? (
            <EmptyState title="No feedings recorded" />
          ) : (
            <Table head={['Fed', 'Food', 'Amount', 'From stock', 'Cost', 'By']}>
              {f.feedings.map((d) => (
                <tr key={d.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(d.fedAt)}</Td>
                  <Td>
                    {d.food}
                    {d.notes && <div className="text-xs text-ink-muted">{d.notes}</div>}
                  </Td>
                  <Td className="text-xs">{d.amount ?? '—'}</Td>
                  <Td className="text-xs">
                    {d.variantId ? (
                      <>
                        <span className="font-mono">{d.sku}</span> {d.productName}
                        <div className="text-ink-muted">{formatQty(d.quantity)}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">{d.variantId ? formatMoney(d.cost, f.currency) : '—'}</Td>
                  <Td className="text-xs">{d.recordedByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card title="Growth">
          {f.growth.length === 0 ? (
            <EmptyState title="No growth records" />
          ) : (
            <Table head={['Measured', 'Sample', 'Average length', 'Average weight', 'Notes', 'By']}>
              {f.growth.map((g) => (
                <tr key={g.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDate(g.measuredOn)}</Td>
                  <Td>{g.sampleSize}</Td>
                  <Td>{g.avgLengthMm === null ? '—' : `${g.avgLengthMm} mm`}</Td>
                  <Td>{g.avgWeightG === null ? '—' : `${g.avgWeightG} g`}</Td>
                  <Td className="text-xs">{g.notes ?? '—'}</Td>
                  <Td className="text-xs">{g.recordedByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card
          title="Ledger"
          description="Every change to the count and the pool. Entries are never changed; corrections are new entries."
        >
          <Table
            head={[
              'On',
              'Entry',
              'Count',
              'Value',
              'Count after',
              'Pool after',
              'Stage',
              'Tank',
              'Note',
              'By',
            ]}
          >
            {f.entries.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap text-xs">{formatDate(e.occurredOn)}</Td>
                <Td>{FRY_ENTRY_LABELS[e.type] ?? e.type}</Td>
                <Td className={e.quantity < 0 ? 'text-danger' : e.quantity > 0 ? 'text-success' : undefined}>
                  {e.quantity > 0 ? '+' : ''}
                  {e.quantity}
                </Td>
                <Td className="whitespace-nowrap">{formatMoney(e.value, f.currency)}</Td>
                <Td>{e.countAfter}</Td>
                <Td className="whitespace-nowrap">{formatMoney(e.valueAfter, f.currency)}</Td>
                <Td className="text-xs">{FRY_STAGES[e.stageAfter]}</Td>
                <Td className="font-mono text-xs">{e.tankCode ?? '—'}</Td>
                <Td className="text-xs">
                  {e.sourceType === 'livestock_treatment' && e.sourceId ? (
                    <Link href={`/care/treatments/${e.sourceId}`} className="text-brand-700 hover:underline">
                      Treatment
                    </Link>
                  ) : (
                    (e.note ?? '—')
                  )}
                </Td>
                <Td className="text-xs">{e.actorName ?? '—'}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}

function CostsCard({ batch, onVoided }: { batch: FryBatch; onVoided: (f: FryBatch, m: string) => void }) {
  const access = useBreedingAccess();
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const voidCost = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('Give a reason.');
      return api<FryBatch>(`/breeding/batches/${batch.id}/costs/${voiding}/void`, {
        method: 'POST',
        idempotencyKey: key,
        body: { reason: reason.trim() },
      });
    },
    onSuccess: (f) => {
      renewKey();
      setVoiding(null);
      setReason('');
      onVoided(f, 'Cost voided: it left the pool and its journal entry was reversed.');
    },
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <Card
      title="Direct costs"
      description="Paid now from cash or bank, or allocated from an expense already booked (such as part of the electricity bill)."
    >
      {error && <Alert>{error}</Alert>}
      {batch.costs.length === 0 ? (
        <EmptyState title="No direct costs" />
      ) : (
        <Table head={['On', 'Description', 'Amount', 'How', 'Account', 'By', '']}>
          {batch.costs.map((c) => (
            <tr key={c.id} className={c.voidedAt ? 'text-ink-muted line-through' : undefined}>
              <Td className="whitespace-nowrap text-xs">{formatDate(c.incurredOn)}</Td>
              <Td>
                {c.description}
                {c.voidedAt && (
                  <div className="text-xs no-underline">
                    Voided {formatDateTime(c.voidedAt)}: {c.voidReason}
                  </div>
                )}
              </Td>
              <Td className="whitespace-nowrap">{formatMoney(c.amount, batch.currency)}</Td>
              <Td className="text-xs">{c.mode === 'paid' ? 'Paid' : 'Allocated'}</Td>
              <Td className="text-xs">{c.accountName}</Td>
              <Td className="text-xs">{c.createdByName ?? '—'}</Td>
              <Td>
                {access.costs && batch.status === 'active' && !c.voidedAt && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setError(null);
                      setVoiding(voiding === c.id ? null : c.id);
                    }}
                  >
                    Void
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {voiding && (
        <FormShell
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={() => {
            setError(null);
            voidCost.mutate();
          }}
        >
          <div className="min-w-72 flex-1">
            <Field label="Reason for the void">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
            </Field>
          </div>
          <Button type="submit" variant="danger" busy={voidCost.isPending}>
            Void cost
          </Button>
        </FormShell>
      )}
    </Card>
  );
}

function ActionForm({
  action,
  batch,
  onDone,
}: {
  action: Action;
  batch: FryBatch;
  onDone: (f: FryBatch, message: string) => void;
}) {
  const auth = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  // One set of fields serves every action; each form uses the ones it needs.
  const [count, setCount] = useState('');
  const [on, setOn] = useState('');
  const [note, setNote] = useState('');
  const [cause, setCause] = useState('');
  const [tankId, setTankId] = useState('');
  const [listingId, setListingId] = useState('');
  const [sample, setSample] = useState('');
  const [length, setLength] = useState('');
  const [weight, setWeight] = useState('');
  const [fedAt, setFedAt] = useState('');
  const [food, setFood] = useState('');
  const [amount, setAmount] = useState('');
  const [fromStock, setFromStock] = useState(false);
  const [variant, setVariant] = useState<PickedVariant | null>(null);
  const [lotId, setLotId] = useState('');
  const [mode, setMode] = useState<'paid' | 'allocated'>('paid');
  const [accountId, setAccountId] = useState('');
  const tanks = useTanks(batch.warehouseId, ['move', 'release'].includes(action));
  const listings = useListings('', 'active', action === 'release');
  const accounts = useGlAccounts('active', action === 'cost');
  const next = NEXT_STAGE[batch.stage];
  const hatching = batch.stage === 'eggs';
  const date = on || undefined;

  const submit = useMutation({
    mutationFn: async (): Promise<[FryBatch, string]> => {
      const post = (path: string, body: Record<string, unknown>) =>
        api<FryBatch>(`/breeding/batches/${batch.id}/${path}`, { method: 'POST', idempotencyKey: key, body });
      const heads = (label: string, zero = false) => {
        const clean = count.replace(/[,\s]/g, '');
        if (zero && clean === '0') return 0;
        const n = parseHeads(count);
        if (n === null) throw new Error(`${label}: enter a whole number${zero ? '' : ' above zero'}.`);
        return n;
      };
      switch (action) {
        case 'stage': {
          if (!next) throw new Error('The batch is at its last stage.');
          const body: Record<string, unknown> = { stage: next, occurredOn: date, note: note.trim() || null };
          if (hatching) body.count = heads('Fry hatched', true);
          const f = await post('stage', body);
          return [
            f,
            hatching ? `Hatching recorded: ${f.count} fry.` : `Now: ${FRY_STAGES[f.stage].toLowerCase()}.`,
          ];
        }
        case 'loss': {
          const f = await post('losses', {
            quantity: heads('Lost'),
            cause: cause.trim() || null,
            occurredOn: date,
            note: note.trim() || null,
          });
          return [f, `Loss recorded. ${f.count} left; the pool stays with them.`];
        }
        case 'recount': {
          if (!note.trim()) throw new Error('Say why the count changed.');
          const f = await post('recount', { count: heads('New count'), occurredOn: date, note: note.trim() });
          return [f, `Count set to ${f.count}.`];
        }
        case 'move': {
          if (!tankId) throw new Error('Choose the tank.');
          const f = await post('move', { tankId, occurredOn: date, note: note.trim() || null });
          return [f, `Moved to ${f.tankCode}.`];
        }
        case 'growth': {
          const n = parseHeads(sample);
          if (n === null) throw new Error('Sample size: enter a whole number above zero.');
          const mm = length.trim() ? Number(length.replace(',', '.')) : null;
          const g = weight.trim() ? Number(weight.replace(',', '.')) : null;
          if ((mm !== null && !(mm > 0)) || (g !== null && !(g > 0)))
            throw new Error('Length and weight must be numbers above zero.');
          if (mm === null && g === null) throw new Error('Give an average length or weight.');
          const f = await post('growth-records', {
            measuredOn: date,
            sampleSize: n,
            avgLengthMm: mm,
            avgWeightG: g,
            notes: note.trim() || null,
          });
          return [f, 'Growth recorded.'];
        }
        case 'feeding': {
          if (!food.trim()) throw new Error('Name the food.');
          let stock: { variantId: string; quantity: number; lotId?: string } | undefined;
          if (fromStock) {
            if (!variant) throw new Error('Choose the product taken from stock.');
            const q = parseQty(count);
            if (q === null || q <= 0)
              throw new Error('Quantity: enter an amount above zero (up to 3 decimals).');
            stock = { variantId: variant.variantId, quantity: q, lotId: lotId || undefined };
          }
          const f = await post('feedings', {
            fedAt: localToIso(fedAt),
            food: food.trim(),
            amount: amount.trim() || null,
            stock,
            notes: note.trim() || null,
          });
          const cost = stock
            ? [...f.feedings].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.cost
            : 0;
          return [
            f,
            stock
              ? `Feeding recorded; ${formatMoney(cost ?? 0, f.currency)} of stock added to the pool.`
              : 'Feeding recorded.',
          ];
        }
        case 'cost': {
          if (!note.trim()) throw new Error('Describe the cost.');
          const minor = parseMoney(amount);
          if (minor === null || minor <= 0) throw new Error('Amount: enter an amount above zero.');
          if (!accountId)
            throw new Error(
              mode === 'paid' ? 'Choose the account paid from.' : 'Choose the expense account.',
            );
          const f = await post('costs', {
            incurredOn: date,
            description: note.trim(),
            amount: minor,
            mode,
            accountId,
          });
          return [f, `${formatMoney(minor, f.currency)} added to the pool.`];
        }
        case 'release': {
          const f = await post('releases', {
            quantity: heads('Heads released'),
            releasedOn: date,
            listingId: listingId || undefined,
            tankId: tankId || null,
            notes: note.trim() || null,
          });
          const r = [...f.releases].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
          return [
            f,
            r
              ? `Released ${r.quantity} into batch ${r.batchNumber} at ${formatMoney(r.unitCost, f.currency)} each${r.status === 'quarantine' ? ', in quarantine' : ''}.`
              : 'Released.',
          ];
        }
        case 'close': {
          if (!note.trim()) throw new Error('Give a reason.');
          const f = await post('close', { reason: note.trim() });
          return [f, 'Fry batch closed.'];
        }
      }
    },
    onSuccess: ([f, message]) => {
      renewKey();
      onDone(f, message);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const dateField = (label: string) => (
    <Field label={label} hint="Leave empty for today.">
      <Input type="date" value={on} onChange={(e) => setOn(e.target.value)} />
    </Field>
  );
  const noteField = (label = 'Note (optional)', required = false) => (
    <div className="sm:col-span-2">
      <Field label={label}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} required={required} />
      </Field>
    </div>
  );
  const tankSelect = (label: string, empty: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Select value={tankId} onChange={(e) => setTankId(e.target.value)} required={action === 'move'}>
        <option value="">{empty}</option>
        {tanks.data?.items
          .filter((t) => action !== 'move' || t.id !== batch.tankId)
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.code} · {t.name}
            </option>
          ))}
      </Select>
    </Field>
  );

  let fields: ReactNode;
  let submitLabel = 'Save';
  switch (action) {
    case 'stage':
      submitLabel = hatching ? 'Record hatching' : 'Move on';
      fields = (
        <>
          {hatching && (
            <Field
              label="Fry alive after hatching"
              hint={`At most the ${batch.count} eggs. The eggs that did not hatch are taken off; their cost stays with the fry.`}
            >
              <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" required />
            </Field>
          )}
          {dateField(hatching ? 'Hatched on' : 'On')}
          {noteField()}
        </>
      );
      break;
    case 'loss':
      submitLabel = 'Record loss';
      fields = (
        <>
          <Field label="Heads lost" hint={`Of ${batch.count}.`}>
            <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" required />
          </Field>
          <Field label="Cause (optional)" hint="As observed; ABOS does not diagnose.">
            <Input value={cause} onChange={(e) => setCause(e.target.value)} maxLength={120} />
          </Field>
          {dateField('On')}
          {noteField()}
        </>
      );
      break;
    case 'recount':
      submitLabel = 'Save count';
      fields = (
        <>
          <Field label="New count" hint={`Now recorded: ${batch.count}.`}>
            <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" required />
          </Field>
          {dateField('Counted on')}
          {noteField('Why the count changed', true)}
        </>
      );
      break;
    case 'move':
      submitLabel = 'Move';
      fields = (
        <>
          {tankSelect('To tank', 'Choose…')}
          {dateField('On')}
          {noteField()}
        </>
      );
      break;
    case 'growth':
      submitLabel = 'Save growth';
      fields = (
        <>
          <Field label="Sample size" hint="How many fry were measured.">
            <Input value={sample} onChange={(e) => setSample(e.target.value)} inputMode="numeric" required />
          </Field>
          {dateField('Measured on')}
          <Field label="Average length (mm)">
            <Input value={length} onChange={(e) => setLength(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="Average weight (g)">
            <Input value={weight} onChange={(e) => setWeight(e.target.value)} inputMode="decimal" />
          </Field>
          {noteField()}
        </>
      );
      break;
    case 'feeding':
      submitLabel = 'Record feeding';
      fields = (
        <>
          <Field label="Food">
            <Input value={food} onChange={(e) => setFood(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Amount given (optional)" hint='As given, such as "a pinch, 3 times".'>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} maxLength={120} />
          </Field>
          <Field label="Fed at" hint="Leave empty for now.">
            <Input type="datetime-local" value={fedAt} onChange={(e) => setFedAt(e.target.value)} />
          </Field>
          {noteField('Notes (optional)')}
          {auth.has('inventory') && (
            <div className="sm:col-span-2">
              <label className="flex items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={fromStock}
                  onChange={(e) => setFromStock(e.target.checked)}
                  className="mt-0.5 size-4 rounded border-line accent-brand-600"
                />
                <span>
                  <span className="font-medium">Take from stock</span>
                  <span className="block text-ink-muted">
                    The food leaves this warehouse's inventory and its cost goes into the pool.
                  </span>
                </span>
              </label>
            </div>
          )}
          {fromStock && (
            <div className="space-y-3 rounded-md border border-line p-4 sm:col-span-2">
              {variant ? (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="text-sm">
                    <p className="font-medium">{variantLabel(variant)}</p>
                    <p className="font-mono text-xs text-ink-muted">{variant.sku}</p>
                  </div>
                  <Field label={`Quantity (${variant.stockUnit})`}>
                    <Input
                      value={count}
                      onChange={(e) => setCount(e.target.value)}
                      inputMode="decimal"
                      className="w-32"
                      required
                    />
                  </Field>
                  {variant.trackExpiry && (
                    <Field label="Lot">
                      <LotSelect
                        productId={variant.productId}
                        variantId={variant.variantId}
                        warehouseId={batch.warehouseId}
                        value={lotId}
                        onChange={setLotId}
                      />
                    </Field>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setVariant(null);
                      setLotId('');
                    }}
                  >
                    Change product
                  </Button>
                </div>
              ) : (
                <VariantPicker
                  label="Food taken from stock"
                  onPick={(v) => {
                    setVariant(v);
                    setLotId('');
                    if (!food.trim()) setFood(variantLabel(v));
                  }}
                />
              )}
            </div>
          )}
        </>
      );
      break;
    case 'cost': {
      submitLabel = 'Add cost';
      const choices = (accounts.data?.items ?? []).filter((a) =>
        mode === 'paid' ? a.subtype === 'cash' : a.type === 'expense',
      );
      fields = (
        <>
          <div className="sm:col-span-2">
            <Field label="Description">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} required />
            </Field>
          </div>
          <Field label="Amount">
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
          </Field>
          {dateField('Incurred on')}
          <Field label="How">
            <Select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as typeof mode);
                setAccountId('');
              }}
            >
              <option value="paid">Paid now</option>
              <option value="allocated">Allocated from a booked expense</option>
            </Select>
          </Field>
          <Field
            label={mode === 'paid' ? 'Paid from' : 'Expense account'}
            hint={
              mode === 'paid'
                ? 'A cash, bank or e-wallet account.'
                : 'This part of the expense moves into the pool: the expense account is credited.'
            }
          >
            <AccountSelect
              accounts={choices}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              required
            />
          </Field>
          {accounts.isError && (
            <div className="sm:col-span-2">
              <Alert>{errorMessage(accounts.error)}</Alert>
            </div>
          )}
        </>
      );
      break;
    }
    case 'release':
      submitLabel = 'Release';
      fields = (
        <>
          <Field
            label="Heads released"
            hint={`Of ${batch.count}. Each takes ${formatMoney(batch.unitCost, batch.currency)} of the pool; what is left stays with the rest.`}
          >
            <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" required />
          </Field>
          {dateField('Released on')}
          <Field label="As listing" hint="Another listing of the same group, for graded lots.">
            <Select value={listingId} onChange={(e) => setListingId(e.target.value)}>
              <option value="">{batch.listingName} (the batch's)</option>
              {listings.data?.items
                .filter((l) => l.id !== batch.listingId)
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
            </Select>
          </Field>
          {tankSelect('Into tank', 'No tank')}
          {noteField('Notes (optional)')}
          <p className="text-sm text-ink-muted sm:col-span-2">
            A new livestock batch is created. Individually tracked listings get one animal record per head,
            tagged from the new batch number, with the pair's tagged sire and dam as parents; each animal can
            be renamed and retagged on its own page.
          </p>
        </>
      );
      break;
    case 'close':
      submitLabel = 'Close the batch';
      fields = (
        <>
          <p className="text-sm text-ink-muted sm:col-span-2">
            {batch.count > 0 ? `The ${batch.count} still in the batch are written off as losses, and ` : ''}
            the {formatMoney(batch.value, batch.currency)} left in the pool is booked as a breeding loss. This
            cannot be undone.
          </p>
          {noteField('Reason', true)}
        </>
      );
      break;
  }

  return (
    <FormShell
      onSubmit={() => {
        setError(null);
        submit.mutate();
      }}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">{fields}</div>
      <Button type="submit" variant={action === 'close' ? 'danger' : 'primary'} busy={submit.isPending}>
        {submitLabel}
      </Button>
    </FormShell>
  );
}
