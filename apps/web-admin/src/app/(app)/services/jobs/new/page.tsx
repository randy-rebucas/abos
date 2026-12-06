'use client';

import type { ServiceJob, ServiceKind, ServiceQuotation, ServiceRequest } from '@abos/contracts';
import { SERVICE_KINDS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  AddressSelect,
  AquariumSelect,
  BranchSelect,
  CustomerPicker,
  type PickedCustomer,
  TechniciansField,
} from '@/components/service-pickers';
import { RequireServicesRead } from '@/components/services-common';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';
import { fromLocalInput, useServicesAccess } from '@/lib/services';

export default function NewJobPage() {
  return (
    <RequireServicesRead>
      <Suspense fallback={<Loading />}>
        <NewJob />
      </Suspense>
    </RequireServicesRead>
  );
}

function NewJob() {
  const params = useSearchParams();
  const quotationId = params.get('quotationId');
  const requestId = params.get('requestId');
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const quotation = useQuery({
    queryKey: ['service-quotations', tenantId, quotationId],
    queryFn: () => api<ServiceQuotation>(`/service-quotations/${quotationId}`),
    enabled: !!quotationId,
  });
  const request = useQuery({
    queryKey: ['service-requests', tenantId, requestId],
    queryFn: () => api<ServiceRequest>(`/service-requests/${requestId}`),
    enabled: !!requestId && !quotationId,
  });
  if (quotation.isLoading || request.isLoading) return <Loading />;
  if (quotation.isError) return <Alert>{errorMessage(quotation.error)}</Alert>;
  if (request.isError) return <Alert>{errorMessage(request.error)}</Alert>;
  return <JobForm quotation={quotation.data ?? null} request={request.data ?? null} />;
}

function JobForm({
  quotation,
  request,
}: {
  quotation: ServiceQuotation | null;
  request: ServiceRequest | null;
}) {
  const access = useServicesAccess();
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const [key, renewKey] = useIdempotencyKey();

  const fromRequest = quotation?.request ?? (request ? { id: request.id, number: request.number } : null);
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    quotation?.customer ?? request?.customer ?? null,
  );
  const [aquariumId, setAquariumId] = useState(quotation?.aquarium?.id ?? request?.aquarium?.id ?? '');
  const [addressId, setAddressId] = useState('');
  const [branchId, setBranchId] = useState(
    quotation?.branch?.id ?? request?.branch?.id ?? auth.branchId ?? auth.tenant?.branches[0]?.id ?? '',
  );
  const [warehouseId, setWarehouseId] = useState('');
  const [kind, setKind] = useState<ServiceKind>(request?.kind ?? 'maintenance');
  const [title, setTitle] = useState<string>(SERVICE_KINDS[request?.kind ?? 'maintenance']);
  const [instructions, setInstructions] = useState(request?.description ?? quotation?.notes ?? '');
  const [start, setStart] = useState(request?.preferredFrom ? `${request.preferredFrom}T09:00` : '');
  const [duration, setDuration] = useState('60');
  const [technicianIds, setTechnicianIds] = useState<string[]>([]);
  const [chargeMaterials, setChargeMaterials] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const scheduledStart = fromLocalInput(start);
      if (!scheduledStart) throw new Error('Choose the date and time of the visit.');
      const minutes = Number(duration);
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
        throw new Error('The duration is 15 to 1440 minutes.');
      if (!quotation && !customer) throw new Error('Choose the customer.');
      if (technicianIds.length === 0) throw new Error('Assign at least one technician.');
      return api<ServiceJob>('/service-jobs', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          quotationId: quotation?.id ?? null,
          requestId: fromRequest?.id ?? null,
          customerId: quotation ? null : (customer?.id ?? null),
          aquariumId: quotation ? null : aquariumId || null,
          addressId: addressId || null,
          branchId,
          warehouseId: warehouseId || null,
          kind,
          title: title.trim(),
          instructions: instructions.trim() || null,
          scheduledStart,
          durationMinutes: minutes,
          technicianIds,
          chargeMaterials,
        },
      });
    },
    onSuccess: (job) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['service-jobs'] });
      void qc.invalidateQueries({ queryKey: ['service-requests'] });
      void qc.invalidateQueries({ queryKey: ['service-quotations'] });
      router.push(`/services/jobs/${job.id}`);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (!access.manage) return <Alert>Scheduling jobs needs the services.manage permission.</Alert>;
  if (quotation && quotation.status !== 'approved')
    return <Alert>Only an approved quotation can be scheduled. This one is {quotation.status}.</Alert>;

  const branchWarehouses = (warehouses.data?.items ?? []).filter(
    (w) => w.status === 'active' && (w.branchId === null || w.branchId === branchId),
  );

  return (
    <>
      <BackLink href={quotation ? `/services/quotations/${quotation.id}` : '/services'}>
        {quotation ? `Quotation ${quotation.number}` : 'Service jobs'}
      </BackLink>
      <PageHeader
        title="Schedule a job"
        description={
          quotation
            ? `From quotation ${quotation.number}: the customer, aquarium and billed lines come from it.`
            : 'A visit for a customer. Without a quotation the bill holds only the billable materials used.'
        }
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          save.mutate();
        }}
        className="space-y-6"
      >
        <Card title="Customer and place">
          <div className="grid gap-4 md:grid-cols-2">
            {quotation ? (
              <Field label="Customer">
                <p className="py-2 text-sm">
                  {quotation.customer.name}{' '}
                  <span className="font-mono text-xs text-ink-muted">{quotation.customer.code}</span>
                  {quotation.aquarium && (
                    <span className="block text-ink-muted">Aquarium: {quotation.aquarium.name}</span>
                  )}
                </p>
              </Field>
            ) : (
              <>
                <CustomerPicker
                  value={customer}
                  onChange={(c) => {
                    setCustomer(c);
                    setAquariumId('');
                    setAddressId('');
                  }}
                />
                <AquariumSelect
                  customerId={customer?.id ?? null}
                  value={aquariumId}
                  onChange={setAquariumId}
                />
              </>
            )}
            <AddressSelect
              customerId={customer?.id ?? null}
              value={addressId}
              onChange={setAddressId}
              label="Visit address"
              hint="Leave as none to use the aquarium's address."
            />
            <BranchSelect value={branchId} onChange={setBranchId} />
          </div>
        </Card>
        <Card title="The visit">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Service">
              <Select
                value={kind}
                onChange={(e) => {
                  const next = e.target.value as ServiceKind;
                  // A title still on the old service's name follows the new one.
                  if (!title.trim() || title === SERVICE_KINDS[kind]) setTitle(SERVICE_KINDS[next]);
                  setKind(next);
                }}
              >
                {Object.entries(SERVICE_KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Title">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
            </Field>
            <Field label="Starts">
              <Input
                type="datetime-local"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                required
              />
            </Field>
            <Field label="Duration (minutes)">
              <Input
                type="number"
                min={15}
                max={1440}
                step={15}
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
              />
            </Field>
            <div className="md:col-span-2">
              <Field label="Instructions for the technicians">
                <Textarea
                  rows={3}
                  value={instructions}
                  maxLength={2000}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              </Field>
            </div>
          </div>
        </Card>
        <Card title="Technicians and materials">
          <div className="grid gap-4 md:grid-cols-2">
            <TechniciansField value={technicianIds} onChange={setTechnicianIds} />
            <Field
              label="Materials taken from"
              hint="Normally the technician's van. Empty: the branch's stock location."
            >
              <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">Branch default</option>
                {branchWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code})
                  </option>
                ))}
              </Select>
            </Field>
            <div className="md:col-span-2">
              <Checkbox
                label="Charge billable materials"
                description="Materials the technician marks billable are added to the job's bill."
                checked={chargeMaterials}
                onChange={(e) => setChargeMaterials(e.target.checked)}
              />
            </div>
          </div>
        </Card>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            Schedule
          </Button>
        </div>
      </form>
    </>
  );
}
