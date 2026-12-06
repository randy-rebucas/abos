import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProposalsService } from '../src/ai/proposals.js';
import type { AppRequest } from '../src/common/request.js';
import { TenantScope } from '../src/common/tenant-scope.js';
import { fakeGateway, vectorFor } from './fake-ai.js';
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

const { gateway, embeddings } = fakeGateway();

let h: Harness;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn; // no knowledge, AI log or livestock access
let tech: SignedIn; // technician: searches knowledge, sees only their own AI requests
let buyer: SignedIn; // inventory manager: reads proposals, may confirm purchase orders
let other: SignedIn;
let otherTenant: string;
let curator: SignedIn;
let admin: SignedIn;
let warehouse: string;
let supplier: string;
let variant: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner, t = tenant) => asTenant(u, t);

beforeAll(async () => {
  h = await startHarness({}, { aiGateway: gateway });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'AI Shop');
  cashier = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')] });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  buyer = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'inventory_manager')],
    allBranches: true,
  });
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other AI Shop');
  curator = await platformStaff(h, 'knowledge');
  admin = await platformStaff(h, 'platform_admin');
  warehouse = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  supplier = (
    await h
      .http()
      .post(api('/suppliers'))
      .set(T())
      .send({ code: 'reef-sup', name: 'Reef Supply' })
      .expect(201)
  ).body.id;
  variant = (
    await h
      .http()
      .post(api('/products'))
      .set(T())
      .send({ name: 'Marine salt', variants: [{ sku: 'AI-SALT', price: 120000 }] })
      .expect(201)
  ).body.variants[0].id;
});
afterAll(async () => {
  await h.close();
});

/** Stands in for the worker: embeds a tenant's (or global) chunks with the fake provider. */
async function embedAll() {
  const rows = await h.owner.db.execute<{ id: string; content: string }>(
    sql`select id, content from knowledge_chunks where embedding is null`,
  );
  for (const r of rows) {
    await h.owner.db.execute(sql`
      update knowledge_chunks set embedding = ${`[${vectorFor(r.content).join(',')}]`}::vector,
        embedding_model = 'voyage-3.5' where id = ${r.id}::uuid`);
  }
}

async function search(q: string, user = owner, t = tenant, scope = 'all') {
  return (await h.http().get(api('/knowledge/search')).query({ q, scope }).set(T(user, t)).expect(200))
    .body as {
    hits: {
      documentTitle: string;
      scope: string;
      matchedBy: string;
      sourceType: string;
      sources: unknown[];
    }[];
    semantic: boolean;
    semanticNote: string | null;
  };
}

describe('AI credits and settings', () => {
  it('shows the month’s credits from the plan and which providers are set up', async () => {
    const res = await h.http().get(api('/ai/usage')).set(T()).expect(200);
    expect(res.body).toMatchObject({
      enabled: true,
      creditsUsed: 0,
      creditLimit: 10000, // Business trial
      creditsLeft: 10000,
      providers: { language: false, embeddings: true },
      byFeature: [],
    });
    await h.http().get(api('/ai/usage')).set(T(cashier)).expect(403);
  });

  it('lets only ai.settings.manage switch AI off, and audits it', async () => {
    await h.http().get(api('/ai/settings')).set(T(cashier)).expect(200, { enabled: true });
    await h.http().patch(api('/ai/settings')).set(T(cashier)).send({ enabled: false }).expect(403);
    await h
      .http()
      .patch(api('/ai/settings'))
      .set(T())
      .send({ enabled: false })
      .expect(200, { enabled: false });
    const audit = await h.owner.db.execute(
      sql`select 1 from audit_logs where tenant_id = ${tenant} and action = 'ai.settings_updated'`,
    );
    expect(audit.length).toBe(1);
    const res = await search('anything here');
    expect(res.semantic).toBe(false);
    expect(res.semanticNote).toMatch(/switched off for this business/);
    await h.http().patch(api('/ai/settings')).set(T()).send({ enabled: true }).expect(200);
  });
});

describe('knowledge documents and search', () => {
  let docId: string;

  it('creates a business document in chunks, needs the permission and the plan feature', async () => {
    const body = [
      'Quarantine procedure for new marine fish.',
      'Every new arrival stays four weeks in the quarantine system before it joins display tanks.',
      'Feed lightly and observe twice a day.',
    ].join('\n\n');
    const res = await h
      .http()
      .post(api('/knowledge/documents'))
      .set(T())
      .send({ title: 'Quarantine SOP', kind: 'procedure', body, sourceNote: 'Shop manager' })
      .expect(201);
    docId = res.body.id;
    expect(res.body).toMatchObject({ version: 1, status: 'active', chunkCount: 1, embeddedCount: 0 });
    await h
      .http()
      .post(api('/knowledge/documents'))
      .set(T(cashier))
      .send({ title: 'Nope', body: 'Not allowed' })
      .expect(403);
    // Another business cannot see it.
    await h
      .http()
      .get(api(`/knowledge/documents/${docId}`))
      .set(T(other, otherTenant))
      .expect(404);

    const starter = await createTenant(h, other, 'Starter Shop');
    await setPlan(h, starter, 'starter');
    const refused = await h
      .http()
      .post(api('/knowledge/documents'))
      .set(T(other, starter))
      .send({ title: 'Doc', body: 'Body text' })
      .expect(403);
    expect(refused.body.error.code).toBe('feature_not_in_plan');
  });

  it('versions a document when its text changes and re-chunks it', async () => {
    const res = await h
      .http()
      .patch(api(`/knowledge/documents/${docId}`))
      .set(T())
      .send({
        body: 'Quarantine procedure: four weeks for every new marine fish, with copper-free observation.',
      })
      .expect(200);
    expect(res.body.version).toBe(2);
    const chunks = await h.owner.db.execute<{ v: number }>(
      sql`select document_version as v from knowledge_chunks where document_id = ${docId}`,
    );
    expect(chunks.map((c) => c.v)).toEqual([2]);
    const renamed = await h
      .http()
      .patch(api(`/knowledge/documents/${docId}`))
      .set(T())
      .send({ kind: 'policy' })
      .expect(200);
    expect(renamed.body.version).toBe(2);
    await h.http().get(api('/knowledge/documents')).set(T(cashier)).expect(403);
    const list = await h.http().get(api('/knowledge/documents')).set(T(tech)).expect(200);
    expect(list.body.items.map((d: { id: string }) => d.id)).toContain(docId);
  });

  it('searches by words and meaning, logs the query embedding, and keeps businesses apart', async () => {
    const before = embeddings.calls.length;
    const words = await search('quarantine marine');
    expect(words.semantic).toBe(true);
    expect(words.hits[0]).toMatchObject({
      documentTitle: 'Quarantine SOP',
      scope: 'business',
      matchedBy: 'words',
    });
    expect(embeddings.calls.length).toBe(before + 1);
    expect(embeddings.calls.at(-1)!.inputType).toBe('query');

    await embedAll();
    const both = await search('quarantine marine');
    expect(both.hits[0]!.matchedBy).toBe('both');
    // Meaning only: a word the document has, phrased so full-text search finds nothing.
    const meaning = await search('copperfree observations? copper');
    expect(meaning.hits.some((x) => x.documentTitle === 'Quarantine SOP')).toBe(true);

    const log = await h
      .http()
      .get(api('/ai/requests'))
      .set(T())
      .query({ feature: 'knowledge_search' })
      .expect(200);
    expect(log.body.items.length).toBe(3);
    expect(log.body.items[0]).toMatchObject({
      feature: 'knowledge_search',
      status: 'succeeded',
      model: 'voyage-3.5',
    });
    expect(log.body.items[0].inputTokens).toBeGreaterThan(0);

    const theirs = await search('quarantine marine', other, otherTenant);
    expect(theirs.hits.filter((x) => x.scope === 'business')).toEqual([]);
  });

  it('falls back to words when the provider fails, and logs the failure', async () => {
    embeddings.failNext = true;
    const res = await search('quarantine marine');
    expect(res.semantic).toBe(false);
    expect(res.semanticNote).toMatch(/failed/);
    expect(res.hits[0]!.matchedBy).toBe('words');
    const log = await h.http().get(api('/ai/requests')).set(T()).query({ status: 'failed' }).expect(200);
    expect(log.body.items[0]).toMatchObject({ status: 'failed', errorCode: 'ai_provider_error' });
  });

  it('hides archived documents from search', async () => {
    await h
      .http()
      .patch(api(`/knowledge/documents/${docId}`))
      .set(T())
      .send({ status: 'archived' })
      .expect(200);
    const res = await search('quarantine marine', owner, tenant, 'business');
    expect(res.hits).toEqual([]);
    await h
      .http()
      .patch(api(`/knowledge/documents/${docId}`))
      .set(T())
      .send({ status: 'active' })
      .expect(200);
  });
});

describe('the AI request log', () => {
  it('shows members their own requests, and the whole log to ai.usage.read', async () => {
    await search('quarantine', tech);
    const mine = await h.http().get(api('/ai/requests')).set(T(tech)).expect(200);
    expect(mine.body.items.length).toBe(1);
    const all = await h.http().get(api('/ai/requests')).set(T()).expect(200);
    expect(all.body.items.length).toBeGreaterThan(1);
    const usage = await h.http().get(api('/ai/usage')).set(T()).expect(200);
    expect(usage.body.byFeature[0]).toMatchObject({ feature: 'knowledge_search' });
    expect(usage.body.byFeature[0].requests).toBe(all.body.items.length);
  });

  it('takes one rating per person on a visible request', async () => {
    const mine = (await h.http().get(api('/ai/requests')).set(T(tech)).expect(200)).body.items[0];
    const rated = await h
      .http()
      .post(api(`/ai/requests/${mine.id}/feedback`))
      .set(T(tech))
      .send({ rating: 'helpful', comment: 'Found the SOP' })
      .expect(201);
    expect(rated.body.feedback).toMatchObject({ rating: 'helpful', comment: 'Found the SOP' });
    await h
      .http()
      .post(api(`/ai/requests/${mine.id}/feedback`))
      .set(T(tech))
      .send({ rating: 'not_helpful' })
      .expect(409);
    const ownersFirst = (await h.http().get(api('/ai/requests')).set(T()).expect(200)).body.items.at(-1);
    await h
      .http()
      .post(api(`/ai/requests/${ownersFirst.id}/feedback`))
      .set(T(tech))
      .send({ rating: 'helpful' })
      .expect(404);
  });

  it('is insert-only', async () => {
    const rated = await h.owner.db.execute(
      sql`select count(*)::int as n from ai_feedback where tenant_id = ${tenant}`,
    );
    expect(rated[0]!.n).toBe(1); // a row trigger fires only on rows that exist
    await expect(
      h.owner.db.execute(sql`update ai_requests set cost_micros = 0 where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from ai_requests where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`update ai_feedback set rating = 'not_helpful' where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from ai_feedback where tenant_id = ${tenant}`),
    ).rejects.toThrow();
  });
});

describe('monthly credits', () => {
  it('stops meaning search when the month’s credits are used up', async () => {
    const t = await createTenant(h, other, 'Spent Shop');
    await setPlan(h, t, 'professional'); // 2000 credits
    // A month of use, as the log would hold it (20,000,000 micro-dollars = 2000 credits).
    await h.owner.db.execute(sql`
      insert into ai_requests (tenant_id, user_id, feature, provider, model, status, cost_micros, latency_ms)
      values (${t}, ${other.userId}, 'knowledge_search', 'voyage', 'voyage-3.5', 'succeeded', 20000000, 10)`);
    const usage = await h.http().get(api('/ai/usage')).set(T(other, t)).expect(200);
    expect(usage.body).toMatchObject({ creditsUsed: 2000, creditLimit: 2000, creditsLeft: 0 });
    const calls = embeddings.calls.length;
    const res = await search('quarantine', other, t);
    expect(res.semantic).toBe(false);
    expect(res.semanticNote).toMatch(/credits are used up/);
    expect(embeddings.calls.length).toBe(calls);
    const sub = await h.http().get(api('/subscription')).set(T(other, t)).expect(200);
    expect(sub.body.usage.find((l: { key: string }) => l.key === 'ai_credits')).toMatchObject({
      used: 2000,
      limit: 2000,
    });
  });
});

describe('AI proposals', () => {
  const scope = () => h.running.app.get(TenantScope);
  const proposals = () => h.running.app.get(ProposalsService);
  const reqFor = (u: SignedIn): AppRequest =>
    ({
      auth: { userId: u.userId, sessionId: 'test', mfaVerified: false },
      headers: {},
      method: 'POST',
      ip: '127.0.0.1',
      socket: {},
    }) as unknown as AppRequest;
  const draft = (quantity = 10) => ({
    supplierId: supplier,
    warehouseId: warehouse,
    note: 'Restock before the weekend',
    lines: [{ variantId: variant, quantity, unitCost: 90000 }],
  });
  const propose = (u: SignedIn, payload: unknown, summary = 'Restock marine salt') =>
    scope().run(
      reqFor(u),
      null,
      (tx, ctx) =>
        proposals().createIn(tx, ctx, {
          kind: 'purchase_order.draft',
          payload,
          summary,
          rationale: 'Stock is below the reorder point.',
        }),
      { tenantId: tenant },
    );

  let first: string;

  it('stores only payloads that pass the action’s own schema', async () => {
    await expect(propose(owner, { supplierId: supplier, lines: [] })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    const p = await propose(owner, draft());
    first = p.id;
    expect(p).toMatchObject({ status: 'pending', kind: 'purchase_order.draft', canConfirm: true });
    expect(p.number).toMatch(/^AP-\d{6}$/);
    const ev = await h.owner.db.execute(
      sql`select 1 from outbox_events where tenant_id = ${tenant} and type = 'ai.proposal_created'`,
    );
    expect(ev.length).toBe(1);
  });

  it('shows proposals to ai.proposals.read and their creator only', async () => {
    const forCashier = await h.http().get(api('/ai/proposals')).set(T(cashier)).expect(200);
    expect(forCashier.body.items).toEqual([]);
    await h
      .http()
      .get(api(`/ai/proposals/${first}`))
      .set(T(cashier))
      .expect(404);
    const forBuyer = await h
      .http()
      .get(api('/ai/proposals'))
      .set(T(buyer))
      .query({ status: 'pending' })
      .expect(200);
    expect(forBuyer.body.items[0]).toMatchObject({ id: first, canConfirm: true });
    await h
      .http()
      .get(api(`/ai/proposals/${first}`))
      .set(T(other, otherTenant))
      .expect(404);
  });

  it('confirms through the owning module, with the person’s corrections', async () => {
    const res = await h
      .http()
      .post(api(`/ai/proposals/${first}/confirm`))
      .set(T(buyer))
      .send({ payload: draft(24), note: 'Two dozen instead' })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'confirmed',
      resultType: 'purchase_order',
      decisionNote: 'Two dozen instead',
    });
    const po = await h
      .http()
      .get(api(`/purchase-orders/${res.body.resultId}`))
      .set(T())
      .expect(200);
    expect(po.body.status).toBe('draft');
    expect(po.body.lines[0].quantity).toBe(24);
    const audit = await h.owner.db.execute<{ metadata: { edited: boolean } }>(
      sql`select metadata from audit_logs where tenant_id = ${tenant} and action = 'ai.proposal_confirmed'`,
    );
    expect(audit[0]!.metadata.edited).toBe(true);
    const again = await h
      .http()
      .post(api(`/ai/proposals/${first}/confirm`))
      .set(T(buyer))
      .send({})
      .expect(409);
    expect(again.body.error.code).toBe('proposal_not_pending');
  });

  it('refuses a correction that is not a valid request', async () => {
    const p = await propose(owner, draft());
    const res = await h
      .http()
      .post(api(`/ai/proposals/${p.id}/confirm`))
      .set(T())
      .send({ payload: { ...draft(), lines: [] } })
      .expect(400);
    expect(res.body.error.code).toBe('validation_failed');
    const still = await h
      .http()
      .get(api(`/ai/proposals/${p.id}`))
      .set(T())
      .expect(200);
    expect(still.body.status).toBe('pending');
  });

  it('needs the action’s permission to confirm, and anyone who sees it may reject', async () => {
    const p = await propose(cashier, draft(), 'Cashier asked for salt');
    expect(p.canConfirm).toBe(false);
    const refused = await h
      .http()
      .post(api(`/ai/proposals/${p.id}/confirm`))
      .set(T(cashier))
      .send({})
      .expect(403);
    expect(refused.body.error.code).toBe('forbidden');
    await h
      .http()
      .post(api(`/ai/proposals/${p.id}/reject`))
      .set(T(cashier))
      .send({ reason: '' })
      .expect(400);
    const rejected = await h
      .http()
      .post(api(`/ai/proposals/${p.id}/reject`))
      .set(T(cashier))
      .send({ reason: 'Already ordered' })
      .expect(200);
    expect(rejected.body).toMatchObject({ status: 'rejected', decisionNote: 'Already ordered' });
  });

  it('expires pending proposals after their date and refuses to confirm them', async () => {
    const rows = await h.owner.db.execute<{ id: string }>(sql`
      insert into ai_proposals (tenant_id, number, kind, summary, payload, expires_at, created_by, created_at)
      values (${tenant}, 'AP-900001', 'purchase_order.draft', 'Old', ${JSON.stringify(draft())}::jsonb,
              now() - interval '1 day', ${owner.userId}, now() - interval '15 days')
      returning id`);
    const id = rows[0]!.id;
    const view = await h
      .http()
      .get(api(`/ai/proposals/${id}`))
      .set(T())
      .expect(200);
    expect(view.body).toMatchObject({ status: 'expired', canConfirm: false });
    const expired = await h
      .http()
      .get(api('/ai/proposals'))
      .set(T())
      .query({ status: 'expired' })
      .expect(200);
    expect(expired.body.items.map((x: { id: string }) => x.id)).toEqual([id]);
    await h
      .http()
      .post(api(`/ai/proposals/${id}/confirm`))
      .set(T())
      .send({})
      .expect(409);
  });
});

describe('compatibility checker and species knowledge', () => {
  let tetra: string;
  let cichlid: string;
  let unknownFish: string;

  async function species(body: Record<string, unknown>, facts: string[]) {
    const src = await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({
        title: `Handbook ${body.scientificName}`,
        publisher: 'Test press',
        url: 'https://example.test/h',
      })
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

  beforeAll(async () => {
    tetra = await species(
      {
        scientificName: 'Testus tetra',
        commonNames: ['Test tetra'],
        group: 'freshwater_fish',
        waterType: 'freshwater',
        temperature: { min: 22, max: 26 },
        ph: { min: 6, max: 7.5 },
        temperament: 'peaceful',
        diet: 'omnivore',
        adultSizeCm: 3,
        minGroupSize: 6,
      },
      ['water_type', 'temperature', 'ph', 'temperament', 'diet', 'adult_size', 'group_size'],
    );
    cichlid = await species(
      {
        scientificName: 'Testus cichlid',
        commonNames: ['Test cichlid'],
        group: 'freshwater_fish',
        waterType: 'freshwater',
        temperature: { min: 24, max: 28 },
        ph: { min: 6.5, max: 8 },
        temperament: 'aggressive',
        diet: 'carnivore',
        adultSizeCm: 30,
        minTankLiters: 400,
      },
      ['water_type', 'temperature', 'ph', 'temperament', 'diet', 'adult_size', 'min_tank'],
    );
    unknownFish = await species(
      {
        scientificName: 'Testus obscurus',
        commonNames: ['Test unknown'],
        group: 'freshwater_fish',
        waterType: 'freshwater',
      },
      ['water_type'],
    );
  });

  it('turns a published species into a global document that names what is not published', async () => {
    const docs = await h.owner.db.execute<{
      body: string;
      sources: { title: string }[];
      tenant_id: string | null;
    }>(
      sql`select body, sources, tenant_id from knowledge_documents where source_type = 'species' and source_id = ${unknownFish}`,
    );
    expect(docs.length).toBe(1);
    expect(docs[0]!.tenant_id).toBeNull();
    expect(docs[0]!.body).toMatch(/Not published for this species: .*temperature/i);
    expect(docs[0]!.sources[0]!.title).toBe('Handbook Testus obscurus');
    const res = await search('Testus cichlid', owner, tenant, 'global');
    expect(res.hits[0]).toMatchObject({ scope: 'global', sourceType: 'species' });
    expect(res.hits[0]!.sources.length).toBe(1);
  });

  it('flags an aggressive predator with a small peaceful fish, citing the facts used', async () => {
    const res = await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T())
      .send({
        items: [
          { speciesId: tetra, quantity: 10 },
          { speciesId: cichlid, quantity: 1 },
        ],
      })
      .expect(200);
    expect(res.body.verdict).toBe('not_recommended');
    const checks = res.body.pairs[0].checks as { check: string; status: string }[];
    expect(checks.find((c) => c.check === 'temperament')!.status).toBe('conflict');
    expect(checks.find((c) => c.check === 'predation')!.status).toBe('conflict');
    expect(checks.find((c) => c.check === 'water_type')!.status).toBe('ok');
    const facts = new Set(res.body.citations.map((c: { fact: string }) => c.fact));
    expect(facts.has('temperament')).toBe(true);
    expect(facts.has('legal')).toBe(false);
  });

  it('says it cannot judge when facts are not published', async () => {
    const res = await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T())
      .send({
        items: [
          { speciesId: tetra, quantity: 6 },
          { speciesId: unknownFish, quantity: 2 },
        ],
      })
      .expect(200);
    expect(res.body.verdict).toBe('insufficient_information');
  });

  it('checks against a tank’s water type and size', async () => {
    const tank = await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({
        code: 'REEF-1',
        name: 'Reef 1',
        warehouseId: warehouse,
        waterType: 'marine',
        volumeLiters: 200,
      })
      .expect(201);
    const res = await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T())
      .send({ items: [{ speciesId: cichlid, quantity: 1 }], tankId: tank.body.id })
      .expect(200);
    expect(res.body.verdict).toBe('not_recommended');
    const sub = res.body.subjectChecks[0].checks as { check: string; status: string }[];
    expect(sub.find((c) => c.check === 'tank_water')!.status).toBe('conflict');
    expect(sub.find((c) => c.check === 'tank_size')!.status).toBe('conflict');
  });

  it('needs livestock or tank read access, and one species is not enough without a tank', async () => {
    await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T(cashier))
      .send({ items: [{ speciesId: tetra }, { speciesId: cichlid }] })
      .expect(403);
    await h
      .http()
      .post(api('/livestock/compatibility'))
      .set(T())
      .send({ items: [{ speciesId: tetra }] })
      .expect(400);
  });
});

describe('control plane AI', () => {
  it('shows providers, features, usage by business and the index to platform.ai.manage only', async () => {
    await h.http().get(api('/platform/ai')).set(curator.auth).expect(403);
    const res = await h.http().get(api('/platform/ai')).set(admin.auth).expect(200);
    expect(res.body.providers).toEqual({ language: false, embeddings: true, embeddingModel: 'voyage-3.5' });
    expect(res.body.features.map((f: { feature: string }) => f.feature).sort()).toEqual([
      'aquarium_consultant',
      'business_assistant',
      'care_assistant',
      'compatibility_explanation',
      'health_assistant',
      'identification',
      'knowledge_indexing',
      'knowledge_search',
    ]);
    expect(res.body.tenants.find((t: { tenantId: string }) => t.tenantId === tenant)).toMatchObject({
      creditLimit: 10000,
    });
    expect(res.body.index.globalDocuments).toBeGreaterThanOrEqual(3);
    expect(res.body.models.find((m: { id: string }) => m.id === 'claude-opus-5-5')).toMatchObject({
      kind: 'language',
    });
  });

  it('switches a feature off for every business, and refuses a model on an embedding feature', async () => {
    await h
      .http()
      .patch(api('/platform/ai/features/knowledge_search'))
      .set(admin.auth)
      .send({ model: 'claude-opus-5-5' })
      .expect(400);
    const off = await h
      .http()
      .patch(api('/platform/ai/features/knowledge_search'))
      .set(admin.auth)
      .send({ enabled: false })
      .expect(200);
    expect(off.body).toMatchObject({ enabled: false, model: null });
    const res = await search('quarantine');
    expect(res.semantic).toBe(false);
    expect(res.semanticNote).toMatch(/switched off/);
    const usage = await h.http().get(api('/ai/usage')).set(T()).expect(200);
    expect(usage.body.disabledFeatures).toEqual(['knowledge_search']);
    await h
      .http()
      .patch(api('/platform/ai/features/knowledge_search'))
      .set(admin.auth)
      .send({ enabled: true })
      .expect(200);
    await h
      .http()
      .patch(api('/platform/ai/features/nope'))
      .set(admin.auth)
      .send({ enabled: true })
      .expect(400);
  });

  it('rebuilds the global index from published species, and lists evaluation runs', async () => {
    const res = await h.http().post(api('/platform/ai/knowledge/reindex')).set(admin.auth).expect(200);
    expect(res.body.species).toBeGreaterThanOrEqual(3);
    expect(res.body.chunks).toBeGreaterThanOrEqual(3);
    const evals = await h.http().get(api('/platform/ai/evaluations')).set(admin.auth).expect(200);
    expect(Array.isArray(evals.body.items)).toBe(true);
  });
});

describe('without providers', () => {
  let bare: Harness;
  beforeAll(async () => {
    bare = await startHarness();
  });
  afterAll(async () => {
    await bare.close();
  });

  it('searches by words only and says why', async () => {
    const res = await bare
      .http()
      .get(api('/knowledge/search'))
      .query({ q: 'quarantine' })
      .set(T())
      .expect(200);
    expect(res.body.semantic).toBe(false);
    expect(res.body.semanticNote).toMatch(/not set up/);
    expect(res.body.hits[0].documentTitle).toBe('Quarantine SOP');
    const usage = await bare.http().get(api('/ai/usage')).set(T()).expect(200);
    expect(usage.body.providers).toEqual({ language: false, embeddings: false });
  });
});
