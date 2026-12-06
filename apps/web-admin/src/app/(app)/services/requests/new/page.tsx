'use client';

import type { ServiceKind, ServiceRequest } from '@abos/contracts';
import { SERVICE_KINDS } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AddressSelect,
  AquariumSelect,
  BranchSelect,
  CustomerPicker,
  type PickedCustomer,
} from '@/components/service-pickers';
import { RequireServicesRead } from '@/components/services-common';
import { Alert, BackLink, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIdempotencyKey } from '@/lib/queries';
import { useServicesAccess } from '@/lib/services';

export default function NewRequestPage() {
  return (
    <RequireServicesRead>
      <NewRequest />
    </RequireServicesRead>
  );
}

function NewRequest() {
  const access = useServicesAccess();
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [key, renewKey] = useIdempotencyKey();
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [aquariumId, setAquariumId] = useState('');
  const [addressId, setAddressId] = useState('');
  const [branchId, setBranchId] = useState(auth.branchId ?? auth.tenant?.branches[0]?.id ?? '');
  const [kind, setKind] = useState<ServiceKind>('maintenance');
  const [description, setDescription] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      if (!customer) throw new Error('Choose the customer.');
      return api<ServiceRequest>('/service-requests', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          customerId: customer.id,
          aquariumId: aquariumId || null,
          addressId: addressId || null,
          branchId: branchId || null,
          kind,
          description: description.trim(),
          preferredFrom: from || null,
          preferredTo: to || null,
        },
      });
    },
    onSuccess: (r) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['service-requests'] });
      router.push(`/services/requests/${r.id}`);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (!access.manage) return <Alert>Recording requests needs the services.manage permission.</Alert>;
  return (
    <>
      <BackLink href="/services/requests">Service requests</BackLink>
      <PageHeader title="New service request" description="What the customer asks for, in their words." />
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          save.mutate();
        }}
      >
        <Card>
          <div className="grid gap-4 md:grid-cols-2">
            <CustomerPicker
              value={customer}
              onChange={(c) => {
                setCustomer(c);
                setAquariumId('');
                setAddressId('');
              }}
            />
            <AquariumSelect customerId={customer?.id ?? null} value={aquariumId} onChange={setAquariumId} />
            <AddressSelect customerId={customer?.id ?? null} value={addressId} onChange={setAddressId} />
            <BranchSelect value={branchId} onChange={setBranchId} />
            <Field label="Service">
              <Select value={kind} onChange={(e) => setKind(e.target.value as ServiceKind)}>
                {Object.entries(SERVICE_KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <div />
            <Field label="Preferred from (optional)">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="Preferred to (optional)">
              <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <div className="md:col-span-2">
              <Field label="Description">
                <Textarea
                  rows={4}
                  value={description}
                  maxLength={2000}
                  required
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>
            </div>
          </div>
        </Card>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" busy={save.isPending}>
          Save request
        </Button>
      </form>
    </>
  );
}
