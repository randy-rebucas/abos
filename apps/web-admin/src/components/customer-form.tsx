'use client';

import type { Customer } from '@abos/contracts';
import type { FormEvent, ReactNode } from 'react';
import { type Channel, CHANNEL_LABELS, type Classification, CLASSIFICATION_LABELS } from '@/lib/crm';
import { Checkbox, Field, Input, Select, Textarea } from './ui';

const TIN_RE = /^\d{3}-\d{3}-\d{3}(-\d{3,5})?$/;

export interface CustomerFormValues {
  name: string;
  kind: 'individual' | 'business';
  contactName: string;
  email: string;
  phone: string;
  tin: string;
  classification: Classification;
  preferredChannel: Channel;
  marketingOptIn: boolean;
  notes: string;
}

export function customerFormValues(c?: Customer): CustomerFormValues {
  return {
    name: c?.name ?? '',
    kind: c?.kind ?? 'individual',
    contactName: c?.contactName ?? '',
    email: c?.email ?? '',
    phone: c?.phone ?? '',
    tin: c?.tin ?? '',
    classification: c?.classification ?? 'retail',
    preferredChannel: c?.preferredChannel ?? 'none',
    marketingOptIn: c?.marketingOptIn ?? false,
    notes: c?.notes ?? '',
  };
}

/** The shared part of the create and update bodies. Throws a plain Error on bad input. */
export function customerBody(v: CustomerFormValues) {
  const opt = (t: string) => t.trim() || null;
  if (!v.name.trim()) throw new Error('Enter the customer’s name.');
  if (v.tin.trim() && !TIN_RE.test(v.tin.trim())) throw new Error('TIN: use the format 123-456-789-00000.');
  return {
    name: v.name.trim(),
    kind: v.kind,
    contactName: v.kind === 'business' ? opt(v.contactName) : null,
    email: opt(v.email),
    phone: opt(v.phone),
    tin: opt(v.tin),
    classification: v.classification,
    preferredChannel: v.preferredChannel,
    marketingOptIn: v.marketingOptIn,
    notes: opt(v.notes),
  };
}

/** The consent wording shown wherever marketing consent is asked for (Data Privacy Act). */
export const MARKETING_CONSENT = {
  label: 'Agrees to receive offers and news',
  description:
    'Tick only if the customer said yes. They agree to receive promotions and shop news by their preferred channel, and can withdraw at any time.',
};

export function CustomerFields({
  value,
  onChange,
  disabled,
}: {
  value: CustomerFormValues;
  onChange: (v: CustomerFormValues) => void;
  disabled?: boolean;
}) {
  const set = <K extends keyof CustomerFormValues>(k: K, v: CustomerFormValues[K]) =>
    onChange({ ...value, [k]: v });
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Name">
          <Input value={value.name} onChange={(e) => set('name', e.target.value)} maxLength={200} required />
        </Field>
        <Field label="Kind">
          <Select
            value={value.kind}
            onChange={(e) => set('kind', e.target.value as CustomerFormValues['kind'])}
          >
            <option value="individual">Individual</option>
            <option value="business">Business</option>
          </Select>
        </Field>
        {value.kind === 'business' && (
          <Field label="Contact person">
            <Input
              value={value.contactName}
              onChange={(e) => set('contactName', e.target.value)}
              maxLength={120}
            />
          </Field>
        )}
        <Field label="Email">
          <Input
            type="email"
            value={value.email}
            onChange={(e) => set('email', e.target.value)}
            maxLength={254}
          />
        </Field>
        <Field label="Phone" hint="Digits, spaces, + ( ) or -">
          <Input
            type="tel"
            value={value.phone}
            onChange={(e) => set('phone', e.target.value)}
            maxLength={20}
          />
        </Field>
        <Field
          label="TIN"
          error={value.tin.trim() && !TIN_RE.test(value.tin.trim()) ? 'Use 123-456-789-00000' : undefined}
          hint="Printed on invoices"
        >
          <Input
            value={value.tin}
            onChange={(e) => set('tin', e.target.value)}
            placeholder="123-456-789-00000"
          />
        </Field>
        <Field label="Classification">
          <Select
            value={value.classification}
            onChange={(e) => set('classification', e.target.value as Classification)}
          >
            {Object.entries(CLASSIFICATION_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Preferred way to contact">
          <Select
            value={value.preferredChannel}
            onChange={(e) => set('preferredChannel', e.target.value as Channel)}
          >
            {Object.entries(CHANNEL_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Checkbox
        label={MARKETING_CONSENT.label}
        description={MARKETING_CONSENT.description}
        checked={value.marketingOptIn}
        onChange={(e) => set('marketingOptIn', e.target.checked)}
      />
      <Field label="Notes">
        <Textarea value={value.notes} onChange={(e) => set('notes', e.target.value)} maxLength={2000} />
      </Field>
    </fieldset>
  );
}

export interface AddressValues {
  label: string;
  line1: string;
  line2: string;
  city: string;
  province: string;
  postalCode: string;
  country: string;
}

export const EMPTY_ADDRESS: AddressValues = {
  label: '',
  line1: '',
  line2: '',
  city: '',
  province: '',
  postalCode: '',
  country: 'PH',
};

export function addressBody(a: AddressValues) {
  const opt = (t: string) => t.trim() || null;
  if (!a.line1.trim()) throw new Error('Address: enter the street and number.');
  if (!/^[A-Za-z]{2}$/.test(a.country.trim()))
    throw new Error('Address: country is a two-letter code, e.g. PH.');
  return {
    label: opt(a.label),
    line1: a.line1.trim(),
    line2: opt(a.line2),
    city: opt(a.city),
    province: opt(a.province),
    postalCode: opt(a.postalCode),
    country: a.country.trim().toUpperCase(),
  };
}

export function AddressFields({
  value,
  onChange,
}: {
  value: AddressValues;
  onChange: (v: AddressValues) => void;
}) {
  const set = (k: keyof AddressValues, v: string) => onChange({ ...value, [k]: v });
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Label" hint="e.g. Home, Shop, Warehouse">
        <Input value={value.label} onChange={(e) => set('label', e.target.value)} maxLength={40} />
      </Field>
      <Field label="Street and number">
        <Input value={value.line1} onChange={(e) => set('line1', e.target.value)} maxLength={200} />
      </Field>
      <Field label="Barangay, building or unit">
        <Input value={value.line2} onChange={(e) => set('line2', e.target.value)} maxLength={200} />
      </Field>
      <Field label="City or municipality">
        <Input value={value.city} onChange={(e) => set('city', e.target.value)} maxLength={80} />
      </Field>
      <Field label="Province">
        <Input value={value.province} onChange={(e) => set('province', e.target.value)} maxLength={80} />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Postal code">
          <Input
            value={value.postalCode}
            onChange={(e) => set('postalCode', e.target.value)}
            maxLength={12}
          />
        </Field>
        <Field label="Country">
          <Input
            value={value.country}
            onChange={(e) => set('country', e.target.value)}
            maxLength={2}
            className="uppercase"
          />
        </Field>
      </div>
    </div>
  );
}

/** A form wrapper that turns submit into a callback (no page reload). */
export function FormShell({
  onSubmit,
  children,
  className,
}: {
  onSubmit: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <form
      className={className ?? 'space-y-4'}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}
