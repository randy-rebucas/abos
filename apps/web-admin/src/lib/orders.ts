'use client';

import { useAuth } from './auth';

/** What the member may do with online orders and the store (the API checks the same; ADR-039). */
export function useOrdersAccess() {
  const auth = useAuth();
  const inPlan = auth.has('ecommerce');
  const manage = inPlan && auth.can('orders.manage');
  const storefront = inPlan && auth.can('storefront.manage');
  return {
    inPlan,
    read: inPlan && (auth.can('orders.read') || manage),
    /** Moving orders along, tracking notes, cancelling and refunds. */
    manage,
    /** The store's settings, PayMongo, branches, zones and published items. */
    storefront,
    /** Reading the store's settings (managers of orders see them too). */
    settingsRead: inPlan && (storefront || auth.can('orders.read') || manage),
  };
}
