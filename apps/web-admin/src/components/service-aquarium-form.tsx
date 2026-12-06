'use client';

import type { ServiceAquarium } from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useWaterProfiles } from '@/lib/care';
import { useIdempotencyKey } from '@/lib/queries';
import { AddressSelect, CustomerPicker, type PickedCustomer } from './service-pickers';
import { Alert, Button, Card, Field, Input, Select, Textarea } from './ui';

const WATER_TYPES = { freshwater: 'Freshwater', brackish: 'Brackish', marine: 'Marine' } as const;

/** A customer's aquarium that the shop services; its water profile gives reading ranges. */
export function ServiceAquariumForm({
  aquarium,
  initialCustomer = null,
  onSaved,
  onCancel,
}: {
  aquarium: ServiceAquarium | null;
  initialCustomer?: PickedCustomer | null;
  onSaved: (a: ServiceAquarium) => void;
  onCancel?: () => void;
}) {
  const a = aquarium;
  const [key, renewKey] = useIdempotencyKey();
  const profiles = useWaterProfiles();
  const [customer, setCustomer] = useState<PickedCustomer | null>(a?.customer ?? initialCustomer);
  const [addressId, setAddressId] = useState(a?.address?.id ?? '');
  const [name, setName] = useState(a?.name ?? '');
  const [waterType, setWaterType] = useState<ServiceAquarium['waterType']>(a?.waterType ?? 'freshwater');
  const [volume, setVolume] = useState(a?.volumeLiters != null ? String(a.volumeLiters) : '');
  const [profileId, setProfileId] = useState(a?.profile?.id ?? '');
  const [notes, setNotes] = useState(a?.notes ?? '');
  const [status, setStatus] = useState<ServiceAquarium['status']>(a?.status ?? 'active');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      let volumeLiters: number | null = null;
      if (volume.trim()) {
        volumeLiters = Number(volume.replace(/,/g, ''));
        if (!Number.isFinite(volumeLiters) || volumeLiters <= 0)
          throw new Error('Enter the volume in litres, such as 120.');
      }
      const full = {
        addressId: addressId || null,
        name: name.trim(),
        waterType,
        volumeLiters,
        profileId: profileId || null,
        notes: notes.trim() || null,
      };
      if (!a) {
        if (!customer) throw new Error('Choose the customer.');
        return api<ServiceAquarium>('/service-aquariums', {
          method: 'POST',
          idempotencyKey: key,
          body: { ...full, customerId: customer.id },
        });
      }
      const before: Record<string, unknown> = {
        addressId: a.address?.id ?? null,
        name: a.name,
        waterType: a.waterType,
        volumeLiters: a.volumeLiters,
        profileId: a.profile?.id ?? null,
        notes: a.notes,
      };
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(full)) if (before[k] !== v) body[k] = v;
      if (status !== a.status) body.status = status;
      if (Object.keys(body).length === 0) return Promise.resolve(a);
      return api<ServiceAquarium>(`/service-aquariums/${a.id}`, { method: 'PATCH', body });
    },
    onSuccess: (saved) => {
      renewKey();
      onSaved(saved);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const matching = (profiles.data?.items ?? []).filter((p) => !p.archived && p.waterType === waterType);
  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate();
      }}
    >
      <Card>
        <div className="grid gap-4 md:grid-cols-2">
          {a ? (
            <Field label="Customer">
              <p className="py-2 text-sm">
                {a.customer.name} <span className="font-mono text-xs text-ink-muted">{a.customer.code}</span>
              </p>
            </Field>
          ) : (
            <CustomerPicker
              value={customer}
              onChange={(c) => {
                setCustomer(c);
                setAddressId('');
              }}
            />
          )}
          <AddressSelect customerId={customer?.id ?? null} value={addressId} onChange={setAddressId} />
          <Field label="Name">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Living room reef"
              required
            />
          </Field>
          <Field label="Water">
            <Select
              value={waterType}
              onChange={(e) => {
                setWaterType(e.target.value as ServiceAquarium['waterType']);
                setProfileId('');
              }}
            >
              {Object.entries(WATER_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Volume in litres (optional)">
            <Input inputMode="decimal" value={volume} onChange={(e) => setVolume(e.target.value)} />
          </Field>
          <Field
            label="Water profile (optional)"
            hint={
              profiles.isError
                ? errorMessage(profiles.error)
                : 'Published profiles give the reference ranges for readings; without one there are none.'
            }
          >
            <Select value={profileId} onChange={(e) => setProfileId(e.target.value)}>
              <option value="">None</option>
              {matching.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {a?.profile && !matching.some((p) => p.id === a.profile!.id) && (
                <option value={a.profile.id}>{a.profile.name}</option>
              )}
            </Select>
          </Field>
          {a && (
            <Field label="Status">
              <Select value={status} onChange={(e) => setStatus(e.target.value as ServiceAquarium['status'])}>
                <option value="active">Active</option>
                <option value="retired">Retired</option>
              </Select>
            </Field>
          )}
          <div className="md:col-span-2">
            <Field label="Notes (optional)">
              <Textarea rows={3} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </div>
      </Card>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          {a ? 'Save changes' : 'Add aquarium'}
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
