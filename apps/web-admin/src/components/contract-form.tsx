'use client';

import type { ServiceContract } from '@abos/contracts';
import { CONTRACT_BILLING } from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { moneyInput, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';
import { type LineDraft, linesFromServer, linesToInput, ServiceLinesEditor } from './service-lines';
import {
  AquariumSelect,
  BranchSelect,
  CustomerPicker,
  type PickedCustomer,
  TechniciansField,
} from './service-pickers';
import { Alert, Button, Card, Checkbox, Field, Input, Select, Textarea } from './ui';
import { VariantPicker, variantLabel } from './variant-picker';

/**
 * A recurring service contract: visits every N days at a set time, billed per visit (its lines
 * plus billable materials) or as a fixed monthly fee sold as a service item.
 */
export function ContractForm({
  contract,
  onSaved,
  onCancel,
}: {
  contract: ServiceContract | null;
  onSaved: (c: ServiceContract) => void;
  onCancel?: () => void;
}) {
  const auth = useAuth();
  const warehouses = useWarehouses();
  const [key, renewKey] = useIdempotencyKey();
  const c = contract;
  const [customer, setCustomer] = useState<PickedCustomer | null>(c?.customer ?? null);
  const [aquariumId, setAquariumId] = useState(c?.aquarium.id ?? '');
  const [branchId, setBranchId] = useState(
    c?.branch.id ?? auth.branchId ?? auth.tenant?.branches[0]?.id ?? '',
  );
  const [warehouseId, setWarehouseId] = useState(c?.warehouse?.id ?? '');
  const [title, setTitle] = useState(c?.title ?? 'Aquarium maintenance');
  const [instructions, setInstructions] = useState(c?.instructions ?? '');
  const [intervalDays, setIntervalDays] = useState(String(c?.intervalDays ?? 14));
  const [visitTime, setVisitTime] = useState(c?.visitTime.slice(0, 5) ?? '09:00');
  const [duration, setDuration] = useState(String(c?.durationMinutes ?? 60));
  const [technicianIds, setTechnicianIds] = useState<string[]>(c?.technician ? [c.technician.userId] : []);
  const [startsOn, setStartsOn] = useState(c?.startsOn ?? todayIso());
  const [endsOn, setEndsOn] = useState(c?.endsOn ?? '');
  const [billing, setBilling] = useState<ServiceContract['billing']>(c?.billing ?? 'per_visit');
  const [monthlyFee, setMonthlyFee] = useState(moneyInput(c?.monthlyFee));
  const [feeVariant, setFeeVariant] = useState<{ id: string; label: string } | null>(
    c?.feeVariant ? { id: c.feeVariant.id, label: `${c.feeVariant.name} (${c.feeVariant.sku})` } : null,
  );
  const [lines, setLines] = useState<LineDraft[]>(() => (c ? linesFromServer(c.lines) : []));
  const [linesChanged, setLinesChanged] = useState(false);
  const [chargeMaterials, setChargeMaterials] = useState(c?.chargeMaterials ?? true);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const interval = Number(intervalDays);
      if (!Number.isInteger(interval) || interval < 1 || interval > 365)
        throw new Error('Visit every 1 to 365 days.');
      const minutes = Number(duration);
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
        throw new Error('The duration is 15 to 1440 minutes.');
      if (!aquariumId) throw new Error('Choose the aquarium.');
      let fee: number | null = null;
      if (billing === 'monthly') {
        fee = parseMoney(monthlyFee);
        if (fee === null || fee <= 0) throw new Error('Enter the monthly fee.');
        if (!feeVariant) throw new Error('Choose the service item the fee is billed as.');
      }
      let builtLines: ReturnType<typeof linesToInput>['lines'] = [];
      if (billing === 'per_visit') {
        const built = linesToInput(lines);
        if (built.error) throw new Error(built.error);
        builtLines = built.lines;
      }
      const full = {
        aquariumId,
        branchId,
        warehouseId: warehouseId || null,
        title: title.trim(),
        instructions: instructions.trim() || null,
        intervalDays: interval,
        visitTime,
        durationMinutes: minutes,
        technicianId: technicianIds[0] ?? null,
        endsOn: endsOn || null,
        billing,
        monthlyFee: billing === 'monthly' ? fee : null,
        feeVariantId: billing === 'monthly' ? feeVariant!.id : null,
        lines: billing === 'per_visit' ? builtLines : [],
        chargeMaterials,
      };
      if (!c) {
        if (!customer) throw new Error('Choose the customer.');
        return api<ServiceContract>('/service-contracts', {
          method: 'POST',
          idempotencyKey: key,
          body: { ...full, customerId: customer.id, startsOn },
        });
      }
      // A change sends only what changed.
      const before: Record<string, unknown> = {
        aquariumId: c.aquarium.id,
        branchId: c.branch.id,
        warehouseId: c.warehouse?.id ?? null,
        title: c.title,
        instructions: c.instructions,
        intervalDays: c.intervalDays,
        visitTime: c.visitTime.slice(0, 5),
        durationMinutes: c.durationMinutes,
        technicianId: c.technician?.userId ?? null,
        endsOn: c.endsOn,
        billing: c.billing,
        monthlyFee: c.monthlyFee,
        feeVariantId: c.feeVariant?.id ?? null,
        chargeMaterials: c.chargeMaterials,
      };
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(full)) {
        if (k === 'lines') continue;
        if (before[k] !== v) body[k] = v;
      }
      if (linesChanged || (billing !== c.billing && billing === 'monthly' && c.lines.length > 0))
        body.lines = full.lines;
      if (Object.keys(body).length === 0) return Promise.resolve(c);
      return api<ServiceContract>(`/service-contracts/${c.id}`, { method: 'PATCH', body });
    },
    onSuccess: (saved) => {
      renewKey();
      onSaved(saved);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const list = (warehouses.data?.items ?? []).filter(
    (w) => w.status === 'active' && (w.branchId === null || w.branchId === branchId),
  );
  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate();
      }}
    >
      <Card title="Customer and aquarium">
        <div className="grid gap-4 md:grid-cols-2">
          {c ? (
            <Field label="Customer">
              <p className="py-2 text-sm">
                {c.customer.name} <span className="font-mono text-xs text-ink-muted">{c.customer.code}</span>
              </p>
            </Field>
          ) : (
            <CustomerPicker
              value={customer}
              onChange={(v) => {
                setCustomer(v);
                setAquariumId('');
              }}
            />
          )}
          <AquariumSelect
            customerId={customer?.id ?? null}
            value={aquariumId}
            onChange={setAquariumId}
            required
          />
          <BranchSelect value={branchId} onChange={setBranchId} />
          <Field label="Materials taken from" hint="Empty: the branch's stock location.">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Branch default</option>
              {list.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>
      <Card title="Visits" description="The worker schedules visits two weeks ahead.">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Every (days)">
            <Input
              type="number"
              min={1}
              max={365}
              value={intervalDays}
              onChange={(e) => setIntervalDays(e.target.value)}
            />
          </Field>
          <Field label="At">
            <Input type="time" value={visitTime} onChange={(e) => setVisitTime(e.target.value)} required />
          </Field>
          <Field label="Duration (minutes)">
            <Input
              type="number"
              min={15}
              max={1440}
              step={15}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            />
          </Field>
          <Field label="Starts on" hint={c ? 'The start date cannot change.' : undefined}>
            <Input
              type="date"
              value={startsOn}
              disabled={!!c}
              onChange={(e) => setStartsOn(e.target.value)}
              required
            />
          </Field>
          <Field label="Ends on (optional)">
            <Input type="date" value={endsOn} min={startsOn} onChange={(e) => setEndsOn(e.target.value)} />
          </Field>
          <TechniciansField value={technicianIds} onChange={setTechnicianIds} max={1} />
          <div className="md:col-span-2">
            <Field label="Instructions for the technicians">
              <Textarea
                rows={3}
                value={instructions}
                maxLength={2000}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </Field>
          </div>
        </div>
      </Card>
      <Card title="Billing">
        <div className="space-y-4">
          <Field label="How it is billed">
            <Select
              value={billing}
              onChange={(e) => setBilling(e.target.value as ServiceContract['billing'])}
              className="max-w-sm"
            >
              {Object.entries(CONTRACT_BILLING).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {billing === 'monthly' ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Monthly fee (VAT included)">
                <Input
                  inputMode="decimal"
                  value={monthlyFee}
                  onChange={(e) => setMonthlyFee(e.target.value)}
                  placeholder="2500.00"
                />
              </Field>
              <Field label="Billed as" hint="A service item in the catalog; its tax class applies.">
                {feeVariant ? (
                  <div className="flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 text-sm">
                    {feeVariant.label}
                    <Button
                      type="button"
                      variant="ghost"
                      className="ml-auto px-1.5 py-0.5"
                      aria-label="Choose another service item"
                      onClick={() => setFeeVariant(null)}
                    >
                      <X className="size-4" aria-hidden />
                    </Button>
                  </div>
                ) : (
                  <VariantPicker
                    label="Choose the service item"
                    kinds={['service']}
                    onPick={(v) => setFeeVariant({ id: v.variantId, label: `${variantLabel(v)} (${v.sku})` })}
                  />
                )}
              </Field>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-ink-muted">
                What each visit bills. Leave a price blank for the branch&apos;s catalog price.
              </p>
              <ServiceLinesEditor
                lines={lines}
                max={30}
                onChange={(l) => {
                  setLines(l);
                  setLinesChanged(true);
                }}
                currency={c?.currency ?? auth.tenant?.tenant.baseCurrency}
              />
            </div>
          )}
          <Checkbox
            label="Charge billable materials"
            description="Materials the technician marks billable are billed after each visit."
            checked={chargeMaterials}
            onChange={(e) => setChargeMaterials(e.target.checked)}
          />
        </div>
      </Card>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          {c ? 'Save changes' : 'Create contract'}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
