'use client';

import type { ServiceReport } from '@abos/contracts';
import { PHOTO_KINDS, SERVICE_KINDS, TEST_METHODS } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Alert, Button, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_LABELS } from '@/lib/care';
import { formatDateTime, formatQty } from '@/lib/format';

/**
 * A finished job's service report on A4 for the customer (Milestone 11a). The id is the report's
 * or the job's. Opens the print dialog once the report and its photos have loaded.
 */
export default function PrintServiceReportPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const router = useRouter();
  const printed = useRef(false);
  const ready = auth.status === 'signed_in' && !!auth.tenant;

  useEffect(() => {
    if (auth.status === 'signed_out')
      router.replace(`/sign-in?next=${encodeURIComponent(`/services/report/${id}`)}`);
  }, [auth.status, id, router]);

  const doc = useQuery({
    queryKey: ['service-report', auth.tenant?.tenant.id, id],
    queryFn: () => api<ServiceReport>(`/service-reports/${id}`),
    enabled: ready,
    // Photo links are short-lived; keep the ones the page was printed with.
    staleTime: Infinity,
  });

  useEffect(() => {
    if (!doc.data || printed.current) return;
    printed.current = true;
    const t = setTimeout(() => window.print(), 600);
    return () => clearTimeout(t);
  }, [doc.data]);

  if (!ready || doc.isLoading) return <Loading />;
  if (doc.isError) return <Alert>{errorMessage(doc.error)}</Alert>;
  const { report: r, number, createdAt, photos } = doc.data!;

  return (
    <main className="mx-auto max-w-4xl space-y-5 p-6 text-sm print:max-w-none print:p-0">
      <style>
        {'@media print { @page { size: A4; margin: 14mm; } html, body { background: none !important; } }'}
      </style>
      <div className="flex gap-2 print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
        <Button variant="secondary" onClick={() => window.close()}>
          Close
        </Button>
      </div>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-3">
        <div>
          <h1 className="text-lg font-semibold">{r.shop}</h1>
          <p className="text-ink-muted">Service report</p>
        </div>
        <div className="text-right">
          <p className="font-mono font-medium">{number}</p>
          <p className="text-ink-muted">Issued {formatDateTime(createdAt)}</p>
        </div>
      </header>

      <section className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <Fact label="Customer" value={r.customer} />
        <Fact label="Address" value={r.address ?? '—'} />
        <Fact label="Aquarium" value={r.aquarium ?? '—'} />
        <Fact label="Job" value={`${r.job.number} · ${SERVICE_KINDS[r.job.kind]}: ${r.job.title}`} />
        <Fact label="Technicians" value={r.technicians.join(', ') || '—'} />
        <Fact label="Work" value={`${formatDateTime(r.startedAt)} to ${formatDateTime(r.completedAt)}`} />
      </section>

      {(r.summary || r.tasks.length > 0) && (
        <section className="space-y-1.5">
          <h2 className="font-semibold">Work done</h2>
          {r.tasks.length > 0 && <p>{r.tasks.join(' · ')}</p>}
          {r.summary && <p className="whitespace-pre-line">{r.summary}</p>}
        </section>
      )}

      {r.readings.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="font-semibold">Water readings</h2>
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-muted">
                <th className="py-1 pr-3 font-medium">Parameter</th>
                <th className="py-1 pr-3 font-medium">Value</th>
                <th className="py-1 pr-3 font-medium">Reference range</th>
                <th className="py-1 pr-3 font-medium">Method</th>
                <th className="py-1 font-medium">Evaluation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.readings.map((x) => (
                <tr key={x.parameter}>
                  <td className="py-1 pr-3">{x.name}</td>
                  <td className="py-1 pr-3 tabular-nums">
                    {x.value} {x.unit}
                  </td>
                  <td className="py-1 pr-3 tabular-nums">
                    {x.range ? `${x.range.min}–${x.range.max} ${x.unit}` : '—'}
                  </td>
                  <td className="py-1 pr-3">{TEST_METHODS[x.method]}</td>
                  <td className="py-1">{EVALUATION_LABELS[x.evaluation]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-ink-muted">
            Reference ranges come from the aquarium&apos;s published water profile; without one there is no
            range.
          </p>
        </section>
      )}

      {r.materials.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="font-semibold">Materials used</h2>
          <ul className="list-inside list-disc">
            {r.materials.map((m, i) => (
              <li key={i}>
                {m.name}: {formatQty(m.quantity, m.unit)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {photos.length > 0 && (
        <section className="space-y-1.5 break-inside-avoid">
          <h2 className="font-semibold">Photos</h2>
          <ul className="grid grid-cols-3 gap-3">
            {photos.map((p, i) =>
              p.url ? (
                <li key={p.id} className="break-inside-avoid space-y-1">
                  <img
                    src={p.url}
                    alt={p.caption ?? `${PHOTO_KINDS[p.kind]} photo ${i + 1}`}
                    className="aspect-square w-full rounded-md border border-line object-cover"
                  />
                  <p className="text-xs text-ink-muted">
                    {PHOTO_KINDS[p.kind]}
                    {p.caption ? `: ${p.caption}` : ''}
                  </p>
                </li>
              ) : null,
            )}
          </ul>
        </section>
      )}
    </main>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-ink-muted">{label}</p>
      <p>{value}</p>
    </div>
  );
}
