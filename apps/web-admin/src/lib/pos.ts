'use client';

import type { PAYMENT_METHODS, PosSettings, SaleReturn, Terminal, TenderMethod } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { DEFAULT_BRIDGE_URL } from './bridge';
import { useAuth } from './auth';

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Labels for every tender, including loyalty points and the customer's account (Milestone 5a). */
export const PAYMENT_LABELS: Record<TenderMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  gcash: 'GCash',
  maya: 'Maya',
  qrph: 'QR Ph',
  bank_transfer: 'Bank transfer',
  other: 'Other',
  points: 'Points',
  account: 'Charged to account',
  online: 'Paid online',
};

/** The tenant's tax and receipt settings (any member may read them). */
export function usePosSettings() {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['pos-settings', tenantId],
    queryFn: () => api<PosSettings>('/pos/settings'),
  });
}

/** Terminals in the branches the caller can see. */
export function useTerminals() {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['pos-terminals', tenantId],
    queryFn: () => api<{ items: Terminal[] }>('/pos/terminals'),
  });
}

/** Where a refund went: points first, then the customer's account, the rest by the refund method. */
export function refundSplit(r: SaleReturn, money: (v: number) => string): string {
  const byMethod = r.refundTotal - r.pointsRefund - r.accountRefund;
  const parts: string[] = [];
  if (r.pointsRefund > 0) parts.push(`${money(r.pointsRefund)} back as ${r.pointsReturned} points`);
  if (r.accountRefund > 0) parts.push(`${money(r.accountRefund)} credited to account`);
  if (byMethod > 0 || parts.length === 0)
    parts.push(`${money(byMethod)} by ${PAYMENT_LABELS[r.refundMethod]}`);
  return parts.join(' · ');
}

/** Any POS permission lets a member into the module; each page checks the one it needs. */
export function usePosAccess() {
  const auth = useAuth();
  return {
    read: auth.can('pos.read'),
    sell: auth.can('pos.sell'),
    discount: auth.can('pos.discount'),
    void: auth.can('pos.void'),
    refund: auth.can('pos.refund'),
    zReading: auth.can('pos.z_reading'),
    reconcile: auth.can('pos.reconcile'),
    manage: auth.can('pos.manage'),
    /** Sales and cash sessions: pos.read or pos.sell. */
    history: auth.can('pos.read') || auth.can('pos.sell'),
  };
}

/** "12" or "12.5" (percent) → 1200 or 1250 basis points. Null when invalid or above 100%. */
export function parsePercent(text: string): number | null {
  const clean = text.replace(/[%\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const bp = Math.round(Number(clean) * 100);
  return bp > 10000 ? null : bp;
}

/** 1250 → "12.5". */
export function percentInput(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '';
  return String(bp / 100);
}

/** 1250 → "12.5%". */
export function formatBp(bp: number): string {
  return `${bp / 100}%`;
}

/** The API's message, with a plain next step for the errors a cashier meets. */
export function posErrorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : 'Something went wrong.';
  switch (e.code) {
    case 'insufficient_stock':
      return e.message && e.message !== 'insufficient_stock'
        ? `${e.message} Lower the quantity or remove it.`
        : 'Not enough stock in this terminal’s warehouse for one of the items. Lower the quantity or remove it.';
    case 'batch_not_saleable':
      return 'That livestock batch cannot be sold now (quarantine, on hold or sick). Choose another batch or “Oldest first”.';
    case 'session_required':
      return 'This terminal has no open cash session. Open one first.';
    case 'payment_short':
      return 'The payments do not cover the amount due. Add another payment.';
    case 'forbidden':
      return e.message || 'Your role does not allow this.';
    case 'number_unavailable':
      return 'That invoice number cannot be used (already used or cancelled). Try again: the till takes the next one.';
    case 'sync_pending':
      return (
        e.message ||
        'Some invoice numbers of this terminal are not on a synced sale yet. Sync the till, or cancel the numbers that will never be used.'
      );
    case 'points_insufficient':
      return e.message || 'The customer does not have enough points for that. Lower the points payment.';
    case 'credit_unavailable':
      return (
        e.message ||
        'This customer cannot buy on account (no credit limit, or their account is on hold). Choose another payment.'
      );
    case 'credit_limit_exceeded':
      return e.message || 'The amount charged to account is more than the customer’s available credit.';
    case 'bill_mismatch':
      return 'A service bill on this sale does not match: the bill’s customer must be on the sale and each bill line kept at its quantity. Remove the bill and load it again.';
    case 'invalid_status':
      // A service bill charged or cancelled since it was loaded (Milestone 11a).
      return /service bill/i.test(e.message)
        ? `${e.message} It was charged or cancelled meanwhile: remove it from the sale.`
        : e.message;
    case 'network_error':
      return `${e.message} Nothing was lost: try again and the same request is sent.`;
    default:
      return e.message;
  }
}

// Receipt printer preferences (this device only) --------------------------------------------------

/** Where receipts go: the browser's print dialog, a WebUSB printer, or the hardware bridge. */
export type PrintTarget = 'browser' | 'usb' | 'bridge';

export interface PrinterPrefs {
  /** Thermal paper width in millimetres. */
  paper: 58 | 80;
  target: PrintTarget;
  /** Kick the cash drawer after a sale paid (partly) in cash (USB or bridge printer). */
  openDrawer: boolean;
  /** The hardware bridge's address and the printer on it to use. */
  bridgeUrl: string;
  bridgePrinter: string | null;
}

const PREFS_KEY = 'abos.printer';
const DEFAULT_PREFS: PrinterPrefs = {
  paper: 80,
  target: 'browser',
  openDrawer: false,
  bridgeUrl: DEFAULT_BRIDGE_URL,
  bridgePrinter: null,
};

export function loadPrinterPrefs(): PrinterPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<PrinterPrefs> & {
      useUsb?: boolean;
    };
    const target: PrintTarget =
      raw.target === 'usb' || raw.target === 'bridge' || raw.target === 'browser'
        ? raw.target
        : raw.useUsb === true
          ? 'usb'
          : 'browser';
    return {
      paper: raw.paper === 58 ? 58 : 80,
      target,
      openDrawer: raw.openDrawer === true,
      bridgeUrl: typeof raw.bridgeUrl === 'string' && raw.bridgeUrl ? raw.bridgeUrl : DEFAULT_BRIDGE_URL,
      bridgePrinter: typeof raw.bridgePrinter === 'string' ? raw.bridgePrinter : null,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrinterPrefs(prefs: PrinterPrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}
