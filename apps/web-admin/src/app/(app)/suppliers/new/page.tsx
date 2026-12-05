'use client';

import type { Supplier } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  SupplierForm,
  type SupplierFormValues,
  supplierBody,
  supplierFormValues,
} from '@/components/supplier-form';
import { Alert, BackLink, Button, Card, PageHeader } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function NewSupplierPage() {
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (v: SupplierFormValues) =>
      api<Supplier>('/suppliers', { method: 'POST', body: supplierBody(v, true) }),
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ['suppliers', auth.tenant?.tenant.id] });
      router.push(`/suppliers/${s.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('suppliers.manage')) return <Alert>You need the supplier management permission.</Alert>;
  return (
    <>
      <BackLink href="/suppliers">Suppliers</BackLink>
      <PageHeader title="New supplier" />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card>
          <SupplierForm
            initial={supplierFormValues()}
            withCode
            onSubmit={(v) => {
              setError(null);
              create.mutate(v);
            }}
          >
            <Button type="submit" busy={create.isPending}>
              Add supplier
            </Button>
            <Button type="button" variant="secondary" onClick={() => router.push('/suppliers')}>
              Cancel
            </Button>
          </SupplierForm>
        </Card>
      </div>
    </>
  );
}
