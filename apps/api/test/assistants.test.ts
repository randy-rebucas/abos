import { randomUUID } from 'node:crypto';
import { AiError } from '@abos/ai-sdk';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeEmbeddings, FakeLanguage, fakeGateway } from './fake-ai.js';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  roleIdByKey,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 9a: the care and health assistants. Answers cite numbered sources (published knowledge,
 * the business's documents and records, photos, the question); shared rules decide what is shown;
 * threads are private and deleted after their retention; the health assistant proposes, never records.
 */
const language = new FakeLanguage();
const embeddings = new FakeEmbeddings();
const { gateway } = fakeGateway(embeddings, language);

let h: Harness;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn; // no ai.assist
let tech: SignedIn; // technician: ai.assist, health.record
let stock: SignedIn; // inventory manager: ai.proposals.read, no health.record
let other: SignedIn;
let otherTenant: string;
let curator: SignedIn;
let store: string;
let tank: string;
let rubra: string;
let batchId: string;
let careThread: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner, t = tenant) => asTenant(u, t);
const key = () => ({ 'Idempotency-Key': randomUUID() });

async function photo(): Promise<Buffer> {
  return sharp({ create: { width: 900, height: 600, channels: 3, background: '#4080b0' } })
    .jpeg()
    .toBuffer();
}

async function upload(user: SignedIn) {
  return (
    await h
      .http()
      .post(api('/assistant-photos'))
      .set(T(user))
      .set('Content-Type', 'image/jpeg')
      .send(await photo())
      .expect(201)
  ).body as { id: string };
}

const care = (answer: unknown[], extra: Record<string, unknown> = {}) => ({
  answer,
  missingKnowledge: [],
  suggestedQuestions: [],
  ...extra,
});

const health = (extra: Record<string, unknown> = {}) => ({
  summary: 'White spots on several fish.',
  visibleSigns: [{ text: 'White spots on the fins.', sources: ['P1', 'Q1'] }],
  environment: [{ text: 'Temperature is inside the safe range.', sources: ['R3'] }],
  possibilities: [
    { name: 'A skin parasite', likelihood: 'more_likely', reasoning: 'Spots and flashing.', sources: ['Q1', 'P1'] },
    { name: 'Debris on the fins', likelihood: 'less_likely', reasoning: 'Spots could be debris.', sources: ['P1'] },
  ],
  nextObservations: ['Count the spots each morning.', 'Dose the tank with formalin.'],
  escalation: { level: 'none', reason: '' },
  missingInformation: [],
  proposedObservation: {
    symptoms: ['white_spots', 'flashing'],
    severity: 'moderate',
    affectedCount: 4,
    notes: 'Spots mostly on the fins.',
  },
  ...extra,
});

beforeAll(async () => {
  h = await startHarness({}, { aiGateway: gateway });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Assist Shop');
  cashier = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')] });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  stock = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'inventory_manager')],
    allBranches: true,
  });
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Assist Shop');
  curator = await platformStaff(h, 'knowledge');
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;

  const src = await h
    .http()
    .post(api('/platform/knowledge-sources'))
    .set(curator.auth)
    .send({ title: 'Assista guide', publisher: 'Test press', url: 'https://example.test/assista' })
    .expect(201);
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({
      scientificName: 'Assista rubra',
      commonNames: ['Red assista'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 22, max: 26 },
      temperament: 'peaceful',
      citations: ['water_type', 'temperature', 'temperament'].map((fact) => ({ fact, sourceId: src.body.id })),
    })
    .expect(201);
  rubra = created.body.id;
  await h.http().post(api(`/platform/species/${rubra}/publish`)).set(curator.auth).send({}).expect(201);

  tank = (
    await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({ code: 'AS-1', name: 'Display 1', warehouseId: store, waterType: 'freshwater', volumeLiters: 120 })
      .expect(201)
  ).body.id;
  const listing = (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'ASSIST-1', name: 'Red assista', price: 10000, speciesId: rubra })
      .expect(201)
  ).body.id;
  batchId = (
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...T(), ...key() })
      .send({ listingId: listing, warehouseId: store, tankId: tank, quantity: 20, totalCost: 20000 })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api(`/tanks/${tank}/water-tests`))
    .set(T())
    .send({ method: 'liquid_kit', values: [{ parameter: 'temperature', value: 25 }] })
    .expect(201);
  await h
    .http()
    .post(api('/knowledge/documents'))
    .set(T())
    .send({ title: 'Feeding policy', kind: 'policy', body: 'We feed assista flakes twice daily, never more.' })
    .expect(201);
  await h
    .http()
    .post(api('/knowledge/documents'))
    .set(T(other, otherTenant))
    .send({ title: 'Secret recipe', body: 'Other shop: assista zanzibarfeed pellets only.' })
    .expect(201);
});

afterAll(async () => {
  await h?.close();
});

describe('care assistant', () => {
  it('answers from numbered sources and shows only cited, medication-free statements', async () => {
    language.next(
      care(
        [
          { text: 'The published range is 22 to 26 °C.', sources: ['K1'] },
          { text: 'Your tank reads 25 °C, inside that range.', sources: ['K1', 'R2'] },
          { text: 'They grow to 40 cm.', sources: ['K99'] },
          { text: 'Treat with copper if spots appear.', sources: ['K1'] },
        ],
        { suggestedQuestions: ['How often should I feed them?'] },
      ),
    );
    const before = embeddings.calls.length;
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({
        assistant: 'care',
        speciesId: rubra,
        tankId: tank,
        message: 'What temperature do assista need, and how much feed?',
      })
      .expect(201);
    careThread = res.body.id;
    expect(res.body).toMatchObject({
      assistant: 'care',
      title: 'What temperature do assista need, and how much feed?',
      messageCount: 2,
      canReply: true,
      businessDocuments: true,
      context: { tank: { code: 'AS-1' }, species: { scientificName: 'Assista rubra' } },
    });
    const [q, a] = res.body.messages;
    expect(q).toMatchObject({ role: 'user', text: 'What temperature do assista need, and how much feed?' });
    expect(a.role).toBe('assistant');
    expect(a.answer.statements.map((s: { sources: string[] }) => s.sources)).toEqual([['K1'], ['K1', 'R2']]);
    expect(a.answer.removed).toMatchObject({ unsupported: 1, medication: 1 });
    expect(a.answer.notices.join(' ')).toContain('medication');
    // Sources: the species' published document first, then the shop's records, then the question.
    const k1 = a.sources.find((s: { id: string }) => s.id === 'K1');
    expect(k1).toMatchObject({ kind: 'knowledge', scope: 'global', link: { type: 'species', id: rubra } });
    expect(k1.detail).toContain('Assista rubra');
    expect(k1.references[0]).toMatchObject({ title: 'Assista guide' });
    expect(a.sources.find((s: { id: string }) => s.id === 'R1')).toMatchObject({ kind: 'record', title: 'Tank AS-1 · Display 1' });
    expect(a.sources.find((s: { id: string }) => s.id === 'R2').detail).toContain('Temperature: 25 °C (safe range 22–26 °C; in range');
    expect(a.sources.some((s: { title: string }) => s.title === 'Feeding policy')).toBe(true);
    expect(a.sources.at(-1)).toMatchObject({ id: 'Q1', kind: 'question' });
    // The other business's document never reaches the prompt.
    const call = language.calls.at(-1)!;
    const text = (call.content[0] as { text: string }).text;
    expect(call.system).toContain('Answer only from the numbered sources');
    expect(text).toContain('[K1] Knowledge:');
    expect(text).toContain('twice daily');
    expect(text).not.toContain('zanzibarfeed');
    expect(embeddings.calls.length).toBe(before + 1);
    // Both calls are in the request log, with the thread as subject.
    const log = await h.owner.db.execute<{ feature: string; status: string; subject_type: string | null }>(sql`
      select feature, status, subject_type from ai_requests
      where tenant_id = ${tenant}::uuid order by created_at desc limit 2`);
    expect(log.map((l) => l.feature).sort()).toEqual(['care_assistant', 'knowledge_search']);
    expect(log.every((l) => l.status === 'succeeded')).toBe(true);
  });

  it('keeps the thread for follow-ups, with earlier turns as context only', async () => {
    language.next(care([{ text: 'The policy says twice daily.', sources: ['K2', 'Q1'] }]));
    // K2 may or may not exist depending on retrieval: the policy document is found by its words.
    const res = await h
      .http()
      .post(api(`/assistant/conversations/${careThread}/messages`))
      .set(T())
      .send({ message: 'How often should I feed them flakes?' })
      .expect(201);
    expect(res.body.messageCount).toBe(4);
    const text = (language.calls.at(-1)!.content[0] as { text: string }).text;
    expect(text).toContain('Earlier turns (context only, not sources)');
    expect(text).toContain('Person: What temperature do assista need');
    expect(text).toContain('Assistant: The published range is 22 to 26 °C.');
    const last = res.body.messages.at(-1);
    const policy = last.sources.find((s: { title: string }) => s.title === 'Feeding policy');
    expect(policy).toMatchObject({ scope: 'business' });
    if (policy.id === 'K2') expect(last.answer.statements).toHaveLength(1);
  });

  it('keeps threads private to the person, the business and the permission', async () => {
    await h.http().get(api(`/assistant/conversations/${careThread}`)).set(T(tech)).expect(404);
    expect((await h.http().get(api('/assistant/conversations')).set(T(tech)).expect(200)).body.items).toEqual([]);
    await h.http().get(api(`/assistant/conversations/${careThread}`)).set(T(other, otherTenant)).expect(404);
    const mine = await h.http().get(api('/assistant/conversations?assistant=care')).set(T()).expect(200);
    expect(mine.body.items.map((c: { id: string }) => c.id)).toEqual([careThread]);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T(cashier))
      .send({ assistant: 'care', message: 'Hello?' })
      .expect(403);
    await h
      .http()
      .post(api(`/assistant/conversations/${careThread}/messages`))
      .set(T(tech))
      .send({ message: 'Can I see this?' })
      .expect(404);
    // Even the database refuses another member's thread.
    const seen = await h.owner.db.execute(sql`select 1 from ai_messages where conversation_id = ${careThread}::uuid`);
    expect(seen.length).toBe(4);
  });

  it('refuses photos and unknown context', async () => {
    const p = await upload(owner);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'care', message: 'What is this?', photoIds: [p.id] })
      .expect(400);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'care', message: 'About this tank', tankId: randomUUID() })
      .expect(404);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'health', message: 'About a species', speciesId: rubra })
      .expect(400);
  });

  it('logs invalid answers with their cost and keeps nothing else', async () => {
    language.next({ answer: 'not a list' });
    const before = (await h.http().get(api('/assistant/conversations')).set(T()).expect(200)).body.items.length;
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'care', message: 'A question that fails' })
      .expect(502);
    expect(res.body.error.code).toBe('ai_output_invalid');
    const after = (await h.http().get(api('/assistant/conversations')).set(T()).expect(200)).body.items.length;
    expect(after).toBe(before);
    const log = await h.owner.db.execute<{ status: string; cost_micros: string }>(sql`
      select status, cost_micros from ai_requests where tenant_id = ${tenant}::uuid and feature = 'care_assistant'
        and status = 'invalid_output'`);
    expect(log).toHaveLength(1);
    expect(Number(log[0]!.cost_micros)).toBeGreaterThan(0);
    language.next(new AiError('ai_refused', 'Refused.'));
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'care', message: 'A refused question' })
      .expect((r) => expect(r.body.error.code).toBe('ai_refused'));
  });
});

describe('health assistant', () => {
  let thread: string;
  let proposalId: string;
  let photoId: string;

  it('examines photos, signs and records, sets escalation from the records, and proposes an observation', async () => {
    await h
      .http()
      .post(api('/health/observations'))
      .set(T(tech))
      .send({ batchId, symptoms: ['flashing'], severity: 'moderate', affectedCount: 2 })
      .expect(201);
    photoId = (await upload(tech)).id;
    language.next(health());
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T(tech))
      .send({
        assistant: 'health',
        batchId,
        tankId: tank,
        message: 'Four fish have white spots and keep rubbing on rocks.',
        photoIds: [photoId],
      })
      .expect(201);
    thread = res.body.id;
    const call = language.calls.at(-1)!;
    expect(call.system).toContain('You never diagnose and never authorise treatment');
    expect(call.content.filter((c) => c.type === 'image')).toHaveLength(1);
    const [q, a] = res.body.messages;
    expect(q.photos).toHaveLength(1);
    expect(q.photos[0].url).toBeTruthy();
    const ids = a.sources.map((s: { id: string; title: string }) => `${s.id}:${s.title}`);
    expect(ids.filter((s: string) => s.startsWith('R')).slice(0, 3)).toEqual([
      expect.stringMatching(/^R1:Batch /),
      'R2:Tank AS-1 · Display 1',
      'R3:Water in tank AS-1, latest readings',
    ]);
    expect(ids).toContain('P1:Photo 1');
    expect(ids.some((s: string) => s.startsWith('R4:Health observation HO-'))).toBe(true);
    expect(a.answer).toMatchObject({
      kind: 'health',
      // A moderate observation this week: at least "expert", though the model said none.
      escalation: { level: 'expert' },
      removed: { medication: 1 },
    });
    expect(a.answer.escalation.reasons[0]).toContain('moderate');
    expect(a.answer.environment).toHaveLength(1);
    expect(a.answer.nextObservations).toEqual(['Count the spots each morning.']);
    expect(a.answer.notices[0]).toContain('not a diagnosis');
    expect(a.proposal).toMatchObject({ status: 'pending' });
    proposalId = a.proposal.id;
    // The photo is used once (refused before any model call).
    await h
      .http()
      .post(api(`/assistant/conversations/${thread}/messages`))
      .set(T(tech))
      .send({ message: 'Same photo again', photoIds: [photoId] })
      .expect(409);
  });

  it('records the proposed observation only when a person with health.record confirms it', async () => {
    const p = (await h.http().get(api(`/ai/proposals/${proposalId}`)).set(T(tech)).expect(200)).body;
    expect(p).toMatchObject({
      kind: 'health_observation.record',
      status: 'pending',
      canConfirm: true,
      payload: { batchId, tankId: tank, symptoms: ['white_spots', 'flashing'], severity: 'moderate', affectedCount: 4 },
    });
    const before = await h.owner.db.execute(sql`select 1 from health_observations where batch_id = ${batchId}::uuid`);
    expect(before.length).toBe(1);
    // Not visible to a cashier; visible to an inventory manager, who may not record health observations.
    await h.http().post(api(`/ai/proposals/${proposalId}/confirm`)).set(T(cashier)).send({}).expect(404);
    const seen = (await h.http().get(api(`/ai/proposals/${proposalId}`)).set(T(stock)).expect(200)).body;
    expect(seen.canConfirm).toBe(false);
    await h.http().post(api(`/ai/proposals/${proposalId}/confirm`)).set(T(stock)).send({}).expect(403);
    const confirmed = await h
      .http()
      .post(api(`/ai/proposals/${proposalId}/confirm`))
      .set(T(tech))
      .send({ payload: { ...p.payload, affectedCount: 3 }, note: 'Counted again' })
      .expect(200);
    expect(confirmed.body).toMatchObject({ status: 'confirmed', resultType: 'health_observation' });
    const obs = (await h.http().get(api(`/health/observations/${confirmed.body.resultId}`)).set(T(tech)).expect(200))
      .body;
    expect(obs).toMatchObject({ batchId, affectedCount: 3, symptoms: ['white_spots', 'flashing'] });
    const thread1 = (await h.http().get(api(`/assistant/conversations/${thread}`)).set(T(tech)).expect(200)).body;
    expect(thread1.messages[1].proposal).toMatchObject({ id: proposalId, status: 'confirmed' });
  });

  it('is urgent after deaths, whatever the model says', async () => {
    await h
      .http()
      .post(api('/livestock/mortality'))
      .set({ ...T(), ...key() })
      .send({ batchId, quantity: 1, cause: 'disease' })
      .expect(201);
    language.next(health({ proposedObservation: null }));
    const res = await h
      .http()
      .post(api(`/assistant/conversations/${thread}/messages`))
      .set(T(tech))
      .send({ message: 'One died overnight.' })
      .expect(201);
    const a = res.body.messages.at(-1);
    expect(a.answer.escalation.level).toBe('urgent');
    expect(a.answer.escalation.reasons[0]).toContain('died');
    expect(a.proposal).toBeNull();
    expect(a.sources.find((s: { title: string }) => s.title === 'Deaths in the last 30 days').detail).toContain(
      '1 recorded',
    );
  });

  it('keeps messages insert-only and deletes a thread with its photos on request', async () => {
    await expect(
      h.owner.db.execute(sql`update ai_messages set text = 'changed' where conversation_id = ${thread}::uuid`),
    ).rejects.toThrow();
    await h.http().delete(api(`/assistant/conversations/${thread}`)).set(T()).expect(404);
    await h.http().delete(api(`/assistant/conversations/${thread}`)).set(T(tech)).expect(204);
    await h.http().get(api(`/assistant/conversations/${thread}`)).set(T(tech)).expect(404);
    const left = await h.owner.db.execute(sql`select 1 from ai_messages where conversation_id = ${thread}::uuid`);
    expect(left.length).toBe(0);
    const p = await h.owner.db.execute<{ due: boolean }>(
      sql`select expires_at <= now() as due from ai_photos where id = ${photoId}::uuid`,
    );
    expect(p[0]!.due).toBe(true);
    const requests = await h.owner.db.execute(
      sql`select 1 from ai_requests where subject_type = 'ai_conversation' and subject_id = ${thread}::uuid`,
    );
    expect(requests.length).toBeGreaterThan(0);
    const audit = await h.owner.db.execute(
      sql`select 1 from audit_logs where action = 'ai.conversation_deleted' and entity_id = ${thread}::uuid`,
    );
    expect(audit.length).toBe(1);
  });
});

describe('retention', () => {
  it('deletes threads 180 days after their last message', async () => {
    const r = await h.owner.db.execute<{ expires: string; last: string }>(sql`
      select expires_at::text as expires, last_message_at::text as last from ai_conversations where id = ${careThread}::uuid`);
    const days = (new Date(r[0]!.expires).getTime() - new Date(r[0]!.last).getTime()) / 86_400_000;
    expect(days).toBe(180);
    await h.owner.db.execute(
      sql`update ai_conversations set last_message_at = now() - interval '181 days' where id = ${careThread}::uuid`,
    );
    let n = 0;
    do {
      n = Number(
        (await h.owner.db.execute<{ n: number }>(sql`select app_ai_conversations_purge(500) as n`))[0]!.n,
      );
    } while (n === 500);
    const gone = await h.owner.db.execute(sql`select 1 from ai_conversations where id = ${careThread}::uuid`);
    expect(gone.length).toBe(0);
  });
});
