import type { StoreInfo } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import { excerpt, formatMoneyShort } from '../src/lib/format';
import { branchFacts, catalogHref, readFilters } from '../src/lib/store-facts';

type Branch = StoreInfo['branches'][number];
type Zone = Branch['zones'][number];

const zone = (z: Partial<Zone>): Zone => ({
  id: '00000000-0000-7000-8000-0000000000a1',
  name: 'Zone',
  method: 'delivery',
  fee: 15000,
  freeOver: null,
  minOrder: null,
  livestockAllowed: false,
  etaNote: null,
  ...z,
});

const branch = (b: Partial<Branch>): Branch => ({
  id: '00000000-0000-7000-8000-000000000001',
  name: 'Main',
  address: null,
  pickup: true,
  delivery: true,
  pickupNote: null,
  zones: [],
  ...b,
});

describe('branch facts', () => {
  it('reads pickup, delivery and courier from the zones', () => {
    const f = branchFacts(
      branch({ zones: [zone({ method: 'delivery', livestockAllowed: true }), zone({ method: 'courier' })] }),
    );
    expect(f).toMatchObject({ pickup: true, delivery: true, courier: true, livestockDelivery: true });
  });

  it('ignores zones while delivery is switched off', () => {
    const f = branchFacts(branch({ delivery: false, zones: [zone({ freeOver: 100000 })] }));
    expect(f).toMatchObject({ delivery: false, courier: false, freeShippingFrom: null });
  });

  it('takes the lowest free-shipping threshold, and 0 for a zone without a fee', () => {
    expect(
      branchFacts(branch({ zones: [zone({ freeOver: 300000 }), zone({ freeOver: 150000 })] })).freeShippingFrom,
    ).toBe(150000);
    expect(branchFacts(branch({ zones: [zone({ fee: 0 }), zone({ freeOver: 150000 })] })).freeShippingFrom).toBe(0);
    expect(branchFacts(branch({ zones: [zone({})] })).freeShippingFrom).toBeNull();
  });

  it('promises nothing without a branch', () => {
    expect(branchFacts(undefined)).toEqual({
      pickup: false,
      delivery: false,
      courier: false,
      livestockDelivery: false,
      freeShippingFrom: null,
    });
  });
});

describe('catalog filters in the URL', () => {
  it('reads only known kinds', () => {
    const p = new URLSearchParams('kind=weapons&category=c1&q=%20tetra%20');
    expect(readFilters(p)).toEqual({ kind: '', categoryId: 'c1', q: 'tetra' });
  });

  it('builds links, with view=all for the unfiltered catalog', () => {
    expect(catalogHref('reef', {})).toBe('/reef');
    expect(catalogHref('reef', { all: true })).toBe('/reef?view=all');
    expect(catalogHref('reef', { kind: 'livestock', q: 'neon tetra', all: true })).toBe(
      '/reef?kind=livestock&q=neon+tetra',
    );
  });
});

describe('formatting', () => {
  it('drops centavos only when there are none', () => {
    expect(formatMoneyShort(150000)).toBe('₱1,500');
    expect(formatMoneyShort(150050)).toBe('₱1,500.50');
  });

  it('cuts long text at a word', () => {
    expect(excerpt('Short.')).toBe('Short.');
    expect(excerpt('word '.repeat(60), 30)).toBe('word word word word word word…');
  });
});
