'use client';

import type {
  PosCustomer,
  PosItem,
  PosSettings,
  Quote,
  Receipt,
  Sale,
  SaleableBatch,
  ServiceBill,
  ServiceLine,
  TenderMethod,
  Terminal,
  TillOrder,
} from '@abos/contracts';
import { formatDocNo, pricing, REFERENCE_REQUIRED } from '@abos/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Minus, Plus, Printer, Search, Tag, Trash2, Wrench, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { OfflineBadge, type OfflineTill } from '@/components/offline-till';
import { ReceiptView, useReceiptPrinter } from '@/components/receipt';
import { TillCustomer } from '@/components/till-customer';
import { TillOnlineOrders } from '@/components/till-online-orders';
import { TillServiceBills } from '@/components/till-service-bills';
import { Alert, Button, Checkbox, Field, Input, Select } from '@/components/ui';
import { api, ApiError, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, formatQty, moneyInput, parseMoney, parseQty } from '@/lib/format';
import { parsePoints } from '@/lib/crm';
import {
  livestockLeft,
  offlineLines,
  offlineReceipt,
  type OfflineCartLine,
  type PackBatch,
  type PackItem,
  packItemKey,
  priceOffline,
  searchPack,
} from '@/lib/offline-pricing';
import { claimNumber, enqueue, isOfflineError, refreshTill, releaseNumber } from '@/lib/offline-till';
import { loadPrinterPrefs, PAYMENT_LABELS, parsePercent, posErrorMessage, usePosAccess } from '@/lib/pos';
import { takePosDraft } from '@/lib/pos-draft';
import { useIdempotencyKey } from '@/lib/queries';

interface CartLine {
  key: string;
  item: PosItem;
  quantity: string;
  discount: { kind: 'percent' | 'amount'; value: string } | null;
  scPwd: boolean;
  /** Livestock: a batch the cashier chose (null: oldest first), a tank in it, and the animal when tracked. */
  batchId: string | null;
  tankId: string | null;
  itemId: string | null;
  /** A line of a service bill (Milestone 11a): charged whole, at the bill's price, for its customer. */
  bill: BillRef | null;
  /** A line of an online order (Milestone 11b): handed over whole, at the ordered price. */
  order: OrderRef | null;
}

interface OrderRef {
  id: string;
  number: string;
  lineId: string;
  /** The order's customer record, when the buyer linked one; the sale must be theirs. */
  customerId: string | null;
}

interface BillRef {
  id: string;
  number: string;
  lineId: string;
  customerId: string;
}

type PricedLine = Quote['lines'][number];

/**
 * The priced lines of each cart line. The server may split one livestock line over several
 * batches (oldest first), so a cart line can have more than one priced line; they come in order.
 */
function groupPriced(lines: CartLine[], priced: PricedLine[] | undefined): (PricedLine[] | undefined)[] {
  const out: (PricedLine[] | undefined)[] = [];
  let at = 0;
  let ok = priced !== undefined;
  for (const l of lines) {
    if (!ok || !priced) {
      out.push(undefined);
      continue;
    }
    if (l.bill) {
      const one = priced[at];
      if (one && one.serviceBillLineId === l.bill.lineId) {
        out.push([one]);
        at++;
      } else {
        ok = false;
        out.push(undefined);
      }
    } else if (l.item.listingId) {
      const need = parseQty(l.quantity) ?? 0;
      const group: PricedLine[] = [];
      let sum = 0;
      while (sum < need && at < priced.length && priced[at]!.listingId === l.item.listingId) {
        group.push(priced[at]!);
        sum += priced[at]!.quantity;
        at++;
      }
      if (group.length === 0 || sum !== need) {
        ok = false;
        out.push(undefined);
      } else out.push(group);
    } else {
      const one = priced[at];
      if (
        one &&
        one.variantId === l.item.variantId &&
        !one.serviceBillLineId &&
        (one.orderItemId ?? null) === (l.order?.lineId ?? null)
      ) {
        out.push([one]);
        at++;
      } else {
        ok = false;
        out.push(undefined);
      }
    }
  }
  return out;
}

/** One figure for a cart line split over batches: the amounts added up. */
function combine(group: PricedLine[] | undefined): PricedLine | undefined {
  if (!group || group.length === 0) return undefined;
  if (group.length === 1) return group[0];
  const sum = (f: (x: PricedLine) => number) => group.reduce((a, x) => a + f(x), 0);
  return {
    ...group[0]!,
    gross: sum((x) => x.gross),
    net: sum((x) => x.net),
    discount: sum((x) => x.discount),
    vatExemption: sum((x) => x.vatExemption),
  };
}

interface Tender {
  key: string;
  method: TenderMethod;
  amount: number;
  reference: string | null;
  /** For a points payment: the points redeemed (amount = points × point value). */
  points?: number;
}

/** What the screen shows after a sale, online or kept on the till. */
interface Done {
  invoiceNumber: string;
  total: number;
  change: number;
  /** Null for a sale kept on the till until it syncs. */
  saleId: string | null;
  receipt: Receipt | null;
  offline: boolean;
  /** Loyalty points the customer earned on the sale (online sales with a customer). */
  pointsEarned: number;
}

type Completed =
  | { kind: 'online'; sale: Sale }
  | {
      kind: 'offline';
      invoiceNo: number;
      receipt: Receipt | null;
      total: number;
      change: number;
      cash: boolean;
    };

const TIN_RE = /^\d{3}-\d{3}-\d{3}(-\d{3,5})?$/;
const BIG = 'min-h-11 text-base';

/** Methods that need the slip, wallet or bank reference (never points or account). */
const needsReference = (m: TenderMethod) => (REFERENCE_REQUIRED as readonly string[]).includes(m);

const ONLINE_ONLY =
  'Customers, points and charging to account need a connection. Remove the customer to sell offline.';

function itemLabel(i: { productName: string; variantName: string | null }) {
  return i.variantName ? `${i.productName} · ${i.variantName}` : i.productName;
}

/**
 * A service bill line shown as a cart item. The server prices it from the bill (its price, the
 * catalog item's tax class); only the name, SKU and price here are displayed.
 */
function billItem(l: ServiceLine): PosItem {
  return {
    variantId: l.variantId,
    listingId: null,
    productId: null,
    sku: l.sku,
    productName: l.description,
    variantName: null,
    price: l.unitPrice,
    taxClass: 'vat',
    kind: l.kind,
    stockUnit: '',
    trackExpiry: false,
    individualTracking: false,
    onHand: null,
    exact: false,
  };
}

/** An online order line shown as a cart item; the server prices it from the order. */
function orderItem(l: TillOrder['lines'][number]): PosItem {
  return {
    variantId: l.variantId,
    listingId: l.listingId,
    productId: null,
    sku: l.sku,
    productName: l.description,
    variantName: null,
    price: l.unitPrice,
    taxClass: 'vat',
    kind: l.listingId ? 'livestock' : l.kind === 'fee' ? 'service' : 'product',
    stockUnit: '',
    trackExpiry: false,
    individualTracking: false,
    onHand: null,
    exact: false,
  };
}

/** Turns the cart into the API's line input; problems are reported per line. */
function buildLines(lines: CartLine[], applyScPwd: boolean) {
  const problems: Record<string, string> = {};
  const out = lines.map((l) => {
    const qty = parseQty(l.quantity);
    if (qty === null || qty <= 0) problems[l.key] = 'Enter a quantity above zero.';
    else if (l.item.listingId && !Number.isInteger(qty))
      problems[l.key] = 'Livestock is sold in whole heads.';
    if (l.item.individualTracking && !l.itemId) problems[l.key] = 'Choose the animal.';
    let discount: { kind: 'percent' | 'amount'; value: number } | null = null;
    if (l.discount) {
      const v = l.discount.kind === 'percent' ? parsePercent(l.discount.value) : parseMoney(l.discount.value);
      if (v === null || v <= 0)
        problems[l.key] =
          l.discount.kind === 'percent' ? 'Enter a discount from 0.01 to 100%.' : 'Enter a discount amount.';
      else discount = { kind: l.discount.kind, value: v };
    }
    if (l.bill)
      return {
        variantId: null,
        listingId: null,
        serviceBillLineId: l.bill.lineId,
        orderItemId: null,
        quantity: qty ?? 0,
        lotId: null,
        batchId: null,
        tankId: null,
        itemId: null,
        discount,
        scPwd: applyScPwd && l.scPwd,
      };
    const livestock = l.item.listingId !== null;
    return {
      variantId: livestock ? null : l.item.variantId,
      listingId: l.item.listingId,
      serviceBillLineId: null,
      orderItemId: l.order?.lineId ?? null,
      quantity: qty ?? 0,
      lotId: null,
      batchId: livestock ? l.batchId : null,
      tankId: livestock && !l.itemId ? l.tankId : null,
      itemId: livestock ? l.itemId : null,
      discount,
      scPwd: applyScPwd && l.scPwd,
    };
  });
  return { lines: out, problems };
}

/** Bills a customer is likely to hand over for this amount (in centavos). */
function cashSuggestions(due: number): number[] {
  if (due <= 0) return [];
  const out = new Set<number>();
  for (const bill of [2000, 5000, 10000, 50000, 100000]) {
    const v = Math.ceil(due / bill) * bill;
    if (v > due) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 3);
}

/**
 * The cashier's screen. On a terminal that sells offline (`till` given), every sale carries an
 * invoice number from the till's blocks and a clientUuid; while the server cannot be reached the
 * till prices from its offline pack and keeps the sale until it can be sent (ADR-023).
 */
export function PosRegister({
  terminal,
  settings,
  sessionId,
  till,
}: {
  terminal: Terminal;
  settings: PosSettings;
  sessionId: string;
  till: OfflineTill | null;
}) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const access = usePosAccess();
  const offlineMode = till !== null && !till.online;
  const pack = till?.pack ?? null;
  const packItems = useMemo(
    () => new Map<string, PackItem>((pack?.items ?? []).map((i) => [packItemKey(i), i])),
    [pack],
  );
  // Offline: saleable livestock left on this till (the pack less sales kept since it was issued).
  const queue = till?.queue;
  const packBatches = useMemo(() => (pack ? livestockLeft(pack, queue ?? []) : []), [pack, queue]);
  // Offline, the till enforces the discount permission the pack says the cashier holds.
  const canDiscount = offlineMode ? (pack?.permissions.includes('pos.discount') ?? false) : access.discount;
  const currency = settings.currency;
  const money = (v: number) => formatMoney(v, currency);

  const [lines, setLines] = useState<CartLine[]>([]);
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [method, setMethod] = useState<TenderMethod>('cash');
  const [amountText, setAmountText] = useState('');
  const [reference, setReference] = useState('');
  /** The customer record on the sale (online only): price list, loyalty points and account. */
  const [cust, setCust] = useState<PosCustomer | null>(null);
  // An invoice number claimed for a sale whose answer was lost: sent again with the same key.
  const lostClaim = useRef<{ saleKey: string; claim: { invoiceNo: number; previous: number } } | null>(null);
  const [customer, setCustomer] = useState({ name: '', tin: '', address: '' });
  const [showCustomer, setShowCustomer] = useState(false);
  const [holder, setHolder] = useState({
    kind: 'senior' as 'senior' | 'pwd',
    idNumber: '',
    name: '',
    tin: '',
  });
  const [discountOpen, setDiscountOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [saleKey, renewSaleKey] = useIdempotencyKey();
  const printer = useReceiptPrinter();

  const searchRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const newSaleRef = useRef<HTMLButtonElement>(null);

  // Search and scan ------------------------------------------------------------------------------
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [highlight, setHighlight] = useState(-1);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 200);
    return () => clearTimeout(t);
  }, [text]);
  const itemsKey = (term: string) => ['pos-items', tenantId, terminal.id, term];
  const fetchItems = (term: string) =>
    api<{ items: PosItem[] }>('/pos/items', { query: { terminalId: terminal.id, q: term, limit: 20 } });
  const results = useQuery({
    queryKey: itemsKey(q),
    queryFn: () => fetchItems(q),
    enabled: q.length > 0 && !offlineMode,
    staleTime: 5_000,
    networkMode: 'always',
  });
  const reportNetworkError = till?.reportNetworkError;
  useEffect(() => {
    if (results.isError && isOfflineError(results.error)) reportNetworkError?.();
  }, [results.isError, results.error, reportNetworkError]);
  const showResults = text.trim() !== '' && q === text.trim();
  const offlineFound = useMemo(
    () => (offlineMode && pack && q ? searchPack(pack, q) : []),
    [offlineMode, pack, q],
  );
  const found: PosItem[] = showResults ? (offlineMode ? offlineFound : (results.data?.items ?? [])) : [];

  const addItem = (item: PosItem) => {
    setError(null);
    setLines((cur) => {
      // Each tracked animal is its own line; other items add up on the line already in the cart.
      const same = item.individualTracking
        ? -1
        : cur.findIndex(
            (l) =>
              !l.bill && packItemKey(l.item) === packItemKey(item) && !l.discount && !l.batchId && !l.tankId,
          );
      if (same >= 0) {
        return cur.map((l, i) => {
          if (i !== same) return l;
          const n = parseQty(l.quantity) ?? 0;
          return { ...l, quantity: String(Math.round((n + 1) * 1000) / 1000) };
        });
      }
      return [
        ...cur,
        {
          key: crypto.randomUUID(),
          item,
          quantity: '1',
          discount: null,
          scPwd: false,
          batchId: null,
          tankId: null,
          itemId: null,
          bill: null,
          order: null,
        },
      ];
    });
    setText('');
    setQ('');
    setHighlight(-1);
    searchRef.current?.focus();
  };

  // A cart drafted elsewhere (the aquarium consultant's shopping list, Milestone 9b): each item is
  // looked up and priced at this till like a search, and the cashier reviews the cart as usual.
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const draftLoaded = useRef(false);
  useEffect(() => {
    if (!tenantId || offlineMode || draftLoaded.current) return;
    draftLoaded.current = true;
    const draft = takePosDraft(tenantId);
    if (!draft) return;
    void (async () => {
      const added: CartLine[] = [];
      const missing: string[] = [];
      for (const d of draft.lines) {
        const item = await fetchItems(d.code)
          .then((r) =>
            r.items.find((i) => (d.variantId ? i.variantId === d.variantId : i.listingId === d.listingId)),
          )
          .catch(() => undefined);
        if (!item) {
          missing.push(d.name);
          continue;
        }
        // Each tracked animal is its own line, as when it is scanned.
        const copies = item.individualTracking ? Math.min(d.quantity, 50) : 1;
        for (let n = 0; n < copies; n++)
          added.push({
            key: crypto.randomUUID(),
            item,
            quantity: item.individualTracking ? '1' : String(d.quantity),
            discount: null,
            scPwd: false,
            batchId: null,
            tankId: null,
            itemId: null,
            bill: null,
            order: null,
          });
      }
      setLines((cur) => [...cur, ...added]);
      setDraftNote(
        `${added.length} ${added.length === 1 ? 'line' : 'lines'} from ${draft.label} added to the cart at this till's prices. Check quantities and stock before taking payment.${
          missing.length > 0 ? ` Not sold at this till or not found: ${missing.join(', ')}.` : ''
        }`,
      );
    })();
    // fetchItems is stable for the terminal; the draft loads once per till screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, offlineMode]);

  const onSearchEnter = async () => {
    const term = text.trim();
    if (!term) return;
    if (highlight >= 0 && found[highlight]) return addItem(found[highlight]);
    if (offlineMode) {
      const first = pack ? searchPack(pack, term)[0] : undefined;
      if (first?.exact) addItem(first);
      else setQ(term);
      return;
    }
    try {
      const res = await qc.fetchQuery({ queryKey: itemsKey(term), queryFn: () => fetchItems(term) });
      const first = res.items[0];
      if (first?.exact) addItem(first);
      else setQ(term);
    } catch (e) {
      if (isOfflineError(e)) till?.reportNetworkError();
      setError(failureMessage(e));
    }
  };

  // Pricing --------------------------------------------------------------------------------------
  const anyScPwd = settings.scPwdEnabled && lines.some((l) => l.scPwd);
  const holderReady =
    holder.idNumber.trim() !== '' &&
    holder.name.trim() !== '' &&
    (!holder.tin.trim() || TIN_RE.test(holder.tin.trim()));
  const applyScPwd = anyScPwd && holderReady;
  const built = useMemo(() => buildLines(lines, applyScPwd), [lines, applyScPwd]);
  const customerId = !offlineMode && cust ? cust.id : null;
  const quoteBody = useMemo(
    () => ({
      terminalId: terminal.id,
      customerId,
      lines: built.lines,
      scPwd: applyScPwd
        ? {
            kind: holder.kind,
            idNumber: holder.idNumber.trim(),
            name: holder.name.trim(),
            tin: holder.tin.trim() || null,
          }
        : null,
    }),
    [terminal.id, customerId, built.lines, applyScPwd, holder],
  );
  const bodyJson = JSON.stringify(quoteBody);
  const [debouncedJson, setDebouncedJson] = useState(bodyJson);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedJson(bodyJson), 300);
    return () => clearTimeout(t);
  }, [bodyJson]);
  const linesValid = lines.length > 0 && Object.keys(built.problems).length === 0;
  const quote = useQuery({
    queryKey: ['pos-quote', tenantId, debouncedJson],
    queryFn: () => api<Quote>('/sales/quote', { method: 'POST', body: JSON.parse(debouncedJson) as unknown }),
    enabled: linesValid && debouncedJson === bodyJson && !offlineMode,
    placeholderData: keepPreviousData,
    staleTime: 0,
    networkMode: 'always',
  });
  useEffect(() => {
    if (quote.isError && isOfflineError(quote.error)) reportNetworkError?.();
  }, [quote.isError, quote.error, reportNetworkError]);
  // Offline: the same pricing code as the server, with the pack's prices and promotions.
  const local = useMemo(() => {
    if (!offlineMode || !pack || !linesValid) return null;
    const cart: OfflineCartLine[] = [];
    // Heads of each batch taken by earlier lines of this cart.
    const taken = new Map<string, number>();
    const free = (b: PackBatch) => b.onHand - (taken.get(b.batchId) ?? 0);
    for (const [i, l] of lines.entries()) {
      if (l.bill)
        return {
          quote: null,
          missing: `Service bill ${l.bill.number} is charged online only. Remove it to sell offline.`,
        };
      if (l.order)
        return {
          quote: null,
          missing: `Online order ${l.order.number} is handed over online only. Remove it to sell offline.`,
        };
      const item = packItems.get(packItemKey(l.item));
      const b = built.lines[i];
      if (!item || !b)
        return {
          quote: null,
          missing: `${itemLabel(l.item)} is not in this till’s offline price list. Remove it to sell offline.`,
        };
      if (!item.listingId) {
        cart.push({ item, quantity: b.quantity, manual: b.discount, scPwd: b.scPwd });
        continue;
      }
      // Livestock offline: the chosen batch or animal, else the oldest batch with enough heads.
      const mine = packBatches.filter((x) => x.listingId === item.listingId);
      const batch = l.itemId
        ? mine.find((x) => x.items.some((a) => a.itemId === l.itemId))
        : l.batchId
          ? mine.find((x) => x.batchId === l.batchId && free(x) >= b.quantity)
          : mine.find((x) => free(x) >= b.quantity);
      if (!batch)
        return {
          quote: null,
          missing: l.itemId
            ? `That ${itemLabel(l.item)} is not saleable on this till offline.`
            : `Not enough saleable ${itemLabel(l.item)} in ${l.batchId ? 'that batch' : 'one batch'} on this till offline. Lower the quantity or choose another batch.`,
        };
      taken.set(batch.batchId, (taken.get(batch.batchId) ?? 0) + b.quantity);
      cart.push({
        item,
        quantity: b.quantity,
        manual: b.discount,
        scPwd: b.scPwd,
        livestock: { batchId: batch.batchId, batchNumber: batch.number, itemId: l.itemId },
      });
    }
    return { quote: priceOffline(cart, pack, applyScPwd), missing: null };
  }, [offlineMode, pack, linesValid, lines, packItems, packBatches, built.lines, applyScPwd]);
  const quoteCurrent = offlineMode
    ? linesValid && local?.quote != null
    : linesValid &&
      debouncedJson === bodyJson &&
      !quote.isFetching &&
      !quote.isError &&
      quote.data !== undefined;
  const priced = !linesValid ? undefined : offlineMode ? (local?.quote ?? undefined) : quote.data;
  const total = priced?.total ?? 0;
  const groups = useMemo(() => groupPriced(lines, priced?.lines), [lines, priced]);

  // Payments -------------------------------------------------------------------------------------
  // Points and account need a customer on the sale and the server (Milestone 5a).
  const loyalty =
    !offlineMode && cust ? (quote.data?.customerId === cust.id ? quote.data.loyalty : null) : null;
  const pointsHeld = tenders.reduce((a, t) => a + (t.points ?? 0), 0);
  const pointsLeft = cust ? cust.points - pointsHeld : 0;
  const canPoints =
    loyalty !== null && loyalty.pointValue > 0 && pointsLeft >= Math.max(1, loyalty.minRedeemPoints);
  const accountHeld = tenders.filter((t) => t.method === 'account').reduce((a, t) => a + t.amount, 0);
  const creditLeft = !offlineMode && cust?.creditAvailable != null ? cust.creditAvailable - accountHeld : 0;
  const canAccount = creditLeft > 0;
  const isPoints = method === 'points';
  const pendingPoints = isPoints ? parsePoints(amountText) : null;
  const pendingAmount =
    isPoints && loyalty
      ? pendingPoints === null
        ? null
        : pendingPoints * loyalty.pointValue
      : parseMoney(amountText);
  const paidAdded = tenders.reduce((a, t) => a + t.amount, 0);
  const remaining = Math.max(0, total - paidAdded);
  // Points and account are not cash: together with card and wallets they cannot exceed the total.
  const nonCashAdded = tenders.filter((t) => t.method !== 'cash').reduce((a, t) => a + t.amount, 0);
  const nonCashRoom = Math.max(0, total - nonCashAdded);
  const maxPoints = loyalty ? Math.min(pointsLeft, Math.floor(nonCashRoom / loyalty.pointValue)) : 0;
  const pending: Tender | null =
    pendingAmount && pendingAmount > 0
      ? {
          key: 'pending',
          method,
          amount: pendingAmount,
          reference: isPoints || method === 'account' ? null : reference.trim() || null,
          ...(isPoints && pendingPoints ? { points: pendingPoints } : {}),
        }
      : null;
  const allTenders = pending ? [...tenders, pending] : tenders;
  const paidTotal = allTenders.reduce((a, t) => a + t.amount, 0);
  const hasCash = allTenders.some((t) => t.method === 'cash');
  const change = quoteCurrent && hasCash && paidTotal > total ? paidTotal - total : 0;
  const refNeeded = needsReference(method);

  /** Checks a points or account payment against the customer's points, credit and the total. */
  const checkTender = (t: Tender, others: Tender[]): string | null => {
    if (t.method !== 'points' && t.method !== 'account') return null;
    if (offlineMode || !cust) return ONLINE_ONLY;
    const otherNonCash = others.filter((o) => o.method !== 'cash').reduce((a, o) => a + o.amount, 0);
    if (t.amount + otherNonCash > total)
      return 'Points and account payments cannot be more than the amount due.';
    if (t.method === 'points') {
      if (!loyalty) return 'Loyalty points cannot be used on this sale.';
      const pts = t.points ?? 0;
      const used = others.reduce((a, o) => a + (o.points ?? 0), 0);
      if (pts < Math.max(1, loyalty.minRedeemPoints))
        return `Redeem at least ${Math.max(1, loyalty.minRedeemPoints)} points at once.`;
      if (pts + used > cust.points) return `${cust.name} has ${cust.points} points.`;
    } else {
      const used = others.filter((o) => o.method === 'account').reduce((a, o) => a + o.amount, 0);
      if (cust.creditAvailable === null) return `${cust.name} cannot buy on account.`;
      if (t.amount + used > cust.creditAvailable)
        return `Only ${money(cust.creditAvailable)} of credit is available to ${cust.name}.`;
    }
    return null;
  };

  const addTender = () => {
    if (!pending)
      return setError(isPoints ? 'Enter the number of points to redeem.' : 'Enter the amount received.');
    if (refNeeded && !pending.reference)
      return setError(`Enter the ${PAYMENT_LABELS[method]} reference number.`);
    const problem = checkTender(pending, tenders);
    if (problem) return setError(problem);
    setError(null);
    setTenders([...tenders, { ...pending, key: crypto.randomUUID() }]);
    setAmountText('');
    setReference('');
    setMethod('cash');
    amountRef.current?.focus();
  };

  /** Attaches or removes the customer; points and account payments belong to the old one. */
  const changeCustomer = (next: PosCustomer | null) => {
    // A service bill is charged to its own customer: they stay on the sale while it is in the cart.
    const bill = lines.find((l) => l.bill)?.bill;
    if (bill && next?.id !== bill.customerId) {
      setError(
        `Service bill ${bill.number} is charged to its customer. Remove the bill from the sale to change the customer.`,
      );
      return;
    }
    const order = lines.find((l) => l.order?.customerId)?.order;
    if (order && next?.id !== order.customerId) {
      setError(
        `Online order ${order.number} is for its customer. Remove the order from the sale to change the customer.`,
      );
      return;
    }
    setCust(next);
    setTenders((cur) => cur.filter((t) => t.method !== 'points' && t.method !== 'account'));
    if (method === 'points' || method === 'account') {
      setMethod('cash');
      setAmountText('');
    }
    setError(null);
  };

  // Service bills (Milestone 11a): online only, with the bill's customer on the sale.
  const [billsOpen, setBillsOpen] = useState(false);
  const [billLoading, setBillLoading] = useState<string | null>(null);
  const canBills = auth.has('services') && auth.has('crm') && access.sell;
  const loadedBills = [...new Set(lines.flatMap((l) => (l.bill ? [l.bill.id] : [])))];
  const loadBill = async (chosen: ServiceBill) => {
    setError(null);
    if (offlineMode) return setError('Service bills need a connection to the server.');
    if (loadedBills.includes(chosen.id))
      return setError(`Service bill ${chosen.number} is already on this sale.`);
    const other = lines.find((l) => l.bill && l.bill.customerId !== chosen.customer.id)?.bill;
    if (other || (cust && cust.id !== chosen.customer.id))
      return setError(
        `Service bill ${chosen.number} is for ${chosen.customer.name}, and this sale is for ${cust?.name ?? 'another customer'}. Finish this sale first, or remove its customer.`,
      );
    setBillLoading(chosen.id);
    try {
      const bill = await api<ServiceBill>(`/service-bills/${chosen.id}`);
      if (bill.status !== 'open')
        throw new Error(`Service bill ${bill.number} is no longer waiting at the till.`);
      let customer = cust;
      if (!customer) {
        const found = await api<{ items: PosCustomer[] }>('/pos/customers', {
          query: { q: bill.customer.code, limit: 8 },
        });
        customer = found.items.find((c) => c.id === bill.customer.id) ?? null;
        if (!customer)
          throw new Error(
            `The bill's customer ${bill.customer.name} (${bill.customer.code}) could not be found.`,
          );
        setCust(customer);
        setTenders((cur) => cur.filter((t) => t.method !== 'points' && t.method !== 'account'));
      }
      const ref = { id: bill.id, number: bill.number, customerId: bill.customer.id };
      setLines((cur) => [
        ...cur,
        ...bill.lines.map((l): CartLine => ({
          key: crypto.randomUUID(),
          item: billItem(l),
          quantity: String(l.quantity),
          discount: null,
          scPwd: false,
          batchId: null,
          tankId: null,
          itemId: null,
          bill: { ...ref, lineId: l.id },
          order: null,
        })),
      ]);
      setBillsOpen(false);
      searchRef.current?.focus();
    } catch (e) {
      if (isOfflineError(e)) till?.reportNetworkError();
      setError(posErrorMessage(e));
    } finally {
      setBillLoading(null);
    }
  };

  // Online orders (Milestone 11b): one per sale, online only; a paid order brings its payment, and a
  // wholesale order on account its account payment (11c). Neither can be removed from the sale.
  const [ordersOpen, setOrdersOpen] = useState(false);
  const canOrders = auth.has('ecommerce') && access.sell;
  const loadedOrder = lines.find((l) => l.order)?.order ?? null;
  const loadOrder = async (o: TillOrder) => {
    setError(null);
    if (offlineMode) return setError('Online orders need a connection to the server.');
    if (loadedOrder)
      return setError(
        `Online order ${loadedOrder.number} is already on this sale. Hand over one order per sale.`,
      );
    const billCustomer = lines.find((l) => l.bill)?.bill?.customerId;
    if (
      o.customer &&
      ((cust && cust.id !== o.customer.id) || (billCustomer && billCustomer !== o.customer.id))
    )
      return setError(
        `Online order ${o.number} is for ${o.customer.name}, and this sale is for another customer. Finish this sale first, or remove its customer.`,
      );
    try {
      if (o.customer && !cust) {
        const found = await api<{ items: PosCustomer[] }>('/pos/customers', {
          query: { q: o.customer.code, limit: 8 },
        });
        const c = found.items.find((x) => x.id === o.customer!.id);
        if (!c)
          throw new Error(`The order's customer ${o.customer.name} (${o.customer.code}) could not be found.`);
        setCust(c);
        setTenders((cur) => cur.filter((t) => t.method !== 'points' && t.method !== 'account'));
      }
      const ref = { id: o.id, number: o.number, customerId: o.customer?.id ?? null };
      setLines((cur) => [
        ...cur,
        ...o.lines.map((l): CartLine => ({
          key: crypto.randomUUID(),
          item: orderItem(l),
          quantity: String(l.quantity),
          discount: null,
          scPwd: false,
          batchId: null,
          tankId: null,
          itemId: null,
          bill: null,
          order: { ...ref, lineId: l.id },
        })),
      ]);
      if (o.paidOnline > 0)
        setTenders((cur) => [
          ...cur,
          { key: `order:${o.id}`, method: 'online', amount: o.paidOnline, reference: o.paymentReference },
        ]);
      // A wholesale order on account (ADR-040): the whole total goes to the customer's account.
      if (o.onAccount > 0)
        setTenders((cur) => [
          ...cur.filter((t) => t.method !== 'account'),
          { key: `order:${o.id}`, method: 'account', amount: o.onAccount, reference: null },
        ]);
      setOrdersOpen(false);
      searchRef.current?.focus();
    } catch (e) {
      if (isOfflineError(e)) till?.reportNetworkError();
      setError(posErrorMessage(e));
    }
  };

  const resetSale = () => {
    setOrdersOpen(false);
    setBillsOpen(false);
    setLines([]);
    setTenders([]);
    setAmountText('');
    setReference('');
    setMethod('cash');
    setCust(null);
    lostClaim.current = null;
    setCustomer({ name: '', tin: '', address: '' });
    setShowCustomer(false);
    setHolder({ kind: 'senior', idNumber: '', name: '', tin: '' });
    setDiscountOpen(null);
    setError(null);
    setDone(null);
    setTimeout(() => searchRef.current?.focus(), 0);
  };

  // Completing the sale --------------------------------------------------------------------------
  const complete = useMutation({
    networkMode: 'always',
    mutationFn: async (): Promise<Completed> => {
      if (!linesValid) throw new Error('Fix the highlighted lines first.');
      if (!quoteCurrent) throw new Error('Wait for the prices to update.');
      if (anyScPwd && !holderReady)
        throw new Error(
          'Enter the senior citizen or PWD holder’s ID number and name (TIN as 123-456-789-00000).',
        );
      const usesCustomer =
        cust !== null || allTenders.some((t) => t.method === 'points' || t.method === 'account');
      if (offlineMode && usesCustomer) throw new Error(ONLINE_ONLY);
      for (const [i, t] of allTenders.entries()) {
        if (needsReference(t.method) && !t.reference)
          throw new Error(`Enter the ${PAYMENT_LABELS[t.method]} reference number.`);
        const problem = checkTender(t, allTenders.slice(0, i));
        if (problem) throw new Error(problem);
      }
      if (total > 0 && paidTotal < total)
        throw new Error(`The payments are ${money(total - paidTotal)} short of the amount due.`);
      const invoiceName = customer.name.trim();
      if (customer.tin.trim() && !TIN_RE.test(customer.tin.trim()))
        throw new Error('Customer TIN: use the format 123-456-789-00000.');
      // With a customer record and no name typed, the server prints the record's name, TIN and address.
      const customerBody = invoiceName
        ? { name: invoiceName, tin: customer.tin.trim() || null, address: customer.address.trim() || null }
        : null;
      const payments =
        total === 0
          ? []
          : allTenders.map((t) => ({ method: t.method, amount: t.amount, reference: t.reference }));
      if (!till) {
        const sale = await api<Sale>('/sales', {
          method: 'POST',
          idempotencyKey: saleKey,
          body: { ...quoteBody, customer: customerBody, payments },
        });
        return { kind: 'online', sale } satisfies Completed;
      }

      // A terminal that sells offline numbers every sale from its own blocks.
      if (!till.key) throw new Error('The till is still starting. Try again.');
      if (offlineMode) {
        if (till.offlineBlocker) throw new Error(till.offlineBlocker);
        const bad = payments.find((p) => !(settings.paymentMethods as readonly string[]).includes(p.method));
        if (bad) throw new Error(`${PAYMENT_LABELS[bad.method]} is not accepted here.`);
        const check = pricing.applyPayments(total, payments);
        if (!check.ok)
          throw new Error(
            check.reason === 'short'
              ? 'The payments do not cover the amount due. Add another payment.'
              : 'Card and e-wallet payments cannot exceed the amount due.',
          );
      }
      // A sale whose answer was lost is sent again with the number it was sent with.
      const kept = lostClaim.current?.saleKey === saleKey ? lostClaim.current.claim : null;
      let claim = kept ?? (await claimNumber(till.key));
      if (!claim && !offlineMode && tenantId) {
        // No numbers yet (or used up): ask the server for a block, then try again.
        await refreshTill(tenantId, terminal.id);
        claim = await claimNumber(till.key);
      }
      if (!claim)
        throw new Error('This till has no invoice numbers left. Connect it to the internet to get more.');

      if (!offlineMode) {
        try {
          const sale = await api<Sale>('/sales', {
            method: 'POST',
            idempotencyKey: saleKey,
            body: {
              ...quoteBody,
              invoiceNo: claim.invoiceNo,
              clientUuid: saleKey,
              customer: customerBody,
              payments,
            },
          });
          till.markContact();
          lostClaim.current = null;
          return { kind: 'online', sale } satisfies Completed;
        } catch (e) {
          const answered = e instanceof ApiError && e.status >= 400 && e.status < 500;
          if (answered && e.code !== 'idempotency_in_progress') {
            // The server refused it, so the number was not used.
            if (!kept) await releaseNumber(till.key, claim);
            lostClaim.current = null;
            throw e;
          }
          if (answered || !priced) throw e;
          if (usesCustomer) {
            // A sale with a customer cannot be kept on the till; the server may have it already.
            lostClaim.current = { saleKey, claim };
            till.reportNetworkError();
            throw new Error(
              'The connection dropped before the server confirmed the sale. When it is back, press Complete sale again: the same sale is sent and is not recorded twice.',
            );
          }
          // The answer was lost: keep the sale on the till and send it again later. If the
          // server did record it, it recognizes the clientUuid and answers duplicate.
          till.reportNetworkError();
        }
      }

      const q = priced;
      if (!q) throw new Error('Wait for the prices to update.');
      const soldAt = new Date().toISOString();
      const receipt = till.pack
        ? offlineReceipt({
            pack: till.pack,
            tenantName: auth.tenant?.tenant.name ?? '',
            cashierName: auth.me?.user.name ?? null,
            invoiceNo: claim.invoiceNo,
            soldAt,
            quote: q,
            payments,
            customer: customerBody,
            scPwd: quoteBody.scPwd,
          })
        : null;
      const cashierUserId = auth.me?.user.id;
      if (!cashierUserId) throw new Error('Sign in again to sell.');
      await enqueue({
        clientUuid: saleKey,
        key: till.key,
        queuedAt: soldAt,
        status: 'pending',
        error: null,
        receipt,
        sale: {
          clientUuid: saleKey,
          terminalId: terminal.id,
          sessionId,
          invoiceNo: claim.invoiceNo,
          soldAt,
          cashierUserId,
          customer: customerBody,
          scPwd: quoteBody.scPwd,
          lines: offlineLines(q),
          payments,
          total: q.total,
        },
      });
      void till.reload();
      const paid = pricing.applyPayments(q.total, payments);
      return {
        kind: 'offline',
        invoiceNo: claim.invoiceNo,
        receipt,
        total: q.total,
        change: paid.ok ? paid.result.change : 0,
        cash: payments.some((p) => p.method === 'cash'),
      } satisfies Completed;
    },
    onSuccess: async (res: Completed) => {
      renewSaleKey();
      setError(null);
      if (res.kind === 'offline') {
        setDone({
          invoiceNumber: formatDocNo(res.invoiceNo),
          total: res.total,
          change: res.change,
          saleId: null,
          receipt: res.receipt ?? null,
          offline: true,
          pointsEarned: 0,
        });
        if (res.receipt) await printer.print('sale', '', { cash: res.cash, receipt: res.receipt });
        setTimeout(() => newSaleRef.current?.focus(), 0);
        return;
      }
      const sale = res.sale;
      const base: Done = {
        invoiceNumber: sale.invoiceNumber,
        total: sale.total,
        change: sale.change,
        saleId: sale.id,
        receipt: null,
        offline: false,
        pointsEarned: sale.pointsEarned,
      };
      setDone(base);
      void qc.invalidateQueries({ queryKey: ['cash-session', tenantId, sale.sessionId] });
      void qc.invalidateQueries({ queryKey: ['pos-sales', tenantId] });
      void qc.invalidateQueries({ queryKey: ['pos-items', tenantId] });
      void qc.invalidateQueries({ queryKey: ['orders', tenantId] });
      void qc.invalidateQueries({ queryKey: ['service-bills', tenantId] });
      const cash = sale.payments.some((p) => p.method === 'cash');
      try {
        const receipt = await api<Receipt>(`/sales/${sale.id}/receipt`);
        setDone({ ...base, receipt });
        await printer.print('sale', sale.id, { cash, receipt });
      } catch {
        // The sale is complete either way; Print stays available.
      }
      setTimeout(() => newSaleRef.current?.focus(), 0);
    },
    onError: (e) => {
      setError(posErrorMessage(e));
      if (e instanceof ApiError && e.code === 'session_required')
        void qc.invalidateQueries({ queryKey: ['pos-terminal', tenantId, terminal.id] });
    },
  });

  // Keyboard: F2 search, F4 amount, F9 complete.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        amountRef.current?.focus();
      } else if (e.key === 'F9' && !done) {
        e.preventDefault();
        if (!complete.isPending) complete.mutate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const updateLine = (key: string, patch: Partial<CartLine>) =>
    setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const stepQty = (l: CartLine, delta: number) => {
    if (l.item.individualTracking) return;
    const n = (parseQty(l.quantity) ?? 0) + delta;
    if (n <= 0) return;
    updateLine(l.key, { quantity: String(Math.round(n * 1000) / 1000) });
  };

  // After a sale ---------------------------------------------------------------------------------
  if (done) {
    return (
      <div className="grid gap-6 lg:grid-cols-[1fr_auto]">
        <div className="space-y-4">
          <Alert kind="success">
            Sale complete: invoice <span className="font-mono">{done.invoiceNumber}</span>,{' '}
            {money(done.total)}.
            {done.offline && ' It is kept on this till and sent when the connection is back.'}
            {done.pointsEarned > 0 && ` The customer earned ${done.pointsEarned} points.`}
          </Alert>
          {done.offline && <OfflineBadge />}
          {done.change > 0 && (
            <div className="rounded-lg border border-success/20 bg-success-soft p-6 text-center">
              <p className="text-sm uppercase tracking-wide text-success">Change</p>
              <p className="text-5xl font-bold tabular-nums text-success">{money(done.change)}</p>
            </div>
          )}
          {printer.error && <Alert>{printer.error}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button ref={newSaleRef} className={`${BIG} px-6`} onClick={resetSale}>
              New sale
            </Button>
            <Button
              variant="secondary"
              className={BIG}
              busy={printer.printing}
              disabled={!done.receipt && !done.saleId}
              onClick={() =>
                void printer.print('sale', done.saleId ?? '', { receipt: done.receipt ?? undefined })
              }
            >
              <Printer className="size-4" aria-hidden /> Print receipt
            </Button>
          </div>
        </div>
        {done.receipt && (
          <div className="justify-self-center rounded-md border border-line shadow-sm">
            <ReceiptView receipt={done.receipt} paper={loadPrinterPrefs().paper} />
          </div>
        )}
        {printer.area}
      </div>
    );
  }

  // The register ---------------------------------------------------------------------------------
  // Points and account show only when this customer can use them (online, loyalty on, credit left).
  const enabledMethods: TenderMethod[] = [
    ...settings.paymentMethods,
    ...(canPoints || method === 'points' ? (['points'] as const) : []),
    ...(canAccount || method === 'account' ? (['account'] as const) : []),
  ];
  const TENDER_BUTTON: Partial<Record<TenderMethod, string>> = { account: 'Charge to account' };
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      {/* Left: search and cart */}
      <div className="min-w-0 space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-3.5 size-5 text-ink-faint" aria-hidden />
          <Input
            ref={searchRef}
            autoFocus
            type="search"
            aria-label="Scan a barcode or search for an item"
            placeholder="Scan a barcode, or type a SKU or name (F2)"
            className={`${BIG} pl-10`}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setHighlight(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void onSearchEnter();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlight((h) => Math.min(h + 1, found.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlight((h) => Math.max(h - 1, -1));
              } else if (e.key === 'Escape') {
                setText('');
                setQ('');
              }
            }}
          />
          {showResults && (
            <div className="absolute z-20 mt-1 max-h-80 w-full overflow-y-auto rounded-md border border-line bg-surface shadow-lg">
              {results.isError ? (
                <p className="px-3 py-2 text-sm text-danger">{failureMessage(results.error)}</p>
              ) : results.isFetching && found.length === 0 ? (
                <p className="px-3 py-2 text-sm text-ink-muted">Searching…</p>
              ) : found.length === 0 ? (
                <p className="px-3 py-2 text-sm text-ink-muted">No items match “{q}”.</p>
              ) : (
                <ul role="listbox" aria-label="Matching items" className="divide-y divide-line">
                  {found.map((item, i) => (
                    <li key={packItemKey(item)} role="option" aria-selected={i === highlight}>
                      <button
                        type="button"
                        onClick={() => addItem(item)}
                        className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-canvas ${
                          i === highlight ? 'bg-brand-50' : ''
                        }`}
                      >
                        <Plus className="size-4 shrink-0 text-ink-faint" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{itemLabel(item)}</span>
                          <span className="font-mono text-xs text-ink-muted">
                            {item.sku}
                            {item.exact && ' · exact match'}
                          </span>
                        </span>
                        <span className="text-right">
                          <span className="block font-medium tabular-nums">{money(item.price)}</span>
                          <span
                            className={`text-xs ${
                              item.onHand !== null && item.onHand <= 0 ? 'text-danger' : 'text-ink-muted'
                            }`}
                          >
                            {item.onHand === null
                              ? 'service'
                              : item.listingId
                                ? `${item.onHand} saleable`
                                : `${formatQty(item.onHand)} ${item.stockUnit} on hand`}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {canBills &&
          !offlineMode &&
          (billsOpen ? (
            <TillServiceBills
              branchId={terminal.branchId}
              onChoose={(b) => void loadBill(b)}
              onClose={() => setBillsOpen(false)}
              busyId={billLoading}
              loadedIds={loadedBills}
            />
          ) : (
            <Button variant="secondary" onClick={() => setBillsOpen(true)}>
              <Wrench className="size-4" aria-hidden /> Service bill
            </Button>
          ))}

        {canOrders &&
          !offlineMode &&
          (ordersOpen ? (
            <TillOnlineOrders
              terminalId={terminal.id}
              onChoose={(o) => void loadOrder(o)}
              onClose={() => setOrdersOpen(false)}
              loadedId={loadedOrder?.id ?? null}
            />
          ) : (
            <Button variant="secondary" onClick={() => setOrdersOpen(true)}>
              <Globe className="size-4" aria-hidden /> Online order
            </Button>
          ))}

        {draftNote && (
          <Alert kind="info">
            {draftNote}{' '}
            <button type="button" className="font-medium underline" onClick={() => setDraftNote(null)}>
              Dismiss
            </button>
          </Alert>
        )}
        {error && <Alert>{error}</Alert>}

        <div className="rounded-lg border border-line bg-surface">
          {lines.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-ink-muted">
              Scan or search for an item to start a sale.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {lines.map((l, i) => {
                // While a new quote loads, keep showing the last prices of lines that are still in place.
                const group = groups[i];
                const p = combine(group);
                const batches = (group ?? []).filter((g) => g.batchNumber);
                const qty = parseQty(l.quantity);
                const over = l.item.onHand !== null && qty !== null && qty > l.item.onHand;
                return (
                  <li key={l.key} className="px-3 py-2.5">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{itemLabel(l.item)}</p>
                        <p className="font-mono text-xs text-ink-muted">
                          {l.item.sku} · {money(p?.unitPrice ?? l.item.price)} each
                        </p>
                        {l.bill && <p className="text-xs text-brand-700">Service bill {l.bill.number}</p>}
                        {l.order && <p className="text-xs text-brand-700">Online order {l.order.number}</p>}
                        {batches.length > 0 && (
                          <p className="text-xs text-ink-muted">
                            Batch{' '}
                            {batches
                              .map((g) =>
                                batches.length > 1 ? `${g.batchNumber} ×${g.quantity}` : g.batchNumber,
                              )
                              .join(', ')}
                          </p>
                        )}
                        {p?.priceListId && (
                          <p className="text-xs text-brand-700">
                            {cust?.priceListName ?? 'Customer price list'} price
                          </p>
                        )}
                        {p && p.discount > 0 && (
                          <p className="text-xs text-success">
                            {p.discountKind === 'promotion'
                              ? (p.promotionName ?? 'Promotion')
                              : p.discountKind === 'manual'
                                ? 'Manual discount'
                                : 'SC/PWD discount'}{' '}
                            −{money(p.discount)}
                            {p.vatExemption > 0 && ` · VAT exempt −${money(p.vatExemption)}`}
                          </p>
                        )}
                        {over && (
                          <p className="text-xs text-warn">
                            Only {formatQty(l.item.onHand)} {l.item.stockUnit} on hand when searched.
                          </p>
                        )}
                        {built.problems[l.key] && (
                          <p className="text-xs text-danger">{built.problems[l.key]}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="secondary"
                          className="size-11 px-0"
                          aria-label={`One less ${l.item.sku}`}
                          disabled={l.item.individualTracking || l.bill !== null || l.order !== null}
                          onClick={() => stepQty(l, -1)}
                        >
                          <Minus className="size-4" aria-hidden />
                        </Button>
                        <div className="w-20">
                          <Input
                            aria-label={`Quantity of ${l.item.sku}`}
                            inputMode={l.item.listingId ? 'numeric' : 'decimal'}
                            value={l.quantity}
                            readOnly={l.item.individualTracking || l.bill !== null || l.order !== null}
                            title={
                              l.bill
                                ? 'A service bill is charged as billed.'
                                : l.order
                                  ? 'An online order is handed over as ordered.'
                                  : undefined
                            }
                            onChange={(e) => updateLine(l.key, { quantity: e.target.value })}
                            onFocus={(e) => e.target.select()}
                            className={`${BIG} text-center`}
                          />
                        </div>
                        <Button
                          variant="secondary"
                          className="size-11 px-0"
                          aria-label={`One more ${l.item.sku}`}
                          disabled={l.item.individualTracking || l.bill !== null || l.order !== null}
                          onClick={() => stepQty(l, 1)}
                        >
                          <Plus className="size-4" aria-hidden />
                        </Button>
                      </div>
                      <div className="w-28 text-right">
                        <p className="text-base font-semibold tabular-nums">{p ? money(p.net) : '…'}</p>
                        {p && p.gross !== p.net && (
                          <p className="text-xs text-ink-muted line-through tabular-nums">{money(p.gross)}</p>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        className="size-11 px-0"
                        aria-label={
                          l.bill
                            ? `Remove service bill ${l.bill.number}`
                            : l.order
                              ? `Remove online order ${l.order.number}`
                              : `Remove ${l.item.sku}`
                        }
                        onClick={() => {
                          // A service bill or an online order is charged whole: removing one line removes it all.
                          const billId = l.bill?.id;
                          const orderId = l.order?.id;
                          if (billId && !confirm(`Remove service bill ${l.bill!.number} from this sale?`))
                            return;
                          if (orderId && !confirm(`Remove online order ${l.order!.number} from this sale?`))
                            return;
                          setLines(
                            lines.filter((x) =>
                              billId
                                ? x.bill?.id !== billId
                                : orderId
                                  ? x.order?.id !== orderId
                                  : x.key !== l.key,
                            ),
                          );
                          if (orderId) setTenders((cur) => cur.filter((t) => t.key !== `order:${orderId}`));
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                    {l.item.listingId && (
                      <LivestockChoice
                        line={l}
                        terminalId={terminal.id}
                        offlineBatches={offlineMode ? packBatches : null}
                        takenItems={lines.flatMap((x) => (x.key !== l.key && x.itemId ? [x.itemId] : []))}
                        onChange={(patch) => updateLine(l.key, patch)}
                      />
                    )}
                    {(canDiscount || settings.scPwdEnabled) && !l.order && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-sm">
                        {settings.scPwdEnabled && (
                          <Checkbox
                            label="SC/PWD"
                            checked={l.scPwd}
                            onChange={(e) => updateLine(l.key, { scPwd: e.target.checked })}
                          />
                        )}
                        {canDiscount &&
                          (discountOpen === l.key || l.discount ? (
                            <span className="flex items-center gap-1.5">
                              <Select
                                aria-label={`Discount type for ${l.item.sku}`}
                                value={l.discount?.kind ?? 'percent'}
                                onChange={(e) =>
                                  updateLine(l.key, {
                                    discount: {
                                      kind: e.target.value as 'percent' | 'amount',
                                      value: l.discount?.value ?? '',
                                    },
                                  })
                                }
                                className="w-32 py-1"
                              >
                                <option value="percent">% off</option>
                                <option value="amount">₱ off each</option>
                              </Select>
                              <Input
                                aria-label={`Discount for ${l.item.sku}`}
                                inputMode="decimal"
                                autoFocus={discountOpen === l.key && !l.discount}
                                value={l.discount?.value ?? ''}
                                onChange={(e) =>
                                  updateLine(l.key, {
                                    discount: { kind: l.discount?.kind ?? 'percent', value: e.target.value },
                                  })
                                }
                                className="w-24 py-1"
                              />
                              <Button
                                variant="ghost"
                                className="px-2 py-1"
                                aria-label="Remove the discount"
                                onClick={() => {
                                  updateLine(l.key, { discount: null });
                                  setDiscountOpen(null);
                                }}
                              >
                                <X className="size-4" aria-hidden />
                              </Button>
                            </span>
                          ) : (
                            <Button
                              variant="ghost"
                              className="px-2 py-1"
                              onClick={() => setDiscountOpen(l.key)}
                            >
                              <Tag className="size-4" aria-hidden /> Discount
                            </Button>
                          ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {anyScPwd && (
          <div className="rounded-lg border border-line bg-surface p-4">
            <p className="mb-3 text-sm font-medium">
              Senior citizen or PWD discount ({settings.scPwdRateBp / 100}% and VAT exempt on the ticked
              lines)
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Discount for">
                <Select
                  value={holder.kind}
                  onChange={(e) => setHolder({ ...holder, kind: e.target.value as 'senior' | 'pwd' })}
                >
                  <option value="senior">Senior citizen</option>
                  <option value="pwd">Person with disability</option>
                </Select>
              </Field>
              <Field label={holder.kind === 'senior' ? 'OSCA / senior citizen ID number' : 'PWD ID number'}>
                <Input
                  value={holder.idNumber}
                  onChange={(e) => setHolder({ ...holder, idNumber: e.target.value })}
                  maxLength={40}
                />
              </Field>
              <Field label="Name on the ID">
                <Input
                  value={holder.name}
                  onChange={(e) => setHolder({ ...holder, name: e.target.value })}
                  maxLength={120}
                />
              </Field>
              <Field
                label="TIN (optional)"
                error={
                  holder.tin.trim() && !TIN_RE.test(holder.tin.trim()) ? 'Use 123-456-789-00000' : undefined
                }
              >
                <Input
                  value={holder.tin}
                  onChange={(e) => setHolder({ ...holder, tin: e.target.value })}
                  placeholder="123-456-789-00000"
                />
              </Field>
            </div>
            {!holderReady && (
              <p className="mt-2 text-xs text-warn">
                The discount is applied once the ID number and name are entered.
              </p>
            )}
          </div>
        )}

        {auth.has('crm') && (
          <TillCustomer
            customer={cust}
            onChange={changeCustomer}
            offline={offlineMode}
            loyalty={loyalty}
            currency={currency}
          />
        )}

        <div className="rounded-lg border border-line bg-surface p-4">
          {cust && (
            <p className="mb-2 text-xs text-ink-muted">
              The invoice shows {cust.name}
              {cust.tin ? `, TIN ${cust.tin}` : ''}
              {cust.address ? ` and ${cust.address}` : ''} from the customer record unless you type other
              details here.
            </p>
          )}
          {showCustomer ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Customer name">
                <Input
                  value={customer.name}
                  onChange={(e) => setCustomer({ ...customer, name: e.target.value })}
                  maxLength={200}
                />
              </Field>
              <Field
                label="TIN"
                error={
                  customer.tin.trim() && !TIN_RE.test(customer.tin.trim())
                    ? 'Use 123-456-789-00000'
                    : undefined
                }
              >
                <Input
                  value={customer.tin}
                  onChange={(e) => setCustomer({ ...customer, tin: e.target.value })}
                  placeholder="123-456-789-00000"
                />
              </Field>
              <Field label="Address">
                <Input
                  value={customer.address}
                  onChange={(e) => setCustomer({ ...customer, address: e.target.value })}
                  maxLength={300}
                />
              </Field>
            </div>
          ) : (
            <Button variant="ghost" onClick={() => setShowCustomer(true)}>
              <Plus className="size-4" aria-hidden />{' '}
              {cust ? 'Different name, TIN or address on the invoice' : 'Customer name, TIN and address'}{' '}
              (optional)
            </Button>
          )}
        </div>
      </div>

      {/* Right: totals and payment */}
      <div className="space-y-3">
        <div className="rounded-lg border border-line bg-surface p-4">
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-muted">Subtotal</dt>
              <dd className="tabular-nums">{priced ? money(priced.subtotal) : '—'}</dd>
            </div>
            {priced && priced.discountTotal > priced.scPwdDiscount && (
              <div className="flex justify-between">
                <dt className="text-ink-muted">Discounts</dt>
                <dd className="tabular-nums">−{money(priced.discountTotal - priced.scPwdDiscount)}</dd>
              </div>
            )}
            {priced && priced.scPwdDiscount > 0 && (
              <div className="flex justify-between">
                <dt className="text-ink-muted">SC/PWD discount</dt>
                <dd className="tabular-nums">−{money(priced.scPwdDiscount)}</dd>
              </div>
            )}
            {priced && priced.vatExemption > 0 && (
              <div className="flex justify-between">
                <dt className="text-ink-muted">VAT exemption</dt>
                <dd className="tabular-nums">−{money(priced.vatExemption)}</dd>
              </div>
            )}
            {priced && settings.vatRegistered && (
              <div className="flex justify-between text-xs">
                <dt className="text-ink-muted">VAT included</dt>
                <dd className="tabular-nums">{money(priced.vatAmount)}</dd>
              </div>
            )}
          </dl>
          <div className="mt-3 flex items-end justify-between border-t border-line pt-3">
            <span className="text-sm font-medium">Total</span>
            <span className="text-3xl font-bold tabular-nums">
              {priced ? money(priced.total) : money(0)}
              {quote.isFetching && <span className="sr-only"> updating</span>}
            </span>
          </div>
          {!offlineMode && quote.isError && linesValid && (
            <p className="mt-2 text-sm text-danger">{posErrorMessage(quote.error)}</p>
          )}
          {offlineMode && local?.missing && <p className="mt-2 text-sm text-danger">{local.missing}</p>}
          {lines.length > 0 && !quoteCurrent && !quote.isError && !offlineMode && (
            <p className="mt-1 text-right text-xs text-ink-muted">Updating prices…</p>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Payment method">
            {enabledMethods.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={method === m}
                onClick={() => {
                  setMethod(m);
                  amountRef.current?.focus();
                }}
                className={`min-h-11 rounded-md border px-2 text-sm font-medium ${
                  method === m
                    ? 'border-brand-600 bg-brand-50 text-brand-700'
                    : 'border-line text-ink hover:bg-canvas'
                }`}
              >
                {TENDER_BUTTON[m] ?? PAYMENT_LABELS[m]}
              </button>
            ))}
          </div>
          <Field
            label={
              isPoints
                ? 'Points to redeem (F4)'
                : `${TENDER_BUTTON[method] ?? PAYMENT_LABELS[method]} amount (F4)`
            }
            hint={
              isPoints && loyalty
                ? `${pointsLeft} points available · 1 point = ${money(loyalty.pointValue)}${
                    loyalty.minRedeemPoints > 1 ? ` · at least ${loyalty.minRedeemPoints}` : ''
                  }${pendingAmount ? ` · pays ${money(pendingAmount)}` : ''}`
                : method === 'account'
                  ? `Credit available: ${money(creditLeft)}`
                  : undefined
            }
          >
            <Input
              ref={amountRef}
              inputMode={isPoints ? 'numeric' : 'decimal'}
              value={amountText}
              placeholder={isPoints ? String(maxPoints) : remaining > 0 ? moneyInput(remaining) : '0.00'}
              onChange={(e) => setAmountText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (total > 0 && paidTotal < total) addTender();
                else complete.mutate();
              }}
              className={`${BIG} text-right tabular-nums`}
            />
          </Field>
          <div className="flex flex-wrap gap-1.5">
            {isPoints
              ? maxPoints > 0 && (
                  <Button
                    variant="secondary"
                    className="px-2.5 py-1.5"
                    onClick={() => setAmountText(String(maxPoints))}
                  >
                    Use {maxPoints} points
                  </Button>
                )
              : remaining > 0 && (
                  <Button
                    variant="secondary"
                    className="px-2.5 py-1.5"
                    onClick={() =>
                      setAmountText(
                        moneyInput(method === 'account' ? Math.min(remaining, creditLeft) : remaining),
                      )
                    }
                  >
                    Exact {money(method === 'account' ? Math.min(remaining, creditLeft) : remaining)}
                  </Button>
                )}
            {method === 'cash' &&
              cashSuggestions(remaining).map((v) => (
                <Button
                  key={v}
                  variant="secondary"
                  className="px-2.5 py-1.5"
                  onClick={() => setAmountText(moneyInput(v))}
                >
                  {money(v)}
                </Button>
              ))}
          </div>
          {(refNeeded || method === 'other') && (
            <Field label={refNeeded ? 'Reference number (required)' : 'Reference (optional)'}>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
            </Field>
          )}
          <Button variant="secondary" className="w-full" onClick={addTender}>
            Add payment (split)
          </Button>

          {tenders.length > 0 && (
            <ul className="divide-y divide-line rounded-md border border-line text-sm">
              {tenders.map((t) => (
                <li key={t.key} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="flex-1">
                    {PAYMENT_LABELS[t.method]}
                    {t.points !== undefined && (
                      <span className="block text-xs text-ink-muted">{t.points} points</span>
                    )}
                    {t.reference && (
                      <span className="block font-mono text-xs text-ink-muted">{t.reference}</span>
                    )}
                  </span>
                  <span className="tabular-nums">{money(t.amount)}</span>
                  {!t.key.startsWith('order:') && (
                    <Button
                      variant="ghost"
                      className="px-1.5 py-1"
                      aria-label="Remove payment"
                      onClick={() => setTenders(tenders.filter((x) => x.key !== t.key))}
                    >
                      <X className="size-4" aria-hidden />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-muted">Paid</dt>
              <dd className="tabular-nums">{money(paidTotal)}</dd>
            </div>
            <div className="flex justify-between font-medium">
              <dt>Amount due</dt>
              <dd className="tabular-nums">{money(Math.max(0, total - paidTotal))}</dd>
            </div>
            {change > 0 && (
              <div className="flex justify-between text-lg font-bold text-success">
                <dt>Change</dt>
                <dd className="tabular-nums">{money(change)}</dd>
              </div>
            )}
          </dl>

          <Button
            className="min-h-14 w-full text-lg"
            busy={complete.isPending}
            disabled={lines.length === 0 || !quoteCurrent}
            onClick={() => complete.mutate()}
          >
            Complete sale (F9)
          </Button>
          {lines.length > 0 && (
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                if (confirm('Clear this sale?')) resetSale();
              }}
            >
              Clear sale
            </Button>
          )}
        </div>
      </div>
      {printer.area}
    </div>
  );
}

/**
 * Where a livestock line comes from: oldest first by default, or a batch (and tank) the cashier
 * picks; individually tracked animals are always picked by name. Offline, the till's pack lists
 * the batches (without tanks).
 */
function LivestockChoice({
  line,
  terminalId,
  offlineBatches,
  takenItems,
  onChange,
}: {
  line: CartLine;
  terminalId: string;
  offlineBatches: PackBatch[] | null;
  takenItems: string[];
  onChange: (patch: Partial<CartLine>) => void;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const listingId = line.item.listingId ?? '';
  const online = useQuery({
    queryKey: ['pos-livestock-batches', tenantId, terminalId, listingId],
    queryFn: () =>
      api<{ items: SaleableBatch[] }>('/pos/livestock-batches', { query: { terminalId, listingId } }),
    enabled: offlineBatches === null && listingId !== '',
    staleTime: 10_000,
    networkMode: 'always',
  });
  const batches: SaleableBatch[] =
    offlineBatches !== null
      ? offlineBatches
          .filter((b) => b.listingId === listingId && b.onHand > 0)
          .map((b) => ({
            batchId: b.batchId,
            number: b.number,
            acquiredOn: b.acquiredOn,
            onHand: b.onHand,
            tanks: [],
            items: b.items.map((i) => ({ ...i, sex: 'unknown' as const })),
          }))
      : (online.data?.items ?? []);
  const chosen = batches.find((b) => b.batchId === line.batchId);

  if (line.item.individualTracking) {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
        <Select
          aria-label={`Animal for ${line.item.sku}`}
          value={line.itemId ?? ''}
          onChange={(e) => {
            const itemId = e.target.value || null;
            const batch = batches.find((b) => b.items.some((i) => i.itemId === itemId));
            onChange({ itemId, batchId: batch?.batchId ?? null, tankId: null, quantity: '1' });
          }}
          className="w-72 py-1"
        >
          <option value="">Choose the animal…</option>
          {batches.flatMap((b) =>
            b.items
              .filter((i) => i.itemId === line.itemId || !takenItems.includes(i.itemId))
              .map((i) => (
                <option key={i.itemId} value={i.itemId}>
                  {i.tag}
                  {i.name ? ` · ${i.name}` : ''} ({b.number})
                </option>
              )),
          )}
        </Select>
        {online.isError && <span className="text-xs text-danger">{failureMessage(online.error)}</span>}
      </div>
    );
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
      <Select
        aria-label={`Batch for ${line.item.sku}`}
        value={line.batchId ?? ''}
        onChange={(e) => onChange({ batchId: e.target.value || null, tankId: null })}
        className="w-64 py-1"
      >
        <option value="">Oldest first</option>
        {batches.map((b) => (
          <option key={b.batchId} value={b.batchId}>
            {b.number} · {b.onHand} saleable
          </option>
        ))}
      </Select>
      {chosen && chosen.tanks.length > 1 && (
        <Select
          aria-label={`Tank for ${line.item.sku}`}
          value={line.tankId ?? ''}
          onChange={(e) => onChange({ tankId: e.target.value || null })}
          className="w-48 py-1"
        >
          <option value="">Any tank</option>
          {chosen.tanks
            .filter((t) => t.tankId !== null)
            .map((t) => (
              <option key={t.tankId} value={t.tankId ?? ''}>
                {t.tankCode} · {t.onHand}
              </option>
            ))}
        </Select>
      )}
      {online.isError && <span className="text-xs text-danger">{failureMessage(online.error)}</span>}
    </div>
  );
}
