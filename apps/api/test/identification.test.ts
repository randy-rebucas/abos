import { randomUUID } from 'node:crypto';
import { AiError } from '@abos/ai-sdk';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeLanguage, fakeGateway } from './fake-ai.js';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  roleIdByKey,
  setPlan,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

const language = new FakeLanguage();
const { gateway } = fakeGateway(undefined, language);

let h: Harness;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn; // no ai.identify
let tech: SignedIn; // technician: identifies, sees only their own
let other: SignedIn;
let otherTenant: string;
let curator: SignedIn;
let store: string;
let tank: string;
let rubra: string;
let marina: string;
let gentle: string;
let ferox: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner, t = tenant) => asTenant(u, t);

/** A camera-sized JPEG with EXIF (a GPS-like comment and camera make) that must not survive. */
async function cameraPhoto(width = 3000, height = 2000, color = '#3070a0'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .jpeg()
    .withMetadata({ exif: { IFD0: { Make: 'TestCam', Copyright: 'GPS 14.5995N 120.9842E' } } })
    .toBuffer();
}

async function upload(user = owner, t = tenant, body?: Buffer, type = 'image/jpeg', status = 201) {
  return h
    .http()
    .post(api('/identification-photos'))
    .set(T(user, t))
    .set('Content-Type', type)
    .send(body ?? (await cameraPhoto()))
    .expect(status);
}

async function species(body: Record<string, unknown>, facts: string[]) {
  const src = await h
    .http()
    .post(api('/platform/knowledge-sources'))
    .set(curator.auth)
    .send({ title: `Guide ${body.scientificName}`, publisher: 'Test press', url: 'https://example.test/g' })
    .expect(201);
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({ ...body, citations: facts.map((fact) => ({ fact, sourceId: src.body.id })) })
    .expect(201);
  await h
    .http()
    .post(api(`/platform/species/${created.body.id}/publish`))
    .set(curator.auth)
    .send({})
    .expect(201);
  return created.body.id as string;
}

const candidate = (scientificName: string, confidence: number, extra: Record<string, unknown> = {}) => ({
  scientificName,
  commonNames: [`${scientificName} (model name)`],
  confidence,
  visibleFeatures: ['Red band along the flank'],
  lookAlikes: [],
  ...extra,
});
const answer = (candidates: unknown[], extra: Record<string, unknown> = {}) => ({
  subject: 'fish',
  imageQuality: 'good',
  candidates,
  limitations: ['Only one side of the fish is visible.'],
  ...extra,
});

beforeAll(async () => {
  h = await startHarness({}, { aiGateway: gateway });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Identify Shop');
  cashier = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')] });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Identify Shop');
  curator = await platformStaff(h, 'knowledge');
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  tank = (
    await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({ code: 'ID-1', name: 'Display 1', warehouseId: store, waterType: 'freshwater' })
      .expect(201)
  ).body.id;
  rubra = await species(
    {
      scientificName: 'Identica rubra',
      commonNames: ['Red identica'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 22, max: 26 },
      temperament: 'peaceful',
    },
    ['water_type', 'temperature', 'temperament'],
  );
  marina = await species(
    {
      scientificName: 'Identica marina',
      commonNames: ['Sea identica'],
      group: 'marine_fish',
      waterType: 'marine',
    },
    ['water_type'],
  );
  gentle = await species(
    {
      scientificName: 'Explana gentilis',
      commonNames: ['Gentle explana'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 22, max: 26 },
      ph: { min: 6, max: 7.5 },
      temperament: 'peaceful',
      diet: 'omnivore',
      adultSizeCm: 3,
    },
    ['water_type', 'temperature', 'ph', 'temperament', 'diet', 'adult_size'],
  );
  ferox = await species(
    {
      scientificName: 'Explana ferox',
      commonNames: ['Fierce explana'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 24, max: 28 },
      ph: { min: 6.5, max: 8 },
      temperament: 'aggressive',
      diet: 'carnivore',
      adultSizeCm: 30,
    },
    ['water_type', 'temperature', 'ph', 'temperament', 'diet', 'adult_size'],
  );
});
afterAll(async () => {
  await h.close();
});

describe('identification photos', () => {
  it('re-encodes a photo without metadata, scaled to fit, under the tenant prefix', async () => {
    const res = await upload();
    expect(res.body).toMatchObject({ width: 1568, height: 1045, deleted: false });
    const hours = (new Date(res.body.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23);
    expect(hours).toBeLessThan(25);
    const row = await h.owner.db.execute<{ storage_key: string }>(
      sql`select storage_key from ai_photos where id = ${res.body.id}`,
    );
    expect(row[0]!.storage_key.startsWith(`tenants/${tenant}/ai-photos/`)).toBe(true);
    const stored = Buffer.from(await (await fetch(res.body.url)).arrayBuffer());
    const meta = await sharp(stored).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
    expect(stored.includes(Buffer.from('TestCam'))).toBe(false);
    expect(stored.includes(Buffer.from('14.5995N'))).toBe(false);
  });

  it('refuses files that are not photos, tiny photos, a wrong type and people without ai.identify', async () => {
    await upload(owner, tenant, Buffer.from('not an image at all'), 'image/jpeg', 400);
    await upload(owner, tenant, await cameraPhoto(120, 90), 'image/jpeg', 400);
    await upload(owner, tenant, await cameraPhoto(), 'image/png', 400);
    await upload(cashier, tenant, undefined, 'image/jpeg', 403);
  });

  it('needs the plan feature', async () => {
    const u = await signUp(h, 'starter');
    const t = await createTenant(h, u, 'Starter Identify');
    await setPlan(h, t, 'starter');
    const res = await upload(u, t, undefined, 'image/jpeg', 403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
  });
});

describe('identifying species', () => {
  let first: string;

  it('ranks candidates, attaches published knowledge and keeps unknown species unknown', async () => {
    const photo = (await upload()).body.id;
    language.next(
      answer([
        candidate('identica  RUBRA', 0.55, {
          lookAlikes: [
            {
              scientificName: 'Identica marina',
              commonName: null,
              howToTell: 'The marine one has a longer snout.',
            },
          ],
        }),
        candidate('Imaginaria nova', 0.3),
      ]),
    );
    const res = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo], tankId: tank, origin: 'Supplier in Laguna', notes: 'Arrived today' })
      .expect(201);
    first = res.body.id;
    expect(res.body).toMatchObject({
      status: 'uncertain',
      waterType: 'freshwater',
      tank: { id: tank, name: 'Display 1' },
      origin: 'Supplier in Laguna',
      calibrationAdjusted: false,
      removedHealthNotes: 0,
      feedback: null,
    });
    const [a, b] = res.body.candidates;
    expect(a).toMatchObject({
      rank: 1,
      scientificName: 'Identica rubra',
      commonNames: ['Red identica'],
      confidence: 0.55,
      confidenceBand: 'medium',
      warnings: [],
      knowledge: { id: rubra, temperature: { min: 22, max: 26 }, temperament: 'peaceful' },
    });
    expect(a.knowledge.citations.map((c: { fact: string }) => c.fact).sort()).toEqual([
      'temperament',
      'temperature',
      'water_type',
    ]);
    expect(a.lookAlikes).toEqual([
      {
        scientificName: 'Identica marina',
        commonName: null,
        howToTell: 'The marine one has a longer snout.',
        speciesId: marina,
      },
    ]);
    expect(b).toMatchObject({
      rank: 2,
      scientificName: 'Imaginaria nova',
      knowledge: null,
      confidenceBand: 'low',
    });
    expect(res.body.limitations[0]).toMatch(/estimate from photos/);
    expect(res.body.limitations.join(' ')).toMatch(/Several species look alike/);
    expect(res.body.photos).toHaveLength(1);
    const days = (new Date(res.body.photos[0].expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);

    // The model saw the photo (re-encoded) and the context, and the call is in the request log.
    const call = language.calls.at(-1)!;
    const image = call.content.find((c) => c.type === 'image');
    expect(image && image.type === 'image' && image.data.includes(Buffer.from('TestCam'))).toBe(false);
    expect(call.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Supplier in Laguna'),
    });
    expect(call.model).toBe('claude-opus-5-5');
    const log = await h.owner.db.execute<{
      status: string;
      images: number;
      subject_id: string;
      feature: string;
    }>(sql`select status, images, subject_id, feature from ai_requests where id = ${res.body.aiRequestId}`);
    expect(log[0]).toMatchObject({
      status: 'succeeded',
      images: 1,
      subject_id: first,
      feature: 'identification',
    });
    const audit = await h.owner.db.execute(
      sql`select 1 from audit_logs where tenant_id = ${tenant} and action = 'ai.identification_created' and entity_id = ${first}`,
    );
    expect(audit.length).toBe(1);

    // A photo is used once.
    const again = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(409);
    expect(again.body.error.code).toBe('photo_unavailable');
  });

  it('calls a clear leader likely, warns about the water type, and scales confidences above 1', async () => {
    const photos = [(await upload()).body.id, (await upload()).body.id];
    language.next(answer([candidate('Identica marina', 0.9), candidate('Identica rubra', 0.3)]));
    const res = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: photos, waterType: 'freshwater' })
      .expect(201);
    expect(res.body.calibrationAdjusted).toBe(true);
    expect(res.body.candidates[0]).toMatchObject({ scientificName: 'Identica marina', confidence: 0.75 });
    expect(res.body.status).toBe('likely'); // 0.75, clear of the next (0.25) by 0.5
    expect(res.body.candidates[0].warnings[0]).toMatch(/marine; the photos were described as freshwater/);
    expect(language.calls.at(-1)!.content.filter((c) => c.type === 'image')).toHaveLength(2);

    const solo = (await upload()).body.id;
    language.next(answer([candidate('Identica rubra', 0.92)]));
    const likely = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [solo] })
      .expect(201);
    expect(likely.body).toMatchObject({ status: 'likely' });
    expect(likely.body.candidates[0].confidenceBand).toBe('high');
  });

  it('leaves out model text about health or medication', async () => {
    const photo = (await upload()).body.id;
    language.next(
      answer(
        [
          candidate('Identica rubra', 0.6, {
            visibleFeatures: ['Red band along the flank', 'White spots that look like ich'],
          }),
        ],
        { limitations: ['Treat with 2 ml of medication per 10 litres.', 'The tail is out of frame.'] },
      ),
    );
    const res = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(201);
    expect(res.body.removedHealthNotes).toBe(2);
    expect(res.body.candidates[0].visibleFeatures).toEqual(['Red band along the flank']);
    const text = res.body.limitations.join(' ');
    expect(text).not.toMatch(/medication|ml/);
    expect(text).toMatch(/The tail is out of frame/);
    expect(text).toMatch(/does not assess health/);
  });

  it('shows no candidate when there is no aquatic life in the photo', async () => {
    const photo = (await upload()).body.id;
    language.next(
      answer([candidate('Identica rubra', 0.2)], { subject: 'not_aquatic_life', imageQuality: 'poor' }),
    );
    const res = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'not_identified', candidates: [], subject: 'not_aquatic_life' });
  });

  it('logs an invalid answer with its cost, shows nothing, and leaves the photo usable', async () => {
    const photo = (await upload()).body.id;
    language.next({ subject: 'fish', candidates: 'not a list' });
    const res = await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(502);
    expect(res.body.error.code).toBe('ai_output_invalid');
    const log = await h.owner.db.execute<{ status: string; cost_micros: string }>(sql`
      select status, cost_micros from ai_requests where tenant_id = ${tenant} and feature = 'identification'
      order by created_at desc limit 1`);
    expect(log[0]!.status).toBe('invalid_output');
    expect(Number(log[0]!.cost_micros)).toBeGreaterThan(0);

    language.next(new AiError('ai_refused', 'declined'));
    await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(422);

    language.next(answer([candidate('Identica rubra', 0.5)]));
    await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [photo] })
      .expect(201);
  });

  it('keeps people to their own photos and identifications, and businesses apart', async () => {
    const mine = (await upload()).body.id;
    await h
      .http()
      .post(api('/species/identify'))
      .set(T(tech))
      .send({ photoIds: [mine] })
      .expect(404);
    await h
      .http()
      .post(api('/species/identify'))
      .set(T(other, otherTenant))
      .send({ photoIds: [mine] })
      .expect(404);
    await h
      .http()
      .get(api(`/identifications/${first}`))
      .set(T(tech))
      .expect(404);
    await h
      .http()
      .get(api(`/identifications/${first}`))
      .set(T(other, otherTenant))
      .expect(404);
    await h.http().get(api('/identifications')).set(T(cashier)).expect(403);

    const techPhoto = (await upload(tech)).body.id;
    language.next(answer([candidate('Identica rubra', 0.8)]));
    const techId = (
      await h
        .http()
        .post(api('/species/identify'))
        .set(T(tech))
        .send({ photoIds: [techPhoto] })
        .expect(201)
    ).body.id;
    const own = await h.http().get(api('/identifications')).set(T(tech)).expect(200);
    expect(own.body.items.map((i: { id: string }) => i.id)).toEqual([techId]);
    expect(own.body.items[0]).toMatchObject({
      topScientificName: 'Identica rubra',
      topCommonName: 'Red identica',
      topConfidence: 0.8,
      photos: 1,
    });
    await h.http().get(api('/identifications')).query({ scope: 'all' }).set(T(tech)).expect(403);
    const all = await h
      .http()
      .get(api('/identifications'))
      .query({ scope: 'all', limit: 2 })
      .set(T())
      .expect(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items[0].id).toBe(techId);
    const next = await h
      .http()
      .get(api('/identifications'))
      .query({ scope: 'all', limit: 2, cursor: all.body.nextCursor })
      .set(T())
      .expect(200);
    expect(next.body.items.map((i: { id: string }) => i.id)).not.toContain(techId);
    const detail = await h
      .http()
      .get(api(`/identifications/${techId}`))
      .set(T())
      .expect(200);
    expect(detail.body.photos[0].url).toContain('X-Amz-Signature');
  });

  it('keeps identifications insert-only', async () => {
    await expect(
      h.owner.db.execute(sql`update ai_identifications set status = 'likely' where id = ${first}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from ai_identifications where id = ${first}`),
    ).rejects.toThrow();
  });

  it('takes feedback on the answer through the request log', async () => {
    const detail = await h
      .http()
      .get(api(`/identifications/${first}`))
      .set(T())
      .expect(200);
    await h
      .http()
      .post(api(`/ai/requests/${detail.body.aiRequestId}/feedback`))
      .set(T())
      .send({ rating: 'not_helpful', comment: 'It was a different species.' })
      .expect(201);
    const again = await h
      .http()
      .get(api(`/identifications/${first}`))
      .set(T())
      .expect(200);
    expect(again.body.feedback).toBe('not_helpful');
  });
});

describe('batch photos and retention', () => {
  let batch: string;
  let identification: string;
  let usedPhoto: string;

  beforeAll(async () => {
    const listing = await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({
        code: 'ID-RUBRA',
        name: 'Red identica',
        group: 'freshwater_fish',
        price: 2500,
        speciesId: rubra,
      })
      .expect(201);
    batch = (
      await h
        .http()
        .post(api('/livestock/batches'))
        .set({ ...T(), 'Idempotency-Key': randomUUID() })
        .send({ warehouseId: store, listingId: listing.body.id, quantity: 10, totalCost: 10000 })
        .expect(201)
    ).body.id;
    usedPhoto = (await upload()).body.id;
    language.next(answer([candidate('Identica rubra', 0.9)]));
    identification = (
      await h
        .http()
        .post(api('/species/identify'))
        .set(T())
        .send({ photoIds: [usedPhoto] })
        .expect(201)
    ).body.id;
  });

  it('keeps a copy of an identification photo in the batch, and takes direct uploads', async () => {
    const kept = await h
      .http()
      .post(api(`/livestock/batches/${batch}/photos/from-identification`))
      .set(T())
      .send({ photoId: usedPhoto, caption: 'On arrival' })
      .expect(201);
    expect(kept.body).toMatchObject({
      source: 'identification',
      identificationId: identification,
      caption: 'On arrival',
    });
    const direct = await h
      .http()
      .post(api(`/livestock/batches/${batch}/photos`))
      .query({ caption: 'Week two' })
      .set(T())
      .set('Content-Type', 'image/jpeg')
      .send(await cameraPhoto(800, 600))
      .expect(201);
    expect(direct.body).toMatchObject({ source: 'upload', width: 800, height: 600, caption: 'Week two' });
    const list = await h
      .http()
      .get(api(`/livestock/batches/${batch}/photos`))
      .set(T(tech))
      .expect(200);
    expect(list.body.items.map((p: { id: string }) => p.id)).toEqual([direct.body.id, kept.body.id]);

    // An unused photo cannot be kept; nor can another business see or add to the batch.
    const unused = (await upload()).body.id;
    await h
      .http()
      .post(api(`/livestock/batches/${batch}/photos/from-identification`))
      .set(T())
      .send({ photoId: unused })
      .expect(404);
    await h
      .http()
      .get(api(`/livestock/batches/${batch}/photos`))
      .set(T(other, otherTenant))
      .expect(404);
    await h
      .http()
      .post(api(`/livestock/batches/${batch}/photos`))
      .set(T(tech))
      .set('Content-Type', 'image/jpeg')
      .send(await cameraPhoto(800, 600))
      .expect(403);

    await h
      .http()
      .delete(api(`/livestock-photos/${direct.body.id}`))
      .set(T(tech))
      .expect(403);
    await h
      .http()
      .delete(api(`/livestock-photos/${direct.body.id}`))
      .set(T())
      .expect(204);
    expect((await fetch(direct.body.url)).status).toBe(404);
  });

  it('deletes photos after their time, and the identification keeps its result', async () => {
    const unused = (await upload()).body.id;
    await h.owner.db.execute(sql`
      update ai_photos set expires_at = now() - interval '1 minute' where id in (${usedPhoto}, ${unused})`);
    const claimed = await h.owner.db.execute<{ id: string }>(sql`select id from app_ai_photos_claim(500)`);
    expect(claimed.map((c) => c.id)).toEqual(expect.arrayContaining([usedPhoto, unused]));
    const detail = await h
      .http()
      .get(api(`/identifications/${identification}`))
      .set(T())
      .expect(200);
    expect(detail.body.photos[0]).toMatchObject({ id: usedPhoto, deleted: true, url: null });
    expect(detail.body.candidates[0].scientificName).toBe('Identica rubra');
    await h
      .http()
      .post(api(`/livestock/batches/${batch}/photos/from-identification`))
      .set(T())
      .send({ photoId: usedPhoto })
      .expect(409);
    await h
      .http()
      .post(api('/species/identify'))
      .set(T())
      .send({ photoIds: [unused] })
      .expect(409);
    // The batch's own copy stays.
    const list = await h
      .http()
      .get(api(`/livestock/batches/${batch}/photos`))
      .set(T())
      .expect(200);
    expect(list.body.items).toHaveLength(1);
  });

  it('lets the application role link a photo once and change nothing else', async () => {
    const err = (await h.owner.db
      .execute(sql`update ai_photos set identification_id = null where id = ${usedPhoto}`)
      .catch((e: unknown) => e)) as { cause?: { message?: string } };
    expect(err.cause?.message).toBe('photo_unavailable');
    await expect(h.owner.db.execute(sql`delete from ai_photos where id = ${usedPhoto}`)).rejects.toThrow();
  });
});

describe('compatibility explanations', () => {
  const items = () => [
    { speciesId: gentle, quantity: 6 },
    { speciesId: ferox, quantity: 1 },
  ];

  async function refs() {
    const res = await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T())
      .send({ items: items() })
      .expect(200);
    const checks: { id: string; status: string }[] = [];
    let n = 0;
    for (const p of res.body.pairs)
      for (const c of p.checks) checks.push({ id: `C${++n}`, status: c.status });
    for (const s of res.body.subjectChecks)
      for (const c of s.checks) checks.push({ id: `C${++n}`, status: c.status });
    return { verdict: res.body.verdict as string, checks };
  }

  it('words the rules’ verdict, citing the checks it explains', async () => {
    const { verdict, checks } = await refs();
    expect(verdict).toBe('not_recommended');
    const conflicts = checks.filter((c) => c.status === 'conflict').map((c) => c.id);
    expect(conflicts.length).toBeGreaterThan(0);
    language.next({
      verdict,
      summary: 'These two should not share a tank.',
      points: [
        {
          text: 'The fierce one is aggressive and much larger, and may eat the small one.',
          checks: conflicts,
        },
      ],
      missingKnowledge: [],
    });
    const res = await h
      .http()
      .post(api('/livestock/compatibility/explain'))
      .set(T())
      .send({ items: items() })
      .expect(200);
    expect(res.body.result.verdict).toBe('not_recommended');
    expect(res.body.explanation).toMatchObject({
      summary: 'These two should not share a tank.',
      model: 'claude-opus-5-5',
    });
    expect(res.body.explanation.points[0].checks.map((c: { id: string }) => c.id)).toEqual(conflicts);
    expect(res.body.explanation.points[0].checks[0]).toMatchObject({ status: 'conflict' });
    const prompt = language.calls.at(-1)!.content[0]!;
    expect(prompt.type === 'text' ? prompt.text : '').toContain('"verdict": "not_recommended"');
    const log = await h.owner.db.execute<{ status: string }>(
      sql`select status from ai_requests where id = ${res.body.explanation.aiRequestId}`,
    );
    expect(log[0]!.status).toBe('succeeded');
  });

  it('refuses an explanation that changes the verdict, hides a conflict, cites a missing check or mentions medication', async () => {
    const { verdict, checks } = await refs();
    const conflicts = checks.filter((c) => c.status === 'conflict').map((c) => c.id);
    const ok = {
      verdict,
      summary: 'No.',
      points: [{ text: 'Too different.', checks: conflicts }],
      missingKnowledge: [],
    };
    const bad = [
      { ...ok, verdict: 'compatible' },
      { ...ok, points: [{ text: 'Too different.', checks: [checks.find((c) => c.status === 'ok')!.id] }] },
      { ...ok, points: [{ text: 'Too different.', checks: [...conflicts, 'C999'] }] },
      { ...ok, summary: 'Keep a dose of antibiotic ready.' },
    ];
    const before = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from ai_requests where tenant_id = ${tenant} and feature = 'compatibility_explanation'
        and status = 'invalid_output'`);
    for (const b of bad) {
      language.next(b);
      const res = await h
        .http()
        .post(api('/livestock/compatibility/explain'))
        .set(T())
        .send({ items: items() })
        .expect(502);
      expect(res.body.error.code).toBe('ai_output_invalid');
    }
    const after = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from ai_requests where tenant_id = ${tenant} and feature = 'compatibility_explanation'
        and status = 'invalid_output'`);
    expect(after[0]!.n - before[0]!.n).toBe(bad.length);
  });

  it('needs a permission to read livestock, and respects the business switch', async () => {
    await h
      .http()
      .post(api('/livestock/compatibility/explain'))
      .set(T(cashier))
      .send({ items: items() })
      .expect(403);
    await h.http().patch(api('/ai/settings')).set(T()).send({ enabled: false }).expect(200);
    const res = await h
      .http()
      .post(api('/livestock/compatibility/explain'))
      .set(T())
      .send({ items: items() })
      .expect(403);
    expect(res.body.error.code).toBe('ai_disabled');
    // The rules alone still answer.
    await h.http().post(api('/livestock/compatibility')).set(T()).send({ items: items() }).expect(200);
    await h.http().patch(api('/ai/settings')).set(T()).send({ enabled: true }).expect(200);
  });
});
