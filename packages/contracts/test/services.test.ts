import { describe, expect, it } from 'vitest';
import {
  contractVisitDates,
  createContractRequest,
  effectiveQuotationStatus,
  saleLineInput,
  serviceLineAmount,
  serviceTotal,
  updateContractRequest,
  updateQuotationRequest,
  updateServiceAquariumRequest,
  workRecord,
} from '../src/index.js';

/** Milestone 11a: aquarium services (ADR-038). */
const id = '01a249c7-a76d-7a3d-8393-2b9d7fe04b5d';

describe('service money', () => {
  it('prices lines in thousandths of a unit, rounded half up, in minor units', () => {
    expect(serviceLineAmount(1, 150000)).toBe(150000);
    expect(serviceLineAmount(0.333, 1001)).toBe(333);
    expect(
      serviceTotal([
        { quantity: 2, unitPrice: 20000 },
        { quantity: 1.5, unitPrice: 999 },
      ]),
    ).toBe(41499);
  });
});

describe('quotation status', () => {
  it('shows a sent quotation past its date as expired, and nothing else', () => {
    expect(effectiveQuotationStatus('sent', '2026-12-05', '2026-12-06')).toBe('expired');
    expect(effectiveQuotationStatus('sent', '2026-12-06', '2026-12-06')).toBe('sent');
    expect(effectiveQuotationStatus('approved', '2026-12-01', '2026-12-06')).toBe('approved');
  });
});

describe('contract visits', () => {
  const c = { startsOn: '2026-12-01', endsOn: null, intervalDays: 7 };
  it('counts visits from the start, never before it, up to the horizon', () => {
    expect(contractVisitDates(c, '2026-12-06', '2026-12-20')).toEqual(['2026-12-08', '2026-12-15']);
    expect(contractVisitDates(c, '2026-11-01', '2026-12-08')).toEqual(['2026-12-01', '2026-12-08']);
  });
  it('stops at the end date', () => {
    expect(contractVisitDates({ ...c, endsOn: '2026-12-10' }, '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-01',
      '2026-12-08',
    ]);
  });
  it('needs a fee and its item for monthly billing, and an end after the start', () => {
    const base = {
      customerId: id,
      aquariumId: id,
      branchId: id,
      title: 'Upkeep',
      intervalDays: 14,
      visitTime: '09:00',
      startsOn: '2026-12-01',
    };
    expect(createContractRequest.safeParse({ ...base, billing: 'monthly' }).success).toBe(false);
    expect(
      createContractRequest.safeParse({ ...base, billing: 'monthly', monthlyFee: 1, feeVariantId: id })
        .success,
    ).toBe(true);
    expect(
      createContractRequest.safeParse({ ...base, billing: 'per_visit', endsOn: '2026-11-30' }).success,
    ).toBe(false);
    expect(
      createContractRequest.safeParse({ ...base, billing: 'per_visit', visitTime: '9:00' }).success,
    ).toBe(false);
  });
});

describe('changes leave out what they do not name', () => {
  it('applies no defaults to PATCH bodies', () => {
    expect(updateContractRequest.parse({ status: 'paused' })).toEqual({ status: 'paused' });
    expect(updateServiceAquariumRequest.parse({ name: 'Den' })).toEqual({ name: 'Den' });
    expect(updateQuotationRequest.parse({ notes: 'x' })).toEqual({ notes: 'x' });
    expect(updateQuotationRequest.safeParse({}).success).toBe(false);
  });
});

describe('work records', () => {
  const base = { clientUuid: id, jobId: id, startedAt: '2026-12-06T01:00:00.000Z' };
  it('starts a job without work, and completes it with a finishing time', () => {
    expect(workRecord.safeParse({ ...base, complete: false }).success).toBe(true);
    expect(workRecord.safeParse({ ...base, complete: true }).success).toBe(false);
    expect(
      workRecord.safeParse({ ...base, complete: true, completedAt: '2026-12-06T00:00:00.000Z' }).success,
    ).toBe(false);
  });
  it('sends readings and materials only with the completed job, each parameter once', () => {
    const reading = { parameter: 'ph', value: 7, method: 'meter' };
    expect(workRecord.safeParse({ ...base, complete: false, readings: [reading] }).success).toBe(false);
    const done = { ...base, complete: true, completedAt: '2026-12-06T02:00:00.000Z' };
    expect(workRecord.safeParse({ ...done, readings: [reading, reading] }).success).toBe(false);
    expect(workRecord.safeParse({ ...done, readings: [{ ...reading, value: 7.123 }] }).success).toBe(false);
    expect(workRecord.safeParse({ ...done, readings: [reading] }).success).toBe(true);
  });
});

describe('a till line', () => {
  it('names exactly one of a product, livestock or a service bill line, and a bill line takes no lot', () => {
    expect(saleLineInput.safeParse({ serviceBillLineId: id, quantity: 1 }).success).toBe(true);
    expect(saleLineInput.safeParse({ serviceBillLineId: id, variantId: id, quantity: 1 }).success).toBe(
      false,
    );
    expect(saleLineInput.safeParse({ serviceBillLineId: id, lotId: id, quantity: 1 }).success).toBe(false);
  });
});
