'use client';

import { formatAddress } from '@abos/contracts';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  useCustomer,
  useCustomerSearch,
  useServiceAquariums,
  useServicesAccess,
  useTechnicians,
} from '@/lib/services';
import { Button, Field, Input, Select } from './ui';

export interface PickedCustomer {
  id: string;
  code: string;
  name: string;
}

/** Search the shop's customers by name, code, phone or email and choose one. */
export function CustomerPicker({
  value,
  onChange,
  error,
  label = 'Customer',
}: {
  value: PickedCustomer | null;
  onChange: (c: PickedCustomer | null) => void;
  error?: string;
  label?: string;
}) {
  const access = useServicesAccess();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useCustomerSearch(q, access.customers && !value);

  if (value) {
    return (
      <Field label={label} error={error}>
        <div className="flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 text-sm">
          <span className="font-medium">{value.name}</span>
          <span className="font-mono text-xs text-ink-muted">{value.code}</span>
          <Button
            type="button"
            variant="ghost"
            className="ml-auto px-1.5 py-0.5"
            aria-label="Choose another customer"
            onClick={() => onChange(null)}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      </Field>
    );
  }
  if (!access.customers)
    return (
      <Field label={label} error={error}>
        <p className="text-sm text-ink-muted">Choosing a customer needs permission to read customers.</p>
      </Field>
    );
  return (
    <Field label={label} error={error}>
      <div className="space-y-1">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-ink-faint"
            aria-hidden
          />
          <Input
            type="search"
            className="pl-8"
            placeholder="Search by name, code, phone or email"
            aria-label={`${label}: search`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
        </div>
        {q.length > 0 && (
          <div className="rounded-md border border-line">
            {results.isLoading ? (
              <p className="px-3 py-2 text-sm text-ink-muted">Searching…</p>
            ) : results.isError ? (
              <p className="px-3 py-2 text-sm text-danger">{errorMessage(results.error)}</p>
            ) : (results.data?.items.length ?? 0) === 0 ? (
              <p className="px-3 py-2 text-sm text-ink-muted">No customers match.</p>
            ) : (
              <ul className="divide-y divide-line">
                {results.data!.items.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-canvas"
                      onClick={() => {
                        onChange({ id: c.id, code: c.code, name: c.name });
                        setText('');
                      }}
                    >
                      <span className="font-medium">{c.name}</span>
                      <span className="font-mono text-xs text-ink-muted">{c.code}</span>
                      {c.phone && <span className="ml-auto text-xs text-ink-muted">{c.phone}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Field>
  );
}

/** One of the customer's addresses, or none. */
export function AddressSelect({
  customerId,
  value,
  onChange,
  label = 'Address',
  hint,
}: {
  customerId: string | null;
  value: string;
  onChange: (id: string) => void;
  label?: string;
  hint?: string;
}) {
  const access = useServicesAccess();
  const customer = useCustomer(access.customers ? customerId : null);
  const addresses = customer.data?.addresses ?? [];
  return (
    <Field
      label={label}
      hint={
        !customerId
          ? 'Choose the customer first.'
          : customer.isError
            ? errorMessage(customer.error)
            : addresses.length === 0 && !customer.isLoading
              ? 'The customer has no addresses on file; add one on the customer page.'
              : hint
      }
    >
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={!customerId}>
        <option value="">None</option>
        {addresses.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label ? `${a.label}: ` : ''}
            {formatAddress(a)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** One of the customer's active service aquariums, or none. */
export function AquariumSelect({
  customerId,
  value,
  onChange,
  required = false,
  error,
}: {
  customerId: string | null;
  value: string;
  onChange: (id: string) => void;
  required?: boolean;
  error?: string;
}) {
  const aquariums = useServiceAquariums(customerId);
  const items = aquariums.data?.items ?? [];
  return (
    <Field
      label="Aquarium"
      error={error}
      hint={
        !customerId
          ? 'Choose the customer first.'
          : items.length === 0 && !aquariums.isLoading
            ? 'No aquariums recorded for this customer yet (Services → Aquariums).'
            : undefined
      }
    >
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={!customerId}>
        <option value="">{required ? 'Choose an aquarium' : 'None'}</option>
        {items.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.address ? ` · ${a.address.text}` : ''}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** A branch the member can see. */
export function BranchSelect({
  value,
  onChange,
  allowNone = false,
  label = 'Branch',
}: {
  value: string;
  onChange: (id: string) => void;
  allowNone?: boolean;
  label?: string;
}) {
  const branches = useAuth().tenant?.branches ?? [];
  return (
    <Field label={label}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {allowNone && <option value="">Any branch</option>}
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Up to five technicians; the first is the lead. */
export function TechniciansField({
  value,
  onChange,
  error,
  max = 5,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  error?: string;
  max?: number;
}) {
  const access = useServicesAccess();
  const members = useTechnicians();
  const all = members.data ?? [];
  const name = (id: string) => all.find((m) => m.userId === id)?.name ?? id.slice(0, 8);
  if (!access.members)
    return (
      <Field label="Technicians" error={error}>
        <p className="text-sm text-ink-muted">
          Assigning technicians needs permission to read members of the business.
        </p>
      </Field>
    );
  return (
    <Field
      label={max === 1 ? 'Technician' : 'Technicians'}
      error={error}
      hint={max === 1 ? undefined : 'The first is the lead technician.'}
    >
      <div className="space-y-2">
        {value.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {value.map((id, i) => (
              <li
                key={id}
                className="flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-sm"
              >
                {name(id)}
                {i === 0 && max > 1 && <span className="text-xs text-brand-700">lead</span>}
                <button
                  type="button"
                  aria-label={`Remove ${name(id)}`}
                  className="text-ink-faint hover:text-danger"
                  onClick={() => onChange(value.filter((x) => x !== id))}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {value.length < max && (
          <Select
            value=""
            aria-label="Add a technician"
            onChange={(e) => {
              if (e.target.value) onChange([...value, e.target.value]);
            }}
          >
            <option value="">{members.isLoading ? 'Loading…' : 'Add a technician'}</option>
            {all
              .filter((m) => !value.includes(m.userId))
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
          </Select>
        )}
        {members.isError && <p className="text-sm text-danger">{errorMessage(members.error)}</p>}
      </div>
    </Field>
  );
}
