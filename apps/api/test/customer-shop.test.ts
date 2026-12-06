import { randomUUID } from 'node:crypto';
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
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 10b: the customer's record at a shop (proposed by the shop, approved by the customer),
 * purchases and points in the app, the member card at the till, and customer AI on a linked shop's
 * credits with a cap per customer.
 */
const language = new FakeLanguage();
const { gateway } = fakeGateway(undefined, language);

let h: Harness;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn;
let tech: SignedIn;
let customer: SignedIn;
let other: SignedIn;
let linkId: string;
let otherLinkId: string;
let crmCustomer: string;
let crmLinkId: string;
let terminal: string;
let variantId: string;
let aquarium: string;
let tetra: string;
let marine: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const letters = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 6)
    .padEnd(6, 'a');

async function publish(curator: SignedIn, body: Record<string, unknown>, facts: string[]) {
  const src = await h
    .http()
    .post(api('/platform/knowledge-sources'))
    .set(curator.auth)
    .send({ title: `Guide ${letters()}`, url: 'https://example.test/guide' })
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

async function link(user: SignedIn): Promise<string> {
  const settings = await h.http().get(api('/customer-app/settings')).set(T()).expect(200);
  return (await h.http().post(api('/me/shops')).set(user.auth).send({ code: settings.body.code }).expect(201))
    .body.id;
}

function sell(body: Record<string, unknown>) {
  return h
    .http()
    .post(api('/sales'))
    .set(T())
    .set(key())
    .send({ terminalId: terminal, ...body })
    .expect(201);
}

async function photo(): Promise<string> {
  const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2a6f97' } })
    .jpeg()
    .toBuffer();
  return (
    await h
      .http()
      .post(api('/me/identification-photos'))
      .set(customer.auth)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(201)
  ).body.id;
}

async function requests(user: string) {
  return h.owner.db.execute<{ feature: string; channel: string; status: string; cost_micros: string }>(sql`
    select feature, channel, status, cost_micros from ai_requests where tenant_id = ${tenant} and user_id = ${user}
    order by created_at`);
}

beforeAll(async () => {
  h = await startHarness({}, { aiGateway: gateway });
  owner = await signUp(h, 'shop-owner');
  tenant = await createTenant(h, owner, 'Lagoon Aquatics');
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  tech = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'technician')] });
  customer = await signUp(h, 'keeper');
  other = await signUp(h, 'other-keeper');

  await h.http().post(api('/customer-app/settings/code')).set(T()).expect(201);
  linkId = await link(customer);
  otherLinkId = await link(other);

  const branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  const store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Lagoon Aquatics Inc.',
      tin: '123-456-789-00000',
      businessAddress: null,
      vatRegistered: true,
      vatRateBp: 1200,
      scPwdEnabled: false,
      scPwdRateBp: 2000,
      paymentMethods: ['cash'],
      receiptFooter: null,
    })
    .expect(200);
  terminal = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'L1', name: 'Counter', branchId: branch, warehouseId: store })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api('/cash-sessions'))
    .set(T())
    .set(key())
    .send({ terminalId: terminal, openingFloat: 100000 })
    .expect(201);
  await h
    .http()
    .put(api('/loyalty/settings'))
    .set(T())
    .send({ enabled: true, earnAmount: 10000, pointValue: 100, expiryMonths: null, minRedeemPoints: 10 })
    .expect(200);
  const product = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: 'Fish food 100 g', variants: [{ sku: `FF-${letters()}`, price: 50000 }] })
    .expect(201);
  variantId = product.body.variants[0].id;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId: store, reason: 'opening', lines: [{ variantId, quantity: 20, unitCost: 20000 }] })
    .expect(201);
  crmCustomer = (
    await h
      .http()
      .post(api('/customers'))
      .set(T())
      .send({ name: 'Maria Keeper', notes: 'Pays late' })
      .expect(201)
  ).body.id;

  const curator = await platformStaff(h, 'knowledge');
  tetra = await publish(
    curator,
    {
      scientificName: `Hyphessobrycon ${letters()}`,
      commonNames: ['Lagoon tetra'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 22, max: 27 },
    },
    ['water_type', 'temperature'],
  );
  marine = await publish(
    curator,
    {
      scientificName: `Amphiprion ${letters()}`,
      commonNames: ['Lagoon clown'],
      group: 'marine_fish',
      waterType: 'marine',
    },
    ['water_type'],
  );
  aquarium = (
    await h
      .http()
      .post(api('/me/aquariums'))
      .set(customer.auth)
      .send({ name: 'Bedroom 60 L', waterType: 'freshwater', volumeLiters: 60 })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api(`/me/aquariums/${aquarium}/inhabitants`))
    .set(customer.auth)
    .send({ kind: 'fish', speciesId: tetra, name: 'Tetras', count: 8 })
    .expect(201);
  await h
    .http()
    .post(api(`/me/aquariums/${aquarium}/inhabitants`))
    .set(customer.auth)
    .send({ kind: 'plant', name: 'Mystery moss', count: 1 })
    .expect(201);
});

afterAll(async () => {
  await h?.close();
});

describe('customer record link', () => {
  it('lets the shop propose a record, which the customer sees and approves', async () => {
    const before = await sell({
      customerId: crmCustomer,
      lines: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 100000 }],
    });
    expect(before.body.pointsEarned).toBeGreaterThan(0);

    // Not before the customer approves.
    await h
      .http()
      .get(api(`/me/shops/${linkId}/purchases`))
      .set(customer.auth)
      .expect(404);
    // A technician reads links but may not propose.
    await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T(tech))
      .send({ customerId: crmCustomer })
      .expect(403);
    const proposed = await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T())
      .send({ customerId: crmCustomer })
      .expect(201);
    crmLinkId = proposed.body.id;
    expect(proposed.body).toMatchObject({
      status: 'proposed',
      customer: { id: crmCustomer, name: 'Maria Keeper' },
    });
    // One open request per customer link and per record.
    const again = await h
      .http()
      .post(api(`/customer-app/customers/${otherLinkId}/crm-link`))
      .set(T())
      .send({ customerId: crmCustomer })
      .expect(409);
    expect(again.body.error.code).toBe('crm_link_exists');

    const inbox = await h.http().get(api('/me/notifications')).set(customer.auth).expect(200);
    expect(inbox.body.items[0]).toMatchObject({ kind: 'crm_link', data: { crmLinkId } });
    const shops = await h.http().get(api('/me/shops')).set(customer.auth).expect(200);
    const mine = shops.body.items.find((s: { id: string }) => s.id === linkId);
    expect(mine.crm).toMatchObject({ id: crmLinkId, status: 'proposed', customerName: 'Maria Keeper' });

    // Only the customer it was proposed to may answer.
    await h
      .http()
      .post(api(`/me/crm-links/${crmLinkId}/decision`))
      .set(other.auth)
      .send({ accept: true })
      .expect(404);
    const ok = await h
      .http()
      .post(api(`/me/crm-links/${crmLinkId}/decision`))
      .set(customer.auth)
      .send({ accept: true })
      .expect(200);
    expect(ok.body).toMatchObject({
      status: 'linked',
      crm: { status: 'linked', customerName: 'Maria Keeper' },
    });
    const list = await h.http().get(api('/customer-app/customers')).set(T()).expect(200);
    expect(list.body.items.find((c: { linkId: string }) => c.linkId === linkId).crm.status).toBe('linked');
  });

  it('shows every sale on the record with lines, returns and points, but nothing of the shop’s notes', async () => {
    await sell({
      customerId: crmCustomer,
      lines: [{ variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 50000 }],
    });
    const page = await h
      .http()
      .get(api(`/me/shops/${linkId}/purchases`))
      .set(customer.auth)
      .expect(200);
    expect(page.body.items).toHaveLength(2);
    const [newest, first] = page.body.items;
    expect(newest).toMatchObject({ total: 50000, items: 1, status: 'completed', currency: 'PHP' });
    expect(first.total).toBe(100000);
    expect(first.invoiceNumber).toMatch(/^\d{10}$/);

    const detail = await h
      .http()
      .get(api(`/me/shops/${linkId}/purchases/${first.id}`))
      .set(customer.auth)
      .expect(200);
    expect(detail.body.lines[0]).toMatchObject({
      description: 'Fish food 100 g',
      quantity: 2,
      unitPrice: 50000,
    });
    expect(detail.body.payments).toEqual([{ method: 'cash', amount: 100000 }]);
    expect(JSON.stringify(detail.body)).not.toContain('Pays late');

    const loyalty = await h
      .http()
      .get(api(`/me/shops/${linkId}/loyalty`))
      .set(customer.auth)
      .expect(200);
    expect(loyalty.body).toMatchObject({ enabled: true, points: 15, value: 1500, currency: 'PHP' });
    expect(loyalty.body.items.map((i: { kind: string }) => i.kind)).toEqual(['earn', 'earn']);

    // Another customer, or another shop link, sees none of it.
    await h
      .http()
      .get(api(`/me/shops/${linkId}/purchases`))
      .set(other.auth)
      .expect(404);
    await h
      .http()
      .get(api(`/me/shops/${otherLinkId}/purchases`))
      .set(other.auth)
      .expect(404);
  });

  it('gives the customer a member card the cashier scans to attach them', async () => {
    const card = await h
      .http()
      .get(api(`/me/shops/${linkId}/member-card`))
      .set(customer.auth)
      .expect(200);
    expect(card.body.code).toMatch(/^M-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(card.body.customerName).toBe('Maria Keeper');
    const found = await h
      .http()
      .get(api('/pos/customers'))
      .query({ q: card.body.qr })
      .set(T(cashier))
      .expect(200);
    expect(found.body.items.map((c: { id: string }) => c.id)).toEqual([crmCustomer]);
    // Typed with dashes works too.
    const typed = await h
      .http()
      .get(api('/pos/customers'))
      .query({ q: card.body.code })
      .set(T(cashier))
      .expect(200);
    expect(typed.body.items).toHaveLength(1);

    const fresh = await h
      .http()
      .post(api(`/me/shops/${linkId}/member-card`))
      .set(customer.auth)
      .expect(200);
    expect(fresh.body.qr).not.toBe(card.body.qr);
    const old = await h
      .http()
      .get(api('/pos/customers'))
      .query({ q: card.body.qr })
      .set(T(cashier))
      .expect(200);
    expect(old.body.items).toHaveLength(0);
  });

  it('lets either side end it; the history and the card stop at once', async () => {
    const card = await h
      .http()
      .get(api(`/me/shops/${linkId}/member-card`))
      .set(customer.auth)
      .expect(200);
    const ended = await h
      .http()
      .delete(api(`/customer-app/crm-links/${crmLinkId}`))
      .set(T())
      .expect(200);
    expect(ended.body).toMatchObject({ status: 'ended', endedBy: 'shop' });
    await h
      .http()
      .get(api(`/me/shops/${linkId}/purchases`))
      .set(customer.auth)
      .expect(404);
    await h
      .http()
      .get(api(`/me/shops/${linkId}/member-card`))
      .set(customer.auth)
      .expect(404);
    const scan = await h
      .http()
      .get(api('/pos/customers'))
      .query({ q: card.body.qr })
      .set(T(cashier))
      .expect(200);
    expect(scan.body.items).toHaveLength(0);
    const inbox = await h.http().get(api('/me/notifications')).set(customer.auth).expect(200);
    expect(inbox.body.items[0]).toMatchObject({ kind: 'crm_link' });

    // A new request may be declined; then withdrawn requests and declines leave nothing open.
    const second = await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T())
      .send({ customerId: crmCustomer })
      .expect(201);
    const no = await h
      .http()
      .post(api(`/me/crm-links/${second.body.id}/decision`))
      .set(customer.auth)
      .send({ accept: false })
      .expect(200);
    expect(no.body).toEqual({ status: 'declined', crm: null });
    await h
      .http()
      .post(api(`/me/crm-links/${second.body.id}/decision`))
      .set(customer.auth)
      .send({ accept: true })
      .expect(409);

    // Ending the shop link closes an approved record link too.
    const third = await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T())
      .send({ customerId: crmCustomer })
      .expect(201);
    await h
      .http()
      .post(api(`/me/crm-links/${third.body.id}/decision`))
      .set(customer.auth)
      .send({ accept: true })
      .expect(200);
    await h
      .http()
      .delete(api(`/me/crm-links/${third.body.id}`))
      .set(customer.auth)
      .expect(204);
    const fourth = await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T())
      .send({ customerId: crmCustomer })
      .expect(201);
    await h
      .http()
      .post(api(`/me/crm-links/${fourth.body.id}/decision`))
      .set(customer.auth)
      .send({ accept: true })
      .expect(200);
    await h
      .http()
      .delete(api(`/me/shops/${linkId}`))
      .set(customer.auth)
      .expect(204);
    const rows = await h.owner.db.execute<{ status: string; member_code: string | null }>(sql`
      select status, member_code from customer_crm_links where id = ${fourth.body.id}`);
    expect(rows[0]).toMatchObject({ status: 'ended', member_code: null });
    linkId = await link(customer);
  });
});

describe('customer AI', () => {
  const candidate = (scientificName: string, confidence: number) => ({
    scientificName,
    commonNames: ['A tetra'],
    confidence,
    visibleFeatures: ['Red band'],
    lookAlikes: [],
  });

  it('is off until the shop turns it on, and the rules-only compatibility check is free', async () => {
    const shops = await h.http().get(api('/me/shops')).set(customer.auth).expect(200);
    expect(shops.body.items.find((s: { id: string }) => s.id === linkId).ai).toMatchObject({
      available: false,
      reason: 'customer_ai_off',
    });
    const p = await photo();
    const off = await h
      .http()
      .post(api('/me/identifications'))
      .set(customer.auth)
      .send({ linkId, photoIds: [p] })
      .expect(403);
    expect(off.body.error.code).toBe('customer_ai_off');

    const check = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/compatibility`))
      .set(customer.auth)
      .send({ add: [{ speciesId: marine, quantity: 2 }] })
      .expect(200);
    expect(check.body.verdict).toBe('not_recommended');
    expect(check.body.aquarium).toMatchObject({ id: aquarium, waterType: 'freshwater', volumeLiters: 60 });
    expect(check.body.notChecked.map((n: { name: string }) => n.name)).toEqual(['Mystery moss']);
    expect(check.body.citations.length).toBeGreaterThan(0);
    // Only the owner.
    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/compatibility`))
      .set(other.auth)
      .send({ add: [] })
      .expect(404);
    expect(await requests(customer.userId)).toHaveLength(0);
  });

  it('identifies on the shop’s credits; the shop sees the cost, never the photos or the answer', async () => {
    await h.http().patch(api('/customer-app/settings')).set(T(tech)).send({ aiEnabled: true }).expect(403);
    const settings = await h
      .http()
      .patch(api('/customer-app/settings'))
      .set(T())
      .send({ aiEnabled: true, aiMonthlyCapCredits: 50 })
      .expect(200);
    expect(settings.body.ai).toMatchObject({ enabled: true, monthlyCapCredits: 50, usedThisMonth: 0 });

    const p = await photo();
    language.next({
      subject: 'fish',
      imageQuality: 'good',
      candidates: [candidate(await sciName(tetra), 0.86)],
      limitations: [],
    });
    const res = await h
      .http()
      .post(api('/me/identifications'))
      .set(customer.auth)
      .send({ linkId, photoIds: [p], aquariumId: aquarium })
      .expect(201);
    expect(res.body).toMatchObject({
      status: 'likely',
      shop: { id: tenant, name: 'Lagoon Aquatics' },
      aquarium: { id: aquarium },
      waterType: 'freshwater',
    });
    expect(res.body.candidates[0].knowledge.id).toBe(tetra);
    expect(language.calls.at(-1)!.system).toContain('aquarium keepers using a mobile app');

    const log = await requests(customer.userId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ feature: 'identification', channel: 'customer_app', status: 'succeeded' });
    // The photo is used once.
    await h
      .http()
      .post(api('/me/identifications'))
      .set(customer.auth)
      .send({ linkId, photoIds: [p] })
      .expect(409);
    // The shop's staff see the cost in the request log and settings, not the identification.
    const s2 = await h.http().get(api('/customer-app/settings')).set(T()).expect(200);
    expect(s2.body.ai.customersThisMonth).toBe(1);
    expect(s2.body.ai.usedThisMonth).toBeGreaterThan(0);
    const leak = await h
      .http()
      .get(api(`/identifications/${res.body.id}`))
      .set(T())
      .expect(404);
    expect(leak.body.error.code).toBe('not_found');
    // Another customer cannot read or delete it.
    await h
      .http()
      .get(api(`/me/identifications/${res.body.id}`))
      .set(other.auth)
      .expect(404);
    const mine = await h.http().get(api('/me/identifications')).set(customer.auth).expect(200);
    expect(mine.body.items.map((i: { id: string }) => i.id)).toEqual([res.body.id]);
    await h
      .http()
      .delete(api(`/me/identifications/${res.body.id}`))
      .set(customer.auth)
      .expect(204);
    const photos = await h.owner.db.execute<{ expired: boolean }>(sql`
      select expires_at <= now() as expired from customer_ai_photos where id = ${p}`);
    expect(photos[0]!.expired).toBe(true);
  });

  it('answers care questions from published knowledge and the keeper’s records, with sources', async () => {
    language.next((req: { content: { type: string; text?: string }[] }) => {
      const text = req.content.find((c) => c.type === 'text')!.text!;
      expect(text).toContain("The keeper's record: Aquarium Bedroom 60 L");
      return {
        answer: [
          { text: 'Your aquarium holds 60 litres with 8 tetras.', sources: ['R1'] },
          { text: 'They are 40 cm long.', sources: ['K99'] },
          { text: 'Add a copper dose weekly.', sources: ['R1'] },
        ],
        missingKnowledge: ['No published feeding guidance for this species.'],
        suggestedQuestions: [],
      };
    });
    const thread = await h
      .http()
      .post(api('/me/care/threads'))
      .set(customer.auth)
      .send({ linkId, aquariumId: aquarium, message: 'How much should I feed my tetras?' })
      .expect(201);
    expect(thread.body.messageCount).toBe(2);
    const answer = thread.body.messages[1].answer;
    expect(answer.statements.map((s: { text: string }) => s.text)).toEqual([
      'Your aquarium holds 60 litres with 8 tetras.',
    ]);
    expect(answer.removed).toMatchObject({ unsupported: 1, medication: 1 });
    expect(thread.body.messages[1].sources.find((s: { id: string }) => s.id === 'R1').link).toEqual({
      type: 'aquarium',
      id: aquarium,
    });

    language.next({
      answer: [{ text: 'The tank is freshwater.', sources: ['R1'] }],
      missingKnowledge: [],
      suggestedQuestions: [],
    });
    const follow = await h
      .http()
      .post(api(`/me/care/threads/${thread.body.id}/messages`))
      .set(customer.auth)
      .send({ message: 'And the water type?' })
      .expect(201);
    expect(follow.body.messageCount).toBe(4);
    expect(
      String(
        language.calls.at(-1)!.content[0]!.type === 'text'
          ? (language.calls.at(-1)!.content[0] as { text: string }).text
          : '',
      ),
    ).toContain('Earlier turns');
    await h
      .http()
      .get(api(`/me/care/threads/${thread.body.id}`))
      .set(other.auth)
      .expect(404);
    const log = await requests(customer.userId);
    expect(log.filter((r) => r.feature === 'care_assistant' && r.channel === 'customer_app')).toHaveLength(2);
  });

  it('words a compatibility verdict on the shop’s credits without changing it', async () => {
    const check = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/compatibility`))
      .set(customer.auth)
      .send({ add: [{ speciesId: marine, quantity: 2 }] })
      .expect(200);
    // Check ids as the explanation numbers them: pair checks, then each subject's checks.
    const all = [
      ...check.body.pairs.flatMap((p: { checks: { status: string }[] }) => p.checks),
      ...check.body.subjectChecks.flatMap((p: { checks: { status: string }[] }) => p.checks),
    ];
    const conflicts = all.flatMap((c: { status: string }, i: number) =>
      c.status === 'conflict' ? [`C${i + 1}`] : [],
    );
    expect(conflicts.length).toBeGreaterThan(0);
    language.next({
      verdict: 'not_recommended',
      summary: 'A marine fish cannot live in your freshwater aquarium.',
      points: [{ text: 'They need different water.', checks: conflicts }],
      missingKnowledge: [],
    });
    const res = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/compatibility/explain`))
      .set(customer.auth)
      .send({ linkId, add: [{ speciesId: marine, quantity: 2 }] })
      .expect(200);
    expect(res.body.result.verdict).toBe('not_recommended');
    expect(res.body.explanation.summary).toContain('freshwater aquarium');
    expect(res.body.explanation).not.toHaveProperty('aiRequestId');
  });

  it('stops at the per-customer cap, and keeps other customers going', async () => {
    await h.http().patch(api('/customer-app/settings')).set(T()).send({ aiMonthlyCapCredits: 1 }).expect(200);
    const res = await h
      .http()
      .post(api('/me/care/threads'))
      .set(customer.auth)
      .send({ linkId, message: 'Is 26 °C fine?' })
      .expect(402);
    expect(res.body.error.code).toBe('customer_ai_cap_reached');
    const shops = await h.http().get(api('/me/shops')).set(customer.auth).expect(200);
    expect(shops.body.items.find((s: { id: string }) => s.id === linkId).ai).toMatchObject({
      available: false,
      reason: 'customer_ai_cap_reached',
      capCredits: 1,
    });
    const others = await h.http().get(api('/me/shops')).set(other.auth).expect(200);
    expect(others.body.items.find((s: { id: string }) => s.id === otherLinkId).ai.available).toBe(true);

    // Switched off again: nobody.
    await h.http().patch(api('/customer-app/settings')).set(T()).send({ aiEnabled: false }).expect(200);
    const off = await h
      .http()
      .post(api('/me/care/threads'))
      .set(other.auth)
      .send({ linkId: otherLinkId, message: 'Hello?' })
      .expect(403);
    expect(off.body.error.code).toBe('customer_ai_off');
    // No AI without a link of one's own.
    const notMine = await h
      .http()
      .post(api('/me/care/threads'))
      .set(other.auth)
      .send({ linkId, message: 'Hello?' })
      .expect(409);
    expect(notMine.body.error.code).toBe('link_not_active');
  });
});

async function sciName(id: string): Promise<string> {
  return (
    await h
      .http()
      .get(api(`/me/species/${id}`))
      .set(customer.auth)
      .expect(200)
  ).body.scientificName;
}
