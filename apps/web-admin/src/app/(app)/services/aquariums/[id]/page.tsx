'use client';

import type { ServiceAquarium } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ServiceAquariumForm } from '@/components/service-aquarium-form';
import { RequireServicesRead } from '@/components/services-common';
import { StatusBadge } from '@/components/status-badge';
import { Alert, BackLink, Button, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatQty, humanize } from '@/lib/format';
import { useServicesAccess } from '@/lib/services';

export default function ServiceAquariumPage() {
  return (
    <RequireServicesRead>
      <AquariumDetail />
    </RequireServicesRead>
  );
}

function AquariumDetail() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['service-aquariums', auth.tenant?.tenant.id, id];
  const aquarium = useQuery({
    queryKey: key,
    queryFn: () => api<ServiceAquarium>(`/service-aquariums/${id}`),
  });
  const [editing, setEditing] = useState(false);

  if (aquarium.isLoading) return <Loading />;
  if (aquarium.isError) return <Alert>{errorMessage(aquarium.error)}</Alert>;
  const a = aquarium.data!;
  return (
    <>
      <BackLink href="/services/aquariums">Serviced aquariums</BackLink>
      <PageHeader
        title={a.name}
        description={`${a.customer.name}'s aquarium`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={a.status} />
            {access.manage && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
          </div>
        }
      />
      {editing ? (
        <ServiceAquariumForm
          aquarium={a}
          onSaved={(n) => {
            qc.setQueryData(key, n);
            void qc.invalidateQueries({ queryKey: ['service-aquariums'] });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <Card>
          <Facts
            items={[
              [
                'Customer',
                <>
                  {a.customer.name}{' '}
                  <span className="font-mono text-xs text-ink-muted">{a.customer.code}</span>
                </>,
              ],
              [
                'Address',
                a.address ? `${a.address.label ? `${a.address.label}: ` : ''}${a.address.text}` : '—',
              ],
              ['Water', humanize(a.waterType)],
              ['Volume', a.volumeLiters != null ? `${formatQty(a.volumeLiters)} L` : '—'],
              ['Water profile', a.profile?.name ?? 'None (no reference ranges)'],
              ['Shared from the customer app', a.shared?.name ?? '—'],
              ['Last visit', formatDate(a.lastVisitAt)],
            ]}
          />
          {a.notes && <p className="mt-4 whitespace-pre-line text-sm">{a.notes}</p>}
        </Card>
      )}
    </>
  );
}
