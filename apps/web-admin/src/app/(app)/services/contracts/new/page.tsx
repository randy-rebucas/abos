'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ContractForm } from '@/components/contract-form';
import { RequireServicesRead } from '@/components/services-common';
import { Alert, BackLink, PageHeader } from '@/components/ui';
import { useServicesAccess } from '@/lib/services';

export default function NewContractPage() {
  return (
    <RequireServicesRead>
      <NewContract />
    </RequireServicesRead>
  );
}

function NewContract() {
  const access = useServicesAccess();
  const router = useRouter();
  const qc = useQueryClient();
  if (!access.manage) return <Alert>Creating contracts needs the services.manage permission.</Alert>;
  return (
    <>
      <BackLink href="/services/contracts">Service contracts</BackLink>
      <PageHeader title="New service contract" />
      <ContractForm
        contract={null}
        onSaved={(c) => {
          void qc.invalidateQueries({ queryKey: ['service-contracts'] });
          router.push(`/services/contracts/${c.id}`);
        }}
      />
    </>
  );
}
