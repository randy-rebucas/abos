'use client';

import type { AccountType, GlAccount } from '@abos/contracts';
import type { SelectHTMLAttributes } from 'react';
import { Select } from './ui';
import { useAuth } from '@/lib/auth';
import { ACCOUNT_TYPE_LABELS, accountLabel } from '@/lib/finance';

/** Accounts grouped by type, for pickers. */
export function AccountSelect({
  accounts,
  emptyLabel = 'Choose an account',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { accounts: GlAccount[]; emptyLabel?: string }) {
  const types = Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[];
  return (
    <Select {...props}>
      <option value="">{emptyLabel}</option>
      {types.map((t) => {
        const group = accounts.filter((a) => a.type === t);
        if (group.length === 0) return null;
        return (
          <optgroup key={t} label={ACCOUNT_TYPE_LABELS[t]}>
            {group.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </optgroup>
        );
      })}
    </Select>
  );
}

/** The business's branches; empty means no branch (or all branches in a filter). */
export function BranchSelect({
  emptyLabel = 'No branch',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { emptyLabel?: string }) {
  const branches = useAuth().tenant?.branches ?? [];
  return (
    <Select {...props}>
      <option value="">{emptyLabel}</option>
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </Select>
  );
}

/** The tenant's base currency. */
export function useCurrency(): string {
  return useAuth().tenant?.tenant.baseCurrency ?? 'PHP';
}
