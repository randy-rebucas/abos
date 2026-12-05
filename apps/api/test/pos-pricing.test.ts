import { describe, expect, it } from 'vitest';
import {
  applyPayments,
  mulDiv,
  priceGiven,
  priceLine,
  refundShare,
  totals,
  vatInside,
} from '../src/pos/pricing.js';

const VAT = { vatRegistered: true, vatRateBp: 1200, scPwdRateBp: 2000 };
const NON_VAT = { vatRegistered: false, vatRateBp: 1200, scPwdRateBp: 2000 };
const line = (over: Partial<Parameters<typeof priceLine>[0]> = {}) => ({
  milli: 1000,
  unitPrice: 11200,
  taxClass: 'vat' as const,
  manual: null,
  scPwd: false,
  promotions: [],
  ...over,
});

describe('POS pricing', () => {
  it('rounds half up with exact integers', () => {
    expect(mulDiv(5, 1, 2)).toBe(3);
    expect(mulDiv(4, 1, 3)).toBe(1);
    expect(mulDiv(9_000_000_000_000, 3, 7)).toBe(3_857_142_857_143);
    expect(vatInside(11200, 1200)).toBe(1200);
    expect(vatInside(100, 1200)).toBe(11);
  });

  it('splits a VAT-inclusive price into vatable sales and VAT', () => {
    const r = priceLine(line({ milli: 2000 }), VAT);
    expect(r).toMatchObject({ gross: 22400, discount: 0, net: 22400, vatable: 20000, vat: 2400 });
    expect(r.vatable + r.vat).toBe(r.net);
  });

  it('shows no VAT breakdown for a seller not registered for VAT', () => {
    expect(priceLine(line(), NON_VAT)).toMatchObject({ net: 11200, vatable: 0, vat: 0, vatExempt: 0 });
  });

  it('removes VAT, then takes the senior or PWD discount from the VAT-exclusive price', () => {
    const r = priceLine(line({ scPwd: true }), VAT);
    expect(r).toMatchObject({
      gross: 11200,
      vatExemption: 1200,
      discount: 2000,
      net: 8000,
      taxClass: 'vat_exempt',
      vatExempt: 8000,
      vat: 0,
      discountKind: 'sc_pwd',
    });
    // A VAT-exempt item, or a non-VAT seller: the discount comes off the full price.
    expect(priceLine(line({ scPwd: true, taxClass: 'vat_exempt' }), VAT)).toMatchObject({
      vatExemption: 0,
      discount: 2240,
      net: 8960,
    });
    expect(priceLine(line({ scPwd: true }), NON_VAT)).toMatchObject({ vatExemption: 0, net: 8960 });
  });

  it('applies the best promotion the quantity qualifies for, or the manual discount instead', () => {
    const promotions = [
      { id: 'p1', name: '5% off', kind: 'percent' as const, value: 500, minMilli: 1000 },
      { id: 'p2', name: 'Buy 3', kind: 'amount' as const, value: 1000, minMilli: 3000 },
    ];
    expect(priceLine(line({ milli: 2000, promotions }), VAT)).toMatchObject({
      promotionId: 'p1',
      discount: 1120,
      net: 21280,
    });
    expect(priceLine(line({ milli: 3000, promotions }), VAT)).toMatchObject({
      promotionId: 'p2',
      discount: 3000,
    });
    expect(
      priceLine(line({ milli: 3000, promotions, manual: { kind: 'amount', value: 50_000 } }), VAT),
    ).toMatchObject({ discountKind: 'manual', promotionId: null, discount: 33600, net: 0 });
    expect(priceLine(line({ scPwd: true, promotions }), VAT).discountKind).toBe('sc_pwd');
  });

  it('adds lines up so the sale totals reconcile', () => {
    const lines = [priceLine(line({ milli: 1500 }), VAT), priceLine(line({ scPwd: true }), VAT)];
    const t = totals(lines);
    expect(t.subtotal - t.discountTotal - t.vatExemption).toBe(t.total);
    expect(t.vatableSales + t.vatAmount + t.vatExemptSales + t.zeroRatedSales).toBe(t.total);
    expect(t.scPwdDiscount).toBe(2000);
  });

  it('gives change only from cash and refuses card overpayment or a short payment', () => {
    const ok = applyPayments(10000, [
      { method: 'gcash', amount: 4000, reference: 'R1' },
      { method: 'cash', amount: 10000, reference: null },
    ]);
    expect(ok).toEqual({
      ok: true,
      result: {
        applied: [
          { method: 'gcash', amount: 4000, tendered: 4000, reference: 'R1' },
          { method: 'cash', amount: 6000, tendered: 10000, reference: null },
        ],
        tendered: 14000,
        change: 4000,
      },
    });
    expect(applyPayments(10000, [{ method: 'card', amount: 10001, reference: 'X' }])).toEqual({
      ok: false,
      reason: 'overpaid',
    });
    expect(applyPayments(10000, [{ method: 'cash', amount: 9999, reference: null }])).toEqual({
      ok: false,
      reason: 'short',
    });
    expect(applyPayments(0, [])).toMatchObject({ ok: true, result: { change: 0 } });
  });

  it('refunds partial returns in proportion and the last units exactly', () => {
    const sold = { milli: 3000, net: 10000, vatable: 8929, vat: 1071, vatExempt: 0, zeroRated: 0 };
    const none = { milli: 0, net: 0, vatable: 0, vat: 0, vatExempt: 0, zeroRated: 0 };
    const first = refundShare(sold, none, 1000);
    expect(first).toEqual({ net: 3333, vatable: 2976, vat: 357, vatExempt: 0, zeroRated: 0 });
    const after = { milli: 1000, ...first };
    const second = refundShare(sold, after, 1000);
    const rest = refundShare(
      sold,
      {
        milli: 2000,
        net: first.net + second.net,
        vatable: first.vatable + second.vatable,
        vat: first.vat + second.vat,
        vatExempt: 0,
        zeroRated: 0,
      },
      1000,
    );
    expect(first.net + second.net + rest.net).toBe(10000);
    expect(first.vat + second.vat + rest.vat).toBe(1071);
    expect(() => refundShare(sold, none, 3001)).toThrow();
  });

  it('prices an offline line as the till sold it, recomputing VAT and the senior/PWD discount', () => {
    const given = {
      milli: 2000,
      unitPrice: 10000,
      taxClass: 'vat' as const,
      promotionId: null,
      promotionName: null,
    };
    expect(priceGiven({ ...given, discountKind: 'manual', discount: 2000 }, VAT)).toMatchObject({
      gross: 20000,
      discount: 2000,
      net: 18000,
      vat: 1929,
      vatable: 16071,
    });
    // A discount larger than the line is capped; a zero discount is no discount.
    expect(priceGiven({ ...given, discountKind: 'manual', discount: 99999 }, VAT)).toMatchObject({ net: 0 });
    expect(priceGiven({ ...given, discountKind: 'promotion', discount: 0 }, VAT).discountKind).toBe('none');
    // The till's senior/PWD figure is ignored: the server applies the rules.
    expect(
      priceGiven({ ...given, milli: 1000, unitPrice: 11200, discountKind: 'sc_pwd', discount: 1 }, VAT),
    ).toEqual(priceLine(line({ scPwd: true }), VAT));
  });
});
