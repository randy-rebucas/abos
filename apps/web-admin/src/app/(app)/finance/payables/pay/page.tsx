'use client';

import type { PayablesAgingReport } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import { PayablesNav, PaySupplierForm, useSupplierPayables } from '@/components/supplier-payables';
import { Alert, Card, EmptyState, Field, Loading, PageHeader, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useFinanceAccess } from '@/lib/finance';
import { formatMoney } from '@/lib/format';

export default function PaySupplierPage() {
  return (
    <Suspense fallback={<Loading />}>
      <PaySupplier />
    </Suspense>
  );
}

function PaySupplier() {
  const params = useSearchParams();
  const router = useRouter();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  // Suppliers with something open: the only ones a payment can settle.
  const aging = useQuery({
    queryKey: ['payables-aging', tenantId, ''],
    queryFn: () => api<PayablesAgingReport>('/payables/aging'),
    enabled: access.pay,
  });
  const payables = useSupplierPayables(supplierId || null);

  if (!access.pay) return <Alert>Your role does not include paying suppliers.</Alert>;
  const suppliers = aging.data?.suppliers ?? [];
  return (
    <>
      <PageHeader
        title="Pay a supplier"
        description="Record money paid to a supplier, and credits from purchase returns used, against their open invoices."
      />
      <PayablesNav />
      <Card>
        {aging.isError ? (
          <Alert>{errorMessage(aging.error)}</Alert>
        ) : aging.isLoading ? (
          <Loading />
        ) : suppliers.length === 0 && !supplierId ? (
          <EmptyState title="Nothing is owed to suppliers">
            Open invoices appear here once supplier invoices are recorded under Procurement.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            <div className="max-w-md">
              <Field label="Supplier">
                <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Choose a supplier</option>
                  {supplierId && !suppliers.some((s) => s.supplierId === supplierId) && (
                    <option value={supplierId}>The chosen supplier (nothing open)</option>
                  )}
                  {suppliers.map((s) => (
                    <option key={s.supplierId} value={s.supplierId}>
                      {s.name}: {formatMoney(s.total - s.credits, currency)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {supplierId &&
              (payables.isError ? (
                <Alert>{errorMessage(payables.error)}</Alert>
              ) : payables.isLoading || !payables.data ? (
                <Loading />
              ) : (
                <PaySupplierForm
                  key={supplierId}
                  payables={payables.data}
                  onPaid={(p) => router.push(`/finance/payables/payments/${p.id}`)}
                />
              ))}
          </div>
        )}
      </Card>
    </>
  );
}
