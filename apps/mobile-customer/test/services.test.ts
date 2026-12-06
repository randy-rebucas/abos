import { type MyQuotation, type MyServices } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildServiceRequest,
  findQuotation,
  formatQuantity,
  quotationStatusText,
  quotationTone,
  readingLine,
  readingTone,
  requestTone,
  serviceRoute,
  taskText,
  waitingQuotations,
} from '../src/lib/services';

/** Milestone 11a: aquarium services in the customer app. */
const quotation = (id: string, status: MyQuotation['status']): MyQuotation => ({
  id,
  number: `Q-${id}`,
  status,
  validUntil: '2026-12-20',
  notes: null,
  lines: [{ description: 'Cleaning', quantity: 1, unitPrice: 150000, amount: 150000 }],
  total: 150000,
  currency: 'PHP',
  sentAt: '2026-12-06T01:00:00.000Z',
  decidedAt: null,
});
const services: MyServices = {
  requests: [
    {
      id: 'r1',
      number: 'SR-1',
      kind: 'maintenance',
      description: 'Green glass',
      status: 'quoted',
      createdAt: '2026-12-05T01:00:00.000Z',
      quotations: [quotation('a', 'sent'), quotation('b', 'declined')],
      jobs: [],
    },
    {
      id: 'r2',
      number: 'SR-2',
      kind: 'equipment_repair',
      description: 'Noisy filter',
      status: 'quoted',
      createdAt: '2026-12-06T01:00:00.000Z',
      quotations: [quotation('c', 'sent')],
      jobs: [],
    },
  ],
  reports: [],
  upcoming: [],
};

describe('statuses', () => {
  it('asks for an answer on a sent quotation and quietens closed ones', () => {
    expect(quotationStatusText('sent')).toBe('Waiting for your answer');
    expect(quotationTone('sent')).toBe('warn');
    expect(quotationTone('approved')).toBe('success');
    expect(quotationTone('expired')).toBe('neutral');
    expect(requestTone('completed')).toBe('success');
    expect(requestTone('cancelled')).toBe('neutral');
  });
});

describe('quotations', () => {
  it('finds a quotation with its request, or nothing', () => {
    expect(findQuotation(services, 'b')?.request.id).toBe('r1');
    expect(findQuotation(services, 'b')?.quotation.status).toBe('declined');
    expect(findQuotation(services, 'zzz')).toBeNull();
  });
  it('lists only quotations waiting for an answer, newest request first', () => {
    expect(waitingQuotations(services).map((w) => w.quotation.id)).toEqual(['c', 'a']);
  });
  it('shows quantities without trailing zeros', () => {
    expect(formatQuantity(1)).toBe('1');
    expect(formatQuantity(1.5)).toBe('1.5');
    expect(formatQuantity(0.333)).toBe('0.333');
  });
});

describe('the request form', () => {
  const base = {
    kind: 'maintenance' as const,
    description: 'Clean it',
    sharedAquariumId: null,
    preferredFrom: '',
    preferredTo: '',
  };
  it('needs a description', () => {
    expect(buildServiceRequest({ ...base, description: '   ' }).ok).toBe(false);
    expect(buildServiceRequest({ ...base, description: 'x'.repeat(2001) }).ok).toBe(false);
  });
  it('takes optional dates the right way round', () => {
    const ok = buildServiceRequest({ ...base, preferredFrom: '2026-12-10', preferredTo: '2026-12-12' });
    expect(ok).toEqual({
      ok: true,
      value: {
        kind: 'maintenance',
        description: 'Clean it',
        sharedAquariumId: null,
        preferredFrom: '2026-12-10',
        preferredTo: '2026-12-12',
      },
    });
    expect(buildServiceRequest({ ...base, preferredFrom: '2026-12-12', preferredTo: '2026-12-10' }).ok).toBe(
      false,
    );
    expect(buildServiceRequest({ ...base, preferredFrom: '12/10/2026' }).ok).toBe(false);
    const none = buildServiceRequest(base);
    expect(none.ok && none.value.preferredFrom).toBe(null);
  });
});

describe('report readings', () => {
  it('says the value, its evaluation and the reference range, and nothing more', () => {
    const r = {
      parameter: 'ammonia' as const,
      name: 'Ammonia',
      unit: 'ppm',
      value: 0.5,
      method: 'liquid_kit' as const,
      evaluation: 'high' as const,
      range: { min: 0, max: 0.25 },
    };
    const line = readingLine(r);
    expect(line).toContain('Ammonia: 0.5 ppm');
    expect(line).toContain('(reference 0–0.25)');
    expect(readingTone(r)).toBe('warn');
    const noRef = { ...r, evaluation: 'no_reference' as const, range: null };
    expect(readingLine(noRef)).not.toContain('reference 0');
    expect(readingTone(noRef)).toBe('neutral');
  });
  it('words tasks it knows and keeps the rest', () => {
    expect(taskText('Something custom')).toBe('Something custom');
  });
});

describe('notification routes', () => {
  it('opens the quotation or the report at its shop', () => {
    expect(serviceRoute('service_quotation', { linkId: 'L', quotationId: 'Q' })).toBe('/shops/L/quotation/Q');
    expect(serviceRoute('service_report', { linkId: 'L', reportId: 'R' })).toBe('/shops/L/report/R');
    expect(serviceRoute(null, { linkId: 'L', reportId: 'R' })).toBe('/shops/L/report/R');
  });
  it('leaves other notifications and missing keys to their own routes', () => {
    expect(serviceRoute('reminder', { linkId: 'L', quotationId: 'Q' })).toBeNull();
    expect(serviceRoute('service_quotation', { quotationId: 'Q' })).toBeNull();
    expect(serviceRoute('service_report', { linkId: 'L', quotationId: 'Q' })).toBeNull();
    expect(serviceRoute(null, undefined)).toBeNull();
  });
});
