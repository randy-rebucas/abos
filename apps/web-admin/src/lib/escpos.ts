import type { Receipt } from '@abos/contracts';
import { PAYMENT_LABELS } from './pos';

/**
 * ESC/POS encoding of a receipt for thermal printers (58 mm: 32 columns, 80 mm: 48 columns).
 * Text is sent as plain ASCII: printers default to code page 437, which has no peso sign, so
 * amounts print as numbers and accented letters lose their accents.
 */

const ESC = 0x1b;
const GS = 0x1d;

export const COLUMNS = { 58: 32, 80: 48 } as const;

/** Opens the cash drawer on pin 2: ESC p 0 25 250. */
export const DRAWER_KICK = new Uint8Array([ESC, 0x70, 0x00, 25, 250]);

function ascii(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/₱/g, 'P')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?');
}

function amount(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}${whole}.${String(abs % 100).padStart(2, '0')}`;
}

function qty(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

class Writer {
  private chunks: number[] = [];
  constructor(readonly width: number) {
    this.bytes(ESC, 0x40); // initialize
  }
  bytes(...b: number[]) {
    this.chunks.push(...b);
    return this;
  }
  align(a: 'left' | 'center' | 'right') {
    return this.bytes(ESC, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2);
  }
  bold(on: boolean) {
    return this.bytes(ESC, 0x45, on ? 1 : 0);
  }
  /** Double width and height (half the columns). */
  big(on: boolean) {
    return this.bytes(GS, 0x21, on ? 0x11 : 0x00);
  }
  text(s: string) {
    for (const ch of ascii(s)) this.chunks.push(ch.charCodeAt(0));
    return this;
  }
  /** One or more lines, wrapped at the paper width. */
  line(s = '') {
    const words = ascii(s).split(' ');
    let cur = '';
    const out: string[] = [];
    for (const w of words) {
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= this.width) cur += ` ${w}`;
      else {
        out.push(cur);
        cur = w;
      }
      while (cur.length > this.width) {
        out.push(cur.slice(0, this.width));
        cur = cur.slice(this.width);
      }
    }
    out.push(cur);
    for (const l of out) this.text(l).bytes(0x0a);
    return this;
  }
  /** A label on the left and a value on the right of one line. */
  pair(left: string, right: string) {
    const r = ascii(right);
    const room = Math.max(1, this.width - r.length - 1);
    const l = ascii(left);
    if (l.length > room) {
      this.line(l);
      return this.text(r.padStart(this.width, ' ')).bytes(0x0a);
    }
    return this.text(l.padEnd(this.width - r.length, ' ') + r).bytes(0x0a);
  }
  rule(ch = '-') {
    return this.text(ch.repeat(this.width)).bytes(0x0a);
  }
  feed(n: number) {
    return this.bytes(ESC, 0x64, n);
  }
  /** Feed and partial cut. */
  cut() {
    return this.bytes(GS, 0x56, 0x42, 0x00);
  }
  build() {
    return new Uint8Array(this.chunks);
  }
}

const TAX_MARK = { vat: 'V', vat_exempt: 'E', zero_rated: 'Z' } as const;

/** The receipt as ESC/POS bytes, ending with a feed and cut. */
export function encodeReceipt(r: Receipt, paper: 58 | 80): Uint8Array {
  const w = new Writer(COLUMNS[paper]);
  const t = r.totals;

  w.align('center').bold(true).line(r.registeredName).bold(false);
  if (r.businessAddress) w.line(r.businessAddress);
  if (r.tin) w.line(`${r.vatRegistered ? 'VAT Reg' : 'Non-VAT Reg'} TIN: ${r.tin}`);
  w.line(r.branchName);
  if (r.branchAddress) w.line(r.branchAddress);
  if (r.machineId) w.line(`MIN: ${r.machineId}`);
  if (r.serialNumber) w.line(`S/N: ${r.serialNumber}`);
  if (r.ptuNumber) w.line(`PTU No: ${r.ptuNumber}${r.ptuDate ? ` (${r.ptuDate})` : ''}`);
  w.line();
  if (r.voided) w.big(true).bold(true).line('*** VOID ***').big(false).bold(false);
  w.bold(true)
    .line(r.kind === 'sale' ? (r.vatRegistered ? 'SALES INVOICE' : 'INVOICE') : 'RETURN SLIP')
    .bold(false);
  w.align('left');
  w.pair(r.kind === 'sale' ? 'Invoice No' : 'Return No', r.number);
  if (r.originalInvoiceNumber) w.pair('Ref. invoice', r.originalInvoiceNumber);
  w.pair('Date', new Date(r.issuedAt).toLocaleString('en-PH'));
  w.pair('Terminal', r.terminalCode);
  if (r.cashierName) w.pair('Cashier', r.cashierName);
  w.rule();

  for (const l of r.lines) {
    w.line(l.description);
    const left = l.unitPrice > 0 ? `  ${qty(l.quantity)} x ${amount(l.unitPrice)}` : `  ${qty(l.quantity)}`;
    w.pair(left, `${amount(l.amount)} ${TAX_MARK[l.taxClass]}`);
    if (l.discount > 0) w.pair('  Less discount', `-${amount(l.discount)}  `);
  }
  w.rule();

  if (r.kind === 'sale') {
    w.pair('Subtotal', amount(t.subtotal));
    // discountTotal includes the SC/PWD discount, which has its own line.
    if (t.discountTotal > t.scPwdDiscount)
      w.pair('Discount', `-${amount(t.discountTotal - t.scPwdDiscount)}`);
    if (t.scPwdDiscount > 0) w.pair('SC/PWD discount', `-${amount(t.scPwdDiscount)}`);
    if (t.vatExemption > 0) w.pair('Less VAT (exempt)', `-${amount(t.vatExemption)}`);
  }
  w.bold(true)
    .pair(r.kind === 'sale' ? 'TOTAL' : 'REFUND TOTAL', `${t.currency} ${amount(t.total)}`)
    .bold(false);
  for (const p of r.payments) {
    w.pair(PAYMENT_LABELS[p.method], amount(p.amount));
    if (p.reference) w.line(`  Ref: ${p.reference}`);
  }
  if (r.kind === 'sale') {
    if (r.tendered !== t.total) w.pair('Tendered', amount(r.tendered));
    if (r.change > 0) w.bold(true).pair('Change', amount(r.change)).bold(false);
  }
  if (r.loyalty) {
    if (r.loyalty.pointsRedeemed > 0) w.pair('Points redeemed', String(r.loyalty.pointsRedeemed));
    w.pair('Points earned', String(r.loyalty.pointsEarned));
  }
  if (r.vatRegistered) {
    w.rule();
    w.pair('VATable sales', amount(t.vatableSales));
    w.pair('VAT amount', amount(t.vatAmount));
    w.pair('VAT-exempt sales', amount(t.vatExemptSales));
    w.pair('Zero-rated sales', amount(t.zeroRatedSales));
  }
  w.rule();

  if (r.scPwd) {
    w.line(r.scPwd.kind === 'senior' ? 'Senior citizen discount' : 'PWD discount');
    w.pair('Name', r.scPwd.name);
    w.pair(r.scPwd.kind === 'senior' ? 'OSCA/SC ID' : 'PWD ID', r.scPwd.idNumber);
    if (r.scPwd.tin) w.pair('TIN', r.scPwd.tin);
    w.line();
    w.line('Signature: ____________________');
    w.rule();
  }
  w.pair('Sold to', r.customerName ?? '______________');
  w.pair('TIN', r.customerTin ?? '______________');
  w.pair('Address', r.customerAddress ?? '______________');
  if (r.footer) {
    w.line();
    w.align('center').line(r.footer).align('left');
  }
  if (r.voided) w.align('center').bold(true).line('*** VOID ***').bold(false).align('left');
  return w.feed(4).cut().build();
}

/** A short page to check the printer works. */
export function encodeTestPage(paper: 58 | 80): Uint8Array {
  const w = new Writer(COLUMNS[paper]);
  w.align('center').bold(true).line('ABOS printer test').bold(false);
  w.line(`${paper} mm paper, ${COLUMNS[paper]} columns`);
  w.align('left').rule();
  w.line('0123456789'.repeat(Math.ceil(COLUMNS[paper] / 10)).slice(0, COLUMNS[paper]));
  w.pair('Left', 'Right');
  w.rule();
  w.line(new Date().toLocaleString('en-PH'));
  return w.feed(4).cut().build();
}
