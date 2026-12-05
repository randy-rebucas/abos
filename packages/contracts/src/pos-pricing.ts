/** round(milli × unit price / 1000), half away from zero: the value of a quantity in thousandths. */
export function lineValue(milli: number, unitPrice: number): number {
  const p = BigInt(milli) * BigInt(unitPrice);
  const neg = p < 0n;
  const a = neg ? -p : p;
  const r = (a + 500n) / 1000n;
  return Number(neg ? -r : r);
}

/**
 * POS pricing, as pure functions (ADR-022), shared by the API and the offline till (ADR-023) so
 * both compute the same totals. Prices include VAT. All money is integer minor units
 * and every division rounds half up with BigInt, so totals never drift.
 *
 * Per line:
 *   gross = quantity × unit price
 *   ordinary line: discount = the manual discount if given, else the best promotion;
 *                  net = gross − discount; VAT (VAT-registered, class vat) = net × r / (1 + r)
 *   senior citizen or PWD line (RA 9994, RA 10754): for a VAT-registered seller and a VAT item,
 *                  the VAT is removed first (vatExemption) and the discount is taken from the
 *                  VAT-exclusive price; the line becomes a VAT-exempt sale. Otherwise the discount
 *                  is taken from the gross. Promotions and manual discounts do not stack with it.
 * Which goods qualify is the tenant's call (the cashier marks the lines); confirm with a tax adviser.
 */

/** round(a × b / c), half up, for non-negative integers. */
export function mulDiv(a: number, b: number, c: number): number {
  if (c <= 0) throw new Error('mulDiv by zero');
  const p = BigInt(a) * BigInt(b);
  const C = BigInt(c);
  return Number((p * 2n + C) / (2n * C));
}

/** The VAT inside a VAT-inclusive amount. */
export function vatInside(amount: number, rateBp: number): number {
  return mulDiv(amount, rateBp, 10000 + rateBp);
}

export type TaxClass = 'vat' | 'vat_exempt' | 'zero_rated';
export type DiscountKind = 'none' | 'promotion' | 'manual' | 'sc_pwd';

export interface TaxSettings {
  vatRegistered: boolean;
  vatRateBp: number;
  scPwdRateBp: number;
}

export interface Discount {
  kind: 'percent' | 'amount';
  /** percent: basis points; amount: minor units off each unit. */
  value: number;
}

export interface PromotionCandidate extends Discount {
  id: string;
  name: string;
  /** In thousandths. */
  minMilli: number;
}

export interface LineInput {
  milli: number;
  unitPrice: number;
  taxClass: TaxClass;
  manual: Discount | null;
  scPwd: boolean;
  promotions: readonly PromotionCandidate[];
}

export interface LineResult {
  gross: number;
  discountKind: DiscountKind;
  promotionId: string | null;
  promotionName: string | null;
  discount: number;
  vatExemption: number;
  net: number;
  taxClass: TaxClass;
  vatable: number;
  vat: number;
  vatExempt: number;
  zeroRated: number;
}

/** What a discount takes off `base` for `milli` units, never more than the base. */
export function discountAmount(d: Discount, base: number, milli: number): number {
  const off = d.kind === 'percent' ? mulDiv(base, d.value, 10000) : lineValue(milli, d.value);
  return Math.min(off, base);
}

export function priceLine(input: LineInput, tax: TaxSettings): LineResult {
  const gross = lineValue(input.milli, input.unitPrice);
  const vatItem = tax.vatRegistered && input.taxClass === 'vat';

  if (input.scPwd) {
    const vatExemption = vatItem ? vatInside(gross, tax.vatRateBp) : 0;
    const base = gross - vatExemption;
    const discount = mulDiv(base, tax.scPwdRateBp, 10000);
    const net = base - discount;
    const taxClass: TaxClass = vatItem ? 'vat_exempt' : input.taxClass;
    return {
      gross,
      discountKind: 'sc_pwd',
      promotionId: null,
      promotionName: null,
      discount,
      vatExemption,
      net,
      taxClass,
      ...split(net, taxClass, tax),
    };
  }

  let discountKind: DiscountKind = 'none';
  let discount = 0;
  let promo: PromotionCandidate | null = null;
  if (input.manual) {
    discountKind = 'manual';
    discount = discountAmount(input.manual, gross, input.milli);
  } else {
    for (const p of input.promotions) {
      if (input.milli < p.minMilli) continue;
      const off = discountAmount(p, gross, input.milli);
      if (off > discount) {
        discount = off;
        promo = p;
      }
    }
    if (promo) discountKind = 'promotion';
  }
  const net = gross - discount;
  return {
    gross,
    discountKind,
    promotionId: promo?.id ?? null,
    promotionName: promo?.name ?? null,
    discount,
    vatExemption: 0,
    net,
    taxClass: input.taxClass,
    ...split(net, input.taxClass, tax),
  };
}

/** The VAT breakdown of a net amount. A seller not registered for VAT shows none. */
function split(net: number, taxClass: TaxClass, tax: TaxSettings) {
  if (!tax.vatRegistered) return { vatable: 0, vat: 0, vatExempt: 0, zeroRated: 0 };
  if (taxClass === 'vat') {
    const vat = vatInside(net, tax.vatRateBp);
    return { vatable: net - vat, vat, vatExempt: 0, zeroRated: 0 };
  }
  if (taxClass === 'vat_exempt') return { vatable: 0, vat: 0, vatExempt: net, zeroRated: 0 };
  return { vatable: 0, vat: 0, vatExempt: 0, zeroRated: net };
}

export interface Totals {
  subtotal: number;
  discountTotal: number;
  scPwdDiscount: number;
  vatExemption: number;
  vatableSales: number;
  vatAmount: number;
  vatExemptSales: number;
  zeroRatedSales: number;
  total: number;
}

export function totals(lines: readonly LineResult[]): Totals {
  const sum = (f: (l: LineResult) => number) => lines.reduce((a, l) => a + f(l), 0);
  return {
    subtotal: sum((l) => l.gross),
    discountTotal: sum((l) => l.discount),
    scPwdDiscount: sum((l) => (l.discountKind === 'sc_pwd' ? l.discount : 0)),
    vatExemption: sum((l) => l.vatExemption),
    vatableSales: sum((l) => l.vatable),
    vatAmount: sum((l) => l.vat),
    vatExemptSales: sum((l) => l.vatExempt),
    zeroRatedSales: sum((l) => l.zeroRated),
    total: sum((l) => l.net),
  };
}

export interface PaymentIn {
  method: string;
  amount: number;
  reference: string | null;
}

export interface PaymentsResult {
  applied: { method: string; amount: number; tendered: number; reference: string | null }[];
  tendered: number;
  change: number;
}

/**
 * Applies payments to a total. Non-cash payments may not exceed what is left to pay; cash may,
 * and the excess is change. Every payment must be used (no zero-amount lines).
 */
export function applyPayments(
  total: number,
  payments: readonly PaymentIn[],
): { ok: true; result: PaymentsResult } | { ok: false; reason: 'short' | 'overpaid' } {
  const nonCash = payments.filter((p) => p.method !== 'cash');
  const cash = payments.filter((p) => p.method === 'cash');
  const nonCashSum = nonCash.reduce((a, p) => a + p.amount, 0);
  if (nonCashSum > total) return { ok: false, reason: 'overpaid' };
  const cashSum = cash.reduce((a, p) => a + p.amount, 0);
  if (nonCashSum + cashSum < total) return { ok: false, reason: 'short' };
  let cashDue = total - nonCashSum;
  if (cash.length > 0 && cashDue === 0) return { ok: false, reason: 'overpaid' };
  const applied: PaymentsResult['applied'] = nonCash.map((p) => ({
    method: p.method,
    amount: p.amount,
    tendered: p.amount,
    reference: p.reference,
  }));
  for (const p of cash) {
    const amount = Math.min(p.amount, cashDue);
    cashDue -= amount;
    applied.push({ method: 'cash', amount, tendered: p.amount, reference: p.reference });
  }
  const tendered = payments.reduce((a, p) => a + p.amount, 0);
  return { ok: true, result: { applied, tendered, change: tendered - total } };
}

export interface LineAmounts {
  net: number;
  vatable: number;
  vat: number;
  vatExempt: number;
  zeroRated: number;
}

/**
 * The share of a sale line refunded for `milli` more units, given what was already returned.
 * Returning the last units refunds exactly what is left, so a full return refunds the full line.
 */
export function refundShare(
  line: LineAmounts & { milli: number },
  returned: LineAmounts & { milli: number },
  milli: number,
): LineAmounts {
  const left = line.milli - returned.milli;
  if (milli > left) throw new Error('refundShare beyond the line');
  if (milli === left)
    return {
      net: line.net - returned.net,
      vatable: line.vatable - returned.vatable,
      vat: line.vat - returned.vat,
      vatExempt: line.vatExempt - returned.vatExempt,
      zeroRated: line.zeroRated - returned.zeroRated,
    };
  const part = (v: number) => mulDiv(v, milli, line.milli);
  const vat = part(line.vat);
  const vatExempt = part(line.vatExempt);
  const zeroRated = part(line.zeroRated);
  const net = part(line.net);
  const vatable = line.vatable === 0 ? 0 : net - vat;
  return { net, vatable, vat, vatExempt, zeroRated };
}

/**
 * Prices a line the way an offline till sold it (ADR-023): its unit price and, for promotion and
 * manual lines, its discount amount are taken as given, because the sale already happened; VAT,
 * the senior/PWD discount and the VAT exemption are recomputed with the same rules as online.
 */
export function priceGiven(
  input: {
    milli: number;
    unitPrice: number;
    taxClass: TaxClass;
    discountKind: DiscountKind;
    promotionId: string | null;
    promotionName: string | null;
    discount: number;
  },
  tax: TaxSettings,
): LineResult {
  if (input.discountKind === 'sc_pwd')
    return priceLine(
      {
        milli: input.milli,
        unitPrice: input.unitPrice,
        taxClass: input.taxClass,
        manual: null,
        scPwd: true,
        promotions: [],
      },
      tax,
    );
  const gross = lineValue(input.milli, input.unitPrice);
  const discount = input.discountKind === 'none' ? 0 : Math.min(input.discount, gross);
  const net = gross - discount;
  return {
    gross,
    discountKind: discount > 0 ? input.discountKind : 'none',
    promotionId: input.discountKind === 'promotion' && discount > 0 ? input.promotionId : null,
    promotionName: input.discountKind === 'promotion' && discount > 0 ? input.promotionName : null,
    discount,
    vatExemption: 0,
    net,
    taxClass: input.taxClass,
    ...split(net, input.taxClass, tax),
  };
}
