import {
  formatDocNo,
  type OfflinePack,
  pricing,
  type Quote,
  type Receipt,
  type TenderMethod,
} from '@abos/contracts';

/**
 * Pricing on an offline till (ADR-023). It uses the same pure functions as the API
 * (`pricing` from @abos/contracts) and the prices and promotions in the till's offline pack, so
 * the total the till shows is the total the server computes when the sale is synced.
 */

export type PackItem = OfflinePack['items'][number];
export type PackBatch = OfflinePack['livestockBatches'][number];

/** A pack item's identity: its variant, or its species listing for livestock. */
export const packItemKey = (i: { variantId: string | null; listingId: string | null }): string =>
  i.variantId ?? i.listingId ?? '';

/**
 * Saleable livestock left at this till offline: the pack's batches less the heads and animals of
 * sales kept on the till since the pack was issued.
 */
export function livestockLeft(
  pack: OfflinePack,
  queued: {
    queuedAt: string;
    status: string;
    sale: { lines: { batchId?: string | null; itemId?: string | null; quantity: number }[] };
  }[],
): PackBatch[] {
  const heads = new Map<string, number>();
  const sold = new Set<string>();
  for (const q of queued) {
    if (q.status !== 'pending' || q.queuedAt <= pack.issuedAt) continue;
    for (const l of q.sale.lines) {
      if (!l.batchId) continue;
      heads.set(l.batchId, (heads.get(l.batchId) ?? 0) + l.quantity);
      if (l.itemId) sold.add(l.itemId);
    }
  }
  return pack.livestockBatches.map((b) => ({
    ...b,
    onHand: Math.max(0, b.onHand - (heads.get(b.batchId) ?? 0)),
    items: b.items.filter((i) => !sold.has(i.itemId)),
  }));
}

/** round(quantity × 1000), as the API's toMilli. */
export const toMilli = (q: number): number => Math.round(q * 1000);

/** Today's date on this device, as YYYY-MM-DD (the server uses the branch's business date). */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The promotions an item qualifies for, filtered as the API does (minimum quantity is checked by priceLine). */
export function promotionsFor(item: PackItem, pack: OfflinePack, date: string): pricing.PromotionCandidate[] {
  const branchId = pack.terminal.branchId;
  return pack.promotions
    .filter(
      (p) =>
        p.status === 'active' &&
        (p.branchId === null || p.branchId === branchId) &&
        (p.startsOn === null || p.startsOn <= date) &&
        (p.endsOn === null || p.endsOn >= date) &&
        (p.scope === 'all' ||
          (p.scope === 'category' && p.targetId !== null && p.targetId === item.categoryId) ||
          (p.scope === 'product' && p.targetId === item.productId) ||
          (p.scope === 'variant' && p.targetId === item.variantId)),
    )
    .map((p) => ({ id: p.id, name: p.name, kind: p.kind, value: p.value, minMilli: toMilli(p.minQuantity) }));
}

export interface OfflineCartLine {
  item: PackItem;
  quantity: number;
  manual: pricing.Discount | null;
  scPwd: boolean;
  /** Livestock: the batch the heads come from (and the animal, when tracked). */
  livestock?: { batchId: string; batchNumber: string; itemId: string | null } | null;
}

export function describe(item: { productName: string; variantName: string | null }): string {
  return item.variantName ? `${item.productName} ${item.variantName}` : item.productName;
}

/**
 * Prices a cart from the pack, in the API's Quote shape. A manual discount is applied only when the
 * pack says the cashier holds pos.discount; the senior/PWD discount only when the tenant offers it
 * and the holder's details are given (`applyScPwd`).
 */
export function priceOffline(
  lines: OfflineCartLine[],
  pack: OfflinePack,
  applyScPwd: boolean,
  date = localDate(),
): Quote {
  const s = pack.settings;
  const tax: pricing.TaxSettings = {
    vatRegistered: s.vatRegistered,
    vatRateBp: s.vatRateBp,
    scPwdRateBp: s.scPwdRateBp,
  };
  const mayDiscount = pack.permissions.includes('pos.discount');
  const priced = lines.map((l) => {
    const milli = toMilli(l.quantity);
    const result = pricing.priceLine(
      {
        milli,
        unitPrice: l.item.price,
        taxClass: l.item.taxClass,
        manual: mayDiscount ? l.manual : null,
        scPwd: s.scPwdEnabled && applyScPwd && l.scPwd,
        // No promotions on livestock (ADR-029).
        promotions: l.item.listingId ? [] : promotionsFor(l.item, pack, date),
      },
      tax,
    );
    return {
      variantId: l.item.variantId,
      // Service bills are charged online only.
      serviceBillLineId: null,
      orderItemId: null,
      listingId: l.item.listingId,
      batchId: l.livestock?.batchId ?? null,
      batchNumber: l.livestock?.batchNumber ?? null,
      itemId: l.livestock?.itemId ?? null,
      sku: l.item.sku,
      description: describe(l.item),
      quantity: milli / 1000,
      unitPrice: l.item.price,
      ...result,
      // Price lists need the customer record, which is online only.
      priceListId: null,
    };
  });
  const t = pricing.totals(priced);
  // Customers, points and accounts are online only (Milestone 5a).
  return { currency: s.currency, ...t, lines: priced, customerId: null, loyalty: null };
}

/** The lines of an offline sale for POST /pos/offline-sales, from the till's own quote. */
export function offlineLines(q: Quote) {
  return q.lines.map((l) => ({
    variantId: l.variantId,
    listingId: l.listingId,
    batchId: l.batchId,
    itemId: l.itemId,
    quantity: l.quantity,
    lotId: null,
    unitPrice: l.unitPrice,
    discountKind: l.discountKind,
    promotionId: l.discountKind === 'promotion' ? l.promotionId : null,
    discount: l.discountKind === 'none' ? 0 : l.discount,
  }));
}

export interface TenderIn {
  /** Offline tills take only the POS payment methods; points and account need the server. */
  method: TenderMethod;
  amount: number;
  reference: string | null;
}

/** The invoice a till prints for a sale it recorded itself, laid out like the server's. */
export function offlineReceipt(input: {
  pack: OfflinePack;
  tenantName: string;
  cashierName: string | null;
  invoiceNo: number;
  soldAt: string;
  quote: Quote;
  payments: TenderIn[];
  customer: { name: string; tin: string | null; address: string | null } | null;
  scPwd: { kind: 'senior' | 'pwd'; idNumber: string; name: string; tin: string | null } | null;
}): Receipt {
  const { pack, quote: q } = input;
  const s = pack.settings;
  const t = pack.terminal;
  const paid = pricing.applyPayments(q.total, input.payments);
  const applied = paid.ok ? paid.result.applied : [];
  return {
    kind: 'sale',
    registeredName: s.registeredName ?? pack.tenantName,
    tin: s.tin,
    vatRegistered: s.vatRegistered,
    businessAddress: s.businessAddress,
    branchName: t.branchName,
    branchAddress: pack.branchAddress,
    terminalCode: t.code,
    machineId: t.machineId,
    serialNumber: t.serialNumber,
    ptuNumber: t.ptuNumber,
    ptuDate: t.ptuDate,
    number: formatDocNo(input.invoiceNo),
    originalInvoiceNumber: null,
    issuedAt: input.soldAt,
    cashierName: input.cashierName,
    customerName: input.customer?.name ?? null,
    customerTin: input.customer?.tin ?? null,
    customerAddress: input.customer?.address ?? null,
    scPwd: input.scPwd,
    lines: q.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      amount: l.gross,
      discount: l.discount + l.vatExemption,
      taxClass: l.taxClass,
    })),
    totals: {
      currency: q.currency,
      subtotal: q.subtotal,
      discountTotal: q.discountTotal,
      scPwdDiscount: q.scPwdDiscount,
      vatExemption: q.vatExemption,
      vatableSales: q.vatableSales,
      vatAmount: q.vatAmount,
      vatExemptSales: q.vatExemptSales,
      zeroRatedSales: q.zeroRatedSales,
      total: q.total,
    },
    payments: applied.map((p) => ({
      method: p.method as TenderMethod,
      amount: p.amount,
      reference: p.reference,
    })),
    tendered: paid.ok ? paid.result.tendered : 0,
    change: paid.ok ? paid.result.change : 0,
    loyalty: null,
    voided: false,
    footer: s.receiptFooter,
  };
}

/** Items in the pack matching a scan or search, exact barcode or SKU first (like GET /pos/items). */
export function searchPack(pack: OfflinePack, term: string, limit = 20): (PackItem & { exact: boolean })[] {
  const q = term.trim().toLowerCase();
  if (!q) return [];
  const exact: (PackItem & { exact: boolean })[] = [];
  const named: (PackItem & { exact: boolean })[] = [];
  for (const i of pack.items) {
    if (i.sku.toLowerCase() === q || i.barcodes.some((b) => b.toLowerCase() === q))
      exact.push({ ...i, exact: true });
    else if (
      i.productName.toLowerCase().includes(q) ||
      (i.variantName ?? '').toLowerCase().includes(q) ||
      i.sku.toLowerCase().includes(q)
    )
      named.push({ ...i, exact: false });
    if (exact.length >= limit) break;
  }
  return [...exact, ...named].slice(0, limit);
}
