'use client';

import type { ServiceJob, ServicePhoto } from '@abos/contracts';
import {
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_TYPES,
  JOB_BILLING,
  MAINTENANCE_TASKS,
  MATERIAL_STATUSES,
  PHOTO_KINDS,
  SERVICE_KINDS,
  SERVICE_PHOTOS_MAX,
  TEST_METHODS,
  WATER_PARAMETERS,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageOff, ImagePlus, Printer } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { TechniciansField } from '@/components/service-pickers';
import { RequireServicesRead, ServiceStatus } from '@/components/services-common';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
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
import { api, errorMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_LABELS, EVALUATION_TONES } from '@/lib/care';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';
import { fromLocalInput, toLocalInput, useServicesAccess } from '@/lib/services';

export default function JobPage() {
  return (
    <RequireServicesRead>
      <JobDetail />
    </RequireServicesRead>
  );
}

function taskLabel(t: string): string {
  return (
    (MAINTENANCE_TASKS as Record<string, string>)[t] ?? (SERVICE_KINDS as Record<string, string>)[t] ?? t
  );
}

function JobDetail() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency;
  const qc = useQueryClient();
  const key = ['service-jobs', tenantId, id];
  const job = useQuery({ queryKey: key, queryFn: () => api<ServiceJob>(`/service-jobs/${id}`) });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = useMutation({
    mutationFn: (reason: string) =>
      api<ServiceJob>(`/service-jobs/${id}/cancel`, { method: 'POST', body: { reason } }),
    onSuccess: (j) => {
      setError(null);
      qc.setQueryData(key, j);
      void qc.invalidateQueries({ queryKey: ['service-jobs'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (job.isLoading) return <Loading />;
  if (job.isError) return <Alert>{errorMessage(job.error)}</Alert>;
  const j = job.data!;
  const lead = j.technicians.find((t) => t.lead);

  return (
    <>
      <BackLink href="/services">Service jobs</BackLink>
      <PageHeader
        title={`${j.number} · ${j.title}`}
        description={`${SERVICE_KINDS[j.kind]} for ${j.customer.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ServiceStatus of="job" status={j.status} />
            {j.report && (
              <a href={`/services/report/${j.report.id}`} target="_blank" rel="noreferrer">
                <Button variant="secondary">
                  <Printer className="size-4" aria-hidden /> Service report {j.report.number}
                </Button>
              </a>
            )}
            {access.manage && j.status === 'scheduled' && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Reschedule or reassign
              </Button>
            )}
            {access.manage && j.status === 'scheduled' && (
              <ReasonAction
                label="Cancel job"
                confirmLabel="Cancel the job"
                busy={cancel.isPending}
                onConfirm={(r) => cancel.mutate(r)}
              />
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {j.openIssues > 0 && (
        <div className="mb-4">
          <Alert kind="info">
            {j.openIssues === 1 ? 'One sync issue waits' : `${j.openIssues} sync issues wait`} for a decision.{' '}
            <Link href="/services/sync-issues" className="font-medium underline">
              Review sync issues
            </Link>
          </Alert>
        </div>
      )}
      {j.cancelledReason && (
        <div className="mb-4">
          <Alert>Cancelled: {j.cancelledReason}</Alert>
        </div>
      )}
      <div className="space-y-6">
        {editing ? (
          <EditJob job={j} onDone={() => setEditing(false)} />
        ) : (
          <Card title="Visit">
            <Facts
              items={[
                ['Scheduled', formatDateTime(j.scheduledStart)],
                ['Duration', `${j.durationMinutes} min`],
                [
                  'Customer',
                  <>
                    {j.customer.name}{' '}
                    <span className="font-mono text-xs text-ink-muted">{j.customer.code}</span>
                    {j.customer.phone && <span className="block text-ink-muted">{j.customer.phone}</span>}
                  </>,
                ],
                ['Address', j.address ?? '—'],
                [
                  'Aquarium',
                  j.aquarium
                    ? `${j.aquarium.name}${j.aquarium.volumeLiters ? ` · ${formatQty(j.aquarium.volumeLiters)} L` : ''}${j.aquarium.profile ? ` · ${j.aquarium.profile.name}` : ''}`
                    : '—',
                ],
                ['Branch', j.branch.name],
                ['Materials from', j.warehouse?.name ?? 'Branch default'],
                [
                  'Billing',
                  `${JOB_BILLING[j.billing]}${j.chargeMaterials ? ', with billable materials' : ''}`,
                ],
                [
                  'Technicians',
                  j.technicians.length === 0
                    ? '—'
                    : j.technicians.map((t) => (t.lead ? `${t.name} (lead)` : t.name)).join(', '),
                ],
                [
                  'From',
                  <span key="from" className="space-x-2">
                    {j.request && (
                      <Link
                        href={`/services/requests/${j.request.id}`}
                        className="text-brand-700 hover:underline"
                      >
                        Request {j.request.number}
                      </Link>
                    )}
                    {j.quotation && (
                      <Link
                        href={`/services/quotations/${j.quotation.id}`}
                        className="text-brand-700 hover:underline"
                      >
                        Quotation {j.quotation.number}
                      </Link>
                    )}
                    {j.contract && (
                      <Link
                        href={`/services/contracts/${j.contract.id}`}
                        className="text-brand-700 hover:underline"
                      >
                        Contract {j.contract.number}
                      </Link>
                    )}
                    {!j.request && !j.quotation && !j.contract && '—'}
                  </span>,
                ],
                [
                  'Bill',
                  j.bill ? (
                    <Link href={`/services/bills/${j.bill.id}`} className="text-brand-700 hover:underline">
                      {j.bill.number} <ServiceStatus of="bill" status={j.bill.status} />
                    </Link>
                  ) : (
                    '—'
                  ),
                ],
                ['Started', formatDateTime(j.startedAt)],
                ['Completed', formatDateTime(j.completedAt)],
              ]}
            />
            {j.instructions && (
              <p className="mt-4 whitespace-pre-line text-sm">
                <span className="font-medium">Instructions: </span>
                {j.instructions}
              </p>
            )}
            {!lead && j.status === 'scheduled' && (
              <p className="mt-3 text-sm text-warn">No technician is assigned.</p>
            )}
          </Card>
        )}

        <Card
          title="Work"
          description={
            j.status === 'completed'
              ? undefined
              : 'Technicians record the work in the staff app; it appears here once synced.'
          }
        >
          {j.status !== 'completed' ? (
            <EmptyState title={j.status === 'in_progress' ? 'Work in progress' : 'No work recorded yet'} />
          ) : (
            <div className="space-y-4 text-sm">
              {j.summary && <p className="whitespace-pre-line">{j.summary}</p>}
              {j.tasks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {j.tasks.map((t) => (
                    <Badge key={t}>{taskLabel(t)}</Badge>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>

        <Card title="Water readings">
          {j.readings.length === 0 ? (
            <EmptyState title="No readings" />
          ) : (
            <Table head={['Parameter', 'Value', 'Reference range', 'Method', 'Evaluation']}>
              {j.readings.map((r) => {
                const p = WATER_PARAMETERS[r.parameter];
                return (
                  <tr key={r.parameter}>
                    <Td>{p.name}</Td>
                    <Td className="tabular-nums">
                      {r.value} {p.unit}
                    </Td>
                    <Td className="tabular-nums">
                      {r.range ? `${r.range.min}–${r.range.max} ${p.unit}` : '—'}
                    </Td>
                    <Td>{TEST_METHODS[r.method]}</Td>
                    <Td>
                      <Badge tone={EVALUATION_TONES[r.evaluation]}>{EVALUATION_LABELS[r.evaluation]}</Badge>
                    </Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>

        <Card title="Materials">
          {j.materials.length === 0 ? (
            <EmptyState title="No materials recorded" />
          ) : (
            <Table head={['Item', 'Quantity', 'From', 'Billable', 'Cost', 'Status']}>
              {j.materials.map((m) => (
                <tr key={m.id}>
                  <Td>
                    {m.name} <span className="font-mono text-xs text-ink-muted">{m.sku}</span>
                  </Td>
                  <Td className="tabular-nums">{formatQty(m.quantity)}</Td>
                  <Td>{m.warehouse.name}</Td>
                  <Td>{m.billable ? 'Yes' : 'No'}</Td>
                  <Td className="tabular-nums">{formatMoney(m.cost, currency)}</Td>
                  <Td>
                    <StatusBadge status={m.status} label={MATERIAL_STATUSES[m.status]} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <JobPhotos job={j} canAdd={(access.manage || access.perform) && j.status !== 'cancelled'} />
      </div>
    </>
  );
}

function EditJob({ job, onDone }: { job: ServiceJob; onDone: () => void }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const [start, setStart] = useState(toLocalInput(job.scheduledStart));
  const [duration, setDuration] = useState(String(job.durationMinutes));
  const [technicianIds, setTechnicianIds] = useState(
    [...job.technicians].sort((a, b) => Number(b.lead) - Number(a.lead)).map((t) => t.userId),
  );
  const [warehouseId, setWarehouseId] = useState(job.warehouse?.id ?? '');
  const [title, setTitle] = useState(job.title);
  const [instructions, setInstructions] = useState(job.instructions ?? '');
  const [chargeMaterials, setChargeMaterials] = useState(job.chargeMaterials);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {};
      const scheduledStart = fromLocalInput(start);
      if (!scheduledStart) throw new Error('Choose the date and time of the visit.');
      if (Date.parse(scheduledStart) !== Date.parse(job.scheduledStart)) body.scheduledStart = scheduledStart;
      const minutes = Number(duration);
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
        throw new Error('The duration is 15 to 1440 minutes.');
      if (minutes !== job.durationMinutes) body.durationMinutes = minutes;
      const before = [...job.technicians]
        .sort((a, b) => Number(b.lead) - Number(a.lead))
        .map((t) => t.userId);
      if (technicianIds.length === 0) throw new Error('Assign at least one technician.');
      if (technicianIds.join() !== before.join()) body.technicianIds = technicianIds;
      if ((warehouseId || null) !== (job.warehouse?.id ?? null)) body.warehouseId = warehouseId || null;
      if (title.trim() !== job.title) body.title = title.trim();
      if ((instructions.trim() || null) !== job.instructions) body.instructions = instructions.trim() || null;
      if (chargeMaterials !== job.chargeMaterials) body.chargeMaterials = chargeMaterials;
      if (Object.keys(body).length === 0) return Promise.resolve(job);
      return api<ServiceJob>(`/service-jobs/${job.id}`, { method: 'PATCH', body });
    },
    onSuccess: (j) => {
      qc.setQueryData(['service-jobs', auth.tenant?.tenant.id, job.id], j);
      void qc.invalidateQueries({ queryKey: ['service-jobs'] });
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const list = (warehouses.data?.items ?? []).filter(
    (w) => w.status === 'active' && (w.branchId === null || w.branchId === job.branch.id),
  );
  return (
    <Card title="Reschedule or reassign">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          save.mutate();
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Starts">
            <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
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
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Materials taken from">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Branch default</option>
              {list.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </Select>
          </Field>
          <TechniciansField value={technicianIds} onChange={setTechnicianIds} />
          <Field label="Instructions">
            <Textarea
              rows={3}
              value={instructions}
              maxLength={2000}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </Field>
          <Checkbox
            label="Charge billable materials"
            checked={chargeMaterials}
            onChange={(e) => setChargeMaterials(e.target.checked)}
          />
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function JobPhotos({ job, canAdd }: { job: ServiceJob; canAdd: boolean }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const [kind, setKind] = useState<ServicePhoto['kind']>('before');
  const [caption, setCaption] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (v: { file: File; clientUuid: string }) => {
      if (!(AI_PHOTO_TYPES as readonly string[]).includes(v.file.type))
        throw new Error('Choose a JPEG, PNG or WebP photo.');
      if (v.file.size > AI_PHOTO_MAX_BYTES)
        throw new Error(`Photos can be at most ${AI_PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
      return upload<ServicePhoto>(`/service-jobs/${job.id}/photos`, v.file, {
        query: { clientUuid: v.clientUuid, kind, caption: caption.trim() || undefined },
      });
    },
    onSuccess: () => {
      setError(null);
      setCaption('');
      void qc.invalidateQueries({ queryKey: ['service-jobs', auth.tenant?.tenant.id, job.id] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const full = job.photos.length >= SERVICE_PHOTOS_MAX;
  return (
    <Card title="Photos" description="Before and after photos; stored without location or camera details.">
      <div className="space-y-4">
        {job.photos.length === 0 ? (
          <EmptyState title="No photos yet" />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {job.photos.map((p, i) => (
              <li key={p.id} className="space-y-1.5">
                {p.url ? (
                  <img
                    src={p.url}
                    alt={p.caption ?? `${PHOTO_KINDS[p.kind]} photo ${i + 1}`}
                    className="aspect-square w-full rounded-md border border-line object-cover"
                  />
                ) : (
                  <div className="flex aspect-square w-full items-center justify-center rounded-md border border-dashed border-line bg-canvas text-ink-muted">
                    <ImageOff className="size-5" aria-label="Photo not available" />
                  </div>
                )}
                <p className="text-xs text-ink-muted">
                  <Badge>{PHOTO_KINDS[p.kind]}</Badge> {formatDateTime(p.createdAt)}
                </p>
                {p.caption && <p className="text-sm">{p.caption}</p>}
              </li>
            ))}
          </ul>
        )}
        {canAdd && !full && (
          <div className="grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
            <Field label="Kind">
              <Select value={kind} onChange={(e) => setKind(e.target.value as ServicePhoto['kind'])}>
                {Object.entries(PHOTO_KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Caption (optional)">
              <Input value={caption} maxLength={200} onChange={(e) => setCaption(e.target.value)} />
            </Field>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3.5 py-2 text-sm font-medium hover:bg-canvas">
              <ImagePlus className="size-4" aria-hidden />
              {add.isPending ? 'Uploading…' : 'Add a photo'}
              <input
                type="file"
                accept={AI_PHOTO_TYPES.join(',')}
                className="sr-only"
                disabled={add.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) add.mutate({ file, clientUuid: crypto.randomUUID() });
                }}
              />
            </label>
          </div>
        )}
        {canAdd && full && <p className="text-sm text-ink-muted">This job has the most photos allowed.</p>}
        {error && <Alert>{error}</Alert>}
      </div>
    </Card>
  );
}
