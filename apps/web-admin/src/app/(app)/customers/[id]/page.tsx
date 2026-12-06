'use client';

import type { Customer } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { AccountSection } from '@/components/customer-account';
import { BuyersSection } from '@/components/customer-buyers';
import { AddressesSection, ProfileSection, PurchasesSection } from '@/components/customer-sections';
import { LoyaltySection } from '@/components/customer-loyalty';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Badge, BackLink, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CLASSIFICATION_LABELS, formatPoints, useCrmAccess } from '@/lib/crm';
import { formatDate, formatMoney } from '@/lib/format';

type Section = 'profile' | 'addresses' | 'loyalty' | 'account' | 'buyers' | 'purchases';

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useCrmAccess();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['customer', tenantId, id];
  const customer = useQuery({ queryKey: key, queryFn: () => api<Customer>(`/customers/${id}`) });
  const [section, setSection] = useState<Section>('profile');

  if (customer.isLoading) return <Loading />;
  if (customer.isError || !customer.data) return <Alert>{errorMessage(customer.error)}</Alert>;
  const c = customer.data;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const money = (v: number | null) => formatMoney(v, currency);

  /** After a write: keep this record and refresh the lists that show it. */
  const updated = (next?: Customer) => {
    if (next) qc.setQueryData(key, next);
    else void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['customers', tenantId] });
  };

  const sections: { id: Section; label: string; show: boolean }[] = [
    { id: 'profile', label: 'Profile', show: true },
    { id: 'addresses', label: `Addresses (${c.addresses.length})`, show: true },
    { id: 'loyalty', label: 'Loyalty', show: true },
    { id: 'account', label: 'Account', show: access.wholesale },
    {
      id: 'buyers',
      label: 'Online buyers',
      show: access.wholesale && auth.has('ecommerce') && c.classification === 'wholesale',
    },
    { id: 'purchases', label: 'Purchases', show: access.sales },
  ];

  return (
    <>
      <BackLink href="/customers">Customers</BackLink>
      <PageHeader
        title={c.name}
        description={[c.code, c.kind === 'business' ? 'Business' : 'Individual', c.contactName]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="brand">{CLASSIFICATION_LABELS[c.classification]}</Badge>
            {c.priceListName && <Badge>{c.priceListName}</Badge>}
            {c.credit.creditHold && <Badge tone="danger">credit on hold</Badge>}
            <StatusBadge status={c.status} />
          </div>
        }
      />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Sales', String(c.stats.salesCount)],
              ['Total spent', money(c.stats.totalSpent)],
              ['Last purchase', formatDate(c.stats.lastPurchaseAt)],
              ['Loyalty points', formatPoints(c.points)],
              ...(access.wholesale
                ? ([
                    ['Balance owed', money(c.credit.balance)],
                    [
                      'Credit available',
                      c.credit.creditLimit === null ? 'No credit' : money(c.credit.available),
                    ],
                    [
                      'Overdue',
                      <span className={c.credit.overdue > 0 ? 'text-danger' : undefined}>
                        {money(c.credit.overdue)}
                      </span>,
                    ],
                  ] as [string, ReactNode][])
                : []),
              ['Customer since', formatDate(c.createdAt)],
            ]}
          />
        </Card>

        <nav aria-label="Customer sections" className="border-b border-line">
          <ul className="-mb-px flex gap-1 overflow-x-auto">
            {sections
              .filter((s) => s.show)
              .map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-current={section === s.id ? 'page' : undefined}
                    onClick={() => setSection(s.id)}
                    className={`block whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
                      section === s.id
                        ? 'border-brand-600 font-medium text-brand-700'
                        : 'border-transparent text-ink-muted hover:text-ink'
                    }`}
                  >
                    {s.label}
                  </button>
                </li>
              ))}
          </ul>
        </nav>

        {section === 'profile' && <ProfileSection customer={c} onSaved={updated} />}
        {section === 'addresses' && <AddressesSection customer={c} onSaved={updated} />}
        {section === 'loyalty' && <LoyaltySection customer={c} onChanged={() => updated()} />}
        {section === 'account' && access.wholesale && <AccountSection customer={c} onChanged={updated} />}
        {section === 'buyers' && access.wholesale && <BuyersSection customer={c} />}
        {section === 'purchases' && access.sales && <PurchasesSection customer={c} />}
      </div>
    </>
  );
}
