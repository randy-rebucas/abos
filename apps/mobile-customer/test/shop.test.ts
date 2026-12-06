import { type MyShop } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import {
  additionsBody,
  checkLine,
  citedSources,
  confidenceText,
  sortChecks,
  subjectName,
} from '../src/lib/ai';
import { createApiClient } from '../src/lib/client';
import {
  aiAllowanceText,
  aiReasonText,
  aiShops,
  currencyDigits,
  formatMoney,
  formatPoints,
  pickAiShop,
  purchaseLine,
} from '../src/lib/shop';

/** Milestone 10b: the shop, purchase, points and AI helpers, tested without a device. */

function shop(id: string, over: Partial<MyShop> = {}): MyShop {
  return {
    id,
    status: 'active',
    shop: { id: `t-${id}`, name: `Shop ${id}` },
    ai: { available: true, reason: null, capCredits: 50, usedCredits: 0 },
    crm: null,
    ...over,
  } as MyShop;
}

describe('money and points', () => {
  it('formats integer minor units by the currency’s decimals', () => {
    expect(currencyDigits('PHP')).toBe(2);
    expect(currencyDigits('JPY')).toBe(0);
    expect(currencyDigits('BHD')).toBe(3);
    expect(formatMoney(123450, 'PHP', 'en-US')).toBe('₱1,234.50');
    expect(formatMoney(5, 'USD', 'en-US')).toBe('$0.05');
    expect(formatMoney(1200, 'JPY', 'en-US')).toBe('¥1,200');
    expect(formatMoney(-250, 'USD', 'en-US')).toBe('-$2.50');
  });

  it('falls back to the code for an unknown currency', () => {
    expect(formatMoney(150, 'X1', 'en-US')).toBe('X1 1.50');
  });

  it('counts points in words', () => {
    expect(formatPoints(1)).toBe('1 point');
    expect(formatPoints(-1)).toBe('-1 point');
    expect(formatPoints(1250)).toBe('1,250 points');
  });

  it('describes a purchase in one line', () => {
    expect(
      purchaseLine({
        id: 'a',
        invoiceNumber: 'INV-1',
        soldAt: '2026-12-01T10:00:00Z',
        branchName: 'Main',
        currency: 'PHP',
        total: 50000,
        status: 'completed',
        items: 3,
        pointsEarned: 5,
        pointsRedeemed: 0,
        refunded: 10000,
      }),
    ).toBe('3 items · Main · ₱100.00 refunded · +5 points');
  });
});

describe('shop AI access', () => {
  it('words the reasons a shop’s AI is closed', () => {
    expect(aiReasonText('customer_ai_off')).toBe('This shop does not offer AI in the app.');
    expect(aiReasonText('customer_ai_cap_reached')).toBe(
      "You have used this month's AI allowance at this shop.",
    );
    expect(aiReasonText('something_new')).toBe('AI is not available at this shop right now.');
    expect(aiReasonText(null)).toBe('AI is not available at this shop right now.');
  });

  it('shows what is left of the monthly allowance', () => {
    expect(aiAllowanceText({ available: true, reason: null, capCredits: 50, usedCredits: 12.4 })).toBe(
      '37 of 50 AI credits left this month',
    );
    expect(aiAllowanceText({ available: false, reason: null, capCredits: 50, usedCredits: 70 })).toBe(
      '0 of 50 AI credits left this month',
    );
    expect(aiAllowanceText({ available: true, reason: null, capCredits: null, usedCredits: 0 })).toBeNull();
  });

  it('offers only active shops whose AI is open, and keeps a valid choice', () => {
    const shops = [
      shop('a', { ai: { available: false, reason: 'customer_ai_off', capCredits: null, usedCredits: 0 } }),
      shop('b'),
      shop('c', { status: 'ended' }),
      shop('d'),
    ];
    expect(aiShops(shops).map((s) => s.id)).toEqual(['b', 'd']);
    expect(pickAiShop(shops, null)).toBe('b');
    expect(pickAiShop(shops, 'd')).toBe('d');
    expect(pickAiShop(shops, 'a')).toBe('b');
    expect(pickAiShop([shops[0]!], null)).toBeNull();
  });
});

describe('identification', () => {
  it('shows confidence as a percentage and band', () => {
    expect(confidenceText({ confidence: 0.834, confidenceBand: 'high' })).toBe('83% · High confidence');
  });
});

describe('compatibility and care helpers', () => {
  it('names subjects and words checks, problems first', () => {
    const r = { subjects: [{ key: 'species:1', name: 'Neon tetra' }] } as Parameters<typeof subjectName>[0];
    expect(subjectName(r, 'species:1')).toBe('Neon tetra');
    expect(subjectName(r, 'species:2')).toBe('species:2');
    expect(checkLine({ check: 'temperature', status: 'caution', message: 'Narrow shared range' })).toBe(
      'Temperature (Caution): Narrow shared range',
    );
    expect(
      sortChecks([
        { status: 'ok' },
        { status: 'not_assessed' },
        { status: 'conflict' },
        { status: 'unknown' },
      ] as const).map((c) => c.status),
    ).toEqual(['conflict', 'unknown', 'ok', 'not_assessed']);
  });

  it('builds the add list, refusing quantities that are not whole numbers', () => {
    expect(
      additionsBody([
        { speciesId: 's1', name: 'Neon tetra', quantity: '10' },
        { speciesId: 's2', name: 'Otocinclus', quantity: ' ' },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { speciesId: 's1', quantity: 10 },
        { speciesId: 's2', quantity: null },
      ],
    });
    const bad = additionsBody([{ speciesId: 's1', name: 'Neon tetra', quantity: '2.5' }]);
    expect(bad.ok).toBe(false);
    expect(additionsBody([{ speciesId: 's1', name: 'Neon tetra', quantity: '0' }]).ok).toBe(false);
  });

  it('maps a statement’s cited ids to the message’s sources, once each', () => {
    const src = (id: string) =>
      ({
        id,
        kind: 'knowledge',
        title: id,
        detail: null,
        scope: 'global',
        documentId: null,
        version: 1,
        references: [],
        link: null,
        photoId: null,
      }) as unknown as Parameters<typeof citedSources>[1][number];
    const sources = [src('K1'), src('R1')];
    expect(citedSources(['r1', 'K1', 'K1', 'X9'], sources).map((s) => s.id)).toEqual(['R1', 'K1']);
  });
});

describe('photo upload', () => {
  it('sends a file as the body with its own content type', async () => {
    const seen: RequestInit[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response(JSON.stringify({ id: 'p1' }), { status: 201 });
    }) as unknown as typeof fetch;
    const client = createApiClient({
      baseUrl: 'http://api/v1',
      store: { get: async () => null, set: async () => undefined },
      fetchFn,
    });
    await client.signedIn({ accessToken: 'at' });
    const data = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    await client.request('/me/identification-photos', {
      method: 'POST',
      file: { data, contentType: 'image/jpeg' },
    });
    const headers = seen[0]!.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('image/jpeg');
    expect(headers.Authorization).toBe('Bearer at');
    expect(seen[0]!.body).toBe(data);
  });
});
