'use client';

import type { ServiceQuotation, ServiceRequest } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { type LineDraft, linesToInput, ServiceLinesEditor } from '@/components/service-lines';
import {
  AquariumSelect,
  BranchSelect,
  CustomerPicker,
  type PickedCustomer,
} from '@/components/service-pickers';
import { RequireServicesRead } from '@/components/services-common';
import { Alert, BackLink, Button, Card, Field, Input, Loading, PageHeader, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIdempotencyKey } from '@/lib/queries';
import { isoInDays, useServicesAccess } from '@/lib/services';

export default function NewQuotationPage() {
  return (
    <RequireServicesRead>
      <Suspense fallback={<Loading />}>
        <NewQuotation />
      </Suspense>
    </RequireServicesRead>
  );
}

function NewQuotation() {
  const params = useSearchParams();
  const requestId = params.get('requestId');
  const auth = useAuth();
  const request = useQuery({
    queryKey: ['service-requests', auth.tenant?.tenant.id, requestId],
    queryFn: () => api<ServiceRequest>(`/service-requests/${requestId}`),
    enabled: !!requestId,
  });
  if (request.isLoading) return <Loading />;
  if (request.isError) return <Alert>{errorMessage(request.error)}</Alert>;
  return <QuotationForm request={request.data ?? null} />;
}

function QuotationForm({ request }: { request: ServiceRequest | null }) {
  const access = useServicesAccess();
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [key, renewKey] = useIdempotencyKey();
  const [customer, setCustomer] = useState<PickedCustomer | null>(request?.customer ?? null);
  const [aquariumId, setAquariumId] = useState(request?.aquarium?.id ?? '');
  const [branchId, setBranchId] = useState(
    request?.branch?.id ?? auth.branchId ?? auth.tenant?.branches[0]?.id ?? '',
  );
  const [validUntil, setValidUntil] = useState(isoInDays(14));
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      if (!customer) throw new Error('Choose the customer.');
      if (lines.length === 0) throw new Error('Add at least one line.');
      const built = linesToInput(lines);
      if (built.error) throw new Error(built.error);
      return api<ServiceQuotation>('/service-quotations', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          requestId: request?.id ?? null,
          customerId: customer.id,
          aquariumId: aquariumId || null,
          branchId: branchId || null,
          validUntil,
          notes: notes.trim() || null,
          lines: built.lines,
        },
      });
    },
    onSuccess: (q) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['service-quotations'] });
      void qc.invalidateQueries({ queryKey: ['service-requests'] });
      router.push(`/services/quotations/${q.id}`);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (!access.manage) return <Alert>Preparing quotations needs the services.manage permission.</Alert>;
  return (
    <>
      <BackLink href={request ? `/services/requests/${request.id}` : '/services/quotations'}>
        {request ? `Request ${request.number}` : 'Quotations'}
      </BackLink>
      <PageHeader
        title="New quotation"
        description="Saved as a draft. Send it when it is ready; the customer answers in the app, or you record their answer."
      />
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
            {request ? (
              <Field label="Customer">
                <p className="py-2 text-sm">
                  {request.customer.name}{' '}
                  <span className="font-mono text-xs text-ink-muted">{request.customer.code}</span>
                </p>
              </Field>
            ) : (
              <CustomerPicker
                value={customer}
                onChange={(c) => {
                  setCustomer(c);
                  setAquariumId('');
                }}
              />
            )}
            <AquariumSelect customerId={customer?.id ?? null} value={aquariumId} onChange={setAquariumId} />
            <BranchSelect value={branchId} onChange={setBranchId} />
            <Field label="Valid until">
              <Input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                required
              />
            </Field>
            <div className="md:col-span-2">
              <Field label="Notes for the customer (optional)">
                <Textarea
                  rows={3}
                  value={notes}
                  maxLength={2000}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </Field>
            </div>
          </div>
        </Card>
        <Card
          title="Lines"
          description="Prices include VAT. Leave a price blank for the branch's catalog price."
        >
          <ServiceLinesEditor lines={lines} onChange={setLines} currency={auth.tenant?.tenant.baseCurrency} />
        </Card>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" busy={save.isPending}>
          Save draft
        </Button>
      </form>
    </>
  );
}
