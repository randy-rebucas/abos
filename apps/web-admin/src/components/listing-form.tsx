'use client';

import { SPECIES_GROUPS, type SpeciesGroup, type SpeciesListing, type SpeciesSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { moneyInput, parseMoney } from '@/lib/format';
import { TAX_CLASSES } from '@/lib/livestock';
import { FormShell } from './customer-form';
import { Alert, Button, Checkbox, Field, Input, Select, Textarea } from './ui';

export interface ListingDraft {
  code: string;
  name: string;
  species: Pick<SpeciesSummary, 'id' | 'scientificName' | 'commonNames' | 'group'> | null;
  scientificName: string;
  group: SpeciesGroup | '';
  sizeGrade: string;
  price: string;
  taxClass: keyof typeof TAX_CLASSES;
  individualTracking: boolean;
  description: string;
}

export function listingDraft(l: SpeciesListing | null): ListingDraft {
  return {
    code: l?.code ?? '',
    name: l?.name ?? '',
    species:
      l?.speciesId && l.scientificName
        ? {
            id: l.speciesId,
            scientificName: l.scientificName,
            commonNames: l.commonName ? [l.commonName] : [],
            group: l.group,
          }
        : null,
    scientificName: l && !l.speciesId ? (l.scientificName ?? '') : '',
    group: l?.group ?? '',
    sizeGrade: l?.sizeGrade ?? '',
    price: moneyInput(l?.price),
    taxClass: l?.taxClass ?? 'vat',
    individualTracking: l?.individualTracking ?? false,
    description: l?.description ?? '',
  };
}

/** The request body for a draft; throws a readable message when something is missing. */
export function listingBody(d: ListingDraft) {
  const price = parseMoney(d.price);
  if (price === null) throw new Error('Shelf price: enter an amount such as 85.00.');
  if (!d.species && !d.group) throw new Error('Choose a species group.');
  return {
    code: d.code.trim(),
    name: d.name.trim(),
    speciesId: d.species?.id ?? null,
    scientificName: d.species ? null : d.scientificName.trim() || null,
    ...(d.species ? {} : { group: d.group }),
    sizeGrade: d.sizeGrade.trim() || null,
    price,
    taxClass: d.taxClass,
    individualTracking: d.individualTracking,
    description: d.description.trim() || null,
  };
}

/** Search published species; the shop can also name a species ABOS has not curated yet. */
function SpeciesSearch({
  value,
  onChange,
}: {
  value: ListingDraft['species'];
  onChange: (s: ListingDraft['species']) => void;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const results = useQuery({
    queryKey: ['species', tenantId, search, ''],
    queryFn: () =>
      api<{ items: SpeciesSummary[]; nextCursor: string | null }>('/species', {
        query: { q: search, limit: 20 },
      }),
    enabled: search.length > 0,
  });

  if (value)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-line px-3 py-2 text-sm">
        <span>
          <span className="italic">{value.scientificName}</span>
          {value.commonNames[0] && <span className="text-ink-muted"> · {value.commonNames[0]}</span>}
          <span className="text-ink-muted"> · {SPECIES_GROUPS[value.group]}</span>
        </span>
        <Button type="button" variant="ghost" onClick={() => onChange(null)}>
          Unlink
        </Button>
      </div>
    );

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          type="search"
          aria-label="Search the species knowledge base"
          placeholder="Scientific or common name"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              setSearch(q.trim());
            }
          }}
          maxLength={80}
        />
        <Button type="button" variant="secondary" onClick={() => setSearch(q.trim())}>
          Search
        </Button>
      </div>
      {search &&
        (results.isLoading ? (
          <p className="text-sm text-ink-muted">Searching…</p>
        ) : results.data && results.data.items.length > 0 ? (
          <ul className="divide-y divide-line rounded-md border border-line">
            {results.data.items.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left text-sm hover:bg-canvas"
                  onClick={() => onChange(s)}
                >
                  <span className="italic">{s.scientificName}</span>
                  {s.commonNames.length > 0 && (
                    <span className="text-ink-muted"> · {s.commonNames.join(', ')}</span>
                  )}
                  <span className="text-ink-muted"> · {SPECIES_GROUPS[s.group]}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">
            No published species match. The knowledge base is curated by ABOS and grows over time; you can
            still list this species by naming it yourself below.
          </p>
        ))}
    </div>
  );
}

export function ListingForm({
  initial,
  submitLabel,
  busy,
  error,
  trackingFixed,
  onSubmit,
  onCancel,
}: {
  initial: ListingDraft;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  /** Individual tracking cannot change once the listing has batches. */
  trackingFixed?: boolean;
  onSubmit: (d: ListingDraft) => void;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(initial);
  const set = (patch: Partial<ListingDraft>) => setD({ ...d, ...patch });
  return (
    <FormShell onSubmit={() => onSubmit(d)}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Code" hint="Letters, digits and . _ - /">
          <Input
            value={d.code}
            onChange={(e) => set({ code: e.target.value.toUpperCase() })}
            maxLength={40}
            required
          />
        </Field>
        <Field label="Name" hint="As customers see it, such as Neon tetra 2–3 cm.">
          <Input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={160} required />
        </Field>
        <Field label="Size grade" hint="Optional, such as S, M, 2–3 cm.">
          <Input value={d.sizeGrade} onChange={(e) => set({ sizeGrade: e.target.value })} maxLength={40} />
        </Field>
        <div className="sm:col-span-2 lg:col-span-3">
          <Field
            label="Species"
            hint="Link a published species to show its care facts, or leave it unlinked."
          >
            <SpeciesSearch value={d.species} onChange={(species) => set({ species })} />
          </Field>
        </div>
        {!d.species && (
          <>
            <Field
              label="Scientific name"
              hint="Optional: your own name for a species not in the knowledge base."
            >
              <Input
                value={d.scientificName}
                onChange={(e) => set({ scientificName: e.target.value })}
                maxLength={160}
              />
            </Field>
            <Field label="Species group">
              <Select
                value={d.group}
                onChange={(e) => set({ group: e.target.value as SpeciesGroup })}
                required
              >
                <option value="">Choose…</option>
                {Object.entries(SPECIES_GROUPS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
        <Field label="Shelf price per head" hint="VAT included.">
          <Input
            value={d.price}
            onChange={(e) => set({ price: e.target.value })}
            inputMode="decimal"
            required
          />
        </Field>
        <Field label="Tax class">
          <Select
            value={d.taxClass}
            onChange={(e) => set({ taxClass: e.target.value as ListingDraft['taxClass'] })}
          >
            {Object.entries(TAX_CLASSES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="sm:col-span-2 lg:col-span-3">
          <Checkbox
            label="Track each animal individually"
            description={
              trackingFixed
                ? 'Fixed: this listing already has batches.'
                : 'For high-value animals: each one gets a tag, and a death names the animal.'
            }
            checked={d.individualTracking}
            disabled={trackingFixed}
            onChange={(e) => set({ individualTracking: e.target.checked })}
          />
        </div>
        <div className="sm:col-span-2 lg:col-span-3">
          <Field label="Description">
            <Textarea
              value={d.description}
              onChange={(e) => set({ description: e.target.value })}
              maxLength={1000}
              rows={2}
            />
          </Field>
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </FormShell>
  );
}
