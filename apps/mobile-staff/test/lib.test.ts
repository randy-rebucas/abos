import { SYNC_BATCH_MAX, type TechnicianPack, type WorkRecord } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/lib/client';
import * as box from '../src/lib/outbox';
import {
  buildCompletionRecord,
  checkReading,
  type CompletionDraft,
  draftFromRecord,
  groupJobs,
  parseNumber,
  photoType,
  searchStock,
  startRecord,
  TASK_OPTIONS,
  uuid,
} from '../src/lib/work';

/** Milestone 11a: the staff app's pure helpers (ADR-038). */
const owner = {
  userId: '01a249c7-a76d-7a3d-8393-2b9d7fe04b5d',
  tenantId: '01a249c7-a76d-7a3d-8393-2b9d7fe04b5e',
};
const other = { ...owner, tenantId: '01a249c7-a76d-7a3d-8393-2b9d7fe04b5f' };
const job = '01a249c7-a76d-7a3d-8393-2b9d7fe04b60';
const wh = '01a249c7-a76d-7a3d-8393-2b9d7fe04b61';
const wh2 = '01a249c7-a76d-7a3d-8393-2b9d7fe04b62';
const variant = '01a249c7-a76d-7a3d-8393-2b9d7fe04b63';

function draft(patch: Partial<CompletionDraft> = {}): CompletionDraft {
  return {
    clientUuid: uuid(),
    jobId: job,
    startedAt: '2026-12-06T01:00:00.000Z',
    completedAt: '2026-12-06T02:00:00.000Z',
    summary: ' Cleaned the glass ',
    tasks: ['glass_clean'],
    readings: [],
    materials: [],
    jobWarehouseId: wh,
    ...patch,
  };
}

function completion(): WorkRecord {
  const r = buildCompletionRecord(draft());
  if (!r.ok) throw new Error(r.errors.join());
  return r.record;
}

describe('client UUIDs', () => {
  it('are version 4 UUIDs, different each time', () => {
    const a = uuid();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuid()).not.toBe(a);
  });
});

describe('the API client', () => {
  it('sends the chosen shop as X-Tenant-Id on signed-in requests only', async () => {
    const seen: Record<string, string>[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    let token: string | null = null;
    const c = createApiClient({
      baseUrl: 'http://x',
      fetchFn,
      store: { get: async () => token, set: async (t) => void (token = t) },
      tenant: () => owner.tenantId,
    });
    await c.request('/auth/login', { method: 'POST', body: {}, anonymous: true });
    await c.signedIn({ accessToken: 'a', refreshToken: 'r' });
    await c.request('/technician/jobs');
    expect(seen[0]!['x-tenant-id']).toBeUndefined();
    expect(seen[1]!['x-tenant-id']).toBe(owner.tenantId);
  });
});

describe('the outbox', () => {
  it('adds each client UUID once and keeps records of other shops out of the batch', () => {
    const r = completion();
    let b = box.addRecord([], owner, r);
    b = box.addRecord(b, owner, r);
    expect(b).toHaveLength(1);
    b = box.addRecord(b, other, startRecord(job, '2026-12-06T01:00:00.000Z'));
    expect(box.nextRecordBatch(b, owner).map((i) => i.clientUuid)).toEqual([r.clientUuid]);
  });

  it('sends at most SYNC_BATCH_MAX records, oldest first', () => {
    let b: box.Outbox = [];
    const ids: string[] = [];
    for (let i = 0; i < SYNC_BATCH_MAX + 5; i++) {
      const s = startRecord(job, '2026-12-06T01:00:00.000Z');
      ids.push(s.clientUuid);
      b = box.addRecord(b, owner, s);
    }
    const batch = box.nextRecordBatch(b, owner);
    expect(batch).toHaveLength(SYNC_BATCH_MAX);
    expect(batch.map((i) => i.clientUuid)).toEqual(ids.slice(0, SYNC_BATCH_MAX));
  });

  it('treats applied and duplicate as done, keeps conflicts for the office and rejected for the person', () => {
    const recs = [completion(), completion(), completion(), completion(), completion()];
    let b = recs.reduce<box.Outbox>((acc, r) => box.addRecord(acc, owner, r), []);
    const issue = { id: uuid(), kind: 'job_changed' as const };
    b = box.applySyncResults(b, [
      { clientUuid: recs[0]!.clientUuid, jobId: job, status: 'applied', issues: [], error: null },
      { clientUuid: recs[1]!.clientUuid, jobId: job, status: 'duplicate', issues: [], error: null },
      { clientUuid: recs[2]!.clientUuid, jobId: job, status: 'conflict', issues: [issue], error: null },
      {
        clientUuid: recs[3]!.clientUuid,
        jobId: job,
        status: 'rejected',
        issues: [],
        error: { code: 'validation_failed', message: 'Unknown product' },
      },
    ]);
    expect(b.map((i) => i.status)).toEqual(['done', 'done', 'conflict', 'rejected', 'pending']);
    expect(b[2]!.issues).toEqual([issue]);
    expect(b[3]!.error?.message).toBe('Unknown product');
    expect(box.counts(b, owner)).toEqual({ pending: 1, rejected: 1, conflict: 1 });
    expect(box.unsent(b, owner)).toHaveLength(2);
  });

  it('keeps items pending after a failed attempt, and sends a fixed or retried one again', () => {
    const r = completion();
    let b = box.addRecord([], owner, r);
    b = box.markFailed(b, [r.clientUuid], { code: 'network_error', message: 'offline' });
    expect(b[0]).toMatchObject({ status: 'pending', attempts: 1, error: { code: 'network_error' } });
    expect(box.isTransient('network_error')).toBe(true);
    expect(box.isTransient('validation_failed')).toBe(false);

    b = box.markRejected(b, r.clientUuid, { code: 'validation_failed', message: 'bad' });
    expect(box.nextRecordBatch(b, owner)).toHaveLength(0);
    const fixed = { ...r, summary: 'Fixed' };
    b = box.replaceRecord(b, fixed);
    expect(b[0]).toMatchObject({ status: 'pending', error: null, record: { summary: 'Fixed' } });
    expect(b[0]!.clientUuid).toBe(r.clientUuid);

    b = box.markRejected(b, r.clientUuid, { code: 'invalid_status', message: 'x' });
    b = box.retry(b, r.clientUuid);
    expect(b[0]!.status).toBe('pending');
  });

  it('drops only what the server has not taken, and prunes answered items after a week', () => {
    const r = completion();
    let b = box.addRecord([], owner, r, new Date('2026-12-01T00:00:00Z'));
    b = box.applySyncResults(
      b,
      [{ clientUuid: r.clientUuid, jobId: job, status: 'applied', issues: [], error: null }],
      new Date('2026-12-01T00:00:00Z'),
    );
    expect(box.drop(b, r.clientUuid)).toHaveLength(1);
    const p = box.addRecord(b, owner, completion());
    expect(box.prune(p, new Date('2026-12-06T00:00:00Z'))).toHaveLength(2);
    expect(box.prune(p, new Date('2026-12-09T00:00:00Z'))).toHaveLength(1);
    expect(box.drop(p, p[1]!.clientUuid)).toHaveLength(1);
  });

  it('queues photos, marks them done or refused, and reads the job state', () => {
    const photo = {
      clientUuid: uuid(),
      jobId: job,
      kind: 'before' as const,
      caption: null,
      fileUri: 'file:///p.jpg',
      contentType: 'image/jpeg',
    };
    let b = box.addPhoto([], owner, photo);
    expect(box.pendingPhotos(b, owner)).toHaveLength(1);
    expect(box.pendingPhotos(b, other)).toHaveLength(0);
    b = box.markDone(b, photo.clientUuid);
    expect(box.pendingPhotos(b, owner)).toHaveLength(0);

    const s = startRecord(job, '2026-12-06T01:00:00.000Z');
    b = box.addRecord(b, owner, s);
    expect(box.localJobState(b, owner, job)).toMatchObject({
      started: true,
      completed: false,
      startedAt: s.startedAt,
      photos: 1,
    });
    b = box.addRecord(b, owner, completion());
    expect(box.localJobState(b, owner, job)).toMatchObject({ completed: true, waiting: true });
  });

  it('survives a damaged file', () => {
    expect(box.parseOutbox('{not json')).toEqual([]);
    expect(box.parseOutbox('[{"x":1},{"clientUuid":"a","type":"record"}]')).toHaveLength(1);
    expect(box.parseOutbox(null)).toEqual([]);
  });
});

describe('readings', () => {
  const ranges = [{ parameter: 'ph' as const, min: 6.5, max: 7.5 }];
  it('judges a value live against the pack range', () => {
    expect(checkReading('ph', '7', ranges)).toMatchObject({ value: 7, error: null, evaluation: 'in_range' });
    expect(checkReading('ph', '6,1', ranges)).toMatchObject({ value: 6.1, evaluation: 'low' });
    expect(checkReading('ph', '8', ranges)).toMatchObject({ evaluation: 'high' });
    expect(checkReading('ammonia', '0.5', ranges)).toMatchObject({ evaluation: 'no_reference', range: null });
  });
  it('refuses values outside the possible ones, and text that is not a number', () => {
    expect(checkReading('ph', '15', ranges).error).toMatch(/pH/);
    expect(checkReading('ph', 'abc', ranges).error).toBe('Enter a number');
    expect(checkReading('ph', '7.123', ranges).error).not.toBeNull();
    expect(checkReading('ph', '  ', ranges)).toMatchObject({ value: null, error: null, evaluation: null });
    expect(parseNumber('1e3')).toBeNull();
  });
});

describe('the completion record', () => {
  it('builds a valid record with readings, tasks and materials', () => {
    const r = buildCompletionRecord(
      draft({
        readings: [
          { parameter: 'ph', text: '7.2', method: 'meter' },
          { parameter: 'nitrate', text: '', method: 'meter' },
        ],
        materials: [
          {
            clientUuid: uuid(),
            variantId: variant,
            warehouseId: wh,
            name: 'Filter floss',
            sku: 'FF-1',
            unit: 'pc',
            text: '2',
            billable: true,
          },
          {
            clientUuid: uuid(),
            variantId: variant,
            warehouseId: wh2,
            name: 'Filter floss',
            sku: 'FF-1',
            unit: 'pc',
            text: '0,5',
            billable: false,
          },
        ],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record).toMatchObject({ complete: true, summary: 'Cleaned the glass', tasks: ['glass_clean'] });
    expect(r.record.readings).toEqual([{ parameter: 'ph', value: 7.2, method: 'meter' }]);
    expect(r.record.materials.map((m) => [m.warehouseId, m.quantity, m.billable])).toEqual([
      [null, 2, true],
      [wh2, 0.5, false],
    ]);
  });
  it('lists what to fix', () => {
    const r = buildCompletionRecord(
      draft({
        readings: [{ parameter: 'ph', text: '20', method: 'meter' }],
        materials: [
          {
            clientUuid: uuid(),
            variantId: variant,
            warehouseId: wh,
            name: 'Salt',
            sku: 'S',
            unit: 'kg',
            text: '0',
            billable: true,
          },
        ],
      }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toHaveLength(2);
    const early = buildCompletionRecord(draft({ completedAt: '2026-12-06T00:00:00.000Z' }));
    expect(early.ok).toBe(false);
  });
  it('round-trips through the fix form', () => {
    const rec = completion();
    const d = draftFromRecord(rec, [], wh);
    const again = buildCompletionRecord(d);
    expect(again.ok && again.record).toEqual(rec);
  });
  it('offers maintenance tasks and service kinds once each', () => {
    const keys = TASK_OPTIONS.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('filter_clean');
    expect(keys).toContain('aquascaping');
  });
});

describe('stock and jobs', () => {
  const stock: TechnicianPack['stock'] = [
    {
      warehouseId: wh2,
      variantId: variant,
      sku: 'FF-1',
      name: 'Filter floss',
      unit: 'pc',
      onHand: 3,
      barcodes: [],
    },
    {
      warehouseId: wh,
      variantId: variant,
      sku: 'FF-1',
      name: 'Filter floss',
      unit: 'pc',
      onHand: 5,
      barcodes: [],
    },
    {
      warehouseId: wh,
      variantId: uuid(),
      sku: 'SALT-5',
      name: 'Reef salt',
      unit: 'kg',
      onHand: 9,
      barcodes: ['4800001'],
    },
  ];
  it('finds stock by name, SKU or barcode, the job location first', () => {
    expect(searchStock(stock, 'floss', wh).map((s) => s.warehouseId)).toEqual([wh, wh2]);
    expect(searchStock(stock, 'salt-5', wh)).toHaveLength(1);
    expect(searchStock(stock, '4800001', wh)[0]!.name).toBe('Reef salt');
    expect(searchStock(stock, '480000', wh)).toHaveLength(0);
    expect(searchStock(stock, ' ', wh)).toHaveLength(0);
  });
  it('groups jobs by day in the shop time zone', () => {
    const now = new Date('2026-12-06T03:00:00Z'); // 11:00 in Manila
    const g = groupJobs(
      [
        { scheduledStart: '2026-12-06T20:00:00Z' }, // 04:00 on the 7th in Manila
        { scheduledStart: '2026-12-05T23:00:00Z' }, // 07:00 on the 6th
        { scheduledStart: '2026-12-04T02:00:00Z' },
      ],
      'Asia/Manila',
      now,
    );
    expect(g.overdue).toHaveLength(1);
    expect(g.today.map((j) => j.scheduledStart)).toEqual(['2026-12-05T23:00:00Z']);
    expect(g.upcoming).toHaveLength(1);
  });
  it('accepts only photo types the server takes', () => {
    expect(photoType('image/jpeg', 'x')).toEqual({ contentType: 'image/jpeg', ext: 'jpg' });
    expect(photoType(null, 'file:///a.PNG')).toEqual({ contentType: 'image/png', ext: 'png' });
    expect(photoType('image/heic', 'a.heic')).toBeNull();
  });
});
