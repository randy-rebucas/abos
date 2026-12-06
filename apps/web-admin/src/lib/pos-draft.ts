'use client';

/**
 * A cart drafted outside the till, for example the aquarium consultant's shopping list (Milestone 9b).
 * It is kept in this browser tab only and holds item references and quantities, never prices: the
 * till looks each item up again and prices it as usual, and the cashier reviews the cart before any
 * sale. Nothing is sent to the server until the cashier completes the sale.
 */
export interface PosDraftLine {
  /** The SKU (products) or listing code (livestock) to look up. */
  code: string;
  variantId: string | null;
  listingId: string | null;
  name: string;
  quantity: number;
}

export interface PosDraft {
  label: string;
  lines: PosDraftLine[];
}

const keyFor = (tenantId: string) => `abos.pos-draft.${tenantId}`;

export function savePosDraft(tenantId: string, draft: PosDraft): void {
  sessionStorage.setItem(keyFor(tenantId), JSON.stringify(draft));
}

/** The draft waiting for the till, removed as it is read so it loads once. */
export function takePosDraft(tenantId: string): PosDraft | null {
  const raw = sessionStorage.getItem(keyFor(tenantId));
  if (!raw) return null;
  sessionStorage.removeItem(keyFor(tenantId));
  try {
    const d = JSON.parse(raw) as PosDraft;
    return Array.isArray(d.lines) ? d : null;
  } catch {
    return null;
  }
}

export function hasPosDraft(tenantId: string): boolean {
  return sessionStorage.getItem(keyFor(tenantId)) !== null;
}
