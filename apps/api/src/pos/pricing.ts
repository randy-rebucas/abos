import { pricing } from '@abos/contracts';

/** POS pricing lives in @abos/contracts (pos-pricing.ts) so the offline till uses the same code. */
export const {
  mulDiv,
  vatInside,
  discountAmount,
  priceLine,
  totals,
  applyPayments,
  refundShare,
  priceGiven,
} = pricing;
export type TaxClass = pricing.TaxClass;
export type DiscountKind = pricing.DiscountKind;
export type TaxSettings = pricing.TaxSettings;
export type Discount = pricing.Discount;
export type PromotionCandidate = pricing.PromotionCandidate;
export type LineInput = pricing.LineInput;
export type LineResult = pricing.LineResult;
export type Totals = pricing.Totals;
export type PaymentIn = pricing.PaymentIn;
export type PaymentsResult = pricing.PaymentsResult;
export type LineAmounts = pricing.LineAmounts;
