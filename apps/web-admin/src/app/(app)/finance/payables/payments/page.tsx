'use client';

import type { PayablesAgingReport } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { PayablesNav, SupplierPaymentsTable } from '@/components/supplier-payables';
import { Alert, Button, Card, Field, Input, Loading, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useFinanceAccess } from '@/lib/finance';
import { useSuppliers } from '@/lib/queries';

export default function SupplierPaymentsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Payments />
    </Suspense>
  );
}

function Payments() {
  const params = useSearchParams();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  const [status, setStatus] = useState<'posted' | 'voided' | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // The supplier directory needs procurement.read; otherwise suppliers with open payables are offered.
  const suppliers = useSuppliers();
  const aging = useQuery({
    queryKey: ['payables-aging', tenantId, ''],
    queryFn: () => api<PayablesAgingReport>('/payables/aging'),
    enabled: access.payablesRead && !(auth.can('procurement.read') && auth.has('procurement')),
  });
  const options =
    suppliers.data?.items.map((s) => ({ id: s.id, name: s.name })) ??
    aging.data?.suppliers.map((s) => ({ id: s.supplierId, name: s.name })) ??
    [];

  if (!access.payablesRead) return <Alert>Your role does not include payables.</Alert>;
  return (
    <>
      <PageHeader
        title="Supplier payments"
        description="Money paid to suppliers and credits used, and the invoices each settled. Voiding a payment opens its invoices again."
        actions={
          access.pay && (
            <Link href={`/finance/payables/pay${supplierId ? `?supplier=${supplierId}` : ''}`}>
              <Button>
                <Plus className="size-4" aria-hidden /> Pay a supplier
              </Button>
            </Link>
          )
        }
      />
      <PayablesNav />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Supplier">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Any supplier</option>
              {supplierId && !options.some((o) => o.id === supplierId) && (
                <option value={supplierId}>The chosen supplier</option>
              )}
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="">Any status</option>
              <option value="posted">Posted</option>
              <option value="voided">Voided</option>
            </Select>
          </Field>
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <SupplierPaymentsTable
          showSupplier={!supplierId}
          filter={{
            supplierId: supplierId || undefined,
            status: status || undefined,
            from: from || undefined,
            to: to || undefined,
          }}
        />
      </Card>
    </>
  );
}
