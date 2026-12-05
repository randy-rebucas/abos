import type { Receipt, ZReading } from '@abos/contracts';

/**
 * Plain-text layouts of receipts and Z readings, as a thermal printer prints them (48 columns,
 * ASCII). The electronic journal is built from these, so it reads like the paper roll.
 */

export const JOURNAL_WIDTH = 48;

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  gcash: 'GCash',
  maya: 'Maya',
  qrph: 'QR Ph',
  bank_transfer: 'Bank transfer',
  other: 'Other',
  points: 'Points',
  account: 'Charged to account',
};

export function ascii(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/₱/g, 'P')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?');
}

/** Minor units as 1,234.50 (two decimals). */
export function money(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

/** Minor units as 1234.50, for CSV. */
export function plainMoney(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function qty(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

class Lines {
  readonly out: string[] = [];
  constructor(readonly width: number) {}
  wrap(s: string): string[] {
    const words = ascii(s).split(' ');
    const out: string[] = [];
    let cur = '';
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
    return out;
  }
  left(s = '') {
    this.out.push(...this.wrap(s));
  }
  center(s: string) {
    for (const l of this.wrap(s)) {
      const pad = Math.floor((this.width - l.length) / 2);
      this.out.push(' '.repeat(Math.max(0, pad)) + l);
    }
  }
  pair(l: string, r: string) {
    const right = ascii(r);
    const left = ascii(l);
    if (left.length + 1 + right.length <= this.width)
      this.out.push(left + ' '.repeat(this.width - left.length - right.length) + right);
    else {
      this.left(left);
      this.out.push(right.padStart(this.width));
    }
  }
  rule(ch = '-') {
    this.out.push(ch.repeat(this.width));
  }
}

function header(
  w: Lines,
  r: Pick<
    Receipt,
    | 'registeredName'
    | 'tin'
    | 'vatRegistered'
    | 'businessAddress'
    | 'branchName'
    | 'branchAddress'
    | 'terminalCode'
    | 'machineId'
    | 'serialNumber'
    | 'ptuNumber'
    | 'ptuDate'
  >,
) {
  w.center(r.registeredName);
  if (r.businessAddress) w.center(r.businessAddress);
  w.center(r.branchName);
  if (r.branchAddress) w.center(r.branchAddress);
  if (r.tin) w.center(`${r.vatRegistered ? 'VAT' : 'NON-VAT'} Reg TIN ${r.tin}`);
  w.center(`Terminal ${r.terminalCode}`);
  if (r.machineId) w.center(`MIN ${r.machineId}`);
  if (r.serialNumber) w.center(`S/N ${r.serialNumber}`);
  if (r.ptuNumber) w.center(`PTU ${r.ptuNumber}${r.ptuDate ? ` ${r.ptuDate}` : ''}`);
}

/** A sales invoice or return slip as printed. */
export function receiptText(r: Receipt, width = JOURNAL_WIDTH): string[] {
  const w = new Lines(width);
  header(w, r);
  w.rule('=');
  w.center(r.kind === 'sale' ? 'SALES INVOICE' : 'RETURN SLIP');
  if (r.voided) w.center('*** VOIDED ***');
  w.pair(r.kind === 'sale' ? 'Invoice No.' : 'Return No.', r.number);
  if (r.originalInvoiceNumber) w.pair('Invoice returned', r.originalInvoiceNumber);
  w.pair('Date', r.issuedAt.replace('T', ' ').slice(0, 19) + ' UTC');
  if (r.cashierName) w.pair('Cashier', r.cashierName);
  w.rule();
  for (const l of r.lines) {
    w.left(l.description);
    w.pair(
      `  ${qty(l.quantity)} x ${money(l.unitPrice)}${l.taxClass === 'vat' ? '' : l.taxClass === 'vat_exempt' ? ' E' : ' Z'}`,
      money(l.amount),
    );
    if (l.discount > 0) w.pair('  Less discount', `-${money(l.discount)}`);
  }
  w.rule();
  const t = r.totals;
  w.pair('Subtotal', money(t.subtotal));
  if (t.discountTotal > 0) w.pair('Discounts', `-${money(t.discountTotal)}`);
  if (t.scPwdDiscount > 0) w.pair('  of which senior/PWD', money(t.scPwdDiscount));
  if (t.vatExemption > 0) w.pair('VAT exemption', `-${money(t.vatExemption)}`);
  w.pair(r.kind === 'sale' ? 'TOTAL' : 'REFUND', `${t.currency} ${money(t.total)}`);
  for (const p of r.payments)
    w.pair(`${METHOD_LABELS[p.method] ?? p.method}${p.reference ? ` ${p.reference}` : ''}`, money(p.amount));
  if (r.kind === 'sale') {
    w.pair('Tendered', money(r.tendered));
    w.pair('Change', money(r.change));
  }
  if (r.vatRegistered) {
    w.rule();
    w.pair('VATable sales', money(t.vatableSales));
    w.pair('VAT', money(t.vatAmount));
    w.pair('VAT-exempt sales', money(t.vatExemptSales));
    w.pair('Zero-rated sales', money(t.zeroRatedSales));
  }
  if (r.scPwd) {
    w.rule();
    w.left(`${r.scPwd.kind === 'senior' ? 'Senior citizen' : 'PWD'}: ${r.scPwd.name}`);
    w.left(`ID ${r.scPwd.idNumber}${r.scPwd.tin ? ` TIN ${r.scPwd.tin}` : ''}`);
  }
  if (r.customerName || r.customerTin || r.customerAddress) {
    w.rule();
    if (r.customerName) w.left(`Customer: ${r.customerName}`);
    if (r.customerTin) w.left(`TIN: ${r.customerTin}`);
    if (r.customerAddress) w.left(`Address: ${r.customerAddress}`);
  }
  if (r.loyalty && (r.loyalty.pointsEarned > 0 || r.loyalty.pointsRedeemed > 0)) {
    w.rule();
    if (r.loyalty.pointsRedeemed > 0) w.pair('Points redeemed', String(r.loyalty.pointsRedeemed));
    if (r.loyalty.pointsEarned > 0) w.pair('Points earned', String(r.loyalty.pointsEarned));
  }
  if (r.footer) {
    w.rule();
    w.center(r.footer);
  }
  return w.out;
}

/** A Z reading as printed. */
export function zText(z: ZReading, head: Parameters<typeof header>[1], width = JOURNAL_WIDTH): string[] {
  const w = new Lines(width);
  header(w, head);
  w.rule('=');
  w.center('Z READING');
  w.pair('Z No.', String(z.zNumber));
  w.pair('Business date', z.businessDate);
  w.pair('Printed', z.createdAt.replace('T', ' ').slice(0, 19) + ' UTC');
  if (z.createdByName) w.pair('By', z.createdByName);
  w.rule();
  w.pair('Invoices', z.firstInvoiceNumber ? `${z.firstInvoiceNumber} - ${z.lastInvoiceNumber}` : 'none');
  w.pair('Returns', z.firstReturnNumber ? `${z.firstReturnNumber} - ${z.lastReturnNumber}` : 'none');
  w.pair('Sales count', String(z.salesCount));
  w.pair('Gross sales', money(z.grossSales));
  w.pair('Discounts', money(z.discountTotal));
  w.pair('  Senior citizen', money(z.seniorDiscount));
  w.pair('  PWD', money(z.pwdDiscount));
  w.pair('VAT exemption', money(z.vatExemption));
  w.pair(`Voids (${z.voidCount})`, money(z.voidTotal));
  w.pair(`Returns (${z.returnCount})`, money(z.returnTotal));
  w.pair('NET SALES', `${z.currency} ${money(z.netSales)}`);
  w.rule();
  w.pair('VATable sales', money(z.vatableSales));
  w.pair('VAT', money(z.vatAmount));
  w.pair('VAT-exempt sales', money(z.vatExemptSales));
  w.pair('Zero-rated sales', money(z.zeroRatedSales));
  w.rule();
  for (const p of z.payments) w.pair(METHOD_LABELS[p.method] ?? p.method, money(p.amount));
  w.rule();
  w.pair('Opening grand total', money(z.openingGrandTotal));
  w.pair('Closing grand total', money(z.closingGrandTotal));
  return w.out;
}
