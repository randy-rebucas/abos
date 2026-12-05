'use client';

import type { Supplier } from '@abos/contracts';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Field, Input, Textarea } from './ui';

export interface SupplierFormValues {
  code: string;
  name: string;
  contactName: string;
  email: string;
  phone: string;
  address: string;
  taxId: string;
  paymentTermsDays: string;
  leadTimeDays: string;
  notes: string;
}

export function supplierFormValues(s?: Supplier): SupplierFormValues {
  return {
    code: s?.code ?? '',
    name: s?.name ?? '',
    contactName: s?.contactName ?? '',
    email: s?.email ?? '',
    phone: s?.phone ?? '',
    address: s?.address ?? '',
    taxId: s?.taxId ?? '',
    paymentTermsDays: String(s?.paymentTermsDays ?? 0),
    leadTimeDays: s?.leadTimeDays === null || s?.leadTimeDays === undefined ? '' : String(s.leadTimeDays),
    notes: s?.notes ?? '',
  };
}

/** The request body for the API (code only when creating). Throws a plain Error on bad input. */
export function supplierBody(v: SupplierFormValues, withCode: boolean) {
  const days = (text: string, label: string, optional: boolean) => {
    if (optional && text.trim() === '') return null;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 0 || n > 365)
      throw new Error(`${label}: enter whole days from 0 to 365.`);
    return n;
  };
  const opt = (t: string) => t.trim() || null;
  return {
    ...(withCode ? { code: v.code.trim() } : {}),
    name: v.name.trim(),
    contactName: opt(v.contactName),
    email: opt(v.email),
    phone: opt(v.phone),
    address: opt(v.address),
    taxId: opt(v.taxId),
    paymentTermsDays: days(v.paymentTermsDays, 'Payment terms', false),
    leadTimeDays: days(v.leadTimeDays, 'Lead time', true),
    notes: opt(v.notes),
  };
}

export function SupplierForm({
  initial,
  withCode,
  disabled,
  onSubmit,
  children,
}: {
  initial: SupplierFormValues;
  withCode: boolean;
  disabled?: boolean;
  onSubmit: (v: SupplierFormValues) => void;
  /** The submit buttons. */
  children?: ReactNode;
}) {
  const [v, setV] = useState(initial);
  const set = (k: keyof SupplierFormValues) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit(v);
      }}
    >
      <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
        {withCode && (
          <Field label="Code" hint="Up to 20 letters, digits or hyphens; cannot be changed later">
            <Input
              value={v.code}
              onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })}
              required
              maxLength={20}
            />
          </Field>
        )}
        <Field label="Name">
          <Input value={v.name} onChange={set('name')} required maxLength={160} />
        </Field>
        <Field label="Contact person">
          <Input value={v.contactName} onChange={set('contactName')} maxLength={120} />
        </Field>
        <Field label="Email">
          <Input type="email" value={v.email} onChange={set('email')} maxLength={254} />
        </Field>
        <Field label="Phone">
          <Input value={v.phone} onChange={set('phone')} maxLength={40} />
        </Field>
        <Field label="TIN" hint="The supplier's tax number">
          <Input value={v.taxId} onChange={set('taxId')} maxLength={40} />
        </Field>
        <Field label="Payment terms (days)" hint="0 is cash on delivery">
          <Input
            type="number"
            min={0}
            max={365}
            value={v.paymentTermsDays}
            onChange={set('paymentTermsDays')}
          />
        </Field>
        <Field label="Lead time (days)" hint="From order to delivery, if known">
          <Input type="number" min={0} max={365} value={v.leadTimeDays} onChange={set('leadTimeDays')} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Address">
            <Textarea value={v.address} onChange={set('address')} maxLength={500} rows={2} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Notes">
            <Textarea value={v.notes} onChange={set('notes')} maxLength={2000} rows={2} />
          </Field>
        </div>
        {children && <div className="flex gap-2 sm:col-span-2">{children}</div>}
      </fieldset>
    </form>
  );
}
