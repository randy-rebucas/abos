'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ServiceAquariumForm } from '@/components/service-aquarium-form';
import { RequireServicesRead } from '@/components/services-common';
import { Alert, BackLink, PageHeader } from '@/components/ui';
import { useServicesAccess } from '@/lib/services';

export default function NewServiceAquariumPage() {
  return (
    <RequireServicesRead>
      <NewAquarium />
    </RequireServicesRead>
  );
}

function NewAquarium() {
  const access = useServicesAccess();
  const router = useRouter();
  const qc = useQueryClient();
  if (!access.manage) return <Alert>Adding aquariums needs the services.manage permission.</Alert>;
  return (
    <>
      <BackLink href="/services/aquariums">Serviced aquariums</BackLink>
      <PageHeader title="Add an aquarium" />
      <ServiceAquariumForm
        aquarium={null}
        onSaved={(a) => {
          void qc.invalidateQueries({ queryKey: ['service-aquariums'] });
          router.push(`/services/aquariums/${a.id}`);
        }}
      />
    </>
  );
}
