import {
  JOB_STATUSES,
  MAINTENANCE_TASKS,
  type MyQuotation,
  type MyServices,
  QUOTATION_STATUSES,
  REQUEST_STATUSES,
  SERVICE_KINDS,
  type ServiceKind,
  type ServiceReading,
} from '@abos/contracts';
import { EVALUATION_LABELS, optionalDate, type Parsed } from './forms';

/**
 * Pure helpers for aquarium services in the app (Milestone 11a, ADR-038): status labels and tones,
 * finding a quotation in the shop's services, the request form, report lines and where a
 * notification opens. Tested without a device.
 */

export type Tone = 'neutral' | 'brand' | 'warn' | 'danger' | 'success';
type Request = MyServices['requests'][number];

export const requestStatusText = (s: Request['status']) => REQUEST_STATUSES[s];
export const quotationStatusText = (s: MyQuotation['status']) =>
  s === 'sent' ? 'Waiting for your answer' : QUOTATION_STATUSES[s];
export const jobStatusText = (s: keyof typeof JOB_STATUSES) => JOB_STATUSES[s];
export const kindText = (k: ServiceKind) => SERVICE_KINDS[k];

export function requestTone(s: Request['status']): Tone {
  if (s === 'quoted') return 'warn';
  if (s === 'completed') return 'success';
  if (s === 'declined' || s === 'cancelled') return 'neutral';
  return 'brand';
}

export function quotationTone(s: MyQuotation['status']): Tone {
  if (s === 'sent') return 'warn';
  if (s === 'approved') return 'success';
  if (s === 'expired' || s === 'declined' || s === 'withdrawn') return 'neutral';
  return 'brand';
}

/** A quotation and the request it answers, or null when it is not (or no longer) shown. */
export function findQuotation(
  services: MyServices,
  id: string,
): { request: Request; quotation: MyQuotation } | null {
  for (const request of services.requests) {
    const quotation = request.quotations.find((q) => q.id === id);
    if (quotation) return { request, quotation };
  }
  return null;
}

/** Quotations still waiting for the person's answer, oldest request first. */
export function waitingQuotations(services: MyServices): { request: Request; quotation: MyQuotation }[] {
  return services.requests
    .flatMap((request) => request.quotations.map((quotation) => ({ request, quotation })))
    .filter((x) => x.quotation.status === 'sent')
    .reverse();
}

/** "2 × ₱200.00" style quantities: whole numbers plain, fractions to three places at most. */
export function formatQuantity(q: number): string {
  return Number.isInteger(q) ? String(q) : String(Number(q.toFixed(3)));
}

export interface RequestForm {
  kind: ServiceKind;
  description: string;
  sharedAquariumId: string | null;
  preferredFrom: string;
  preferredTo: string;
}

export interface RequestBody {
  kind: ServiceKind;
  description: string;
  sharedAquariumId: string | null;
  preferredFrom: string | null;
  preferredTo: string | null;
}

/** The request form as the API body, or a message to fix. */
export function buildServiceRequest(f: RequestForm): Parsed<RequestBody> {
  const description = f.description.trim();
  if (!description) return { ok: false, error: 'Say what you need done.' };
  if (description.length > 2000) return { ok: false, error: 'Keep the description under 2,000 characters.' };
  const from = optionalDate(f.preferredFrom, 'Earliest date');
  if (!from.ok) return from;
  const to = optionalDate(f.preferredTo, 'Latest date');
  if (!to.ok) return to;
  if (from.value && to.value && from.value > to.value)
    return { ok: false, error: 'The latest date is before the earliest date.' };
  return {
    ok: true,
    value: {
      kind: f.kind,
      description,
      sharedAquariumId: f.sharedAquariumId,
      preferredFrom: from.value,
      preferredTo: to.value,
    },
  };
}

type ReportReading = ServiceReading & { name: string; unit: string };

/** "pH: 8.1 · High (reference 6–7.5)"; no reference range is said as such, never guessed. */
export function readingLine(r: ReportReading): string {
  const unit = r.unit === r.name || r.unit === 'pH' ? '' : ` ${r.unit}`;
  const range = r.range ? ` (reference ${r.range.min}–${r.range.max})` : '';
  return `${r.name}: ${r.value}${unit} · ${EVALUATION_LABELS[r.evaluation]}${range}`;
}

export function readingTone(r: ServiceReading): Tone {
  return r.evaluation === 'low' || r.evaluation === 'high'
    ? 'warn'
    : r.evaluation === 'in_range'
      ? 'success'
      : 'neutral';
}

/** A task as the report lists it; the report already holds labels, but older codes still read well. */
export function taskText(t: string): string {
  return (
    (MAINTENANCE_TASKS as Record<string, string>)[t] ?? (SERVICE_KINDS as Record<string, string>)[t] ?? t
  );
}

/**
 * Where a service notification opens: the quotation or the report at its shop. Null for any other
 * notification (the inbox and push handlers keep their own routes for those).
 */
export function serviceRoute(kind: string | null, data: Record<string, unknown> | undefined): string | null {
  const s = (k: string) => (typeof data?.[k] === 'string' ? (data[k] as string) : null);
  const linkId = s('linkId');
  const quotationId = s('quotationId');
  const reportId = s('reportId');
  if (!linkId) return null;
  if ((kind === 'service_quotation' || kind === null) && quotationId)
    return `/shops/${linkId}/quotation/${quotationId}`;
  if ((kind === 'service_report' || kind === null) && reportId) return `/shops/${linkId}/report/${reportId}`;
  return null;
}
