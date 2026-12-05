'use client';

import { TANK_PURPOSES, type Tank, type TankPurpose } from '@abos/contracts';
import { useState } from 'react';
import { useCareAccess, useWaterProfiles } from '@/lib/care';
import { parseDecimal, WATER_TYPES } from '@/lib/livestock';
import { useWarehouses } from '@/lib/queries';
import { FormShell } from './customer-form';
import { Alert, Button, Card, Field, Input, Select, Textarea } from './ui';

type WaterType = keyof typeof WATER_TYPES;

export interface TankDraft {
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
  profileId: string;
  notes: string;
}

const num = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function toDraft(t: Tank | null): TankDraft {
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
    profileId: t?.profileId ?? '',
    notes: t?.notes ?? '',
  };
}

/**
 * The request body for a draft; throws a readable message when invalid. The profile is sent only
 * when it changed (or on create), so an archived profile already on a tank stays untouched.
 */
export function tankBody(d: TankDraft, tank: Tank | null) {
  const body: Record<string, unknown> = {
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
  if (!tank || (tank.profileId ?? '') !== d.profileId) body.profileId = d.profileId || null;
  return body;
}

/** Add or edit a tank, including its aquarium-type water profile. */
export function TankForm({
  tank,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  tank: Tank | null;
  busy: boolean;
  error: string | null;
  onSubmit: (d: TankDraft) => void;
  onCancel: () => void;
}) {
  const warehouses = useWarehouses();
  const access = useCareAccess();
  const profiles = useWaterProfiles(access.tanks);
  const [d, setD] = useState(() => toDraft(tank));
  const set = (patch: Partial<TankDraft>) => setD({ ...d, ...patch });
  const all = profiles.data?.items ?? [];
  const choices = all.filter((p) => p.id === d.profileId || (p.waterType === d.waterType && !p.archived));
  const chosen = all.find((p) => p.id === d.profileId);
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
            <Select
              value={d.waterType}
              onChange={(e) => {
                const waterType = e.target.value as WaterType;
                // A profile is for one water type; a different type clears it.
                const keep = all.find((p) => p.id === d.profileId)?.waterType === waterType;
                set({ waterType, profileId: keep ? d.profileId : '' });
              }}
            >
              {Object.entries(WATER_TYPES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Water profile"
            hint={
              profiles.isError
                ? 'Water profiles could not be loaded.'
                : chosen?.archived
                  ? 'This profile has been archived; it still applies until you change it.'
                  : 'An aquarium type that narrows the safe water ranges. Optional.'
            }
          >
            <Select value={d.profileId} onChange={(e) => set({ profileId: e.target.value })}>
              <option value="">None</option>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.archived ? ' (archived)' : ''}
                </option>
              ))}
              {d.profileId && !chosen && tank?.profileId === d.profileId && (
                <option value={d.profileId}>{tank.profileName ?? 'Current profile'}</option>
              )}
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
