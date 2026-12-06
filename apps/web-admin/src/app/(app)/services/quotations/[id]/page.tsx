'use client';

import type { ServiceQuotation } from '@abos/contracts';
import { APPROVAL_METHODS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  type LineDraft,
  linesFromServer,
  linesToInput,
  ServiceLinesEditor,
  ServiceLinesTable,
} from '@/components/service-lines';
import { AquariumSelect, BranchSelect } from '@/components/service-pickers';
import { RequireServicesRead, ServiceStatus } from '@/components/services-common';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { useServicesAccess } from '@/lib/services';

export default function QuotationPage() {
  return (
    <RequireServicesRead>
      <QuotationDetail />
    </RequireServicesRead>
  );
}

function QuotationDetail() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const key = ['service-quotations', tenantId, id];
  const quotation = useQuery({
    queryKey: key,
    queryFn: () => api<ServiceQuotation>(`/service-quotations/${id}`),
  });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = (q: ServiceQuotation) => {
    setError(null);
    qc.setQueryData(key, q);
    void qc.invalidateQueries({ queryKey: ['service-quotations'] });
    void qc.invalidateQueries({ queryKey: ['service-requests'] });
  };
  const send = useMutation({
    mutationFn: () => api<ServiceQuotation>(`/service-quotations/${id}/send`, { method: 'POST' }),
    onSuccess: done,
    onError: (e) => setError(errorMessage(e)),
  });
  const withdraw = useMutation({
    mutationFn: () => api<ServiceQuotation>(`/service-quotations/${id}/withdraw`, { method: 'POST' }),
    onSuccess: done,
    onError: (e) => setError(errorMessage(e)),
  });

  if (quotation.isLoading) return <Loading />;
  if (quotation.isError) return <Alert>{errorMessage(quotation.error)}</Alert>;
  const q = quotation.data!;
  const activeJob = q.jobs.some((j) => j.status !== 'cancelled');

  return (
    <>
      <BackLink href="/services/quotations">Quotations</BackLink>
      <PageHeader
        title={`Quotation ${q.number}`}
        description={`For ${q.customer.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ServiceStatus of="quotation" status={q.status} />
            {access.manage && q.status === 'draft' && !editing && (
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
                <Button
                  busy={send.isPending}
                  onClick={() => {
                    if (confirm('Send this quotation to the customer? It can no longer be edited.'))
                      send.mutate();
                  }}
                >
                  Send
                </Button>
              </>
            )}
            {access.manage && (q.status === 'draft' || q.status === 'sent') && (
              <Button
                variant="danger"
                busy={withdraw.isPending}
                onClick={() => {
                  if (confirm('Withdraw this quotation?')) withdraw.mutate();
                }}
              >
                Withdraw
              </Button>
            )}
            {access.manage && q.status === 'approved' && !activeJob && (
              <Link href={`/services/jobs/new?quotationId=${q.id}`}>
                <Button>Schedule the job</Button>
              </Link>
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="space-y-6">
        {editing ? (
          <EditQuotation
            quotation={q}
            onSaved={(n) => {
              done(n);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <Card>
              <Facts
                items={[
                  [
                    'Customer',
                    <>
                      {q.customer.name}{' '}
                      <span className="font-mono text-xs text-ink-muted">{q.customer.code}</span>
                    </>,
                  ],
                  ['Aquarium', q.aquarium?.name ?? '—'],
                  ['Branch', q.branch?.name ?? '—'],
                  [
                    'Request',
                    q.request ? (
                      <Link
                        href={`/services/requests/${q.request.id}`}
                        className="text-brand-700 hover:underline"
                      >
                        {q.request.number}
                      </Link>
                    ) : (
                      '—'
                    ),
                  ],
                  ['Valid until', formatDate(q.validUntil)],
                  ['Sent', formatDateTime(q.sentAt)],
                  [
                    'Answer',
                    q.decidedAt
                      ? `${formatDateTime(q.decidedAt)}${q.approvalMethod ? ` · ${APPROVAL_METHODS[q.approvalMethod]}` : ''}${q.decidedBy ? ` · ${q.decidedBy}` : ''}`
                      : '—',
                  ],
                  ['Answer note', q.decisionNote ?? '—'],
                ]}
              />
              {q.notes && <p className="mt-4 whitespace-pre-line text-sm">{q.notes}</p>}
            </Card>
            <Card title="Lines">
              <ServiceLinesTable lines={q.lines} total={q.total} currency={q.currency} />
            </Card>
          </>
        )}
        {access.manage && (q.status === 'sent' || q.status === 'expired') && (
          <RecordDecision quotation={q} onDone={done} />
        )}
        {q.jobs.length > 0 && (
          <Card title="Jobs">
            <Table head={['Job', 'Status']}>
              {q.jobs.map((j) => (
                <tr key={j.id}>
                  <Td>
                    <Link
                      href={`/services/jobs/${j.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {j.number}
                    </Link>
                  </Td>
                  <Td>
                    <ServiceStatus of="job" status={j.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}

function EditQuotation({
  quotation,
  onSaved,
  onCancel,
}: {
  quotation: ServiceQuotation;
  onSaved: (q: ServiceQuotation) => void;
  onCancel: () => void;
}) {
  const [aquariumId, setAquariumId] = useState(quotation.aquarium?.id ?? '');
  const [branchId, setBranchId] = useState(quotation.branch?.id ?? '');
  const [validUntil, setValidUntil] = useState(quotation.validUntil);
  const [notes, setNotes] = useState(quotation.notes ?? '');
  const [lines, setLines] = useState<LineDraft[]>(() => linesFromServer(quotation.lines));
  const [linesChanged, setLinesChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {};
      if ((aquariumId || null) !== (quotation.aquarium?.id ?? null)) body.aquariumId = aquariumId || null;
      if ((branchId || null) !== (quotation.branch?.id ?? null)) body.branchId = branchId || null;
      if (validUntil !== quotation.validUntil) body.validUntil = validUntil;
      if ((notes.trim() || null) !== quotation.notes) body.notes = notes.trim() || null;
      if (linesChanged) {
        if (lines.length === 0) throw new Error('Keep at least one line.');
        const built = linesToInput(lines);
        if (built.error) throw new Error(built.error);
        body.lines = built.lines;
      }
      if (Object.keys(body).length === 0) return Promise.resolve(quotation);
      return api<ServiceQuotation>(`/service-quotations/${quotation.id}`, { method: 'PATCH', body });
    },
    onSuccess: onSaved,
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate();
      }}
    >
      <Card title="Edit the draft">
        <div className="grid gap-4 md:grid-cols-2">
          <AquariumSelect customerId={quotation.customer.id} value={aquariumId} onChange={setAquariumId} />
          <BranchSelect value={branchId} onChange={setBranchId} allowNone />
          <Field label="Valid until">
            <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} required />
          </Field>
          <div className="md:col-span-2">
            <Field label="Notes for the customer">
              <Textarea rows={3} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </div>
      </Card>
      <Card
        title="Lines"
        description="Prices include VAT. Leave a price blank for the branch's catalog price."
      >
        <ServiceLinesEditor
          lines={lines}
          onChange={(l) => {
            setLines(l);
            setLinesChanged(true);
          }}
          currency={quotation.currency}
        />
      </Card>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          Save draft
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RecordDecision({
  quotation,
  onDone,
}: {
  quotation: ServiceQuotation;
  onDone: (q: ServiceQuotation) => void;
}) {
  const [method, setMethod] = useState<'in_person' | 'phone' | 'written'>('in_person');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      api<ServiceQuotation>(`/service-quotations/${quotation.id}/decision`, {
        method: 'POST',
        body: { approve, method, note: note.trim() || null },
      }),
    onSuccess: (q) => {
      setError(null);
      onDone(q);
    },
    onError: (e) =>
      setError(
        e instanceof ApiError && e.code === 'quotation_expired'
          ? 'This quotation has expired and cannot be approved. Prepare a new one with current prices.'
          : errorMessage(e),
      ),
  });
  const expired = quotation.status === 'expired';
  return (
    <Card
      title="Record the customer's answer"
      description="When the customer answers in person, by phone or in writing rather than in the app."
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="How they answered">
          <Select value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            <option value="in_person">{APPROVAL_METHODS.in_person}</option>
            <option value="phone">{APPROVAL_METHODS.phone}</option>
            <option value="written">{APPROVAL_METHODS.written}</option>
          </Select>
        </Field>
        <Field label="Note (optional)">
          <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      {expired && (
        <p className="mt-3 text-sm text-warn">
          This quotation is past its date: it can only be declined. Prepare a new one to approve.
        </p>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        {!expired && (
          <Button busy={decide.isPending && decide.variables === true} onClick={() => decide.mutate(true)}>
            Approved
          </Button>
        )}
        <Button
          variant="danger"
          busy={decide.isPending && decide.variables === false}
          onClick={() => decide.mutate(false)}
        >
          Declined
        </Button>
      </div>
    </Card>
  );
}
